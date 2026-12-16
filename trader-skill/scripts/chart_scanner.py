#!/usr/bin/env python3
"""Chart Scanner: scan a universe of stocks and rank day-trading setups.

Signals per symbol: gap %, relative volume (time-adjusted while the market is
open), 20-day breakout, trend (close > SMA20 > SMA50), RSI(14), ATR % and
average dollar volume. A transparent score ranks them; illiquid names are
filtered out.
"""
import argparse
from pathlib import Path

import common as c


def analyse(symbol: str, df, session_fraction: float):
    if len(df) < 60:
        return None
    close = df["Close"]
    last, prev = float(close.iloc[-1]), float(close.iloc[-2])
    gap = (float(df["Open"].iloc[-1]) / prev - 1) * 100
    avg_vol = float(df["Volume"].iloc[-21:-1].mean())
    today_vol = float(df["Volume"].iloc[-1])
    # While the session is running, compare today's volume with the share of a
    # normal day that should have traded by now (opening-heavy U-shape ignored:
    # a linear clock understates early RVOL, which keeps the filter conservative).
    rvol = today_vol / (avg_vol * max(session_fraction, 0.05)) if avg_vol else 0.0
    sma20, sma50 = float(close.tail(20).mean()), float(close.tail(50).mean())
    hi20 = float(df["High"].iloc[-21:-1].max())
    lo20 = float(df["Low"].iloc[-21:-1].min())
    rsi = c.rsi(close)
    atr_pct = c.atr(df) / last * 100
    dollar_vol = float((df["Close"] * df["Volume"]).iloc[-21:-1].mean())
    trend = "up" if last > sma20 > sma50 else "down" if last < sma20 < sma50 else "flat"
    breakout = "up" if last > hi20 else "down" if last < lo20 else None
    score = (min(abs(gap), 10) * 1.5 + min(rvol, 5) * 2 + (3 if breakout else 0)
             + (1.5 if trend != "flat" else 0) + min(atr_pct, 8) * 0.5)
    tags = []
    if abs(gap) >= 2: tags.append("gap-up" if gap > 0 else "gap-down")
    if rvol >= 1.5: tags.append("high-rvol")
    if breakout: tags.append(f"20d-breakout-{breakout}")
    if rsi >= 70: tags.append("overbought")
    if rsi <= 30: tags.append("oversold")
    return {
        "symbol": symbol, "price": c.r2(last), "change_pct": c.r2((last / prev - 1) * 100),
        "gap_pct": c.r2(gap), "rvol": c.r2(rvol), "rsi": c.r2(rsi), "atr_pct": c.r2(atr_pct),
        "avg_dollar_volume_m": c.r2(dollar_vol / 1e6), "trend": trend, "breakout": breakout,
        "tags": tags, "score": c.r2(score),
    }


def session_fraction(symbol: str, demo: bool) -> float:
    if demo or not c.market_open_now(symbol):
        return 1.0
    mkt = c.market(symbol)
    return 1 - c.minutes_to_close(symbol) / mkt.session_minutes


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbols", nargs="*", help="tickers to scan (default: watchlist, else built-in universe)")
    p.add_argument("--file", help="text file with one ticker per line (or comma separated)")
    p.add_argument("--top", type=int, default=10)
    p.add_argument("--min-price", type=float, default=5)
    p.add_argument("--min-dollar-volume", type=float, default=20, help="minimum 20-day average dollar volume, millions")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()

    symbols = [s.upper() for s in a.symbols]
    if a.file:
        symbols += [t.strip().upper() for t in Path(a.file).read_text().replace(",", "\n").split() if t.strip()]
    symbols = list(dict.fromkeys(symbols)) or c.load_json("watchlist.json", {}).get("symbols") or c.DEFAULT_UNIVERSE

    data = c.daily_bars_many(symbols, a.demo)
    frac = session_fraction(symbols[0], a.demo)
    results, skipped = [], []
    for s in symbols:
        if s not in data:
            skipped.append(f"{s}: no data")
            continue
        try:
            r = analyse(s, data[s], frac)
        except Exception as e:  # noqa: BLE001
            skipped.append(f"{s}: {e}")
            continue
        if r is None:
            skipped.append(f"{s}: under 60 days of history")
        elif r["price"] < a.min_price * (200 if c.market(s).currency == "KRW" else 1):
            skipped.append(f"{s}: price under minimum")
        elif c.market(s).currency == "USD" and r["avg_dollar_volume_m"] < a.min_dollar_volume:
            skipped.append(f"{s}: illiquid (${r['avg_dollar_volume_m']}M/day)")
        else:
            results.append(r)
    results.sort(key=lambda r: r["score"], reverse=True)
    out = {"scanned": len(symbols), "matched": len(results), "time": c.now_str(),
           "rvol_basis": "full day" if frac >= 1 else f"time-adjusted ({frac:.0%} of session elapsed)",
           "top": results[: a.top], "all": results, "skipped": skipped}
    c.save_json("last_scan.json", out)
    if a.json:
        c.emit({k: v for k, v in out.items() if k != "all"}, True)
        return
    print(f"Chart Scanner  {len(results)} of {len(symbols)} symbols passed filters  {out['time']}  (RVOL {out['rvol_basis']})")
    print(f"{'SYM':10} {'PRICE':>10} {'CHG%':>6} {'GAP%':>6} {'RVOL':>5} {'RSI':>5} {'ATR%':>5} TREND SCORE  TAGS")
    for r in out["top"]:
        print(f"{r['symbol']:10} {r['price']:>10} {r['change_pct']:>6} {r['gap_pct']:>6} {r['rvol']:>5} {r['rsi']:>5} {r['atr_pct']:>5} {r['trend']:5} {r['score']:>5}  {','.join(r['tags'])}")
    if skipped:
        print(f"skipped {len(skipped)}: " + "; ".join(skipped[:8]) + (" ..." if len(skipped) > 8 else ""))


if __name__ == "__main__":
    main()
