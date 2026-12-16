#!/usr/bin/env python3
"""Edge Check: is the win rate real, or a "dead edge"?

A tiny target and a wide stop can win 96% of the time on *random* entries and
still lose money, because one loss wipes out dozens of wins. This skill:

1. computes the break-even win rate for a target/stop pair:
       needed = (stop + costs) / (target + stop)
2. runs a coin-flip baseline: one random entry per session, random side,
   same target/stop, held to the close at most;
3. compares a strategy's (or your journal's) win rate and expectancy
   against both, and calls it EDGE or DEAD EDGE.
"""
import argparse

import numpy as np

import common as c


def breakeven(target, stop, cost=0.0):
    """Win rate needed to break even with fixed-size wins and losses."""
    return (stop + cost) / (target + stop) * 100


def random_entries(sessions, target_pct, stop_pct, cost_pct, seed=1, runs=20, side="random"):
    rng = np.random.default_rng(seed)
    results = []
    for run in range(runs):
        pnl = []
        for df in sessions:
            if len(df) < 10:
                continue
            i = int(rng.integers(0, len(df) - 2))
            s = rng.choice([1, -1]) if side == "random" else (1 if side == "long" else -1)
            entry = float(df["Close"].iloc[i])
            tgt, stp = entry * (1 + s * target_pct / 100), entry * (1 - s * stop_pct / 100)
            out = None
            for _, b in df.iloc[i + 1:].iterrows():
                hit_s = b["Low"] <= stp if s == 1 else b["High"] >= stp
                hit_t = b["High"] >= tgt if s == 1 else b["Low"] <= tgt
                if hit_s:  # stop checked first inside a bar: the conservative assumption
                    out = -stop_pct
                    break
                if hit_t:
                    out = target_pct
                    break
            if out is None:
                out = (float(df["Close"].iloc[-1]) / entry - 1) * 100 * s
            pnl.append(out - cost_pct)
        results.append(pnl)
    flat = np.array([x for r in results for x in r])
    wins = flat > 0
    return {
        "runs": runs, "trades_per_run": len(results[0]) if results else 0,
        "win_rate_pct": c.r2(wins.mean() * 100) if len(flat) else None,
        "avg_win_pct": c.r2(flat[wins].mean()) if wins.any() else 0,
        "avg_loss_pct": c.r2(flat[~wins].mean()) if (~wins).any() else 0,
        "expectancy_pct": round(float(flat.mean()), 3) if len(flat) else None,
        "net_pct_per_run": c.r2(np.mean([sum(r) for r in results])) if results else None,
        "wins_to_cover_one_loss": c.r2(abs(flat[~wins].mean()) / flat[wins].mean()) if wins.any() and (~wins).any() else None,
        "cumulative_pct": [c.r2(x) for x in np.cumsum(results[0])] if results else [],
    }


