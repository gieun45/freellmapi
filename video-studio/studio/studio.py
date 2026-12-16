#!/usr/bin/env python3
"""Blockreel Studio command line.

  studio.py serve [--port 5291] [--open]      open the local studio
  studio.py make --idea "a town where ..."    one idea -> finished mp4 (no UI)
  studio.py make --story story.json           render a story you (or Claude) wrote
  studio.py edit <project> --shot 4 "make it night"
  studio.py schema                            print the story JSON format the engine renders
  studio.py setup                             download voice + timing models
  studio.py doctor                            check everything the studio needs
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pipeline import paths  # noqa: E402


def cmd_setup(_a):
    paths.MODELS.mkdir(parents=True, exist_ok=True)
    for key, dst in (("kokoro", paths.KOKORO), ("voices", paths.VOICES)):
        if dst.exists() and dst.stat().st_size > 1_000_000:
            print(f"ok  {dst.name}")
            continue
        print(f"get {dst.name} ...", flush=True)
        urllib.request.urlretrieve(paths.MODEL_URLS[key], dst)
    if not (paths.ASR / "tokens.txt").exists():
        print("get asr model ...", flush=True)
        tmp = paths.MODELS / "asr.tar.bz2"
        urllib.request.urlretrieve(paths.MODEL_URLS["asr"], tmp)
        with tarfile.open(tmp) as t:
            try:
                t.extractall(paths.MODELS, filter="data")
            except TypeError:  # Python < 3.10.12 has no extraction filters
                t.extractall(paths.MODELS)
        (paths.MODELS / "sherpa-onnx-zipformer-en-2023-06-26").rename(paths.ASR)
        tmp.unlink()
    print("ok  asr")
    print("models ready in", paths.MODELS)


def cmd_doctor(_a):
    ok = True

    def check(name, cond, fix):
        nonlocal ok
        print(("ok   " if cond else "MISS ") + name + ("" if cond else f"   -> {fix}"))
        ok = ok and cond
    check("ffmpeg", bool(shutil.which("ffmpeg")), "install ffmpeg")
    check("node", bool(shutil.which("node")), "install Node.js 18+")
    pw = subprocess.run(["node", "-e", "require('playwright')"], capture_output=True, env=__import__("pipeline.render", fromlist=["x"]).node_env()).returncode == 0 if shutil.which("node") else False
    check("playwright (node)", pw, "npm i -g playwright && npx playwright install chromium")
    for mod in ("numpy", "scipy", "soundfile", "kokoro_onnx", "sherpa_onnx"):
        try:
            __import__(mod)
            check(mod, True, "")
        except ImportError:
            check(mod, False, "pip install -r requirements.txt")
    check("voice models", paths.KOKORO.exists() and paths.VOICES.exists() and (paths.ASR / "tokens.txt").exists(), "python studio.py setup")
    from pipeline import llm
    b = llm.backend()
    print(f"info writer: {llm.label(b)} ({b})")
    sys.exit(0 if ok else 1)


def cmd_schema(_a):
    from pipeline.story import SCHEMA_DOC
    print(SCHEMA_DOC)


def cmd_serve(a):
    import server
    if a.open:
        import webbrowser
        webbrowser.open(f"http://127.0.0.1:{a.port}")
    server.serve(port=a.port)


def _progress_printer():
    last = {"line": ""}

    def cb(st):
        line = "  ".join(f"{s['name']}:{'✓' if s['status'] == 'done' else (str(int(s['p'] * 100)) + '%' if s['status'] == 'active' else '·')}" for s in st["steps"])
        if line != last["line"]:
            print("\r" + line, end="", flush=True)
            last["line"] = line
    return cb


def cmd_make(a):
    from pipeline import build, writer
    from pipeline.paths import new_pid
    if a.story:
        story = json.loads(Path(a.story).read_text())
        label = "your story file"
    else:
        story, label = writer.write_story(a.idea, a.seconds, a.style, a.format, a.notes or "")
    story.setdefault("style", a.style)
    story.setdefault("format", a.format)
    pid = a.project or new_pid(story.get("title") or a.idea or "video")
    pdir = paths.project_dir(pid)
    (pdir / "info.json").write_text(json.dumps({"idea": a.idea or story.get("logline"), "seconds": a.seconds, "style": a.style, "format": a.format, "writer": label, "created": time.time()}))
    print(f"project {pid}  (script by {label})")
    out = build.build(pid, story, scale=0.5 if a.draft else 1.0, progress_cb=_progress_printer())
    print()
    if a.out:
        shutil.copy(out, a.out)
        out = Path(a.out)
    print("video:", out)


def cmd_edit(a):
    from pipeline import build, edit
    pdir = paths.PROJECTS / a.project
    story = json.loads((pdir / "story.json").read_text())
    meta = json.loads((pdir / "meta.json").read_text()) if (pdir / "meta.json").exists() else {}
    idxs = list(range(len(story["shots"]))) if a.shot in (None, "all") else [int(a.shot) - 1]
    changed = False
    for i in idxs:
        story, summary, ch = edit.edit_shot(story, i, a.instruction)
        changed = changed or ch
        print(f"shot {i + 1}: {summary}")
    (pdir / "story.json").write_text(json.dumps(story, indent=1))
    out = build.build(a.project, story, scale=meta.get("scale", 1.0), only_shots=None if changed or a.shot in (None, "all") else idxs, progress_cb=_progress_printer())
    print("\nvideo:", out)


def main():
    ap = argparse.ArgumentParser(description="Blockreel Studio")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve"); s.add_argument("--port", type=int, default=5291); s.add_argument("--open", action="store_true"); s.set_defaults(fn=cmd_serve)
    m = sub.add_parser("make")
    m.add_argument("--idea"); m.add_argument("--story"); m.add_argument("--seconds", type=int, default=45)
    m.add_argument("--style", default="blocktown"); m.add_argument("--format", default="9:16"); m.add_argument("--notes")
    m.add_argument("--project"); m.add_argument("--out"); m.add_argument("--draft", action="store_true"); m.set_defaults(fn=cmd_make)
    e = sub.add_parser("edit"); e.add_argument("project"); e.add_argument("instruction"); e.add_argument("--shot", default=None); e.set_defaults(fn=cmd_edit)
    sub.add_parser("schema").set_defaults(fn=cmd_schema)
    sub.add_parser("setup").set_defaults(fn=cmd_setup)
    sub.add_parser("doctor").set_defaults(fn=cmd_doctor)
    a = ap.parse_args()
    if a.cmd == "make" and not (a.idea or a.story):
        ap.error("make needs --idea or --story")
    a.fn(a)


if __name__ == "__main__":
    main()
