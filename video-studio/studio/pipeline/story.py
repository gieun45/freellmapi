"""Story spec: the JSON a writer (Claude, any LLM, or the offline writer) produces.

The scene engine (engine/scene.js) understands exactly this vocabulary, so the
writer prompt, the normalizer and the engine stay in one place of truth.
"""
from __future__ import annotations

import copy
import json
import random
import re

SETS = ["street", "plaza", "park", "room"]
MOODS = ["day", "morning", "golden", "tense", "night", "gloomy"]
CAMERAS = ["establish", "wide", "medium", "two", "close", "extreme", "low", "high", "feet", "over", "pov"]
MOVES = ["static", "push", "pull", "orbit", "pan", "crane", "drop", "zoom", "snap", "shake"]
ACTIONS = ["idle", "talk", "walk", "run", "enter", "exit", "stop", "wave", "point", "pointup", "shock",
           "cheer", "sad", "cry", "jump", "shrug", "dance", "look", "lookup", "think", "sit", "hold",
           "count", "sleep", "angry"]
EXPRS = ["neutral", "smile", "happy", "shock", "worried", "sad", "angry", "smug", "tired", "soft", "sleep", "cry"]
SLOTS = ["center", "left", "right", "farleft", "farright", "back", "backleft", "backright"]
FACING = ["cam", "left", "right", "back", "other"]
CROWD = ["none", "few", "some", "busy"]
CROWD_DO = ["walk", "stop", "stare", "cheer", "laugh", "sad"]
OVERLAYS = ["bignum", "chip", "stamp", "title", "zzz"]
FX = ["shake", "alarm", "flash", "bars", "vignette"]
SFX = ["pop", "ding", "impact", "whoosh", "tick", "siren", "cheer", "gasp", "boing", "cash", "heartbeat", "riser", "chime", "thud", "crowd"]
HATS = ["none", "cap", "top", "beanie", "crown", "chef", "police", "bow", "hood"]
HAIR = ["short", "long", "bun", "bald", "spiky", "gray"]
ACC = ["glasses", "shades", "mustache", "beard", "tie", "suit", "scarf", "apron"]
HOLD = ["phone", "coffee", "bag", "cash", "flower", "book", "briefcase", "sandwich", "placard", "key"]
MUSIC = ["playful", "curious", "tense", "sad", "warm", "epic", "silence"]
VOICES = {
    "narrator_m": "am_michael", "narrator_f": "af_heart",
    "am_michael": "am_michael", "am_adam": "am_adam", "am_echo": "am_echo", "am_puck": "am_puck", "am_fenrir": "am_fenrir",
    "af_heart": "af_heart", "af_bella": "af_bella", "af_nicole": "af_nicole", "af_sarah": "af_sarah", "af_sky": "af_sky",
    "bm_george": "bm_george", "bm_lewis": "bm_lewis", "bf_emma": "bf_emma", "bf_isabella": "bf_isabella",
}
STYLES = {
    "blocktown": {"name": "Blocktown", "desc": "Glossy 3D block characters in a bright town (default)."},
    "toon": {"name": "Toon Blocks", "desc": "Same world, cel-shaded with bold outlines."},
}
FORMATS = {"9:16": (1080, 1920), "1:1": (1080, 1080), "16:9": (1920, 1080)}

