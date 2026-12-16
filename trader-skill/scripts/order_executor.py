#!/usr/bin/env python3
"""Order Executor: places paper orders and manages them until they close.

Default broker is a local paper ledger (~/.trader-skill/paper_ledger.json).
Set ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY to send bracket orders to an
Alpaca *paper* account instead (paper-api.alpaca.markets only).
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


def ledger():
    return c.load_json("paper_ledger.json", {"cash": risk_manager.load_rules()["account_size"], "positions": {}, "trades": [], "orders": []})


def alpaca(method, path, body=None):
    req = urllib.request.Request(ALPACA + path, method=method, data=json.dumps(body).encode() if body else None, headers={
        "APCA-API-KEY-ID": os.environ["ALPACA_API_KEY_ID"], "APCA-API-SECRET-KEY": os.environ["ALPACA_API_SECRET_KEY"], "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read() or b"null")


def use_alpaca():
    return bool(os.environ.get("ALPACA_API_KEY_ID") and os.environ.get("ALPACA_API_SECRET_KEY"))


def last_price(sym, demo):
    return float(c.intraday_bars(sym, demo, "1m")["Close"].iloc[-1])


def open_trade(sym, side, shares, entry, stop, target, note, demo):
    if use_alpaca():
        order = alpaca("POST", "/orders", {
            "symbol": sym, "qty": shares, "side": "buy" if side == "long" else "sell", "type": "market", "time_in_force": "day",
            "order_class": "bracket", "take_profit": {"limit_price": round(target, 2)}, "stop_loss": {"stop_price": round(stop, 2)}})
        return {"broker": "alpaca-paper", "order_id": order.get("id"), "status": order.get("status")}
    led = ledger()
    if sym in led["positions"]:
        c.fail(f"already holding {sym}; close it first")
    fill = entry if entry else last_price(sym, demo)
    tid = uuid.uuid4().hex[:8]
    pos = {"id": tid, "symbol": sym, "side": side, "shares": shares, "entry": round(fill, 2), "stop": stop, "target": target,
           "opened_at": c.now_str(), "note": note}
    led["positions"][sym] = pos
    led["cash"] -= fill * shares if side == "long" else -fill * shares
    led["orders"].append({"id": tid, "time": c.now_str(), "action": "BUY" if side == "long" else "SELL SHORT", "symbol": sym, "shares": shares, "price": round(fill, 2)})
    c.save_json("paper_ledger.json", led)
    return {"broker": "paper", "filled": pos}


def close_trade(led, sym, price, reason):
    pos = led["positions"].pop(sym)
    sign = 1 if pos["side"] == "long" else -1
    pnl = round((price - pos["entry"]) * pos["shares"] * sign, 2)
    risk = abs(pos["entry"] - pos["stop"]) * pos["shares"] if pos.get("stop") else None
    led["cash"] += price * pos["shares"] if pos["side"] == "long" else -price * pos["shares"]
    trade = {**pos, "exit": round(price, 2), "closed_at": c.now_str(), "exit_reason": reason, "pnl": pnl,
             "r_multiple": round(pnl / risk, 2) if risk else None}
    led["trades"].append(trade)
    led["orders"].append({"id": pos["id"], "time": c.now_str(), "action": "SELL" if sign == 1 else "BUY TO COVER", "symbol": sym, "shares": pos["shares"], "price": round(price, 2)})
    return trade


def sync(demo, prices=None):
    """Check every open paper position against its stop and target."""
    led = ledger()
    events = []
    for sym, pos in list(led["positions"].items()):
        px = (prices or {}).get(sym) or last_price(sym, demo)
        long = pos["side"] == "long"
        if pos.get("stop") and ((px <= pos["stop"]) if long else (px >= pos["stop"])):
            events.append(close_trade(led, sym, pos["stop"], "stop"))
        elif pos.get("target") and ((px >= pos["target"]) if long else (px <= pos["target"])):
            events.append(close_trade(led, sym, pos["target"], "target"))
        else:
            pos["last"] = round(px, 2)
            pos["unrealized"] = round((px - pos["entry"]) * pos["shares"] * (1 if long else -1), 2)
    c.save_json("paper_ledger.json", led)
    return {"closed": events, "open": list(led["positions"].values())}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    o = sub.add_parser("open", parents=[flags])
    o.add_argument("symbol")
    o.add_argument("--side", choices=["long", "short"], help="default: side of the saved exit plan, else long")
    o.add_argument("--shares", type=int)
    o.add_argument("--entry", type=float, help="paper fill price (default: last price)")
    o.add_argument("--stop", type=float)
    o.add_argument("--target", type=float)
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
    p.add_argument("--demo", action="store_true", default=False)
    p.add_argument("--json", action="store_true", default=False)
    a = p.parse_args()

    if a.cmd == "open":
        sym = a.symbol.upper()
        plan = c.load_json(f"exit_{sym}.json", {})
        stop = a.stop or plan.get("stop")
        target = a.target or (plan.get("targets") or [{}])[-1].get("price")
        if not stop:
            c.fail("a stop is required (--stop, or run exit_planner.py first)")
        entry = a.entry or plan.get("entry") or last_price(sym, a.demo)
        side = a.side or plan.get("side") or "long"
        if (side == "long" and stop >= entry) or (side == "short" and stop <= entry):
            c.fail(f"stop {stop} is on the wrong side of entry {entry} for a {side}")
        shares = a.shares
        if not shares:
            from position_sizer import size
            r = risk_manager.load_rules()
            shares = size(entry, stop, r["account_size"], r["risk_per_trade_pct"], r["max_position_pct"])["shares"]
        if not a.force:
            verdict = risk_manager.check(entry, stop, target, shares)
            if not verdict["approved"]:
                c.emit({"placed": False, "blocked_by_risk_manager": verdict["reasons"]}, True)
                return
        out = {"placed": True, **open_trade(sym, side, shares, entry, stop, target, a.note, a.demo)}
    elif a.cmd == "close":
        sym = a.symbol.upper()
        if use_alpaca():
            out = alpaca("DELETE", f"/positions/{sym}")
        else:
            led = ledger()
            if sym not in led["positions"]:
                c.fail(f"no open position in {sym}")
            out = close_trade(led, sym, a.price or last_price(sym, a.demo), "manual")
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
        c.save_json("paper_ledger.json", {"cash": risk_manager.load_rules()["account_size"], "positions": {}, "trades": [], "orders": []})
        out = {"reset": True}
    c.emit(out, True)


if __name__ == "__main__":
    main()
