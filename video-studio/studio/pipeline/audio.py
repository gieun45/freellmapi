"""Score, sound design and mix, all synthesized (no samples, no licensing questions).

The score follows each shot's `music` feel; sound effects follow the shot's actions,
overlays and explicit `sfx` cues; narration is ducked over everything.
"""
from __future__ import annotations

import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, resample_poly, sosfilt

SR = 48000


def _rs(seed=1):
    return np.random.RandomState(seed)


rs = _rs()


def lp(x, f, o=2): return sosfilt(butter(o, f, "low", fs=SR, output="sos"), x)
def hp(x, f, o=2): return sosfilt(butter(o, f, "high", fs=SR, output="sos"), x)
def bp(x, a, b, o=2): return sosfilt(butter(o, [a, min(b, SR / 2 - 100)], "band", fs=SR, output="sos"), x)


def add(buf, t, x, g=1.0):
    s = int(t * SR)
    if s >= len(buf) or s + len(x) <= 0:
        return
    if s < 0:
        x = x[-s:]
        s = 0
    e = min(len(buf), s + len(x))
    buf[s:e] += x[:e - s] * g


def env_adsr(n, a=0.005, r=0.3):
    t = np.arange(n) / SR
    return np.minimum(1, t / a) * np.clip((n / SR - t) / r, 0, 1)


def reverb_ir(sec=2.2, decay=3.2, seed=3):
    r = _rs(seed)
    n = int(sec * SR)
    t = np.arange(n) / SR
    ir = r.randn(n, 2) * np.exp(-t * decay)[:, None]
    ir[:, 0] = lp(ir[:, 0], 6000)
    ir[:, 1] = lp(ir[:, 1], 6000)
    ir[: int(0.012 * SR)] = 0
    return ir / np.sqrt((ir ** 2).sum(0))


IR = reverb_ir()


def verb(mono, wet=0.25):
    out = np.stack([fftconvolve(mono, IR[:, c])[: len(mono)] for c in (0, 1)], 1)
    return np.stack([mono, mono], 1) * (1 - wet) + out * wet * 1.6


def mtof(m): return 440 * 2 ** ((m - 69) / 12)


# ------------------------------------------------------------------ instruments
def marimba(m, dur=0.9, amp=0.3):
    f = mtof(m); n = int(dur * SR); t = np.arange(n) / SR
    x = np.sin(2 * np.pi * f * t) * np.exp(-t * 6) + 0.35 * np.sin(2 * np.pi * f * 3.93 * t) * np.exp(-t * 22) + 0.12 * np.sin(2 * np.pi * f * 9.2 * t) * np.exp(-t * 60)
    return x * env_adsr(n, 0.002, 0.05) * amp


def pluck(m, dur=0.6, amp=0.25):
    f = mtof(m); n = int(dur * SR); t = np.arange(n) / SR
    x = sum(np.sin(2 * np.pi * f * h * t) * np.exp(-t * (8 + 6 * h)) / h for h in range(1, 6))
    return x * env_adsr(n, 0.002, 0.08) * amp


def piano(m, dur=2.5, amp=0.25):
    f = mtof(m); n = int(dur * SR); t = np.arange(n) / SR; x = np.zeros(n)
    for h in range(1, 9):
        fh = f * h * (1 + 0.0004 * h * h)
        x += (1 / h ** 1.3) * np.sin(2 * np.pi * fh * t + h) * np.exp(-t * (1.1 + 0.9 * h))
    x += 0.6 * np.sin(2 * np.pi * f * 1.0015 * t) * np.exp(-t * 1.3)
    ham = lp(rs.randn(n) * np.exp(-t * 120), 3000) * 0.15
    return (x + ham) * env_adsr(n, 0.003, 0.3) * amp


def pad(ms, dur, amp=0.12, bright=1800):
    n = int(dur * SR); t = np.arange(n) / SR; x = np.zeros(n)
    for m in ms:
        f = mtof(m)
        for dt in (-0.12, 0, 0.11):
            ff = f * 2 ** (dt / 12)
            for h in range(1, 7):
                x += np.sin(2 * np.pi * ff * h * t + rs.rand() * 6) / h
    x = lp(x, bright, 2)
    e = np.minimum(1, t / 0.8) * np.clip((dur - t) / 0.9, 0, 1)
    return x / (len(ms) * 6) * e * amp * 3