def verdict(win_rate, needed, expectancy):
    if expectancy is None:
        return "UNKNOWN"
    if expectancy <= 0:
        return "DEAD EDGE"
    return "EDGE" if win_rate is None or win_rate > needed else "DEAD EDGE"


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbol", nargs="?", help="symbol for the random-entry baseline")
    p.add_argument("--target", type=float, default=0.1, help="target in %% of price (default 0.1)")
    p.add_argument("--stop", type=float, default=1.0, help="stop in %% of price (default 1.0)")
    p.add_argument("--cost", type=float, default=0.02, help="slippage + fees per trade in %% (default 0.02)")
    p.add_argument("--sessions", type=int, default=60)
    p.add_argument("--runs", type=int, default=20)
    p.add_argument("--side", choices=["random", "long", "short"], default="random")
    p.add_argument("--win-rate", type=float, help="claimed win rate of a strategy to judge")
    p.add_argument("--units", choices=["pct", "pts"], default="pct", help="units of --target/--stop/--cost for the claim (baseline always uses %%)")
    p.add_argument("--grid", action="store_true", help="test several target/stop pairs (the 'best one' trap)")
    p.add_argument("--from-journal", action="store_true", help="judge your closed paper trades")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()

    out = {}
    if a.from_journal:
        from trade_journal import stats
        led = c.load_json("paper_ledger.json", {"trades": []})
        s = stats(led["trades"])
        if not s.get("trades"):
            c.fail("no closed trades in the journal yet")
        aw, al = s["avg_win"], abs(s["avg_loss"])
        need = al / (aw + al) * 100 if (aw + al) else None
        exp = s["net_pnl"] / s["trades"]
        out["journal"] = {"trades": s["trades"], "win_rate_pct": s["win_rate_pct"], "avg_win": aw, "avg_loss": -al,
                          "needed_win_rate_pct": c.r2(need) if need else None, "expectancy_per_trade": c.r2(exp),
                          "verdict": verdict(s["win_rate_pct"], need or 0, exp) + (" (too few trades to trust: under 30)" if s["trades"] < 30 else "")}

    need = breakeven(a.target, a.stop, a.cost)
    out["setup"] = {"target_pct": a.target, "stop_pct": a.stop, "cost_pct": a.cost, "needed_win_rate_pct": c.r2(need)}
    if a.win_rate is not None:
        exp = a.win_rate / 100 * a.target - (1 - a.win_rate / 100) * a.stop - a.cost
        out["claimed"] = {"win_rate_pct": a.win_rate, "expectancy_pct": round(exp, 3), "verdict": verdict(a.win_rate, need, exp)}

    if a.symbol and a.units == "pts":
        c.fail("the random-entry baseline needs --units pct (targets as % of price)")
    if a.symbol:
        sym = a.symbol.upper()
        sessions = c.intraday_history(sym, a.demo, "5m", a.sessions)
        base = random_entries(sessions, a.target, a.stop, a.cost, runs=a.runs, side=a.side)
        out["random_baseline"] = {"symbol": sym, "sessions": len(sessions), **base,
                                  # random entries cannot have an edge: a profit here is luck or a trend in the sample
                                  "verdict": "DEAD EDGE" if base["expectancy_pct"] <= 0 else "NO EDGE (random entries profited: luck or trend in the sample)"}
        if a.grid:
            grid = []
            for t in (0.05, 0.1, 0.2, 0.5):
                for s_ in (0.5, 1.0, 2.0):
                    r = random_entries(sessions, t, s_, a.cost, runs=max(3, a.runs // 4), side=a.side)
                    grid.append({"target_pct": t, "stop_pct": s_, "win_rate_pct": r["win_rate_pct"],
                                 "needed_pct": c.r2(breakeven(t, s_, a.cost)), "expectancy_pct": r["expectancy_pct"]})
            grid.sort(key=lambda g: -g["win_rate_pct"])
            out["grid"] = grid
    c.save_json("edge_check.json", out)
    if a.json:
        c.emit(out, True)
        return
    st = out["setup"]
    u = "%" if a.units == "pct" else " pts"
    print(f"Edge Check  target +{st['target_pct']}{u}  stop -{st['stop_pct']}{u}  costs {st['cost_pct']}{u}")
    print(f"  you need to win {st['needed_win_rate_pct']}% just to break even")
    if "claimed" in out:
        cl = out["claimed"]
        print(f"  claimed {cl['win_rate_pct']}% win rate -> {cl['expectancy_pct']}{u} per trade  => {cl['verdict']}")
    if "random_baseline" in out:
        b = out["random_baseline"]
        print(f"  coin-flip entries on {b['symbol']} ({b['sessions']} sessions x {b['runs']} runs): win {b['win_rate_pct']}%, "
              f"avg win {b['avg_win_pct']}%, avg loss {b['avg_loss_pct']}%, {b['expectancy_pct']}% per trade  => {b['verdict']}")
        if b.get("wins_to_cover_one_loss"):
            print(f"  one loss needs {b['wins_to_cover_one_loss']} wins to cover it")
    for g in out.get("grid", []):
        flag = "DEAD" if g["expectancy_pct"] <= 0 else "noise (random entries, not an edge)"
        print(f"    +{g['target_pct']}% / -{g['stop_pct']}%  won {g['win_rate_pct']}%  needed {g['needed_pct']}%  {g['expectancy_pct']}%/trade  {flag}")
    if "journal" in out:
        j = out["journal"]
        print(f"  your journal: {j['trades']} trades, win {j['win_rate_pct']}%, needed {j['needed_win_rate_pct']}%, ${j['expectancy_per_trade']}/trade => {j['verdict']}")


if __name__ == "__main__":
    main()
