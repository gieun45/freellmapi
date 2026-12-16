#!/usr/bin/env python3
"""Sector Pulse: which parts of the market money is moving into today.

Ranks the SPDR sector ETFs (plus semiconductors) by 1-day, 5-day and 20-day
return and by relative strength versus SPY, then tells you whether a ticker is
swimming with or against its sector. Korean mode (--kr) uses KODEX sector ETFs
against KOSPI 200.
"""
import argparse

import common as c

US_SECTORS = {
    "XLK": "Technology", "SMH": "Semiconductors", "XLC": "Communication", "XLY": "Consumer Discretionary",
    "XLF": "Financials", "XLV": "Health Care", "XLI": "Industrials", "XLE": "Energy", "XLB": "Materials",
    "XLP": "Consumer Staples", "XLU": "Utilities", "XLRE": "Real Estate",
}
KR_SECTORS = {  # KODEX sector ETFs
    "091160.KS": "반도체", "091170.KS": "은행", "117700.KS": "건설", "091180.KS": "자동차",
    "117460.KS": "에너지화학", "102970.KS": "증권", "244580.KS": "바이오",
}
SYMBOL_SECTOR = {  # common day-trading names; anything else: pass --sector
    "AAPL": "XLK", "MSFT": "XLK", "NVDA": "SMH", "AMD": "SMH", "AVGO": "SMH", "MU": "SMH", "INTC": "SMH", "ARM": "SMH", "SMCI": "SMH",
    "GOOGL": "XLC", "META": "XLC", "NFLX": "XLC", "DIS": "XLC", "TSLA": "XLY", "AMZN": "XLY", "NKE": "XLY", "UBER": "XLY", "RIVN": "XLY", "SHOP": "XLK",
    "JPM": "XLF", "COIN": "XLF", "HOOD": "XLF", "SOFI": "XLF", "PYPL": "XLF", "MSTR": "XLK", "PLTR": "XLK", "CRM": "XLK", "SNOW": "XLK",
    "XOM": "XLE", "BA": "XLI",
    "005930.KS": "091160.KS", "000660.KS": "091160.KS", "105560.KS": "091170.KS", "005380.KS": "091180.KS", "000270.KS": "091180.KS",
}


def ret(df, n):
    if len(df) <= n:
        return None
    return (float(df["Close"].iloc[-1]) / float(df["Close"].iloc[-1 - n]) - 1) * 100


def pulse(kr, demo):
    sectors = KR_SECTORS if kr else US_SECTORS
    bench = "069500.KS" if kr else "SPY"
    data = c.daily_bars_many(list(sectors) + [bench], demo, 60)
    if bench not in data:
        raise ValueError(f"no data for benchmark {bench}")
    b = data[bench]
    b1, b5, b20 = ret(b, 1), ret(b, 5), ret(b, 20)
    rows = []
    for etf, name in sectors.items():
        if etf not in data:
            continue
        df = data[etf]
        r1, r5, r20 = ret(df, 1), ret(df, 5), ret(df, 20)
        rs = {"1d": c.r2(r1 - b1), "5d": c.r2(r5 - b5), "20d": c.r2(r20 - b20)}
        # blend: today matters most for a day trader, the month gives the trend
        score = 0.5 * rs["1d"] + 0.3 * rs["5d"] + 0.2 * rs["20d"]
        trend = "leading" if rs["5d"] > 0 and rs["20d"] > 0 else "lagging" if rs["5d"] < 0 and rs["20d"] < 0 else "turning up" if rs["5d"] > 0 else "turning down"
        rows.append({"etf": etf, "sector": name, "1d_pct": c.r2(r1), "5d_pct": c.r2(r5), "20d_pct": c.r2(r20), "rs_vs_benchmark": rs, "score": c.r2(score), "trend": trend})
    rows.sort(key=lambda r: r["score"], reverse=True)
    breadth = sum(1 for r in rows if r["1d_pct"] > 0)
    return {"benchmark": bench, "benchmark_1d_pct": c.r2(b1), "benchmark_5d_pct": c.r2(b5), "advancing_sectors": breadth, "sectors": rows,
            "risk_mode": "risk-on" if any(r["etf"] in ("XLK", "SMH", "XLY", "091160.KS") for r in rows[:3]) and breadth > len(rows) / 2
            else "risk-off" if any(r["etf"] in ("XLU", "XLP", "XLV") for r in rows[:3]) else "mixed"}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbols", nargs="*", help="tickers to place in their sector (default: watchlist)")
    p.add_argument("--kr", action="store_true", help="Korean sectors (KODEX ETFs vs KOSPI 200)")
    p.add_argument("--sector", help="sector ETF to use for the given symbols, e.g. XLK")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    syms = [s.upper() for s in a.symbols] or (c.load_json("watchlist.json", {}).get("symbols") or [])
    kr = a.kr or (syms and all(c.market(s).name == "KR" for s in syms))
    out = pulse(kr, a.demo)
    rank = {r["etf"]: i + 1 for i, r in enumerate(out["sectors"])}
    placed = []
    for s in syms:
        etf = (a.sector.upper() if a.sector else None) or SYMBOL_SECTOR.get(s)
        if not etf or etf not in rank:
            placed.append({"symbol": s, "sector": None, "note": "sector unknown: pass --sector ETF"})
            continue
        sec = next(r for r in out["sectors"] if r["etf"] == etf)
        try:
            d = c.daily_bars(s, a.demo, 30)
            r1 = ret(d, 1)
            vs = c.r2(r1 - sec["1d_pct"])
        except Exception:  # noqa: BLE001
            r1, vs = None, None
        tail = {"leading": "with a leading sector", "lagging": "against a lagging sector",
                "turning up": "in a sector turning up", "turning down": "in a sector turning down"}[sec["trend"]]
        if vs is not None:
            tail += "; stronger than its sector today" if vs > 0 else "; weaker than its sector today"
        placed.append({"symbol": s, "sector": sec["sector"], "etf": etf, "sector_rank": rank[etf], "of": len(rank),
                       "symbol_1d_pct": c.r2(r1), "vs_sector_1d": vs, "note": tail})
    out["symbols"] = placed
    c.save_json("last_sectors.json", out)
    if a.json:
        c.emit(out, True)
        return
    print(f"Sector Pulse  vs {out['benchmark']} ({out['benchmark_1d_pct']:+}% today, {out['benchmark_5d_pct']:+}% 5d)  "
          f"{out['advancing_sectors']}/{len(out['sectors'])} sectors up  -> {out['risk_mode']}")
    print(f"{'#':>2} {'ETF':10} {'SECTOR':22} {'1D%':>6} {'5D%':>6} {'20D%':>6}  RS 1D/5D/20D        TREND")
    for i, r in enumerate(out["sectors"], 1):
        rs = r["rs_vs_benchmark"]
        print(f"{i:>2} {r['etf']:10} {r['sector']:22} {r['1d_pct']:>6} {r['5d_pct']:>6} {r['20d_pct']:>6}  {rs['1d']:+.2f}/{rs['5d']:+.2f}/{rs['20d']:+.2f}  {r['trend']}")
    for s in placed:
        if s.get("sector"):
            print(f"  {s['symbol']}: {s['sector']} is #{s['sector_rank']} of {s['of']}; {s['symbol']} {s['symbol_1d_pct']:+}% vs its sector {s['vs_sector_1d']:+} today, {s['note']}.")
        else:
            print(f"  {s['symbol']}: {s['note']}")


if __name__ == "__main__":
    main()
