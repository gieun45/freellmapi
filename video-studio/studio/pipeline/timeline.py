"""Turn story + narration timings into timeline.json for the engine and the mixer."""
from __future__ import annotations

import re

from .story import FORMATS

FPS = 30
LEAD = 0.6
CUT_LEAD = 0.12


def build(story: dict, vo: list, fps: int = FPS) -> dict:
    t = LEAD
    shots = []
    for i, (s, v) in enumerate(zip(story["shots"], vo)):
        words = []
        for j, (w, wt) in enumerate(v["words"]):
            clean = re.sub(r"[^A-Za-z0-9$'%,.\-]", "", w)
            words.append({"w": clean.strip(",.").upper(), "t": round(t + wt, 3), "punct": bool(re.search(r"[,.?!]$", w))})
        shots.append({
            "i": i, "id": s["id"], "line_start": round(t, 3), "line_end": round(t + v["dur"], 3),
            "keys": s["keys"], "words": words, "speaker": s["speaker"], "voice": v["voice"],
            "env": v["env"] if s["speaker"] != "narrator" else None, "wav": v["wav"], "asr": v["asr"], "score": v["score"],
        })
        t += v["dur"] + s["pause"]
    total = round(t, 3)
    for i, s in enumerate(shots):
        s["start"] = 0.0 if i == 0 else round(s["line_start"] - CUT_LEAD, 3)
    for i, s in enumerate(shots):
        s["end"] = shots[i + 1]["start"] if i + 1 < len(shots) else total
        for j, w in enumerate(s["words"]):
            w["e"] = s["words"][j + 1]["t"] if j + 1 < len(s["words"]) else s["line_end"]
    caps = []
    for s in shots:
        cur = []
        for w in s["words"]:
            cur.append(w)
            if w["punct"] or len(cur) == 3 or sum(len(x["w"]) + 1 for x in cur) > 15:
                caps.append(cur)
                cur = []
        if cur:
            caps.append(cur)
    captions = []
    si = 0
    for c in caps:
        while si + 1 < len(shots) and c[0]["t"] >= shots[si + 1]["line_start"] - 0.01:
            si += 1
        captions.append({"t": round(c[0]["t"] - 0.05, 3), "e": round(c[-1]["e"] + 0.05, 3), "words": c, "shot": si})
    for i in range(len(captions) - 1):
        nxt = captions[i + 1]["t"]
        gap = nxt - captions[i]["e"]
        captions[i]["e"] = round(nxt if gap < 0.6 else captions[i]["e"] + 0.35, 3)
    captions[-1]["e"] = round(min(total, captions[-1]["e"] + 0.5), 3)
    w, h = FORMATS[story["format"]]
    return {"fps": fps, "width": w, "height": h, "total": total, "story": story, "shots": shots, "captions": captions}
