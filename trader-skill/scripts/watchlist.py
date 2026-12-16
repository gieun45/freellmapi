#!/usr/bin/env python3
"""Watchlist: the short list of tickers the other skills work from."""
import argparse

import common as c


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    for name in ("add", "remove"):
        s = sub.add_parser(name, parents=[flags])
        s.add_argument("symbols", nargs="+")
    sub.add_parser("list", parents=[flags])
    fs = sub.add_parser("from-scan", help="replace the list with the top N of the last Chart Scanner run", parents=[flags])
    fs.add_argument("--top", type=int, default=5)
    sub.add_parser("quotes", parents=[flags])
    p.add_argument("--demo", action="store_true", default=False)
    p.add_argument("--json", action="store_true", default=False)
    a = p.parse_args()
    wl = c.load_json("watchlist.json", {"symbols": []})
    syms = wl["symbols"]
    if a.cmd == "add":
        syms += [s.upper() for s in a.symbols if s.upper() not in syms]
    elif a.cmd == "remove":
        syms[:] = [s for s in syms if s not in {x.upper() for x in a.symbols}]
    elif a.cmd == "from-scan":
        scan = c.load_json("last_scan.json", {})
        if not scan.get("top"):
            c.fail("no scan saved yet; run chart_scanner.py first")
        syms[:] = [r["symbol"] for r in scan["top"][: a.top]]
    if a.cmd in ("add", "remove", "from-scan"):
        c.save_json("watchlist.json", wl)
    if a.cmd == "quotes":
        rows = []
        for s in syms:
            d = c.daily_bars(s, a.demo, 30)
            last, prev = float(d["Close"].iloc[-1]), float(d["Close"].iloc[-2])
            rows.append({"symbol": s, "price": c.r2(last), "change_pct": c.r2((last / prev - 1) * 100)})
        c.emit(rows if a.json else [f"{r['symbol']:6} {r['price']:>9} {r['change_pct']:>6}%" for r in rows], a.json)
    else:
        c.emit(wl if a.json else (syms or ["(empty)"]), a.json)


if __name__ == "__main__":
    main()
