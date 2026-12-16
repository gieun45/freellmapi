"""Blockreel Studio: a local web studio on http://127.0.0.1:5291 (standard library only)."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

from pipeline import build as builder
from pipeline import edit as editor
from pipeline import llm, paths, writer
from pipeline.paths import new_pid
from pipeline.story import FORMATS, STYLES, apply_script_text, normalize, script_text

JOBS: dict[str, dict] = {}
LOCK = threading.Lock()
PID_RE = re.compile(r"^[a-z0-9-]{4,40}$")


def models_ready():
    return paths.KOKORO.exists() and paths.VOICES.exists() and (paths.ASR / "tokens.txt").exists()


def load(pid):
    d = paths.PROJECTS / pid
    st = d / "story.json"
    out = {"pid": pid, "story": None, "progress": None, "meta": None, "chat": []}
    if st.exists():
        out["story"] = json.loads(st.read_text())
        out["script"] = script_text(out["story"])
    for k in ("progress", "meta", "info", "chat"):
        f = d / f"{k}.json"
        if f.exists():
            try:
                out[k] = json.loads(f.read_text())
            except json.JSONDecodeError:
                pass
    out["has_video"] = (d / "final.mp4").exists()
    out["job"] = JOBS.get(pid, {}).get("kind") if JOBS.get(pid, {}).get("running") else None
    out["thumbs"] = sorted(p.name for p in (d / "thumbs").glob("shot_*.jpg")) if (d / "thumbs").exists() else []
    tl = d / "timeline.json"
    if tl.exists():
        t = json.loads(tl.read_text())
        out["timeline"] = {"total": t["total"], "shots": [{"i": s["i"], "start": s["start"], "end": s["end"], "say": t["story"]["shots"][s["i"]]["say"],
                                                           "score": s.get("score")} for s in t["shots"]]}
    return out


def save_json(pid, name, data):
    (paths.project_dir(pid) / f"{name}.json").write_text(json.dumps(data, indent=1))


def run_job(pid, kind, fn):
    with LOCK:
        if JOBS.get(pid, {}).get("running"):
            raise RuntimeError("this project is busy")
        JOBS[pid] = {"kind": kind, "running": True, "started": time.time()}

    def wrap():
        try:
            fn()
            JOBS[pid].update(running=False, ok=True)
        except Exception as e:
            traceback.print_exc()
            JOBS[pid].update(running=False, ok=False, error=f"{type(e).__name__}: {e}")
            chat = load(pid).get("chat") or []
            chat.append({"role": "claude", "text": f"That failed: {e}", "t": time.time()})
            save_json(pid, "chat", chat)
    threading.Thread(target=wrap, daemon=True).start()


class H(BaseHTTPRequestHandler):
    server_version = "Blockreel/1.0"

    def log_message(self, fmt, *a):
        if os.environ.get("BLOCKREEL_DEBUG"):
            super().log_message(fmt, *a)

    # ------------------------------------------------------------ helpers
    def send_json(self, data, code=200):
        b = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 2_000_000:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def send_file(self, path: Path, download=None):
        if not path.exists() or not path.is_file():
            return self.send_json({"error": "not found"}, 404)
        size = path.stat().st_size
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        if rng and rng.startswith("bytes="):
            a, _, b = rng[6:].partition("-")
            start = int(a) if a else max(0, size - int(b))
            end = int(b) if (a and b) else size - 1
            end = min(end, size - 1)
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Cache-Control", "no-store")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(1 << 20, left))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return
                left -= len(chunk)

    def safe_under(self, root: Path, rel: str) -> Path | None:
        p = (root / unquote(rel)).resolve()
        return p if str(p).startswith(str(root.resolve())) else None

    # ------------------------------------------------------------ routes
    def do_GET(self):
        u = urlparse(self.path)
        p = u.path
        try:
            if p in ("/", "/index.html"):
                return self.send_file(paths.WEB / "index.html")
            if p.startswith("/static/"):
                f = self.safe_under(paths.WEB, p[len("/static/"):])
                return self.send_file(f) if f else self.send_json({"error": "bad path"}, 400)
            if p.startswith("/engine/"):
                f = self.safe_under(paths.ENGINE, p[len("/engine/"):])
                return self.send_file(f) if f else self.send_json({"error": "bad path"}, 400)
            if p.startswith("/p/"):
                f = self.safe_under(paths.PROJECTS, p[3:])
                return self.send_file(f) if f else self.send_json({"error": "bad path"}, 400)
            if p == "/api/status":
                b = llm.backend()
                return self.send_json({"llm": b, "label": llm.label(b), "models": models_ready(), "styles": STYLES, "formats": list(FORMATS)})
            if p == "/api/projects":
                items = []
                if paths.PROJECTS.exists():
                    for d in sorted(paths.PROJECTS.iterdir(), key=lambda d: d.stat().st_mtime, reverse=True):
                        if (d / "story.json").exists():
                            st = json.loads((d / "story.json").read_text())
                            items.append({"pid": d.name, "title": st.get("title"), "logline": st.get("logline"), "has_video": (d / "final.mp4").exists(),
                                          "thumb": f"/p/{d.name}/thumbs/shot_00.jpg" if (d / "thumbs" / "shot_00.jpg").exists() else None})
                return self.send_json({"projects": items})
            m = re.match(r"^/api/projects/([^/]+)(/export)?$", p)
            if m and PID_RE.match(m.group(1)):
                pid = m.group(1)
                if m.group(2):
                    st = load(pid).get("story") or {}
                    name = re.sub(r"[^A-Za-z0-9]+", "-", st.get("title") or pid).strip("-").lower() + ".mp4"
                    return self.send_file(paths.PROJECTS / pid / "final.mp4", download=name)
                data = load(pid)
                j = JOBS.get(pid)
                if j:
                    data["job_state"] = {k: j.get(k) for k in ("kind", "running", "ok", "error")}
                return self.send_json(data)
            return self.send_json({"error": "not found"}, 404)
        except Exception as e:
            traceback.print_exc()
            return self.send_json({"error": str(e)}, 500)

    def do_POST(self):
        p = urlparse(self.path).path
        try:
            body = self.body()
            if p == "/api/projects":
                idea = str(body.get("idea") or "").strip()[:300]
                if not idea:
                    return self.send_json({"error": "Give it one idea first."}, 400)
                seconds = int(body.get("seconds") or 45)
                style = body.get("style") if body.get("style") in STYLES else "blocktown"
                fmt = body.get("format") if body.get("format") in FORMATS else "9:16"
                notes = str(body.get("notes") or "")[:500]
                pid = new_pid(idea)
                save_json(pid, "info", {"idea": idea, "seconds": seconds, "style": style, "format": fmt, "notes": notes, "created": time.time()})

                def job():
                    story, label = writer.write_story(idea, seconds, style, fmt, notes)
                    save_json(pid, "story", story)
                    save_json(pid, "info", {**load(pid)["info"], "writer": label})
                run_job(pid, "script", job)
                return self.send_json({"pid": pid})
            m = re.match(r"^/api/projects/([^/]+)/(\w+)$", p)
            if not m or not PID_RE.match(m.group(1)):
                return self.send_json({"error": "not found"}, 404)
            pid, action = m.group(1), m.group(2)
            data = load(pid)
            story = data.get("story")
            if action == "write":
                info = data.get("info") or {}

                def job():
                    st, label = writer.write_story(info.get("idea", ""), info.get("seconds", 45), info.get("style", "blocktown"), info.get("format", "9:16"), info.get("notes", ""))
                    save_json(pid, "story", st)
                    save_json(pid, "info", {**info, "writer": label})
                run_job(pid, "script", job)
                return self.send_json({"ok": True})
            if story is None:
                return self.send_json({"error": "no script yet"}, 409)
            if action == "script":
                text = str(body.get("text") or "")
                if not text.strip():
                    return self.send_json({"error": "The script is empty."}, 400)
                st = apply_script_text(story, text)
                if body.get("narrator"):
                    st["narrator"] = body["narrator"]
                save_json(pid, "story", normalize(st, style=st["style"], fmt=st["format"]))
                return self.send_json({"ok": True})
            if action == "build":
                quality = body.get("quality", "final")
                scale = 1.0 if quality == "final" else 0.5
                run_job(pid, "build", lambda: builder.build(pid, story, scale=scale))
                return self.send_json({"ok": True})
            if action == "shot":
                i = int(body.get("i"))
                patch = body.get("patch") or {}
                st = json.loads(json.dumps(story))
                st["shots"][i] = {**st["shots"][i], **patch}
                save_json(pid, "story", normalize(st, style=st["style"], fmt=st["format"]))
                return self.send_json({"ok": True})
            if action == "edit":
                i = body.get("shot")
                instruction = str(body.get("instruction") or "").strip()[:400]
                if not instruction:
                    return self.send_json({"error": "Tell me what to change."}, 400)
                chat = data.get("chat") or []
                chat.append({"role": "you", "text": instruction, "shot": i, "t": time.time()})
                save_json(pid, "chat", chat)
                scale = (data.get("meta") or {}).get("scale", 1.0)

                def job():
                    idxs = list(range(len(story["shots"]))) if i in (None, "all") else [int(i)]
                    st = story
                    summaries = []
                    text_changed = False
                    for k in idxs:
                        st, summ, ch = editor.edit_shot(st, k, instruction)
                        summaries.append(summ)
                        text_changed = text_changed or ch
                    save_json(pid, "story", st)
                    builder.build(pid, st, scale=scale, only_shots=None if (text_changed or i in (None, "all")) else idxs)
                    c = load(pid).get("chat") or []
                    c.append({"role": "claude", "text": summaries[0] if len(summaries) == 1 else f"Changed {len(summaries)} shots.", "shot": i, "t": time.time()})
                    save_json(pid, "chat", c)
                run_job(pid, "edit", job)
                return self.send_json({"ok": True})
            return self.send_json({"error": "unknown action"}, 404)
        except RuntimeError as e:
            return self.send_json({"error": str(e)}, 409)
        except Exception as e:
            traceback.print_exc()
            return self.send_json({"error": str(e)}, 500)


def serve(host="127.0.0.1", port=5291):
    paths.PROJECTS.mkdir(parents=True, exist_ok=True)
    threading.Thread(target=llm.backend, daemon=True).start()   # warm the connection check
    srv = ThreadingHTTPServer((host, port), H)
    print(f"Blockreel Studio is open: http://{host}:{port}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
