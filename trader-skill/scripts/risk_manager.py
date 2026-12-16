#!/usr/bin/env python3
"""Risk Manager: the rules every trade must pass before an order goes out.

Rules live in ~/.trader-skill/risk.json. `check` approves or blocks a proposed
trade; `status` shows today's P&L against the daily loss limit.
"""
import argparse
from datetime import date

import common as c

DEFAULT_RULES = {
    "account_size": 25_000,
    "risk_per_trade_pct": 1.0,
    "daily_loss_limit_pct": 3.0,
    "max_open_positions": 3,
    "max_position_pct": 25.0,
    "min_reward_risk": 1.5,
    "max_trades_per_day": 6,
    "no_trade_before": "09:45",
    "no_new_trades_after": "15:30",
}


def load_rules():
    return {**DEFAULT_RULES, **c.load_json("risk.json", {})}


def today_stats():
    led = c.load_json("paper_ledger.json", {"trades": [], "positions": {}})
    today = str(date.today())
    closed = [t for t in led["trades"] if str(t.get("closed_at", ""))[:10] == today]
    opened = [t for t in led["trades"] if str(t.get("opened_at", ""))[:10] == today]
    return {"realized_pnl": round(sum(t.get("pnl", 0) for t in closed), 2), "trades_today": len(opened) + len(led["positions"]) , "open_positions": len(led["positions"])}


def check(entry, stop, target, shares, at_time=None):
    r = load_rules()
    s = today_stats()
    reasons, warnings = [], []
    risk = abs(entry - stop) * shares
    if risk > r["account_size"] * r["risk_per_trade_pct"] / 100 * 1.05:
        reasons.append(f"risk ${risk:,.2f} is over the {r['risk_per_trade_pct']}% per-trade limit")
    if entry * shares > r["account_size"] * r["max_position_pct"] / 100 * 1.001:
        reasons.append(f"position ${entry*shares:,.2f} is over {r['max_position_pct']}% of the account")
    if target is not None:
        rr = abs(target - entry) / abs(entry - stop)
        if rr < r["min_reward_risk"]:
            reasons.append(f"reward:risk {rr:.2f} is below {r['min_reward_risk']}")
    limit = r["account_size"] * r["daily_loss_limit_pct"] / 100
    if -s["realized_pnl"] >= limit:
        reasons.append(f"daily loss limit hit (${s['realized_pnl']:,.2f} vs -${limit:,.2f}); done for today")
    elif -s["realized_pnl"] + risk > limit:
        warnings.append("a stop-out on this trade would breach the daily loss limit")
    if s["open_positions"] >= r["max_open_positions"]:
        reasons.append(f"already {s['open_positions']} open positions (max {r['max_open_positions']})")
    if s["trades_today"] >= r["max_trades_per_day"]:
        reasons.append(f"{s['trades_today']} trades today (max {r['max_trades_per_day']})")
    if at_time:
        if at_time < r["no_trade_before"]:
            reasons.append(f"too early: no entries before {r['no_trade_before']}")
        if at_time > r["no_new_trades_after"]:
            reasons.append(f"too late: no new entries after {r['no_new_trades_after']}")
    return {"approved": not reasons, "reasons": reasons, "warnings": warnings, "risk_dollars": round(risk, 2), "today": s, "rules": r}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    ck = sub.add_parser("check", parents=[flags])
    ck.add_argument("--entry", type=float, required=True)
    ck.add_argument("--stop", type=float, required=True)
    ck.add_argument("--target", type=float)
    ck.add_argument("--shares", type=int, required=True)
    ck.add_argument("--time", help="HH:MM of the entry")
    sub.add_parser("status", parents=[flags])
    st = sub.add_parser("set", help="set a rule, e.g. set account_size 50000", parents=[flags])
    st.add_argument("key")
    st.add_argument("value")
    p.add_argument("--json", action="store_true", default=False)
    a = p.parse_args()
    if a.cmd == "set":
        if a.key not in DEFAULT_RULES:
            c.fail(f"unknown rule {a.key}; rules: {', '.join(DEFAULT_RULES)}")
        cur = c.load_json("risk.json", {})
        cur[a.key] = a.value if isinstance(DEFAULT_RULES[a.key], str) else float(a.value)
        c.save_json("risk.json", cur)
        out = load_rules()
    elif a.cmd == "status":
        out = {"rules": load_rules(), "today": today_stats()}
    else:
        out = check(a.entry, a.stop, a.target, a.shares, a.time)
    if a.json or a.cmd != "check":
        c.emit(out, True)
        return
    print("APPROVED" if out["approved"] else "BLOCKED", f"(risk ${out['risk_dollars']:,})")
    for x in out["reasons"]:
        print("  x", x)
    for x in out["warnings"]:
        print("  !", x)


if __name__ == "__main__":
    main()