def bass(m, dur, amp=0.35):
    f = mtof(m); n = int(dur * SR); t = np.arange(n) / SR
    x = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)
    return x * np.exp(-t * 2.2) * env_adsr(n, 0.004, 0.08) * amp


def kick(amp=0.5):
    n = int(0.35 * SR); t = np.arange(n) / SR
    ph = 2 * np.pi * np.cumsum(45 + 110 * np.exp(-t * 35)) / SR
    return np.sin(ph) * np.exp(-t * 9) * amp


def hat(amp=0.08):
    n = int(0.06 * SR); t = np.arange(n) / SR
    return hp(rs.randn(n), 7000) * np.exp(-t * 70) * amp


def snap(amp=0.18):
    n = int(0.18 * SR); t = np.arange(n) / SR
    return bp(rs.randn(n), 1200, 5000) * np.exp(-t * 30) * amp


# ------------------------------------------------------------------ score
MAJ = [(48, [60, 64, 67, 72]), (45, [57, 60, 64, 69]), (41, [57, 60, 65, 69]), (43, [55, 59, 62, 67])]
MIN = [[57, 64, 69, 72], [53, 60, 65, 69], [48, 55, 64, 67], [55, 59, 62, 67]]


def score_section(music, style, t0, t1, bar0, B):
    if style == "silence" or t1 - t0 < 0.3:
        return
    end = t1 - 0.05
    if style in ("playful", "epic"):
        t = t0; bar = bar0
        while t < end:
            root, ch = MAJ[bar % 4]
            for beat in range(4):
                tb = t + beat * B
                if tb >= end:
                    break
                if style == "epic" or beat in (0, 2):
                    add(music, tb, kick(0.42 if style == "playful" else 0.5))
                if beat in (1, 3):
                    add(music, tb, snap(0.12))
                for e8 in range(2):
                    te = tb + e8 * B / 2
                    if te < end:
                        add(music, te, hat(0.05 if e8 else 0.03))
                        note = ch[(beat * 2 + e8) % 4] + (12 if (bar % 2 and e8) else 0)
                        add(music, te, marimba(note, 0.7, 0.16 if style == "playful" else 0.1))
                if beat == 0:
                    add(music, tb, bass(root, B * 2, 0.32))
                    if style == "epic":
                        add(music, tb, pad([ch[0], ch[1], ch[2] + 12], 4 * B + 0.6, 0.08, 2600))
                if beat == 2:
                    add(music, tb, bass(root + 7 if bar % 2 else root, B * 2, 0.26))
            t += 4 * B; bar += 1
    elif style == "curious":
        t = t0; i = 0
        pat = [0, 2, 1, 3, 2, 0, 3, 1]
        while t < end:
            ch = MIN[i % 4]
            for k in range(8):
                tk = t + k * B / 2
                if tk < end and k % 3 != 2:
                    add(music, tk, pluck(ch[pat[k]] + 12, 0.5, 0.11))
            add(music, t, pad([ch[0] - 12, ch[1]], 4 * B + 0.6, 0.045, 900))
            add(music, t, bass(ch[0] - 24, B * 2, 0.22))
            t += 4 * B; i += 1
    elif style in ("sad", "warm"):
        prog = MIN if style == "sad" else [c for _, c in MAJ]
        t = t0; i = 0
        while t < end:
            ch = prog[i % 4]
            add(music, t, piano(ch[0] - 12, 3.0, 0.2))
            for j, m in enumerate(ch[1:]):
                if t + j * B * 0.5 < end:
                    add(music, t + j * B * 0.5 + 0.02, piano(m, 2.4, 0.12))
            if t + 2 * B < end:
                add(music, t + 2 * B, piano(ch[2] + 12, 1.6, 0.07))
            add(music, t, pad([ch[0], ch[1] + 12, ch[2]], 4 * B + 0.8, 0.05 if style == "sad" else 0.07, 1300))
            t += 4 * B; i += 1
    elif style == "tense":
        n = int((t1 - t0 + 0.5) * SR); tt = np.arange(n) / SR
        drone = np.sin(2 * np.pi * 55 * tt) * 0.5 + np.sin(2 * np.pi * 82.4 * tt) * 0.25 + lp(rs.randn(n), 200) * 0.3
        trem = (np.sin(2 * np.pi * 659 * tt) + np.sin(2 * np.pi * 698.5 * tt)) * (0.5 + 0.5 * np.sin(2 * np.pi * 9 * tt)) * 0.03
        drone = (drone + trem) * np.minimum(1, tt / 0.6) * np.clip((tt[-1] - tt) / 0.5, 0, 1) * 0.14
        add(music, t0, drone)
        hb = 60 / 72; k = 0
        while t0 + 0.2 + k * hb < end:
            for off, a in ((0, 0.45), (0.22, 0.3)):
                nn = int(0.25 * SR); x = np.arange(nn) / SR
                add(music, t0 + 0.2 + k * hb + off, np.sin(2 * np.pi * (48 + 30 * np.exp(-x * 30)) * x) * np.exp(-x * 14) * a)
            k += 1


