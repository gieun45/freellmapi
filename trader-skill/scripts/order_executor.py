#!/usr/bin/env python3
"""Order Executor: places paper orders and manages them until they close.

Default broker is a local paper ledger (~/.trader-skill/paper_ledger.json).
Set ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY to send bracket orders to an
Alpaca *paper* account instead (paper-api.alpaca.markets only, US stocks).

Paper positions follow the Exit Planner rules on every `sync`:
  * every 1-minute bar since the last check is walked in order (a stop and a
    target touched inside the same bar count as the stop: conservative);
  * at the first target, half is sold and the stop moves to break-even;
  * the rest exits at the final target or the stop;
  * everything is flattened 5 minutes before the close.
Every entry runs through the Risk Manager first unless --force is given.
"""
import argparse
import json
import os
import urllib.request
import uuid

import common as c
import risk_manager

ALPACA = "https://paper-api.alpaca.markets/v2"


def empty_ledger():
    return {"cash": risk_manager.load_rules()["account_size"], "positions": {}, "trades": [], "orders": []}


def ledger():
    return c.load_json("paper_ledger.json", empty_ledger())


def alpaca(method, path, body=None):
    req = urllib.request.Request(ALPACA + path, method=method, data=json.dumps(body).encode() if body else None, headers={
        "APCA-API-KEY-ID": os.environ["ALPACA_API_KEY_ID"], "APCA-API-SECRET-KEY": os.environ["ALPACA_API_SECRET_KEY"],
        "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read() or b"null")


def use_alpaca(sym=""):
    return bool(os.environ.get("ALPACA_API_KEY_ID") and os.environ.get("ALPACA_API_SECRET_KEY")) and c.market(sym).name == "US"


def _order(led, tid, action, sym, shares, price, reason=""):
    led["orders"].append({"id": tid, "time": c.now_str(), "action": action, "symbol": sym, "shares": shares,
                          "price": round(price, 4), "reason": reason})


def open_trade(sym, side, shares, entry, stop, targets, note, demo):
    if use_alpaca(sym):
        order = alpaca("POST", "/orders", {
            "symbol": sym, "qty": shares, "side": "buy" if side == "long" else "sell", "type": "market", "time_in_force": "day",
            "order_class": "bracket", "take_profit": {"limit_price": round(targets[-1], 2)}, "stop_loss": {"stop_price": round(stop, 2)}})
        return {"broker": "alpaca-paper", "order_id": order.get("id"), "status": order.get("status"),
                "note": "Alpaca brackets use the final target only; scale-outs are not mirrored."}
    led = ledger()
    if sym in led["positions"]:
        c.fail(f"already holding {sym}; close it first")
    fill = entry if entry else c.last_price(sym, demo)
    tid = uuid.uuid4().hex[:8]
    mkt = c.market(sym)
    pos = {"id": tid, "symbol": sym, "side": side, "shares": shares, "initial_shares": shares, "entry": round(fill, 4),
           "stop": stop, "initial_stop": stop, "targets": targets, "scaled": False, "realized": 0.0,
           "opened_at": c.now_in(mkt).isoformat(timespec="seconds"), "checked_through": c.now_in(mkt).isoformat(timespec="seconds"),
           "note": note}
    led["positions"][sym] = pos
    sign = 1 if side == "long" else -1
    led["cash"] -= sign * fill * shares
    _order(led, tid, "BUY" if side == "long" else "SELL SHORT", sym, shares, fill, "entry")
    c.save_json("paper_ledger.json", led)
    return {"broker": "paper", "filled": pos}


def _exit(led, pos, shares, price, reason):
    sign = 1 if pos["side"] == "long" else -1
    pnl = (price - pos["entry"]) * shares * sign
    pos["realized"] = round(pos["realized"] + pnl, 4)
    pos["shares"] -= shares
    led["cash"] += sign * price * shares
    _order(led, pos["id"], "SELL" if sign == 1 else "BUY TO COVER", pos["symbol"], shares, price, reason)


def close_trade(led, sym, price, reason):
    pos = led["positions"][sym]
    if pos["shares"] > 0:
        _exit(led, pos, pos["shares"], price, reason)
    led["positions"].pop(sym)
    risk = abs(pos["entry"] - pos["initial_stop"]) * pos["initial_shares"] if pos.get("initial_stop") else None
    trade = {**pos, "exit": round(price, 4), "closed_at": c.now_in(c.market(sym)).isoformat(timespec="seconds"),
             "exit_reason": reason, "pnl": round(pos["realized"], 2), "r_multiple": round(pos["realized"] / risk, 2) if risk else None}
    led["trades"].append(trade)
    return trade


def manage(led, pos, bars, flatten_at):
    """Walk bars in order and apply stop / scale-out / target / end-of-day rules. Returns a closed trade or None."""
    long = pos["side"] == "long"
    sym = pos["symbol"]
    for ts, b in bars.iterrows():
        hi, lo = float(b["High"]), float(b["Low"])
        stop_hit = lo <= pos["stop"] if long else hi >= pos["stop"]
        if stop_hit:
            return close_trade(led, sym, pos["stop"], "stop" if not pos["scaled"] else "break-even stop")
        if not pos["scaled"] and len(pos["targets"]) > 1:
            t1 = pos["targets"][0]
            if (hi >= t1) if long else (lo <= t1):
                half = pos["shares"] // 2
                if half > 0:
                    _exit(led, pos, half, t1, "first target (half)")
                pos["scaled"] = True
                pos["stop"] = pos["entry"]
        tf = pos["targets"][-1]
        if (hi >= tf) if long else (lo <= tf):
            return close_trade(led, sym, tf, "target")
        if flatten_at is not None and ts >= flatten_at:
            return close_trade(led, sym, float(b["Close"]), "end of day")
        pos["checked_through"] = ts.isoformat()
        pos["last"] = round(float(b["Close"]), 4)
    return None


def sync(demo):
    led = ledger()
    events = []
    for sym, pos in list(led["positions"].items()):
        mkt = c.market(sym)
        if demo:
            px = c.last_price(sym, demo)
            bars = c.pd.DataFrame({"High": [px], "Low": [px], "Close": [px]}, index=[c.pd.Timestamp(c.now_in(mkt))])
            flatten = None
        else:
            df = c.intraday_bars(sym, False, "1m")
            since = c.pd.Timestamp(pos.get("checked_through") or pos["opened_at"])
            bars = df[df.index >= since]
            day = df.index[0].normalize()
            flatten = day + c.pd.Timedelta(hours=mkt.close.hour, minutes=mkt.close.minute - 5)
            if since.date() < df.index[-1].date():  # carried overnight: flatten at the open
                flatten = df.index[0]
        closed = manage(led, pos, bars, flatten)
        if closed:
            events.append(closed)
        else:
            sign = 1 if pos["side"] == "long" else -1
            px = pos.get("last", pos["entry"])
            pos["unrealized"] = round((px - pos["entry"]) * pos["shares"] * sign + pos["realized"], 2)
    c.save_json("paper_ledger.json", led)
    return {"closed": events, "open": list(led["positions"].values())}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--demo", action="store_true", default=False)
    p.add_argument("--json", action="store_true", default=False)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    o = sub.add_parser("open", parents=[flags])
    o.add_argument("symbol")
    o.add_argument("--side", choices=["long", "short"], help="default: side of the saved exit plan, else long")
    o.add_argument("--shares", type=int)
    o.add_argument("--entry", type=float, help="paper fill price (default: plan entry, else last price)")
    o.add_argument("--stop", type=float)
    o.add_argument("--target", type=float, action="append", help="repeat for several targets (default: plan targets)")
    o.add_argument("--note", default="")
    o.add_argument("--force", action="store_true", help="skip the risk check")
    cl = sub.add_parser("close", parents=[flags])
    cl.add_argument("symbol")
    cl.add_argument("--price", type=float)
    sub.add_parser("sync", parents=[flags])
    sub.add_parser("positions", parents=[flags])
    sub.add_parser("orders", parents=[flags])
    rs = sub.add_parser("reset", parents=[flags])
    rs.add_argument("--yes", action="store_true")
    a = p.parse_args()

    if a.cmd == "open":
        sym = a.symbol.upper()
        plan = c.load_json(f"exit_{sym}.json", {})
        stop = a.stop or plan.get("stop")
        targets = a.target or [t["price"] for t in plan.get("targets", [])]
        if not stop:
            c.fail("a stop is required (--stop, or run exit_planner.py first)")
        if not targets:
            c.fail("a target is required (--target, or run exit_planner.py first)")
        entry = a.entry or plan.get("entry") or c.last_price(sym, a.demo)
        side = a.side or plan.get("side") or "long"
        if (side == "long" and (stop >= entry or min(targets) <= entry)) or (side == "short" and (stop <= entry or max(targets) >= entry)):
            c.fail(f"stop {stop} / targets {targets} are on the wrong side of entry {entry} for a {side}")
        targets = sorted(targets, reverse=(side == "short"))
        shares = a.shares
        if not shares:
            from position_sizer import size
            r = risk_manager.load_rules()
            shares = size(entry, stop, r["account_size"], r["risk_per_trade_pct"], r["max_position_pct"])["shares"]
        if shares <= 0:
            c.fail("position size is 0 shares: the stop is too wide for the risk budget")
        if not a.force:
            at = None if a.demo else c.now_in(c.market(sym)).strftime("%H:%M")
            verdict = risk_manager.check(entry, stop, targets[-1], shares, at, sym)
            if not verdict["approved"]:
                c.emit({"placed": False, "blocked_by_risk_manager": verdict["reasons"]}, True)
                return
        out = {"placed": True, **open_trade(sym, side, shares, entry, stop, targets, a.note, a.demo)}
    elif a.cmd == "close":
        sym = a.symbol.upper()
        if use_alpaca(sym):
            out = alpaca("DELETE", f"/positions/{sym}")
        else:
            led = ledger()
            if sym not in led["positions"]:
                c.fail(f"no open position in {sym}")
            out = close_trade(led, sym, a.price or c.last_price(sym, a.demo), "manual")
            c.save_json("paper_ledger.json", led)
    elif a.cmd == "sync":
        out = {"positions": alpaca("GET", "/positions")} if use_alpaca() else sync(a.demo)
    elif a.cmd == "positions":
        out = alpaca("GET", "/positions") if use_alpaca() else ledger()["positions"]
    elif a.cmd == "orders":
        out = alpaca("GET", "/orders?status=all&limit=50") if use_alpaca() else ledger()["orders"][-50:]
    else:
        if not a.yes:
            c.fail("reset wipes the paper ledger; add --yes to confirm")
        c.save_json("paper_ledger.json", empty_ledger())
        out = {"reset": True}
    c.emit(out, True)


if __name__ == "__main__":
    main()
