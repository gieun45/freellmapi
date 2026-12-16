"""Narration: Kokoro TTS per line, sherpa-onnx ASR for word timings and an intelligibility check."""
from __future__ import annotations

import hashlib
import json
import re
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np
import soundfile as sf

from . import paths

SR = 24000
_tts = None
_asr = None


def tts():
    global _tts
    if _tts is None:
        from kokoro_onnx import Kokoro
        _tts = Kokoro(str(paths.KOKORO), str(paths.VOICES))
    return _tts


def asr():
    global _asr
    if _asr is None:
        import sherpa_onnx
        m = paths.ASR
        _asr = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(m / "encoder-epoch-99-avg-1.onnx"), decoder=str(m / "decoder-epoch-99-avg-1.onnx"),
            joiner=str(m / "joiner-epoch-99-avg-1.onnx"), tokens=str(m / "tokens.txt"), decoding_method="greedy_search")
    return _asr


def norm_words(s: str):
    return re.sub(r"[^a-z0-9' ]", " ", s.lower()).split()


def speak_text(say: str) -> str:
    """Make a line easier for TTS: spell out money and big numbers in plain words."""
    def money(m):
        n = m.group(1).replace(",", "")
        return f"{n} dollars"
    return re.sub(r"\$([\d,]+)", money, say)


def transcribe(a: np.ndarray):
    from scipy.signal import resample_poly
    a16 = resample_poly(a, 16000, SR).astype(np.float32)
    s = asr().create_stream()
    s.accept_waveform(16000, a16)
    asr().decode_stream(s)
    r = s.result
    words, cur = [], None
    for tok, ts in zip(r.tokens, r.timestamps):
        if tok.startswith("▁") or cur is None:
            if cur:
                words.append(cur)
            cur = [tok.replace("▁", ""), float(ts)]
        else:
            cur[0] += tok
    if cur:
        words.append(cur)
    return r.text, words


def align(display_words, asr_words, dur):
    """Give every display word a start time. Uses ASR timings where the words match, interpolates the rest."""
    disp = [re.sub(r"[^a-z0-9']", "", w.lower()) for w in display_words]
    hyp = [w.lower() for w, _ in asr_words]
    times = [None] * len(disp)
    sm = SequenceMatcher(a=disp, b=hyp, autojunk=False)
    for blk in sm.get_matching_blocks():
        for k in range(blk.size):
            times[blk.a + k] = asr_words[blk.b + k][1]
    # fill gaps by character-length interpolation between known anchors
    anchors = [(-1, 0.02)] + [(i, t) for i, t in enumerate(times) if t is not None] + [(len(disp), max(dur - 0.15, 0.1))]
    for (i0, t0), (i1, t1) in zip(anchors, anchors[1:]):
        gap = list(range(i0 + 1, i1))
        if not gap:
            continue
        lens = [max(2, len(disp[g])) for g in gap]
        tot = sum(lens) + (max(2, len(disp[i0])) if i0 >= 0 else 0)
        acc = max(2, len(disp[i0])) if i0 >= 0 else 0
        for g, L in zip(gap, lens):
            times[g] = t0 + (t1 - t0) * acc / max(1, tot)
            acc += L
    # keep monotonic
    for i in range(1, len(times)):
        times[i] = max(times[i], times[i - 1] + 0.06)
    return times


def synth_line(pdir: Path, idx: int, say: str, voice: str, speed: float):
    key = hashlib.sha1(f"{say}|{voice}|{speed:.3f}|v2".encode()).hexdigest()[:12]
    wav = pdir / "voice" / f"{key}.wav"
    meta = pdir / "voice" / f"{key}.json"
    wav.parent.mkdir(exist_ok=True)
    if wav.exists() and meta.exists():
        return json.loads(meta.read_text()) | {"wav": str(wav)}
    a, sr = tts().create(speak_text(say), voice=voice, speed=speed, lang="en-us" if not voice.startswith("b") else "en-gb")
    assert sr == SR
    idx_ = np.where(np.abs(a) > 0.008)[0]
    if len(idx_):
        a = a[max(0, idx_[0] - 240): idx_[-1] + 2400]
    sf.write(wav, a, SR)
    text, words = transcribe(a)
    display = re.findall(r"[A-Za-z0-9$',%.\-]+", say)
    display = [w for w in display if re.search(r"[A-Za-z0-9]", w)]
    dur = len(a) / SR
    times = align(display, words, dur)
    want, got = norm_words(speak_text(say)), norm_words(text)
    score = SequenceMatcher(a=want, b=got).ratio() if want else 1.0
    hop = SR // 30
    env = [float(np.sqrt(np.mean(a[k:k + hop] ** 2))) for k in range(0, len(a), hop)]
    mx = max(env) if env else 1
    env = [round(min(1, e / mx * 1.6), 3) for e in env]
    m = {"dur": dur, "asr": text, "score": round(score, 3), "words": [[w, t] for w, t in zip(display, times)], "env": env}
    meta.write_text(json.dumps(m))
    return m | {"wav": str(wav)}


def voice_story(pdir: Path, story: dict, progress=None):
    out = []
    for i, s in enumerate(story["shots"]):
        v = story["narrator"] if s["speaker"] == "narrator" else story["cast"][s["speaker"]]["voice"]
        speed = story.get("speed", 1.0) * (0.95 if s["speaker"] == "narrator" else 1.0)
        out.append(synth_line(pdir, i, s["say"], v, speed) | {"voice": v})
        if progress:
            progress((i + 1) / len(story["shots"]))
    return out