def build_score(tl, N):
    music = np.zeros(N)
    B = 60 / 100
    shots = tl["shots"]; story = tl["story"]
    cur = None; secs = []
    for s, sp in zip(shots, story["shots"]):
        m = sp.get("music") or cur or "playful"
        if m != cur:
            secs.append([m, s["start"], s["end"]]); cur = m
        else:
            secs[-1][2] = s["end"]
    for i, (style, t0, t1) in enumerate(secs):
        score_section(music, style, max(0.0, t0 - (2 * B if i == 0 else 0) + (0.6 if i == 0 else 0)), t1 + (0.3 if i + 1 < len(secs) else 0), 0, B)
    # ending: resolve on the last shot
    last = shots[-1]
    end_style = secs[-1][0]
    if end_style in ("warm", "sad", "curious", "epic"):
        tch = last["start"] + 0.05
        prog3 = [[48, 60, 64, 67, 72], [43, 59, 62, 67, 74], [45, 57, 64, 69, 72], [41, 57, 65, 69, 77]]
        for i, ch in enumerate(prog3):
            if tch > tl["total"]:
                break
            dur = 1.6 if i < 3 else max(0.5, tl["total"] - tch)
            add(music, tch, pad(ch[1:4], dur + 1.0, 0.06 + 0.015 * i, 1600 + 500 * i))
            add(music, tch, piano(ch[0] - 12, 3, 0.16))
            tch += 1.6
    return verb(music, 0.3)


# ------------------------------------------------------------------ sfx
def step(amp=0.1, bright=1800):
    n = int(0.09 * SR); t = np.arange(n) / SR
    x = lp(rs.randn(n), bright) * np.exp(-t * 55) + np.sin(2 * np.pi * 90 * t) * np.exp(-t * 40) * 0.5
    return x * amp * 3.2


def whoosh(dur=0.45, amp=0.05, up=True):
    n = int(dur * SR); t = np.arange(n) / SR
    x = rs.randn(n); e = np.sin(np.pi * t / dur) ** 2
    out = np.zeros(n); seg = 2048
    for i in range(0, n, seg):
        fc = 400 + 3000 * ((i / n) if up else (1 - i / n))
        out[i:i + seg] = bp(x[i:i + seg], fc * 0.6, min(fc * 1.6, 20000))
    return out * e * amp * 2.5


def tone(f, dur, amp, decay=8.0, harm=(1,)):
    n = int(dur * SR); t = np.arange(n) / SR
    return sum(np.sin(2 * np.pi * f * h * t) / (k + 1) for k, h in enumerate(harm)) * np.exp(-t * decay) * env_adsr(n, 0.002, 0.03) * amp


def fx_pop(): n = int(0.12 * SR); x = np.arange(n) / SR; return np.sin(2 * np.pi * (500 + 900 * x / 0.12) * x) * np.exp(-x * 30) * 0.14
def fx_ding():
    out = tone(1568, 1.2, 0.12, 3.5, (1, 2.76, 5.4))
    add(out, 0, tone(2093, 1.0, 0.05, 4))
    return out
