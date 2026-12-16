#!/usr/bin/env python3
"""Entry Timer: opening-range breakout timing.

Builds the opening range (default first 15 minutes), then walks the session in
N-minute candles and reports the first *completed* candle that closes outside
the range, confirmed by VWAP and by volume above the median of the candles
before it (no look-ahead). "Waiting" means no trigger yet.
"""
import argparse

import common as c


def completed_candles(df1m, candle):
    bars = c.resample(df1m, candle)
    step = c._step(candle)
    data_end = df1m.index[-1] + c.pd.Timedelta(minutes=1)
    return bars[bars.index + step <= data_end], step


def find_entry(df1m, or_minutes=15, candle="5m", need_vwap=True, need_volume=True, side="both", max_range_atr=None):
    rng = c.opening_range(df1m, or_minutes)
    vw = c.vwap(df1m)
    bars, step = completed_candles(df1m, candle)
    seen_vol = []
    for ts, b in bars.iterrows():
        close_time = ts + step
        if close_time <= rng.end:
            seen_vol.append(float(b["Volume"]))
            continue
        v_at = float(vw[vw.index < close_time].iloc[-1])
        base = float(c.np.median(seen_vol)) if seen_vol else 0.0
        vol_ok = (not need_volume) or b["Volume"] >= base
        seen_vol.append(float(b["Volume"]))
        long_ok = side in ("both", "long") and b["Close"] > rng.high and ((not need_vwap) or b["Close"] > v_at) and vol_ok
        short_ok = side in ("both", "short") and b["Close"] < rng.low and ((not need_vwap) or b["Close"] < v_at) and vol_ok
        if long_ok or short_ok:
            return rng, {"side": "long" if long_ok else "short", "time": close_time, "price": float(b["Close"]),
                         "vwap": v_at, "candle_volume": int(b["Volume"]), "volume_vs_median": c.r2(b["Volume"] / base) if base else None}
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
    daily_atr = None
    try:
        daily_atr = c.atr(c.daily_bars(sym, a.demo, 60))
    except Exception:  # noqa: BLE001
        pass
    status = "triggered" if sig else ("forming" if not rng.complete else "waiting")
    out = {
        "symbol": sym, "market": c.market(sym).name, "session": str(df.index[0].date()), "last": c.r2(last),
        "data_through": df.index[-1].strftime("%H:%M"),
        "opening_range": {"high": c.r2(rng.high), "low": c.r2(rng.low), "width": c.r2(rng.width), "ends": rng.end.strftime("%H:%M"),
                          "width_vs_daily_atr": c.r2(rng.width / daily_atr) if daily_atr else None},
        "status": status,
        "signal": None if not sig else {**sig, "time": sig["time"].strftime("%H:%M"), "price": c.r2(sig["price"]), "vwap": c.r2(sig["vwap"])},
    }
    warnings = []
    if daily_atr and rng.width > 0.6 * daily_atr:
        warnings.append("the opening range is already over 60% of a normal day's range: a breakout has less room to run")
    if sig:
        out["suggested_stop"] = c.r2(rng.low if sig["side"] == "long" else rng.high)
        out["minutes_to_close"] = c.hhmm_to_minutes_left(sym, out["signal"]["time"])
    out["warnings"] = warnings
    c.save_json(f"entry_{sym}.json", out)
    if a.json:
        c.emit(out, True)
        return
    o = out["opening_range"]
    print(f"{sym} {out['session']}  opening range {o['low']} - {o['high']} (until {o['ends']})  last {out['last']} at {out['data_through']}")
    if sig:
        s = out["signal"]
        print(f"ENTRY {s['side'].upper()}: the {s['time']} candle closed at {s['price']} outside the range "
              f"(VWAP {s['vwap']}, volume {s['volume_vs_median']}x median). Suggested stop {out['suggested_stop']}.")
    elif status == "forming":
        print(f"The opening range is still forming until {o['ends']}.")
    else:
        print(f"Waiting: no completed {a.candle} candle has closed outside the range with confirmation yet.")
    for w in warnings:
        print("  !", w)


if __name__ == "__main__":
    main()