SCHEMA_DOC = f"""
Return ONE JSON object, no prose, with this shape:
{{
  "title": "3-5 word title",
  "logline": "the one-sentence premise",
  "narrator": "am_michael" | "af_heart" (narrator voice),
  "world": {{
    "set": one of {SETS} (default set),
    "palette": "bright" | "pastel" | "muted",
    "signs": ["2-4 short UPPERCASE shop/stall names that fit the premise"],
    "float": null OR a label every person shows above their head when the premise is about a visible value:
             {{"prefix": "$", "suffix": "", "min": 5, "max": 9000, "color": "#1fb35c"}}
             or {{"values": ["12 WORDS", "3 WORDS"], "color": "#e8434b"}}
  }},
  "cast": {{
    "<id>": {{"name": "Name", "voice": a kokoro voice id for lines this character speaks ({', '.join(sorted(set(VOICES.values())))}),
             "shirt": "#hex", "pants": "#hex", "skin": "#hex", "hair": "#hex", "hairStyle": one of {HAIR},
             "hat": one of {HATS}, "hatColor": "#hex", "acc": subset of {ACC}, "hold": one of {HOLD} or null,
             "holdText": "text for placard", "kid": false, "float": "value shown over this character, e.g. $2,600"}}
  }},
  "shots": [  // one shot per spoken line, 7-16 shots
    {{
      "say": "one short spoken line (max ~14 words)",
      "speaker": "narrator" or a cast id (that character speaks it, lip-synced, with their voice),
      "keys": ["1-3 UPPERCASE words from the line to highlight"],
      "set": optional override of world.set,
      "mood": one of {MOODS},
      "camera": one of {CAMERAS},
      "move": one of {MOVES},
      "focus": cast id the camera frames,
      "actors": [{{"who": cast id, "do": one of {ACTIONS}, "expr": one of {EXPRS},
                   "at": one of {SLOTS}, "facing": one of {FACING}}}],
      "crowd": one of {CROWD}, "crowdDo": one of {CROWD_DO},
      "floats": "on" | "off" | "heroes",
      "floatText": {{"<cast id>": "override label for this shot"}},
      "floatCount": {{"<cast id>": {{"from": 2600, "to": 0, "at": "WORD", "dur": 1.5}}}},
      "overlay": null or {{"type": one of {OVERLAYS}, "text": "...", "label": "chip label", "sub": "title subline",
                          "from": n, "to": n, "prefix": "$", "at": "WORD from the line when it appears"}},
      "fx": subset of {FX}, "fxAt": "WORD",
      "sfx": subset of {SFX}, "sfxAt": "WORD",
      "music": one of {MUSIC} (score feel from this shot on),
      "pause": seconds of silence after the line (0.2 - 2.0)
    }}
  ]
}}
Craft rules (these make it feel like a top creator's short):
- Shot 1 states the premise as "In this town, ..." in under 12 words, on an establish or wide camera with a push.
- Then 2-4 fast world-building examples (one line each), then a named hero with a problem, a turn, and a twist
  or emotional payoff in the last 2 shots. Total spoken words ~ 2.3 per second of the requested length.
- Vary cameras every shot (never the same camera twice in a row); use close/extreme for emotion, wide/establish
  for scale, low for power, high for loneliness. Use mood shifts (tense, night, golden) to mark turns.
- Characters must look distinct (colors, hats, accessories). Keep 2-4 cast members.
- Use overlays sparingly (2-4 per video) for numbers, rules and the final beat.
- Every key word must appear in its line.
"""


def _hex(v, default):
    if isinstance(v, str) and re.fullmatch(r"#?[0-9a-fA-F]{6}", v.strip()):
        return "#" + v.strip().lstrip("#").lower()
    return default


def _pick(v, allowed, default):
    return v if v in allowed else default


PALETTE_SHIRTS = ["#e2394a", "#4b8ef0", "#47c27a", "#f5b942", "#a46ee8", "#f07b3c", "#37bcc9", "#ee6fa8"]
PALETTE_PANTS = ["#2c4f9a", "#3a3d47", "#6b5641", "#2f6e59", "#43407a", "#1f2a44"]
SKINS = ["#f6d1ad", "#eab78d", "#c98d5f", "#a8714a", "#f2c39b", "#8a5a3a"]
HAIRS = ["#2b1e17", "#4a3222", "#121014", "#a8743a", "#d8b26a", "#6b3f28"]


