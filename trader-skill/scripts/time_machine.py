#!/usr/bin/env python3
"""Time Machine: replay the rest of the session 10,000 times before you risk a dollar.

Paths are built from real 1-minute returns of recent sessions, matched to the
time of day (the 10:15 minute is sampled from past 10:15 minutes, so the open's
volatility and the lunch lull are kept) and drawn in 5-minute blocks to keep
short-term momentum and mean reversion. The drift is removed, so the result
reflects how far price tends to travel, not a forecast of direction. Today's
realized volatility rescales the history (`--vol-scale auto`).

Every path ends as: target first, stop first, or neither by the close.
Touches are detected on 1-minute closes, which slightly undercounts wicks.
"""
import argparse

import numpy as np

import common as c


def minute_matrix(sessions, session_minutes):
    """Log returns as a sessions x minute-of-session matrix (NaN where missing)."""
    m = np.full((len(sessions), session_minutes), np.nan)
    for i, df in enumerate(sessions):
        mins = ((df.index.hour * 60 + df.index.minute) - (df.index[0].hour * 60 + df.index[0].minute)).to_numpy()
        closes = df["Close"].to_numpy(dtype=float)
        r = np.diff(np.log(closes))
        idx = mins[1:]
        ok = (idx >= 0) & (idx < session_minutes) & np.isfinite(r)
        m[i, idx[ok]] = r[ok]
    return m


def realized_vol_scale(today, hist_matrix, upto):
    """Ratio of today's realized volatility so far to the historical one over the same minutes."""
    if today is None or upto < 15:
        return 1.0
    t = np.diff(np.log(today["Close"].to_numpy(dtype=float)))[:upto]
    h = hist_matrix[:, 1:upto + 1]
    hs = np.nanstd(h)
    ts = np.nanstd(t)
    if not (np.isfinite(hs) and np.isfinite(ts)) or hs == 0:
        return 1.0
    return float(np.clip(ts / hs, 0.5, 2.0))


