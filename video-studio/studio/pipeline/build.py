"""End-to-end build: story -> voices -> timeline -> frames -> captions -> sound -> final mp4."""
from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path

from . import audio, paths, render, timeline, voice
from .story import normalize

STEPS = ["Script", "Characters & voices", "Scenes in code", "Captions", "Sound", "Timeline"]


class Progress:
    def __init__(self, pdir: Path, cb=None):
        self.pdir = pdir
        self.cb = cb
        self.state = {"steps": [{"name": n, "status": "todo", "p": 0.0} for n in STEPS], "status": "running", "error": None, "started": time.time()}
        self.flush()

    def step(self, name, status=None, p=None, note=None):
        for s in self.state["steps"]:
            if s["name"] == name:
                if status:
                    s["status"] = status
                if p is not None:
                    s["p"] = round(p, 3)
                if note:
                    s["note"] = note
        self.flush()

    def done(self, status="done", error=None):
        self.state["status"] = status
        self.state["error"] = error
        self.state["finished"] = time.time()
        self.flush()

    def flush(self):
        (self.pdir / "progress.json").write_text(json.dumps(self.state))
        if self.cb:
            self.cb(self.state)


def mux(pdir: Path, video: Path, wav: Path, out: Path):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-i", str(wav),
                    "-af", "loudnorm=I=-14:TP=-1.0:LRA=11", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
                    "-shortest", "-movflags", "+faststart", str(out)], check=True)


def build(pid: str, story: dict, *, scale=1.0, progress_cb=None, only_shots=None, reuse_voice=True):
    """Full build. only_shots: re-render just these shot indexes (timeline must be unchanged in length)."""
    pdir = paths.project_dir(pid)
    pr = Progress(pdir, progress_cb)
    try:
        pr.step("Script", "active")
        story = normalize(story, style=story.get("style", "blocktown"), fmt=story.get("format", "9:16"))
        (pdir / "story.json").write_text(json.dumps(story, indent=1))
        pr.step("Script", "done", 1)

        pr.step("Characters & voices", "active")
        vo = voice.voice_story(pdir, story, progress=lambda p: pr.step("Characters & voices", p=p))
        weak = [i + 1 for i, v in enumerate(vo) if v["score"] < 0.75]
        pr.step("Characters & voices", "done", 1, note=(f"check pronunciation in shot {', '.join(map(str, weak))}" if weak else None))

        tl = timeline.build(story, vo)
        old = pdir / "timeline.json"
        if only_shots is not None and old.exists():
            prev = json.loads(old.read_text())
            if [round(s["start"], 3) for s in prev["shots"]] != [round(s["start"], 3) for s in tl["shots"]] or prev["total"] != tl["total"]:
                only_shots = None   # timing moved: everything after it changes, render all
        render.write_timeline(pid, tl)

        pr.step("Scenes in code", "active")
        tag = "full" if scale >= 1 else "draft"
        render.render_shots(pid, tl, shot_ids=only_shots, scale=scale, tag=tag, progress=lambda p: pr.step("Scenes in code", p=p))
        video = render.concat(pid, tl, tag=tag)
        pr.step("Scenes in code", "done", 1)

        pr.step("Captions", "active")
        # captions are drawn by the engine in the same pass; record them for the editor/SRT
        write_srt(pdir / "captions.srt", tl)
        pr.step("Captions", "done", 1)

        pr.step("Sound", "active")
        wav = pdir / "mix.wav"
        audio.mix(tl, str(wav))
        audio.waveform_png(str(wav), str(pdir / "waveform.png"))
        pr.step("Sound", "done", 1)

        pr.step("Timeline", "active")
        out = pdir / "final.mp4"
        mux(pdir, video, wav, out)
        render.thumbs(pid, tl)
        meta = {"pid": pid, "title": story["title"], "duration": tl["total"], "shots": len(tl["shots"]), "built": time.time(), "scale": scale}
        (pdir / "meta.json").write_text(json.dumps(meta))
        pr.step("Timeline", "done", 1)
        pr.done()
        return out
    except Exception as e:  # surface the failure to the studio
        pr.done("error", f"{type(e).__name__}: {e}")
        raise


def write_srt(path: Path, tl: dict):
    def ts(t):
        h, r = divmod(t, 3600); m, s = divmod(r, 60)
        return f"{int(h):02d}:{int(m):02d}:{int(s):02d},{int((s % 1) * 1000):03d}"
    lines = []
    for i, c in enumerate(tl["captions"], 1):
        lines.append(f"{i}\n{ts(c['t'])} --> {ts(c['e'])}\n{' '.join(w['w'] for w in c['words'])}\n")
    path.write_text("\n".join(lines))