def fx_chime():
    out = np.zeros(int(1.8 * SR))
    for i, m in enumerate([84, 88, 91, 96]):
        add(out, i * 0.09, tone(mtof(m), 1.4, 0.06, 3.0, (1, 3)))
    return out
def fx_tick(): n = int(0.05 * SR); x = np.arange(n) / SR; return (np.sin(2 * np.pi * 2200 * x) * 0.5 + bp(rs.randn(n), 2000, 6000) * 0.5) * np.exp(-x * 90) * 0.2


def fx_impact():
    n = int(0.8 * SR); x = np.arange(n) / SR
    return (lp(rs.randn(n), 400) * 0.6 + np.sin(2 * np.pi * (40 + 40 * np.exp(-x * 8)) * x)) * np.exp(-x * 6) * 0.4


def fx_thud():
    n = int(0.3 * SR); x = np.arange(n) / SR
    return (np.sin(2 * np.pi * (70 + 50 * np.exp(-x * 30)) * x) + lp(rs.randn(n), 300) * 0.4) * np.exp(-x * 18) * 0.35


def fx_boing():
    n = int(0.5 * SR); x = np.arange(n) / SR
    f = 220 + 180 * np.sin(2 * np.pi * 9 * x) * np.exp(-x * 4)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-x * 5) * 0.16


def fx_cash():
    out = np.zeros(int(1.4 * SR))
    add(out, 0, fx_ding() * 0.8)
    for k in range(7):
        add(out, 0.05 + k * 0.045, tone(3000 + rs.rand() * 3000, 0.12, 0.04, 30, (1, 1.5)))
    return out


def fx_siren(dur=2.2):
    n = int(dur * SR); tt = np.arange(n) / SR
    fr = 620 + 330 * (0.5 - 0.5 * np.cos(2 * np.pi * tt / 1.1))
    ph = 2 * np.pi * np.cumsum(fr) / SR
    sir = np.sign(np.sin(ph)) * 0.5 + np.sin(ph) * 0.5 + 0.25 * np.sin(2 * ph)
    return bp(sir, 300, 4000) * np.minimum(1, tt / 0.05) * np.clip((dur - tt) / 0.25, 0, 1) * 0.1


def fx_crowd(dur=2.0, amp=0.05, cheer=False):
    n = int(dur * SR); tt = np.arange(n) / SR
    x = bp(rs.randn(n), 300, 2400) * (0.6 + 0.4 * np.abs(np.sin(2 * np.pi * 3.1 * tt + rs.rand(n) * 0.0)))
    if cheer:
        x = x + bp(rs.randn(n), 1200, 5000) * 0.5
    return x * np.minimum(1, tt / 0.15) * np.clip((dur - tt) / 0.6, 0, 1) * amp * (2.2 if cheer else 1)


def fx_gasp():
    n = int(0.45 * SR); x = np.arange(n) / SR
    return bp(rs.randn(n), 900, 3800) * np.sin(np.pi * x / 0.45) ** 2 * 0.09


def fx_riser(dur=1.2):
    return whoosh(dur, 0.07, True)


def fx_heartbeat(dur=2.0):
    out = np.zeros(int(dur * SR)); k = 0; hb = 60 / 72
    while k * hb < dur - 0.3:
        for off, a in ((0, 0.45), (0.22, 0.3)):
            nn = int(0.25 * SR); x = np.arange(nn) / SR
            add(out, k * hb + off, np.sin(2 * np.pi * (48 + 30 * np.exp(-x * 30)) * x) * np.exp(-x * 14) * a)
        k += 1
    return out


def chirp(f0=3200, amp=0.03):
    nn = int(0.12 * SR); x = np.arange(nn) / SR
    f = f0 + 1600 * np.sin(np.pi * x / 0.12)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.sin(np.pi * x / 0.12) ** 2 * amp * 2.2


def word_time(s, w, default):
    if w is None:
        return default
    if isinstance(w, (int, float)):
        ws = s["words"]
        return ws[min(int(w), len(ws) - 1)]["t"] if ws else default
    W = "".join(ch for ch in str(w).upper() if ch.isalnum() or ch in "'$%")
    for x in s["words"]:
        if "".join(ch for ch in x["w"] if ch.isalnum() or ch in "'$%") == W:
            return x["t"]
    return default


