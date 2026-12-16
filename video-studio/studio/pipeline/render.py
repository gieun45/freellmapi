"""Render shots to video segments with the three.js engine (headless Chromium), in parallel workers."""
from __future__ import annotations

import functools
import http.server
import json
import os
import shutil
import subprocess
import threading
from pathlib import Path

from . import paths

_server = None
_server_lock = threading.Lock()


class _Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def translate_path(self, path):
        path = path.split("?", 1)[0].split("#", 1)[0]
        if path.startswith("/engine/"):
            return str(paths.ENGINE / path[len("/engine/"):])
        if path.startswith("/p/"):
            return str(paths.PROJECTS / path[len("/p/"):])
        return str(paths.ENGINE / "404")


def file_server():
    """One local server for engine assets and project files (render workers fetch from it)."""
    global _server
    with _server_lock:
        if _server is None:
            srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            _server = srv
    return f"http://127.0.0.1:{_server.server_address[1]}"


def node_env():
    env = dict(os.environ)
    # playwright may be installed globally; let node find it
    try:
        root = subprocess.run(["npm", "root", "-g"], capture_output=True, text=True, timeout=20).stdout.strip()
        if root:
            env["NODE_PATH"] = root + (os.pathsep + env["NODE_PATH"] if env.get("NODE_PATH") else "")
    except Exception:
        pass
    if not env.get("CHROMIUM_PATH") and Path("/opt/pw-browsers/chromium").exists() and not shutil.which("chromium"):
        pass
    return env


def stills(pid: str, times, out_dir: Path, scale=0.5):
    base = file_server()
    tl = f"{base}/p/{pid}/timeline.json"
    subprocess.run(["node", str(paths.ENGINE / "render.js"), base, tl, "stills", str(scale), str(out_dir), *[f"{t:.3f}" for t in times]],
                   check=True, env=node_env())


def _render_range(base, tl, scale, f0, f1, out: Path, fps, w, h, log):
    cmd = ["node", str(paths.ENGINE / "render.js"), base, tl, "frames", str(scale), str(f0), str(f1)]
    ff = ["ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-framerate", str(fps), "-c:v", "mjpeg", "-i", "-",
          "-vf", f"scale={w}:{h}:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "17",
          "-r", str(fps), str(out)]
    p1 = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=node_env())
    p2 = subprocess.Popen(ff, stdin=p1.stdout, stderr=subprocess.PIPE)
    p1.stdout.close()

    def pump():
        for line in p1.stderr:
            line = line.decode(errors="replace").strip()
            if line.startswith("FRAME "):
                log(int(line.split()[1]))
            elif line:
                print("[render]", line, flush=True)
    th = threading.Thread(target=pump, daemon=True)
    th.start()
    p2.wait()
    p1.wait()
    th.join(timeout=2)
    if p1.returncode != 0 or p2.returncode != 0:
        raise RuntimeError(f"render failed for frames {f0}-{f1}: node={p1.returncode} ffmpeg={p2.returncode} {p2.stderr.read().decode()[-400:]}")


def render_shots(pid: str, tl: dict, shot_ids=None, scale=1.0, workers=None, progress=None, tag="full"):
    """Render each shot (or only shot_ids) to seg/<tag>_<i>.mp4 so edits only re-render what changed."""
    base = file_server()
    tlu = f"{base}/p/{pid}/timeline.json"
    pdir = paths.project_dir(pid)
    (pdir / "seg").mkdir(exist_ok=True)
    fps = tl["fps"]
    w, h = int(tl["width"] * scale) // 2 * 2, int(tl["height"] * scale) // 2 * 2
    jobs = []
    for s in tl["shots"]:
        if shot_ids is not None and s["i"] not in shot_ids:
            continue
        f0, f1 = round(s["start"] * fps), round(s["end"] * fps)
        if f1 <= f0:
            continue
        jobs.append((s["i"], f0, f1))
    total = sum(f1 - f0 for _, f0, f1 in jobs) or 1
    done = {}
    lock = threading.Lock()

    def log_for(i, f0):
        def log(f):
            with lock:
                done[i] = f - f0
                if progress:
                    progress(min(1.0, sum(done.values()) / total))
        return log
    workers = workers or max(1, min(4, (os.cpu_count() or 2)))
    # split long shots so all workers stay busy
    chunks = []
    for i, f0, f1 in jobs:
        n = max(1, round((f1 - f0) / 90))
        step = (f1 - f0 + n - 1) // n
        for k, a in enumerate(range(f0, f1, step)):
            chunks.append((i, k, a, min(f1, a + step)))
    errors = []
    sem = threading.Semaphore(workers)

    def run(i, k, a, z):
        with sem:
            try:
                _render_range(base, tlu, scale, a, z, pdir / "seg" / f"{tag}_{i:02d}_{k:02d}.mp4", fps, w, h, log_for((i, k), a))
            except Exception as e:  # noqa
                errors.append(e)
    for i in {c[0] for c in chunks}:
        for old in (pdir / "seg").glob(f"{tag}_{i:02d}_*.mp4"):
            old.unlink()
    ths = [threading.Thread(target=run, args=c) for c in chunks]
    for t in ths:
        t.start()
    for t in ths:
        t.join()
    if errors:
        raise errors[0]
    if progress:
        progress(1.0)


def concat(pid: str, tl: dict, tag="full", out_name="video_only.mp4"):
    pdir = paths.project_dir(pid)
    segs = []
    for s in tl["shots"]:
        segs += sorted((pdir / "seg").glob(f"{tag}_{s['i']:02d}_*.mp4"))
    lst = pdir / "seg" / f"{tag}_list.txt"
    lst.write_text("".join(f"file '{p}'\n" for p in segs))
    out = pdir / out_name
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(out)], check=True)
    return out


def thumbs(pid: str, tl: dict):
    """One still per shot (middle of the line) for the timeline strip."""
    pdir = paths.project_dir(pid)
    td = pdir / "thumbs"
    td.mkdir(exist_ok=True)
    times = [round((s["line_start"] + s["line_end"]) / 2, 2) for s in tl["shots"]]
    stills(pid, times, td, scale=0.25)
    out = []
    for s, t in zip(tl["shots"], times):
        src = td / f"t_{t:.2f}.jpg"
        dst = td / f"shot_{s['i']:02d}.jpg"
        if src.exists():
            src.replace(dst)
        out.append(dst.name)
    return out


def write_timeline(pid: str, tl: dict):
    (paths.project_dir(pid) / "timeline.json").write_text(json.dumps(tl))
