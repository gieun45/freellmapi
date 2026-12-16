"""'Ask Claude to change anything': natural-language edits to one shot (or the whole video)."""
from __future__ import annotations

import copy
import json
import re

from . import llm
from .story import (ACTIONS, CAMERAS, CROWD, CROWD_DO, EXPRS, FX, MOODS, MOVES, OVERLAYS, SETS, SFX, extract_json,
                    normalize)

EDIT_SYSTEM = ("You edit one shot of a blocky 3D short. You get the full story JSON for context and the shot to change. "
               "Return JSON only: {\"shot\": <the complete new shot object>, \"summary\": \"what you changed, under 12 words\"}. "
               "Keep every field you were not asked to change. Use only the engine vocabulary given.")


def vocab():
    return (f"sets {SETS}; moods {MOODS}; cameras {CAMERAS}; moves {MOVES}; actions {ACTIONS}; expressions {EXPRS}; "
            f"crowd {CROWD}; crowdDo {CROWD_DO}; overlays {OVERLAYS}; fx {FX}; sfx {SFX}.")


def edit_shot(story: dict, idx: int, instruction: str) -> tuple[dict, str, bool]:
    """Returns (new_story, summary, text_changed)."""
    shot = story["shots"][idx]
    new = None
    summary = ""
    if llm.backend() != "offline":
        prompt = (f"Vocabulary: {vocab()}\nCast ids: {list(story['cast'])}\n\nStory:\n{json.dumps(story)}\n\n"
                  f"Shot {idx + 1} to change:\n{json.dumps(shot)}\n\nInstruction: {instruction}")
        try:
            data = extract_json(llm.complete(prompt, EDIT_SYSTEM, timeout=180))
            new = data.get("shot") if isinstance(data.get("shot"), dict) else None
            summary = str(data.get("summary") or "")[:120]
        except (llm.LLMError, ValueError):
            new = None
    if new is None:
        new, summary = rule_edit(story, shot, instruction)
    st = copy.deepcopy(story)
    new = {**shot, **new}
    st["shots"][idx] = new
    st = normalize(st, style=st["style"], fmt=st["format"])
    changed_text = st["shots"][idx]["say"] != shot["say"] or st["shots"][idx]["speaker"] != shot["speaker"]
    return st, summary or "Changed.", changed_text


WORDS = {
    "mood": {"night": "night", "dark": "night", "evening": "golden", "sunset": "golden", "golden": "golden", "morning": "morning",
             "sunrise": "morning", "day": "day", "sunny": "day", "bright": "day", "tense": "tense", "scary": "tense", "creepy": "tense",
             "gloomy": "gloomy", "rain": "gloomy", "cloudy": "gloomy", "sad mood": "gloomy"},
    "camera": {"close up": "close", "close-up": "close", "closer": "close", "closeup": "close", "extreme": "extreme", "face": "extreme",
               "wider": "wide", "wide": "wide", "aerial": "establish", "drone": "establish", "establishing": "establish", "from above": "high",
               "top down": "high", "bird": "high", "low angle": "low", "from below": "low", "hero shot": "low", "feet": "feet", "shoes": "feet",
               "both": "two", "two shot": "two", "over the shoulder": "over", "pov": "pov", "point of view": "pov", "medium": "medium"},
    "move": {"zoom": "zoom", "push in": "push", "push": "push", "pull out": "pull", "pull back": "pull", "orbit": "orbit", "circle": "orbit",
             "spin": "orbit", "pan": "pan", "crane": "crane", "rise": "crane", "shake": "shake", "handheld": "shake", "still camera": "static", "static": "static"},
    "set": {"park": "park", "garden": "park", "plaza": "plaza", "market": "plaza", "fair": "plaza", "square": "plaza", "inside": "room",
            "indoors": "room", "room": "room", "office": "room", "home": "room", "house": "room", "street": "street", "road": "street"},
    "do": {"wave": "wave", "dance": "dance", "jump": "jump", "cheer": "cheer", "celebrate": "cheer", "run": "run", "walk": "walk",
           "cry": "cry", "point": "point", "shrug": "shrug", "think": "think", "sit": "sit", "sleep": "sleep", "angry": "angry", "talk": "talk", "look up": "lookup"},
    "expr": {"happy": "happy", "smile": "smile", "smiling": "smile", "sad": "sad", "shocked": "shock", "surprised": "shock", "shock": "shock",
             "angry": "angry", "mad": "angry", "worried": "worried", "nervous": "worried", "smug": "smug", "tired": "tired", "crying": "cry"},
}


def _find(table, text):
    hits = [(text.find(k), len(k), v) for k, v in table.items() if re.search(r"\b" + re.escape(k) + r"\b", text)]
    return sorted(hits, key=lambda h: (-h[1]))[0][2] if hits else None


def rule_edit(story, shot, instruction):
    t = instruction.lower()
    new = copy.deepcopy(shot)
    done = []
    m = re.search(r"(?:say|line|text|narration)\s*(?:to|:|=)?\s*[\"“']([^\"”']+)[\"”']", instruction, re.I)
    if m:
        new["say"] = m.group(1).strip(); done.append("new line")
    for field in ("mood", "camera", "move", "set"):
        v = _find(WORDS[field], t)
        if v and v != shot.get(field):
            new[field] = v; done.append(f"{field} {v}")
    if re.search(r"\b(more people|crowded|busy|packed)\b", t):
        new["crowd"] = "busy"; done.append("busier crowd")
    if re.search(r"\b(empty|no people|nobody around|alone)\b", t):
        new["crowd"] = "none"; done.append("empty street")
    if re.search(r"\b(everyone (stares|watches|looks)|crowd (stares|watches))\b", t):
        new["crowdDo"] = "stare"; done.append("crowd stares")
    do = _find(WORDS["do"], t)
    ex = _find(WORDS["expr"], t)
    if new.get("actors") and (do or ex):
        a = new["actors"][0]
        if do:
            a["do"] = do
            if not ex:
                a["expr"] = None
        if ex:
            a["expr"] = ex
        done.append(" ".join(x for x in (do, ex) if x))
    m = re.search(r"stamp\s*[\"“']([^\"”']+)[\"”']", instruction, re.I)
    if m:
        new["overlay"] = {"type": "stamp", "text": m.group(1)}; done.append("stamp")
    if re.search(r"\b(no|remove|hide) (numbers|labels|floats)\b", t):
        new["floats"] = "off"; done.append("labels off")
    return new, (", ".join(done).capitalize() + ".") if done else "I couldn't map that offline; try words like night, closer, wave, park."