def build_sfx(tl, N):
    sfx = np.zeros(N)
    story = tl["story"]
    add(sfx, 0.15, whoosh(1.4, 0.05, False))
    for i, (s, sp) in enumerate(zip(tl["shots"], story["shots"])):
        t0, t1 = s["start"], s["end"]
        if i:
            add(sfx, t0 - 0.22, whoosh(0.34, 0.022))
        # footsteps: crowd walking + walking actors
        outdoors = sp["set"] != "room"
        if outdoors and sp["crowd"] != "none" and sp["crowdDo"] in ("walk", "stop"):
            dens = {"few": 3, "some": 6, "busy": 10}.get(sp["crowd"], 5)
            t = t0
            while t < t1:
                g = 1.0
                if sp["crowdDo"] == "stop":
                    g = max(0.0, 1 - (t - t0 - 0.4) / 2.0)
                if g > 0.02:
                    add(sfx, t, step(0.045 * (0.5 + rs.rand() * 0.6) * g, 1200 + rs.rand() * 1500))
                t += rs.exponential(1 / dens)
        for a in sp["actors"]:
            if a["do"] in ("walk", "run", "enter", "stop"):
                per = 0.3 if a["do"] == "run" else 0.56
                t = t0 + 0.1
                stop_t = t0 + min((t1 - t0) * 0.6, 2.5) if a["do"] in ("enter", "stop") else t1
                while t < min(t1, stop_t):
                    add(sfx, t, step(0.11 if a["do"] != "run" else 0.13)); t += per
            if a["do"] in ("shock",):
                add(sfx, t0 + 0.05, fx_gasp())
            if a["do"] == "jump":
                t = t0
                while t < t1:
                    add(sfx, t + 0.6, fx_thud() * 0.5); t += 1 / 1.6
        # overlay sounds
        ov = sp.get("overlay")
        if ov:
            ta = word_time(s, ov.get("at"), s["line_start"] + 0.2) - 0.08
            if ov["type"] == "stamp":
                add(sfx, ta, fx_impact() * 0.8)
            elif ov["type"] == "bignum" and "from" in ov:
                dur = ov.get("dur", 1.4); k = 0
                while k * 0.09 < dur:
                    add(sfx, ta + k * 0.09 * (1 + k * 0.02), fx_tick() * 0.7); k += 1
                add(sfx, ta + dur, fx_thud() * 0.6)
            elif ov["type"] in ("chip", "bignum"):
                add(sfx, ta, fx_pop())
            elif ov["type"] == "title":
                add(sfx, ta, fx_chime() * 0.7)
        for who, c in (sp.get("floatCount") or {}).items():
            ta = word_time(s, c.get("at"), s["start"])
            k = 0
            while k * 0.11 < c.get("dur", 1.5):
                add(sfx, ta + k * 0.11, tone(2400 + 300 * (k % 3), 0.05, 0.035, 60)); k += 1
        # explicit cues
        ta = word_time(s, sp.get("sfxAt"), s["line_start"] + 0.05)
        for name in sp.get("sfx") or []:
            x = {"pop": fx_pop, "ding": fx_ding, "impact": fx_impact, "tick": fx_tick, "thud": fx_thud, "boing": fx_boing,
                 "cash": fx_cash, "chime": fx_chime, "gasp": fx_gasp}.get(name)
            if x:
                add(sfx, ta, x())
            elif name == "whoosh":
                add(sfx, ta - 0.25, whoosh(0.5, 0.045))
            elif name == "siren":
                add(sfx, ta, fx_siren(max(1.0, t1 - ta + 0.2)))
            elif name in ("cheer", "crowd"):
                add(sfx, ta, fx_crowd(max(1.0, t1 - ta), 0.05, cheer=name == "cheer"))
            elif name == "riser":
                add(sfx, max(t0, ta - 1.2), fx_riser(1.2))
            elif name == "heartbeat":
                add(sfx, t0, fx_heartbeat(t1 - t0))
        if "alarm" in (sp.get("fx") or []) and "siren" not in (sp.get("sfx") or []):
            add(sfx, word_time(s, sp.get("fxAt"), s["line_start"]), fx_siren(max(1.0, t1 - s["line_start"])))
        if "flash" in (sp.get("fx") or []):
            add(sfx, word_time(s, sp.get("fxAt"), s["line_start"]), fx_impact() * 0.6)
        # ambience
        if outdoors and sp["mood"] in ("day", "morning", "golden") and (sp["set"] == "park" or sp["mood"] == "morning"):
            t = t0 + 0.3
            while t < t1 - 0.2:
                for j in range(rs.randint(2, 4)):
                    add(sfx, t + j * 0.14, chirp(2800 + rs.rand() * 1200, 0.016))
                t += 0.9 + rs.rand() * 1.2
        if outdoors and sp["mood"] == "night":
            n = int((t1 - t0) * SR); tt = np.arange(n) / SR
            cr = np.sin(2 * np.pi * 4300 * tt) * (np.sin(2 * np.pi * 28 * tt) > 0.6) * (np.sin(2 * np.pi * 0.9 * tt) > 0) * 0.006
            add(sfx, t0, cr)
    n = N
    room = lp(rs.randn(n), 350, 2) * 0.012 + lp(rs.randn(n), 3000) * 0.0025
    sfx += room * 0.6
    return verb(sfx, 0.15)


