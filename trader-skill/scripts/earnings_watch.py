#!/usr/bin/env python3
"""Earnings Watch: never get caught holding through an earnings report by accident.

For each ticker: the next earnings date and how many trading days away it is,
the last reports' EPS surprises, and the stock's historical move on earnings
days (median absolute gap and day range from daily bars), which is the move
the market usually prices. Open paper positions and watchlist names with a
report inside the warning window are flagged.
"""
import argparse
from datetime import datetime

import numpy as np

import common as c


def demo_earnings(symbol):
    rng = np.random.default_rng(c._seed(symbol) + 99)
    today = c.pd.Timestamp.now(tz="America/New_York").normalize()
    nxt = today + c.pd.offsets.BDay(int(rng.integers(1, 40)))
    past = [today - c.pd.offsets.BDay(63 * k + int(rng.integers(0, 5))) for k in range(1, 5)]
    rows = [{"date": nxt, "estimate": round(float(rng.normal(1.2, .4)), 2), "reported": None, "surprise_pct": None}]
    for d in past:
        est = round(float(rng.normal(1.1, .4)), 2)
        rep = round(est * (1 + float(rng.normal(.03, .08))), 2)
        rows.append({"date": d, "estimate": est, "reported": rep, "surprise_pct": round((rep / est - 1) * 100, 1) if est else None})
    return rows


def live_earnings(symbol):
    df = c._yf().Ticker(symbol).get_earnings_dates(limit=12)
    if df is None or df.empty:
        return []
    rows = []
    for ts, r in df.iterrows():
        def val(*names):
            for n in names:
                if n in r and r[n] == r[n]:  # not NaN
                    return float(r[n])
            return None
        rows.append({"date": c.pd.Timestamp(ts), "estimate": val("EPS Estimate"), "reported": val("Reported EPS"),
                     "surprise_pct": val("Surprise(%)", "Surprise (%)")})
    return rows


def earnings_moves(daily, dates):
    """Median absolute open gap and high-low range on past earnings reaction days."""
    if daily is None or daily.empty:
        return None
    idx = daily.index.tz_localize(None) if daily.index.tz is not None else daily.index
    d = daily.copy()
    d.index = idx.normalize()
    prev_close = d["Close"].shift(1)
    gaps, ranges = [], []
    for ts in dates:
        t = c.pd.Timestamp(ts)
        t = (t.tz_convert("America/New_York") if t.tzinfo else t).tz_localize(None)
        # a report after the close moves the next session; before the open moves the same day
        react = t.normalize() + c.pd.offsets.BDay(1) if t.hour >= 12 else t.normalize()
        if react not in d.index:
            continue
        row = d.loc[react]
        pc = prev_close.loc[react]
        if pc == pc and pc:
            gaps.append(abs(row["Open"] / pc - 1) * 100)
            ranges.append((row["High"] - row["Low"]) / pc * 100)
    if not gaps:
        return None
    normal = ((d["High"] - d["Low"]) / prev_close * 100).dropna().tail(60).median()
    return {"reports_measured": len(gaps), "median_gap_pct": c.r2(np.median(gaps)), "median_range_pct": c.r2(np.median(ranges)),
            "normal_day_range_pct": c.r2(normal), "range_multiple": c.r2(np.median(ranges) / normal) if normal else None}


def analyse(symbol, demo, warn_days):
    rows = demo_earnings(symbol) if demo else live_earnings(symbol)
    now = c.pd.Timestamp.now(tz="America/New_York")
    def aware(t):
        return t if t.tzinfo else t.tz_localize("America/New_York")
    future = sorted([r for r in rows if aware(r["date"]) >= now.normalize()], key=lambda r: aware(r["date"]))
    past = sorted([r for r in rows if aware(r["date"]) < now.normalize() and r["reported"] is not None], key=lambda r: aware(r["date"]), reverse=True)
    nxt = future[0] if future else None
    days = None
    if nxt:
        days = int(np.busday_count(now.date(), aware(nxt["date"]).date()))
    moves = None
    try:
        moves = earnings_moves(c.daily_bars(symbol, demo, 260), [r["date"] for r in past])
    except Exception:  # noqa: BLE001
        pass
    when = None
    if nxt:
        t = aware(nxt["date"]).tz_convert("America/New_York")
        when = "before the open" if t.hour < 12 and (t.hour or t.minute) else "after the close" if t.hour >= 12 else "time not announced"
    return {
        "symbol": symbol,
        "next_earnings": aware(nxt["date"]).strftime("%Y-%m-%d") if nxt else None,
        "timing": when, "trading_days_away": days, "eps_estimate": nxt["estimate"] if nxt else None,
        "warning": days is not None and days <= warn_days,
        "last_reports": [{"date": aware(r["date"]).strftime("%Y-%m-%d"), "estimate": r["estimate"], "reported": r["reported"],
                          "surprise_pct": r["surprise_pct"]} for r in past[:4]],
        "beat_rate_pct": c.r2(100 * np.mean([r["surprise_pct"] > 0 for r in past[:8] if r["surprise_pct"] is not None])) if past else None,
        "earnings_day_moves": moves,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbols", nargs="*", help="default: open paper positions + watchlist")
    p.add_argument("--warn-days", type=int, default=3, help="flag reports within this many trading days")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    held = list(c.load_json("paper_ledger.json", {"positions": {}})["positions"])
    symbols = [s.upper() for s in a.symbols] or list(dict.fromkeys(held + (c.load_json("watchlist.json", {}).get("symbols") or []))) or ["TSLA", "NVDA", "AAPL"]
    out, errors = [], []
    for s in symbols:
        if c.market(s).name != "US" and not a.demo:
            errors.append(f"{s}: Yahoo has no reliable earnings calendar for Korean listings; check DART or the company's IR page")
            continue
        try:
            r = analyse(s, a.demo, a.warn_days)
            r["held"] = s in held
            out.append(r)
        except Exception as e:  # noqa: BLE001
            errors.append(f"{s}: {e}")
    out.sort(key=lambda r: (r["trading_days_away"] is None, r["trading_days_away"] if r["trading_days_away"] is not None else 999))
    c.save_json("last_earnings.json", out)
    if a.json:
        c.emit({"symbols": out, "errors": errors}, True)
        return
    print(f"Earnings Watch  {len(out)} symbols  {c.now_str()}")
    for r in out:
        m = r["earnings_day_moves"] or {}
        flag = "!! " if r["warning"] else "   "
        hold = " [HELD]" if r["held"] else ""
        nxt = f"{r['next_earnings']} {r['timing']} ({r['trading_days_away']} trading days)" if r["next_earnings"] else "no date announced"
        move = f"  typical earnings move: gap {m['median_gap_pct']}%, range {m['median_range_pct']}% ({m['range_multiple']}x a normal day)" if m else ""
        beat = f"  beat {r['beat_rate_pct']}% of recent reports" if r["beat_rate_pct"] is not None else ""
        print(f"{flag}{r['symbol']:6}{hold} next {nxt}.{move}{beat}")
        if r["warning"] and r["held"]:
            print(f"   -> you hold {r['symbol']} into its report: close it, cut size, or accept a gap past your stop.")
    for e in errors:
        print("skip:", e)


if __name__ == "__main__":
    main()
