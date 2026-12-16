"""Fast tests for the parts that need no models or browser."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "studio"))

import pytest  # noqa: E402

from pipeline import edit, timeline, writer  # noqa: E402
from pipeline.story import apply_script_text, extract_json, normalize, script_text  # noqa: E402
from pipeline.voice import align, speak_text  # noqa: E402

RAW = {
    "title": "Test", "world": {"set": "plaza", "float": {"prefix": "$", "min": 1, "max": 50}},
    "cast": {"Mo!": {"name": "Mo", "shirt": "47c27a", "hat": "sombrero", "acc": "glasses"}, "ivy": {"name": "Ivy"}},
    "shots": [
        {"say": "In this town, money floats.", "keys": ["money", "NOPE"], "camera": "establish"},
        {"say": "Mo sees it.", "camera": "two", "actors": [{"who": "mo", "do": "moonwalk"}]},
        {"say": "Ivy speaks.", "speaker": "ivy", "camera": "close", "overlay": {"type": "bignum", "from": "9000", "to": 0}},
        {"say": "   "},
    ],
}


def test_normalize_coerces_everything():
    st = normalize(RAW)
    assert list(st["cast"]) == ["mo", "ivy"]
    mo = st["cast"]["mo"]
    assert mo["shirt"] == "#47c27a" and mo["hat"] == "none" and mo["acc"] == ["glasses"]
    assert len(st["shots"]) == 3                       # empty line dropped
    assert st["shots"][0]["keys"] == ["MONEY"]          # keys must be words of the line
    assert st["shots"][1]["camera"] == "medium"         # a two-shot needs two actors
    assert st["shots"][1]["actors"][0]["do"] == "idle"  # unknown action falls back
    assert st["shots"][2]["actors"][0]["who"] == "ivy"  # a speaker is put on screen
    assert st["shots"][2]["overlay"]["from"] == 9000.0
    assert st["world"]["set"] == "plaza" and st["shots"][1]["set"] == "plaza"


def test_no_same_camera_twice():
    st = normalize({"cast": {"a": {}}, "shots": [{"say": "One.", "camera": "close"}, {"say": "Two.", "camera": "close"}]})
    assert st["shots"][0]["camera"] != st["shots"][1]["camera"]


def test_extract_json_from_chatty_reply():
    txt = 'Sure! Here it is:\n```json\n{"a": {"b": "}"}, "c": [1, 2]}\n```\nEnjoy.'
    assert extract_json(txt) == {"a": {"b": "}"}, "c": [1, 2]}
    assert extract_json('noise {"x": 1} trailing {"y": 2}') == {"x": 1}
    with pytest.raises(ValueError):
        extract_json("no json here")


def test_script_roundtrip_and_speaker_prefix():
    st = normalize(RAW)
    text = script_text(st)
    assert "IVY: Ivy speaks." in text
    st2 = apply_script_text(st, "In this town, rain is money.\nMO: I am rich now.\nThe end came quickly.\nA brand new line.")
    assert [s["say"] for s in st2["shots"]][1] == "I am rich now."
    assert st2["shots"][1]["speaker"] == "mo"
    assert len(st2["shots"]) == 4


def test_offline_writer_hits_length_targets():
    for secs, lo, hi in ((30, 8, 10), (45, 10, 12), (60, 12, 14)):
        st = writer.offline_story("a town where everyone sees your money", secs)
        assert lo <= len(st["shots"]) <= hi
        assert st["shots"][0]["say"].startswith("In this town, everyone sees your money")
        assert st["world"]["float"]["prefix"] == "$"


def test_premise_parsing():
    assert writer.premise_from_idea("A town where nobody sleeps.") == "nobody sleeps"
    assert writer.premise_from_idea("In this town, dogs vote") == "dogs vote"


def test_rule_edit_maps_plain_words():
    st = writer.offline_story("a town where nobody sleeps", 45)
    st2, summary, changed = edit.edit_shot(st, 3, 'make it night, closer and say "Nobody noticed."')
    s = st2["shots"][3]
    assert s["mood"] == "night" and s["camera"] == "close" and s["say"] == "Nobody noticed."
    assert changed and "night" in summary.lower()


def test_align_interpolates_missing_words():
    t = align(["In", "this", "town,", "Mo", "won."], [["IN", 0.1], ["THIS", 0.3], ["TOWN", 0.5], ["WON", 1.1]], 1.5)
    assert t[0] == pytest.approx(0.1) and t[4] == pytest.approx(1.1)
    assert 0.5 < t[3] < 1.1 and all(b > a for a, b in zip(t, t[1:]))


def test_speak_text_money():
    assert speak_text("It costs $4,800 now") == "It costs 4800 dollars now"


def test_timeline_builds_captions_and_cuts():
    st = normalize(RAW)
    vo = [{"dur": 1.5, "words": [[w, 0.1 + 0.25 * i] for i, w in enumerate(s["say"].split())], "env": [0.1] * 45,
           "voice": "am_michael", "wav": "x.wav", "asr": "", "score": 1.0} for s in st["shots"]]
    tl = timeline.build(st, vo)
    assert tl["width"] == 1080 and tl["height"] == 1920
    starts = [s["start"] for s in tl["shots"]]
    assert starts[0] == 0 and starts == sorted(starts)
    assert tl["shots"][-1]["end"] == tl["total"]
    assert all(c["e"] > c["t"] for c in tl["captions"])
    assert all(len(c["words"]) <= 3 for c in tl["captions"])
    assert tl["shots"][2]["env"] is not None and tl["shots"][0]["env"] is None
    json.dumps(tl)