def build_voice(tl, N):
    vo = np.zeros(N)
    for s in tl["shots"]:
        a, sr = sf.read(s["wav"])
        a = resample_poly(a, SR, sr)
        a = hp(a, 85)
        a = a + 0.25 * bp(a, 2500, 6000)
        pk = np.max(np.abs(a)) or 1
        a = a / pk
        a = np.tanh(a * 1.6) / np.tanh(1.6)
        add(vo, s["line_start"], a * (0.92 if s["speaker"] != "narrator" else 1.0))
    return vo


def mix(tl, out_path, stems_dir=None):
    total = tl["total"]
    N = int((total + 0.2) * SR)
    music = build_score(tl, N)
    sfx = build_sfx(tl, N)
    vo = build_voice(tl, N)
    vo_st = verb(vo, 0.07)
    env = np.convolve(np.abs(vo), np.ones(int(0.12 * SR)) / int(0.12 * SR), "same")
    env = np.clip(env / (env.max() * 0.25 + 1e-9), 0, 1)
    duck = 1 - 0.55 * env
    m = vo_st * 0.95 + music * 0.55 * duck[:, None] + sfx * 0.9 * (1 - 0.3 * env)[:, None]
    fo = int(1.4 * SR)
    m[-fo:] *= np.linspace(1, 0, fo)[:, None] ** 1.5
    m = m / (np.max(np.abs(m)) + 1e-9) * 0.89
    sf.write(out_path, m.astype(np.float32), SR, subtype="PCM_24")
    if stems_dir:
        sf.write(f"{stems_dir}/stem_vo.wav", vo.astype(np.float32), SR)
        sf.write(f"{stems_dir}/stem_music.wav", music.astype(np.float32), SR)
        sf.write(f"{stems_dir}/stem_sfx.wav", sfx.astype(np.float32), SR)
    return out_path


def waveform_png(wav_path, png_path, width=1600, height=120, color=(52, 211, 153)):
    """Small waveform image for the studio timeline (no matplotlib needed)."""
    import struct
    import zlib
    a, sr = sf.read(wav_path)
    if a.ndim > 1:
        a = a.mean(1)
    cols = np.array_split(np.abs(a), width)
    peaks = np.array([c.max() if len(c) else 0 for c in cols])
    peaks = peaks / (peaks.max() + 1e-9)
    img = np.zeros((height, width, 4), dtype=np.uint8)
    mid = height // 2
    for x, p in enumerate(peaks):
        h = max(1, int(p * (height * 0.46)))
        img[mid - h: mid + h, x, :3] = color
        img[mid - h: mid + h, x, 3] = 255
    raw = b"".join(b"\x00" + img[y].tobytes() for y in range(height))

    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(png_path, "wb") as f:
        f.write(png)