def simulate(entry, target, stop, minutes, matrix=None, start_minute=0, n=10_000, model="bootstrap",
             block=5, vol_scale=1.0, sigma_per_min=None, seed=7, cost_r=0.0):
    rng = np.random.default_rng(seed)
    if model == "gbm" or matrix is None:
        if sigma_per_min is None:
            sigma_per_min = float(np.nanstd(matrix)) if matrix is not None else 0.001
        steps = rng.normal(0, sigma_per_min * vol_scale, (n, minutes))
    else:
        S, M = matrix.shape
        # Remove drift locally: subtract a +-2 minute time-of-day mean, then restore the
        # variance that demeaning a small sample takes away.
        filled = matrix.copy()
        means = np.empty(M)
        for j in range(M):
            w = matrix[:, max(0, j - 2):j + 3]
            means[j] = np.nanmean(w) if np.isfinite(w).any() else 0.0
        k = np.isfinite(matrix).sum() / max(1, M) * 5
        filled = (filled - means[None, :]) * (np.sqrt(k / (k - 1)) if k > 1 else 1.0)
        col_fallback = np.nan_to_num(filled, nan=0.0)
        steps = np.empty((n, minutes))
        nb = -(-minutes // block)
        for b in range(nb):
            lo = start_minute + b * block
            cols = np.clip(np.arange(lo, lo + block), 0, M - 1)
            w = min(block, minutes - b * block)
            sess = rng.integers(0, S, n)
            # jitter the clock by up to +-2 minutes so a few sessions give more variety
            jitter = rng.integers(-2, 3, n)
            cc = np.clip(cols[None, :w] + jitter[:, None], 0, M - 1)
            steps[:, b * block:b * block + w] = col_fallback[sess[:, None], cc]
        steps *= vol_scale
    paths = entry * np.exp(np.cumsum(steps, axis=1))
    long = target > entry
    hit_t = paths >= target if long else paths <= target
    hit_s = paths <= stop if long else paths >= stop
    big = minutes + 1
    t_idx = np.where(hit_t.any(1), hit_t.argmax(1), big)
    s_idx = np.where(hit_s.any(1), hit_s.argmax(1), big)
    tgt_first = t_idx < s_idx
    stp_first = s_idx < t_idx
    neither = ~(tgt_first | stp_first)
    final = paths[:, -1]
    risk = abs(entry - stop)
    reward = abs(target - entry)
    sign = 1 if long else -1
    pnl_r = np.where(tgt_first, reward / risk, np.where(stp_first, -1.0, (final - entry) / risk * sign)) - cost_r
    neither_up = neither & ((final - entry) * sign > 0)
    se = pnl_r.std(ddof=1) / np.sqrt(n)
    every = max(1, minutes // 60)
    pct = np.percentile(paths, [5, 25, 50, 75, 95], axis=0)
    decided = int(tgt_first.sum() + stp_first.sum())
    return {
        "simulations": n, "minutes_left": minutes, "model": model, "vol_scale": c.r2(vol_scale),
        "target_first_pct": c.r2(tgt_first.mean() * 100),
        "stop_first_pct": c.r2(stp_first.mean() * 100),
        "neither_pct": c.r2(neither.mean() * 100),
        "neither_in_profit_pct": c.r2(neither_up.mean() * 100),
        "needed_win_rate_pct": c.r2(risk / (reward + risk) * 100),
        "win_rate_when_decided_pct": c.r2(tgt_first.sum() / decided * 100) if decided else None,
        "expected_r": c.r2(pnl_r.mean()),
        "expected_r_95ci": [c.r2(pnl_r.mean() - 1.96 * se), c.r2(pnl_r.mean() + 1.96 * se)],
        "median_minutes_to_target": int(np.median(t_idx[tgt_first])) + 1 if tgt_first.any() else None,
        "median_minutes_to_stop": int(np.median(s_idx[stp_first])) + 1 if stp_first.any() else None,
        "close_percentiles": {k: c.r2(v) for k, v in zip(["p5", "p25", "p50", "p75", "p95"], np.percentile(final, [5, 25, 50, 75, 95]))},
        "fan": {k: [c.r2(x) for x in row[::every]] for k, row in zip(["p5", "p25", "p50", "p75", "p95"], pct)},
        "sample_paths": [[c.r2(x) for x in paths[i, ::every]] for i in range(0, n, max(1, n // 120))],
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbol")
    p.add_argument("--entry", type=float)
    p.add_argument("--target", type=float)
    p.add_argument("--stop", type=float)
    p.add_argument("--minutes", type=int, help="minutes until the close (default: from the entry signal, else from now)")
    p.add_argument("--sims", type=int, default=10_000)
    p.add_argument("--sessions", type=int, default=5, help="past sessions to sample from (Yahoo keeps about 7 of 1-minute data)")
    p.add_argument("--model", choices=["bootstrap", "gbm"], default="bootstrap")
    p.add_argument("--vol-scale", default="auto", help="'auto' (today's realized vs history), or a number like 1.2")
    p.add_argument("--cost-r", type=float, default=0.0, help="round-trip costs in R, subtracted from every outcome")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    sym = a.symbol.upper()
    mkt = c.market(sym)
    plan = c.load_json(f"exit_{sym}.json", {})
    entry = a.entry or plan.get("entry")
    stop = a.stop or plan.get("stop")
    target = a.target or (plan.get("targets") or [{}])[-1].get("price")
    if not (entry and stop and target):
        c.fail("need --entry, --target and --stop (or run exit_planner.py first)")
    long = target > entry
    if (long and stop >= entry) or (not long and stop <= entry):
        c.fail("target and stop must be on opposite sides of entry")

    minutes = a.minutes
    if minutes is None:
        sig = (c.load_json(f"entry_{sym}.json", {}) or {}).get("signal") or {}
        if sig.get("time"):
            minutes = c.hhmm_to_minutes_left(sym, sig["time"])
        elif not a.demo and c.market_open_now(sym):
            minutes = c.minutes_to_close(sym)
        else:
            minutes = mkt.session_minutes - 30
    minutes = max(1, min(minutes, mkt.session_minutes))
    start_minute = mkt.session_minutes - minutes

    hist = c.intraday_history(sym, a.demo, "1m", a.sessions + 1)
    today = hist[-1] if (hist and not a.demo and c.market_open_now(sym)) else None
    past = hist[:-1] if today is not None else hist
    if not past:
        c.fail("no intraday history to sample from")
    matrix = minute_matrix(past, mkt.session_minutes)
    if a.vol_scale == "auto":
        vol_scale = realized_vol_scale(today, matrix, start_minute)
    else:
        vol_scale = float(a.vol_scale)
    res = simulate(entry, target, stop, minutes, matrix, start_minute, a.sims, a.model, vol_scale=vol_scale, cost_r=a.cost_r)
    out = {"symbol": sym, "entry": entry, "target": target, "stop": stop, "sessions_sampled": len(past), **res}
    c.save_json(f"timemachine_{sym}.json", out)
    if a.json:
        c.emit({k: v for k, v in out.items() if k not in ("fan", "sample_paths")}, True)
        return
    lo, hi = out["expected_r_95ci"]
    print(f"Time Machine  {sym}  {out['simulations']:,} simulated sessions, {minutes} min to the close, "
          f"{len(past)} past sessions, volatility x{out['vol_scale']}")
    print(f"  entry {entry}  target {target}  stop {stop}")
    print(f"  target first     {out['target_first_pct']:>6}%")
    print(f"  stop first       {out['stop_first_pct']:>6}%")
    print(f"  neither by close {out['neither_pct']:>6}%  ({out['neither_in_profit_pct']}% of all runs end the day in profit without either)")
    print(f"  expected result  {out['expected_r']:+}R per trade (95% CI {lo:+} to {hi:+})")
    print(f"  break-even needs {out['needed_win_rate_pct']}% target-first among decided runs; simulated {out['win_rate_when_decided_pct']}%")
    if out["median_minutes_to_target"]:
        print(f"  median time to target {out['median_minutes_to_target']} min, to stop {out['median_minutes_to_stop']} min")
    print(f"  close range p5-p95: {out['close_percentiles']['p5']} - {out['close_percentiles']['p95']}")
    if out["neither_pct"] >= 60:
        print("  Most runs end the day without reaching either level: the target (or stop) is too far for the time left.")
    elif hi <= 0:
        print("  DEAD EDGE: this target/stop loses money on average even before your entry skill. Run edge-check.")
    elif lo <= 0:
        print("  No reliable edge from the exits alone: the expected result is within noise of zero. The trade needs a real entry edge.")


if __name__ == "__main__":
    main()
