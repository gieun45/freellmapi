"""One idea in, a full shot-by-shot story out."""
from __future__ import annotations

import json
import re

from . import llm
from .story import SCHEMA_DOC, extract_json, normalize, word_budget

SYSTEM = ("You are a showrunner who writes viral 'In this town...' faceless shorts: a one-sentence absurd rule, "
          "fast world-building, a named hero, a turn and a twist that lands in the last line. You write the script "
          "AND direct every shot for a blocky 3D animation engine. Answer with JSON only.")


def premise_from_idea(idea: str) -> str:
    s = idea.strip().rstrip(".")
    s = re.sub(r"^(in this town,?\s*)", "", s, flags=re.I)
    m = re.match(r"^(a|the)\s+town\s+(where|in which)\s+(.+)$", s, re.I)
    if m:
        s = m.group(3)
    return s[0].lower() + s[1:] if s else "nobody is allowed to stop walking"


def write_story(idea: str, seconds: int = 45, style: str = "blocktown", fmt: str = "9:16", notes: str = "") -> tuple[dict, str]:
    """Returns (story, writer_label)."""
    if llm.backend() != "offline":
        prompt = (f"Idea: {idea}\nTarget length: {seconds} seconds (~{word_budget(seconds)} spoken words in total).\n"
                  f"Format: {fmt}. Style: {style}.\n" + (f"Creator notes: {notes}\n" if notes else "") + SCHEMA_DOC)
        last_err = None
        for attempt in range(2):
            try:
                text = llm.complete(prompt if attempt == 0 else prompt + f"\n\nYour last answer failed validation ({last_err}). Return valid JSON only.", SYSTEM)
                raw = extract_json(text)
                story = normalize(raw, style=style, fmt=fmt)
                if len(story["shots"]) < 4:
                    raise ValueError("too few shots")
                return story, llm.label()
            except llm.LLMError as e:
                last_err = str(e)
                break
            except (ValueError, json.JSONDecodeError) as e:
                last_err = str(e)
        offline = offline_story(idea, seconds, style, fmt)
        return offline, f"Offline writer (model failed: {last_err})"
    return offline_story(idea, seconds, style, fmt), "Offline writer"


def offline_story(idea: str, seconds: int = 45, style: str = "blocktown", fmt: str = "9:16") -> dict:
    """A solid, generic three-act template so the studio works without any model."""
    p = premise_from_idea(idea)
    money = bool(re.search(r"money|rich|poor|cash|dollar|salary|wealth|bank", p, re.I))
    count = bool(re.search(r"\b(number|count|score|left|limit|seconds|words|days)\b", p, re.I))
    float_ = {"prefix": "$", "min": 8, "max": 90000, "color": "#1fb35c"} if money else ({"min": 1, "max": 99, "color": "#2f7de1"} if count else None)
    lines = [
        ("In this town, " + p + ".", "establish", "push", None, "busy", "walk", "day", "playful"),
        ("Everyone knows the rule.", "wide", "orbit", [("hero", "walk", None)], "busy", "walk", "day", None),
        ("Nobody ever questions it.", "low", "pan", [("elder", "idle", "smug")], "some", "stop", "day", None),
        ("I'm Theo, and I followed it my whole life.", "close", "push", [("hero", "sad", "tired")], "few", "walk", "gloomy", "sad"),
        ("Then one morning, Ivy broke it.", "medium", "push", [("ivy", "idle", "soft")], "some", "stare", "morning", "curious"),
        ("The whole town stopped to watch.", "wide", "crane", [("ivy", "idle", "soft")], "busy", "stop", "tense", "tense"),
        ("We waited for something terrible.", "extreme", "zoom", [("hero", "idle", "worried")], "none", "walk", "tense", None),
        ("Nothing happened.", "two", "static", [("hero", "shock", "shock"), ("ivy", "idle", "smile")], "few", "stare", "morning", None),
        ("The rule was never real.", "close", "push", [("ivy", "talk", "soft")], "none", "walk", "morning", "warm"),
        ("So, for the first time, I broke it too.", "medium", "orbit", [("hero", "cheer", "happy")], "some", "cheer", "golden", None),
        ("And one by one, so did everyone else.", "establish", "crane", [("hero", "idle", "happy"), ("ivy", "idle", "happy")], "busy", "cheer", "golden", None),
    ]
    if seconds <= 30:
        lines = [lines[i] for i in (0, 1, 2, 3, 4, 5, 7, 8, 10)]
    elif seconds >= 60:
        lines.insert(3, ("Kids learn it before they can walk.", "high", "pull", [("kid", "jump", "happy")], "some", "walk", "day", None))
        lines.insert(4, ("Shops even put it on the signs.", "wide", "pan", None, "some", "walk", "day", None))
    shots = []
    for i, (say, cam, move, actors, crowd, cdo, mood, music) in enumerate(lines):
        acts = [{"who": w, "do": d, "expr": e} for w, d, e in (actors or [])]
        shots.append({"say": say, "camera": cam, "move": move, "actors": acts, "crowd": crowd, "crowdDo": cdo, "mood": mood,
                      "music": music, "speaker": "ivy" if say.startswith("The rule was never") else "narrator",
                      "keys": [], "pause": 0.9 if i in (6, 7) else 0.45,
                      **({"overlay": {"type": "title", "text": "In this town.", "at": 3}} if i == len(lines) - 1 else {})})
    from .story import _auto_keys
    for s in shots:
        s["keys"] = _auto_keys(s["say"])
    raw = {
        "title": "In This Town", "logline": "In this town, " + p + ".", "narrator": "am_michael",
        "world": {"set": "street", "palette": "bright", "signs": ["TOWN HALL", "BAKERY", "CORNER SHOP"], "float": float_},
        "cast": {
            "hero": {"name": "Theo", "voice": "am_michael", "shirt": "#e2394a", "pants": "#2c4f9a", "skin": "#eab78d", "hair": "#3a2416", "hairStyle": "short", "hat": "hood"},
            "ivy": {"name": "Ivy", "voice": "af_heart", "shirt": "#f6c23e", "pants": "#43407a", "skin": "#a8714a", "hair": "#1a1214", "hairStyle": "long", "hat": "bow", "hatColor": "#e2394a"},
            "elder": {"name": "Mayor", "voice": "bm_george", "shirt": "#f4f1ea", "pants": "#2c2f45", "skin": "#f6d1ad", "hair": "#d8d8d8", "hairStyle": "gray", "hat": "top", "acc": ["suit", "mustache"]},
            "kid": {"name": "Pip", "voice": "am_puck", "shirt": "#4b8ef0", "pants": "#2f6e59", "skin": "#f6d1ad", "hair": "#a8743a", "hairStyle": "short", "hat": "cap", "hatColor": "#47c27a", "kid": True},
        },
        "shots": shots,
    }
    return normalize(raw, style=style, fmt=fmt)