def normalize(raw: dict, *, style: str = "blocktown", fmt: str = "9:16") -> dict:
    """Coerce any writer output into a spec the engine can render without surprises."""
    st = copy.deepcopy(raw) if isinstance(raw, dict) else {}
    out: dict = {
        "title": str(st.get("title") or "In This Town")[:60],
        "logline": str(st.get("logline") or ""),
        "style": _pick(st.get("style", style), STYLES, "blocktown"),
        "format": _pick(st.get("format", fmt), FORMATS, "9:16"),
        "narrator": VOICES.get(st.get("narrator"), "am_michael"),
        "speed": float(st.get("speed") or 1.0),
    }
    w = st.get("world") or {}
    fl = w.get("float")
    if isinstance(fl, dict):
        fl = {k: fl[k] for k in ("prefix", "suffix", "min", "max", "values", "color") if k in fl}
        if "values" in fl and not isinstance(fl["values"], list):
            fl.pop("values")
        fl["color"] = _hex(fl.get("color"), "#1fb35c")
        for k in ("min", "max"):
            if k in fl:
                try:
                    fl[k] = float(fl[k])
                except (TypeError, ValueError):
                    fl.pop(k)
    else:
        fl = None
    out["world"] = {
        "set": _pick(w.get("set"), SETS, "street"),
        "palette": _pick(w.get("palette"), ["bright", "pastel", "muted"], "bright"),
        "signs": [str(s).upper()[:18] for s in (w.get("signs") or [])][:6],
        "float": fl,
        "wall": _hex(w.get("wall"), "#f1e3cf"),
    }
    cast_in = st.get("cast") or {}
    if isinstance(cast_in, list):
        cast_in = {str(c.get("id") or f"c{i}"): c for i, c in enumerate(cast_in) if isinstance(c, dict)}
    cast = {}
    for i, (cid, c) in enumerate(list(cast_in.items())[:6]):
        if not isinstance(c, dict):
            continue
        cid = re.sub(r"[^a-z0-9_]", "", str(cid).lower()) or f"c{i}"
        acc = c.get("acc") or []
        if isinstance(acc, str):
            acc = [acc]
        cast[cid] = {
            "name": str(c.get("name") or cid.title())[:24],
            "voice": VOICES.get(c.get("voice"), "af_heart" if i % 2 else "am_adam"),
            "shirt": _hex(c.get("shirt"), PALETTE_SHIRTS[i % 8]),
            "pants": _hex(c.get("pants"), PALETTE_PANTS[i % 6]),
            "skin": _hex(c.get("skin"), SKINS[i % 6]),
            "hair": _hex(c.get("hair"), HAIRS[i % 6]),
            "shoes": _hex(c.get("shoes"), "#2a2a30"),
            "hairStyle": _pick(c.get("hairStyle"), HAIR, "short"),
            "hat": _pick(c.get("hat"), HATS, "none"),
            "hatColor": _hex(c.get("hatColor"), None),
            "acc": [a for a in acc if a in ACC],
            "hold": _pick(c.get("hold"), HOLD, None),
            "holdText": str(c.get("holdText") or "")[:16] or None,
            "kid": bool(c.get("kid")),
            "float": (str(c["float"])[:16] if c.get("float") not in (None, "") else None),
            "jacket": _hex(c.get("jacket"), "#2c2f45"),
            "tie": _hex(c.get("tie"), "#c0392b"),
        }
    if not cast:
        cast["hero"] = normalize_cast_default()
    out["cast"] = cast
    ids = list(cast)
    shots = []
    prev_cam = None
    for i, s in enumerate((st.get("shots") or [])[:24]):
        if not isinstance(s, dict) or not str(s.get("say") or "").strip():
            continue
        say = re.sub(r"\s+", " ", str(s["say"]).strip())
        words_up = set(re.sub(r"[^A-Za-z0-9'$% ]", " ", say).upper().split())
        keys = [str(k).upper().strip() for k in (s.get("keys") or [])]
        keys = [k for k in keys if k in words_up][:3]
        actors = []
        for a in (s.get("actors") or [])[:4]:
            if not isinstance(a, dict) or a.get("who") not in cast:
                continue
            at = a.get("at", None)
            actors.append({
                "who": a["who"],
                "do": _pick(a.get("do"), ACTIONS, "idle"),
                "expr": _pick(a.get("expr"), EXPRS, None),
                "at": at if (at in SLOTS or isinstance(at, (int, float))) else None,
                "facing": a.get("facing") if (a.get("facing") in FACING or isinstance(a.get("facing"), (int, float))) else None,
                "expr2": _pick(a.get("expr2"), EXPRS, None), "expr2At": a.get("expr2At"),
            })
        speaker = s.get("speaker") if s.get("speaker") in cast else "narrator"
        if speaker != "narrator" and not any(a["who"] == speaker for a in actors):
            actors.insert(0, {"who": speaker, "do": "talk", "expr": None, "at": None, "facing": None, "expr2": None, "expr2At": None})
        cam = _pick(s.get("camera"), CAMERAS, None)
        if cam is None:
            cam = "establish" if i == 0 else ("medium" if actors else "wide")
        if cam in ("two", "over", "pov") and len(actors) < 2:
            cam = "medium"
        if cam == prev_cam and cam not in ("establish",):
            cam = {"medium": "close", "close": "medium", "wide": "medium", "two": "close", "low": "medium", "high": "wide", "extreme": "close", "feet": "medium", "over": "close", "pov": "close"}.get(cam, "medium")
        prev_cam = cam
        focus = s.get("focus") if s.get("focus") in cast else (actors[0]["who"] if actors else None)
        ov = s.get("overlay")
        if isinstance(ov, dict) and ov.get("type") in OVERLAYS:
            ov = {k: ov[k] for k in ("type", "text", "label", "sub", "from", "to", "prefix", "suffix", "at", "dur", "color", "over") if k in ov and ov[k] is not None}
            for k in ("from", "to"):
                if k in ov:
                    try:
                        ov[k] = float(ov[k])
                    except (TypeError, ValueError):
                        ov.pop(k)
            if "text" in ov:
                ov["text"] = str(ov["text"])[:40]
        else:
            ov = None
        fcount = {}
        for k, v in (s.get("floatCount") or {}).items():
            if k in cast and isinstance(v, dict) and "from" in v and "to" in v:
                try:
                    fcount[k] = {"from": float(v["from"]), "to": float(v["to"]), "at": v.get("at"), "dur": float(v.get("dur") or 1.5), **({"text": v["text"]} if v.get("text") else {})}
                except (TypeError, ValueError):
                    pass
        shots.append({
            "id": f"s{len(shots) + 1}",
            "say": say,
            "speaker": speaker,
            "keys": keys,
            "set": _pick(s.get("set"), SETS, out["world"]["set"]),
            "mood": _pick(s.get("mood"), MOODS, "day"),
            "camera": cam,
            "move": _pick(s.get("move"), MOVES, "push" if i == 0 else "static"),
            "yaw": float(s["yaw"]) if isinstance(s.get("yaw"), (int, float)) else 0,
            "focus": focus,
            "actors": actors,
            "crowd": _pick(s.get("crowd"), CROWD, "busy" if i == 0 else "some"),
            "crowdDo": _pick(s.get("crowdDo"), CROWD_DO, "walk"),
            "crowdExpr": _pick(s.get("crowdExpr"), EXPRS, None),
            "floats": _pick(s.get("floats"), ["on", "off", "heroes"], "on"),
            "floatText": {k: str(v)[:16] for k, v in (s.get("floatText") or {}).items() if k in cast},
            "floatCount": fcount,
            "overlay": ov,
            "fx": [f for f in (s.get("fx") or []) if f in FX],
            "fxAt": s.get("fxAt"),
            "sfx": [f for f in (s.get("sfx") or []) if f in SFX],
            "sfxAt": s.get("sfxAt"),
            "music": _pick(s.get("music"), MUSIC, None),
            "pause": max(0.15, min(2.5, float(s.get("pause") or 0.45))),
        })
    if not shots:
        raise ValueError("story has no shots with spoken lines")
    if not shots[0]["music"]:
        shots[0]["music"] = "playful"
    if not ids:
        raise ValueError("story has no cast")
    out["shots"] = shots
    return out


