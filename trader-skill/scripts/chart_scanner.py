#!/usr/bin/env python3
"""Chart Scanner: scan a universe of stocks and rank day-trading setups.

Signals per symbol: gap %, relative volume, 20-day breakout, trend
(close > SMA20 > SMA50), RSI(14) and ATR %. A simple score ranks them.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor

import common as c


def analyse(symbol: str, demo: bool):
    df = c.daily_bars(symbol, demo)
    if len(df) < 60:
        return None
    close = df["Close"]
    last, prev = float(close.iloc[-1]), float(close.iloc[-2])
    gap = (float(df["Open"].iloc[-1]) / prev - 1) * 100
    rvol = float(df["Volume"].iloc[-1] / df["Volume"].iloc[-21:-1].mean())
    sma20, sma50 = float(close.tail(20).mean()), float(close.tail(50).mean())
    hi20 = float(df["High"].iloc[-21:-1].max())
    rsi = c.rsi(close)
    atr_pct = c.atr(df) / last * 100
    trend = "up" if last > sma20 > sma50 else "down" if last < sma20 < sma50 else "flat"
    breakout = last > hi20
    score = abs(gap) * 1.5 + min(rvol, 5) * 2 + (3 if breakout else 0) + (1.5 if trend == "up" else 0) + atr_pct * 0.5
    tags = []
    if abs(gap) >= 2: tags.append("gapper")
    if rvol >= 1.5: tags.append("high-rvol")
    if breakout: tags.append("20d-breakout")
    if rsi >= 70: tags.append("overbought")
    if rsi <= 30: tags.append("oversold")
    return {
        "symbol": symbol, "price": c.r2(last), "change_pct": c.r2((last / prev - 1) * 100),
        "gap_pct": c.r2(gap), "rvol": c.r2(rvol), "rsi": c.r2(rsi), "atr_pct": c.r2(atr_pct),
        "trend": trend, "breakout": breakout, "tags": tags, "score": c.r2(score),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbols", nargs="*", help="tickers to scan (default: watchlist, else built-in universe)")
    p.add_argument("--top", type=int, default=10)
    p.add_argument("--min-price", type=float, default=5)
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()

    symbols = [s.upper() for s in a.symbols] or c.load_json("watchlist.json", {}).get("symbols") or c.DEFAULT_UNIVERSE
    results, errors = [], []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for sym, res in zip(symbols, pool.map(lambda s: _safe(s, a.demo, errors), symbols)):
            if res and res["price"] >= a.min_price:
                results.append(res)
    results.sort(key=lambda r: r["score"], reverse=True)
    out = {"scanned": len(symbols), "matched": len(results), "time": c.now_str(), "top": results[: a.top], "all": results, "errors": errors}
    c.save_json("last_scan.json", out)
    if a.json:
        c.emit({k: v for k, v in out.items() if k != "all"}, True)
        return
    print(f"Chart Scanner  {len(results)} of {len(symbols)} symbols  {out['time']}")
    print(f"{'SYM':6} {'PRICE':>9} {'CHG%':>6} {'GAP%':>6} {'RVOL':>5} {'RSI':>5} {'ATR%':>5} TREND SCORE  TAGS")
    for r in out["top"]:
        print(f"{r['symbol']:6} {r['price']:>9} {r['change_pct']:>6} {r['gap_pct']:>6} {r['rvol']:>5} {r['rsi']:>5} {r['atr_pct']:>5} {r['trend']:5} {r['score']:>5}  {','.join(r['tags'])}")
    for e in errors:
        print("skip:", e)


def _safe(sym, demo, errors):
    try:
        return analyse(sym, demo)
    except Exception as e:  # noqa: BLE001
        errors.append(f"{sym}: {e}")
        return None


if __name__ == "__main__":
    main()
