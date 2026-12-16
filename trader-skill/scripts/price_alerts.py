#!/usr/bin/env python3
"""Price Alerts: tell me when a level breaks.

Alert kinds: above PRICE, below PRICE, range-break (opening range), and
rvol RATIO (relative volume). `check` returns alerts that fired and removes
one-shot alerts that did.
"""
import argparse
import uuid

import common as c


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    ad = sub.add_parser("add", parents=[flags])
    ad.add_argument("symbol")
    ad.add_argument("kind", choices=["above", "below", "range-break", "rvol"])
    ad.add_argument("value", type=float, nargs="?")
    ad.add_argument("--note", default="")
    sub.add_parser("list", parents=[flags])
    rm = sub.add_parser("remove", parents=[flags])
    rm.add_argument("id")
    sub.add_parser("check", parents=[flags])
    p.add_argument("--demo", action="store_true", default=False)
    p.add_argument("--json", action="store_true", default=False)
    a = p.parse_args()
    alerts = c.load_json("alerts.json", [])
    if a.cmd == "add":
        if a.kind != "range-break" and a.value is None:
            c.fail(f"{a.kind} needs a value")
        al = {"id": uuid.uuid4().hex[:6], "symbol": a.symbol.upper(), "kind": a.kind, "value": a.value, "note": a.note, "created": c.now_str()}
        alerts.append(al)
        c.save_json("alerts.json", alerts)
        c.emit(al, True)
        return
    if a.cmd == "remove":
        alerts = [x for x in alerts if x["id"] != a.id]
        c.save_json("alerts.json", alerts)
    if a.cmd in ("list", "remove"):
        c.emit(alerts, True)
        return
    fired, keep, cache = [], [], {}
    for al in alerts:
        sym = al["symbol"]
        if sym not in cache:
            cache[sym] = c.intraday_bars(sym, a.demo, "1m")
        df = cache[sym]
        px = float(df["Close"].iloc[-1])
        hit, msg = False, ""
        if al["kind"] == "above" and px >= al["value"]:
            hit, msg = True, f"{sym} is at {px:.2f}, above {al['value']}"
        elif al["kind"] == "below" and px <= al["value"]:
            hit, msg = True, f"{sym} is at {px:.2f}, below {al['value']}"
        elif al["kind"] == "range-break":
            rng = c.opening_range(df)
            if df.index[-1] >= rng.end and (px > rng.high or px < rng.low):
                hit, msg = True, f"{sym} broke its opening range {rng.low:.2f}-{rng.high:.2f} (now {px:.2f})"
        elif al["kind"] == "rvol":
            d = c.daily_bars(sym, a.demo, 30)
            rv = float(df["Volume"].sum() / d["Volume"].iloc[-21:-1].mean())
            if rv >= al["value"]:
                hit, msg = True, f"{sym} relative volume {rv:.2f}x"
        if hit:
            fired.append({**al, "price": c.r2(px), "message": msg, "fired": c.now_str()})
        else:
            keep.append(al)
    c.save_json("alerts.json", keep)
    hist = c.load_json("alerts_fired.json", [])
    c.save_json("alerts_fired.json", (hist + fired)[-200:])
    c.emit(fired if a.json else ([f["message"] for f in fired] or ["no alerts fired"]), a.json)


if __name__ == "__main__":
    main()
