#!/usr/bin/env python3
"""Time Machine: replay the rest of the session 10,000 times before you risk a dollar.

Paths are built by block-bootstrapping real 1-minute returns from recent
sessions (or, with --model gbm, a random walk at the measured volatility),
starting at the entry price and running until the close. Each path ends in one
of: target first, stop first, or neither by the close.
"""
import argparse

import numpy as np

import common as c


def returns_pool(symbol, demo, sessions=5):
    pool = []
    for d in range(sessions):
        try:
            df = c.intraday_bars(symbol, demo, "1m", d)
        except Exception:  # noqa: BLE001
            break
        r = np.diff(np.log(df["Close"].to_numpy()))
        pool.append(r[np.isfinite(r)])
    if not pool:
        raise ValueError("no intraday history to sample from")
    return np.concatenate(pool)


def simulate(entry, target, stop, minutes, pool, n=10_000, model="bootstrap", block=5, seed=7):
    rng = np.random.default_rng(seed)
    pool = pool - pool.mean()  # no drift assumption: let the range do the talking
    if model == "gbm":
        steps = rng.normal(0, pool.std(), (n, minutes))
    else:
        nb = -(-minutes // block)
        starts = rng.integers(0, len(pool) - block, (n, nb))
        steps = pool[starts[..., None] + np.arange(block)].reshape(n, -1)[:, :minutes]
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
    pnl_r = np.where(tgt_first, abs(target - entry) / risk, np.where(stp_first, -1.0, (final - entry) / risk * (1 if long else -1)))
    neither_up = neither & ((final > entry) if long else (final < entry))
    pct = np.percentile(paths, [5, 25, 50, 75, 95], axis=0)
    every = max(1, minutes // 60)
    reward = abs(target - entry)
    decided = tgt_first.sum() + stp_first.sum()
    return {
        "needed_win_rate_pct": c.r2(risk / (reward + risk) * 100),
        "win_rate_when_decided_pct": c.r2(tgt_first.sum() / decided * 100) if decided else None,
        "simulations": n, "minutes_left": minutes, "model": model,
        "target_first_pct": c.r2(tgt_first.mean() * 100),
        "stop_first_pct": c.r2(stp_first.mean() * 100),
        "neither_pct": c.r2(neither.mean() * 100),
        "neither_in_profit_pct": c.r2(neither_up.mean() * 100),
        "expected_r": c.r2(pnl_r.mean()),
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
    p.add_argument("--minutes", type=int, help="minutes until the close (default: from the entry time, else 330)")
    p.add_argument("--sims", type=int, default=10_000)
    p.add_argument("--model", choices=["bootstrap", "gbm"], default="bootstrap")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    sym = a.symbol.upper()
    plan = c.load_json(f"exit_{sym}.json", {})
    entry = a.entry or plan.get("entry")
    stop = a.stop or plan.get("stop")
    target = a.target or (plan.get("targets") or [{}])[-1].get("price")
    if not (entry and stop and target):
        c.fail("need --entry, --target and --stop (or run exit_planner.py first)")
    minutes = a.minutes
    if minutes is None:
        sig = (c.load_json(f"entry_{sym}.json", {}) or {}).get("signal") or {}
        if sig.get("time"):
            h, m = map(int, sig["time"].split(":"))
            minutes = max(5, 16 * 60 - (h * 60 + m))
        else:
            minutes = 330
    res = simulate(entry, target, stop, minutes, returns_pool(sym, a.demo), a.sims, a.model)
    out = {"symbol": sym, "entry": entry, "target": target, "stop": stop, **res}
    c.save_json(f"timemachine_{sym}.json", out)
    if a.json:
        c.emit(out, True)
        return
    print(f"Time Machine  {sym}  {out['simulations']:,} simulated sessions, {minutes} min to the close")
    print(f"  entry {entry}  target {target}  stop {stop}")
    print(f"  target first     {out['target_first_pct']:>6}%")
    print(f"  stop first       {out['stop_first_pct']:>6}%")
    print(f"  neither by 4 PM  {out['neither_pct']:>6}%  ({out['neither_in_profit_pct']}% of all runs end the day in profit without either)")
    print(f"  expected result  {out['expected_r']}R per trade")
    print(f"  win rate needed to break even {out['needed_win_rate_pct']}%  vs simulated {out['win_rate_when_decided_pct']}% (runs that hit a level)")
    if out["expected_r"] <= 0:
        print("  DEAD EDGE: this target/stop loses money on average. Run edge-check before trading it.")
    print(f"  close range p5-p95: {out['close_percentiles']['p5']} - {out['close_percentiles']['p95']}")


if __name__ == "__main__":
    main()