def normalize_cast_default():
    return {"name": "Theo", "voice": "am_adam", "shirt": "#e2394a", "pants": "#2c4f9a", "skin": "#eab78d", "hair": "#3a2416",
            "shoes": "#2a2a30", "hairStyle": "short", "hat": "none", "hatColor": "#2d6cdf", "acc": [], "hold": None,
            "holdText": None, "kid": False, "float": None, "jacket": "#2c2f45", "tie": "#c0392b"}


def extract_json(text: str) -> dict:
    """Pull the first complete JSON object out of a model reply."""
    text = text.strip()
    m = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.S)
    if m:
        text = m.group(1)
    start = text.find("{")
    if start < 0:
        raise ValueError("no JSON object in reply")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return json.loads(text[start:i + 1])
    raise ValueError("unterminated JSON object in reply")


def word_budget(seconds: int) -> int:
    return int(seconds * 2.3)


def script_text(story: dict) -> str:
    """Plain script for the 'Script and voice' step."""
    lines = []
    for s in story["shots"]:
        who = "" if s["speaker"] == "narrator" else story["cast"][s["speaker"]]["name"].upper() + ": "
        lines.append(who + s["say"])
    return "\n".join(lines)


def apply_script_text(story: dict, text: str) -> dict:
    """Map an edited script back onto shots (one line per shot; extra lines become new shots)."""
    story = copy.deepcopy(story)
    raw_lines = [l.strip() for l in text.splitlines() if l.strip()]
    names = {c["name"].upper(): cid for cid, c in story["cast"].items()}
    shots = story["shots"]
    new = []
    for i, line in enumerate(raw_lines):
        speaker = "narrator"
        m = re.match(r"^([A-Za-z][A-Za-z .'-]{0,22}):\s*(.+)$", line)
        if m and m.group(1).upper() in names:
            speaker, line = names[m.group(1).upper()], m.group(2)
        base = copy.deepcopy(shots[i]) if i < len(shots) else copy.deepcopy(shots[-1]) | {"overlay": None, "fx": [], "sfx": []}
        base["say"] = line
        base["speaker"] = speaker
        up = set(re.sub(r"[^A-Za-z0-9'$% ]", " ", line).upper().split())
        base["keys"] = [k for k in base.get("keys", []) if k in up] or _auto_keys(line)
        new.append(base)
    story["shots"] = new
    return normalize(story, style=story["style"], fmt=story["format"])


STOP = set("THE A AN AND OR BUT IN ON OF TO FOR IS ARE WAS WERE IT ITS THIS THAT YOUR YOU I MY ME WE HE SHE THEY HIS HER THEIR AT BY WITH AS BE BEEN SO JUST NOT NO EVEN THEN ONE ALL".split())


def _auto_keys(line: str):
    ws = [w for w in re.sub(r"[^A-Za-z0-9'$% ]", " ", line).upper().split() if w not in STOP and len(w) > 2]
    ws.sort(key=len, reverse=True)
    return ws[:2]
