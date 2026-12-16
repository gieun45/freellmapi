#!/usr/bin/env python3
"""Exit Planner: stop, targets and a trailing rule for a trade.

Stop methods: an explicit price (--stop), the far side of the opening range
(--method range), or an ATR multiple of 5-minute bars (--method atr).
Targets are R multiples of the risk (default 1R and 2R).
"""
import argparse

import common as c


def flatten_time(symbol):
    mkt = c.market(symbol)
    m = mkt.close.hour * 60 + mkt.close.minute - 5
    return f"{m // 60:02d}:{m % 60:02d} ({mkt.tz.key})"


def plan(entry, stop, side, r_targets=(1.0, 2.0), symbol=""):
    risk = abs(entry - stop)
    if risk <= 0:
        raise ValueError("stop must differ from entry")
    if (side == "long" and stop >= entry) or (side == "short" and stop <= entry):
        raise ValueError(f"a {side} stop must be on the other side of entry {entry}")
    sign = 1 if side == "long" else -1
    targets = [{"r": r, "price": c.r2(entry + sign * r * risk)} for r in r_targets]
    return {
        "side": side, "entry": c.r2(entry), "stop": c.r2(stop), "risk_per_share": c.r2(risk),
        "targets": targets,
        "rules": [
            f"Sell half at {targets[0]['price']} ({targets[0]['r']}R) and move the stop to break-even {c.r2(entry)}.",
            f"Exit the rest at {targets[-1]['price']} ({targets[-1]['r']}R) or on a 5-minute close back through VWAP.",
            f"Flatten everything by {flatten_time(symbol)} if neither level is hit.",
        ],
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbol")
    p.add_argument("--entry", type=float, help="default: latest entry-timer signal or last price")
    p.add_argument("--side", choices=["long", "short"])
    p.add_argument("--stop", type=float)
    p.add_argument("--method", choices=["range", "atr"], default="range")
    p.add_argument("--atr-mult", type=float, default=1.5)
    p.add_argument("--targets", default="1,2", help="comma separated R multiples")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    sym = a.symbol.upper()
    saved = c.load_json(f"entry_{sym}.json", {})
    sig = saved.get("signal") or {}
    side = a.side or sig.get("side") or "long"
    entry = a.entry or sig.get("price")
    df = None
    if entry is None or (a.stop is None):
        df = c.intraday_bars(sym, a.demo, "1m")
    if entry is None:
        entry = float(df["Close"].iloc[-1])
    if a.stop is not None:
        stop = a.stop
    elif a.method == "range":
        rng = c.opening_range(df)
        stop = rng.low if side == "long" else rng.high
        if (side == "long" and stop >= entry) or (side == "short" and stop <= entry):
            a.method = "atr"
    if a.stop is None and a.method == "atr":
        a5 = c.atr(c.resample(df, "5m"))
        stop = entry - a.atr_mult * a5 if side == "long" else entry + a.atr_mult * a5
    try:
        out = {"symbol": sym, **plan(entry, stop, side, [float(x) for x in a.targets.split(",")], sym)}
    except ValueError as e:
        c.fail(str(e))
    c.save_json(f"exit_{sym}.json", out)
    if a.json:
        c.emit(out, True)
        return
    print(f"{sym} {side.upper()}  get in {out['entry']}  stop {out['stop']}  risk/share {out['risk_per_share']}")
    for t in out["targets"]:
        print(f"  target {t['r']}R: {t['price']}")
    for r in out["rules"]:
        print("  -", r)


if __name__ == "__main__":
    main()
