#!/usr/bin/env python3
"""Risk Manager: the rules every trade must pass before an order goes out.

Rules live in ~/.trader-skill/risk.json. `check` approves or blocks a proposed
trade; `status` shows today's P&L against the daily loss limit.
Times are the exchange's local time (New York for US, Seoul for .KS/.KQ).
"""
import argparse
import common as c

DEFAULT_RULES = {
    "account_size": 25_000,
    "risk_per_trade_pct": 1.0,
    "daily_loss_limit_pct": 3.0,
    "max_open_positions": 3,
    "max_position_pct": 25.0,
    "min_reward_risk": 1.5,
    "max_trades_per_day": 6,
    "no_trade_minutes_after_open": 15,
    "no_new_trades_minutes_before_close": 30,
}


def load_rules():
    return {**DEFAULT_RULES, **c.load_json("risk.json", {})}


def today_stats():
    led = c.load_json("paper_ledger.json", {"trades": [], "positions": {}})
    def is_today(t, key):  # compare in each symbol's own exchange date
        return str(t.get(key, ""))[:10] == str(c.now_in(c.market(t.get("symbol", ""))).date())
    closed_today = [t for t in led["trades"] if is_today(t, "closed_at")]
    opened_today = [t for t in led["trades"] if is_today(t, "opened_at")]
    open_today = [p for p in led["positions"].values() if is_today(p, "opened_at")]
    return {"realized_pnl": round(sum(t.get("pnl", 0) for t in closed_today), 2),
            "trades_today": len(opened_today) + len(open_today), "open_positions": len(led["positions"])}


def check(entry, stop, target, shares, at_time=None, symbol=""):
    r = load_rules()
    s = today_stats()
    reasons, warnings = [], []
    if shares <= 0:
        reasons.append("position size is 0 shares")
    risk = abs(entry - stop) * shares
    budget = r["account_size"] * r["risk_per_trade_pct"] / 100
    if risk > budget * 1.02:
        reasons.append(f"risk {c.money(risk, symbol)} is over the {r['risk_per_trade_pct']}% per-trade budget ({c.money(budget, symbol)})")
    if entry * shares > r["account_size"] * r["max_position_pct"] / 100 * 1.001:
        reasons.append(f"position {c.money(entry * shares, symbol)} is over {r['max_position_pct']}% of the account")
    if target is not None and entry != stop:
        rr = abs(target - entry) / abs(entry - stop)
        if rr < r["min_reward_risk"]:
            reasons.append(f"reward:risk {rr:.2f} is below {r['min_reward_risk']}")
    limit = r["account_size"] * r["daily_loss_limit_pct"] / 100
    if -s["realized_pnl"] >= limit:
        reasons.append(f"daily loss limit hit ({c.money(s['realized_pnl'], symbol)} vs -{c.money(limit, symbol)}): done for today")
    elif -s["realized_pnl"] + risk > limit:
        warnings.append("a stop-out on this trade would breach the daily loss limit")
    if s["open_positions"] >= r["max_open_positions"]:
        reasons.append(f"already {s['open_positions']} open positions (max {int(r['max_open_positions'])})")
    if s["trades_today"] >= r["max_trades_per_day"]:
        reasons.append(f"{s['trades_today']} trades today (max {int(r['max_trades_per_day'])})")
    if at_time:
        mkt = c.market(symbol)
        h, m = map(int, at_time.split(":"))
        now_m = h * 60 + m
        open_m = mkt.open.hour * 60 + mkt.open.minute
        close_m = mkt.close.hour * 60 + mkt.close.minute
        if now_m < open_m or now_m >= close_m:
            reasons.append(f"the {mkt.name} market is closed at {at_time}")
        elif now_m < open_m + r["no_trade_minutes_after_open"]:
            reasons.append(f"too early: no entries in the first {int(r['no_trade_minutes_after_open'])} minutes")
        elif now_m > close_m - r["no_new_trades_minutes_before_close"]:
            reasons.append(f"too late: no new entries in the last {int(r['no_new_trades_minutes_before_close'])} minutes")
    return {"approved": not reasons, "reasons": reasons, "warnings": warnings, "risk": round(risk, 2), "today": s, "rules": r}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--json", action="store_true", default=False)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    ck = sub.add_parser("check", parents=[flags])
    ck.add_argument("--entry", type=float, required=True)
    ck.add_argument("--stop", type=float, required=True)
    ck.add_argument("--target", type=float)
    ck.add_argument("--shares", type=int, required=True)
    ck.add_argument("--time", help="HH:MM exchange time of the entry")
    ck.add_argument("--symbol", default="", help="for market hours and currency")
    sub.add_parser("status", parents=[flags])
    st = sub.add_parser("set", help="set a rule, e.g. set account_size 50000", parents=[flags])
    st.add_argument("key")
    st.add_argument("value", type=float)
    a = p.parse_args()
    if a.cmd == "set":
        if a.key not in DEFAULT_RULES:
            c.fail(f"unknown rule {a.key}; rules: {', '.join(DEFAULT_RULES)}")
        if a.value < 0:
            c.fail("rules must be zero or positive")
        cur = c.load_json("risk.json", {})
        cur[a.key] = a.value
        c.save_json("risk.json", cur)
        out = load_rules()
    elif a.cmd == "status":
        out = {"rules": load_rules(), "today": today_stats()}
    else:
        out = check(a.entry, a.stop, a.target, a.shares, a.time, a.symbol.upper())
    if a.json or a.cmd != "check":
        c.emit(out, True)
        return
    print("APPROVED" if out["approved"] else "BLOCKED", f"(risk {c.money(out['risk'], a.symbol)})")
    for x in out["reasons"]:
        print("  x", x)
    for x in out["warnings"]:
        print("  !", x)


if __name__ == "__main__":
    main()
