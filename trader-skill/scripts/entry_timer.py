#!/usr/bin/env python3
"""Entry Timer: opening-range breakout timing.

Builds the opening range (default first 15 minutes), then walks the session in
N-minute candles and reports the first candle that closes outside the range,
with optional VWAP and volume confirmation. "Waiting" means no trigger yet.
"""
import argparse

import common as c


def find_entry(df1m, or_minutes=15, candle="5m", need_vwap=True, need_volume=True, side="both"):
    rng = c.opening_range(df1m, or_minutes)
    vw = c.vwap(df1m)
    bars = c.resample(df1m, candle)
    avg_vol = float(bars["Volume"].mean())
    step = c.pd.Timedelta(candle.replace("m", "min"))
    for ts, b in bars.iterrows():
        close_time = ts + step
        if close_time <= rng.end:
            continue
        v_at = float(vw[vw.index < close_time].iloc[-1])
        vol_ok = (not need_volume) or b["Volume"] >= avg_vol
        if side in ("both", "long") and b["Close"] > rng.high and ((not need_vwap) or b["Close"] > v_at) and vol_ok:
            return rng, {"side": "long", "time": close_time, "price": float(b["Close"]), "vwap": v_at, "candle_volume": int(b["Volume"])}
        if side in ("both", "short") and b["Close"] < rng.low and ((not need_vwap) or b["Close"] < v_at) and vol_ok:
            return rng, {"side": "short", "time": close_time, "price": float(b["Close"]), "vwap": v_at, "candle_volume": int(b["Volume"])}
    return rng, None


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbol")
    p.add_argument("--or-minutes", type=int, default=15)
    p.add_argument("--candle", default="5m")
    p.add_argument("--side", choices=["both", "long", "short"], default="both")
    p.add_argument("--no-vwap", action="store_true")
    p.add_argument("--no-volume", action="store_true")
    p.add_argument("--days-back", type=int, default=0, help="0 = latest session")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    sym = a.symbol.upper()
    df = c.intraday_bars(sym, a.demo, "1m", a.days_back)
    rng, sig = find_entry(df, a.or_minutes, a.candle, not a.no_vwap, not a.no_volume, a.side)
    last = float(df["Close"].iloc[-1])
    out = {
        "symbol": sym, "session": str(df.index[0].date()), "last": c.r2(last),
        "opening_range": {"high": c.r2(rng.high), "low": c.r2(rng.low), "width": c.r2(rng.width), "ends": rng.end.strftime("%H:%M")},
        "status": "triggered" if sig else "waiting",
        "signal": None if not sig else {**sig, "time": sig["time"].strftime("%H:%M"), "price": c.r2(sig["price"]), "vwap": c.r2(sig["vwap"])},
    }
    if sig:
        out["suggested_stop"] = c.r2(rng.low if sig["side"] == "long" else rng.high)
    c.save_json(f"entry_{sym}.json", out)
    if a.json:
        c.emit(out, True)
        return
    o = out["opening_range"]
    print(f"{sym} {out['session']}  opening range {o['low']} - {o['high']} (until {o['ends']})  last {out['last']}")
    if sig:
        s = out["signal"]
        print(f"ENTRY {s['side'].upper()}: the {s['time']} candle closed at {s['price']} outside the range (VWAP {s['vwap']}). Suggested stop {out['suggested_stop']}.")
    else:
        print(f"Waiting: no {a.candle} candle has closed outside the range with confirmation yet.")


if __name__ == "__main__":
    main()
