#!/usr/bin/env python3
"""Position Sizer: how many shares so a stop-out costs exactly your planned risk."""
import argparse
import math

import common as c
from risk_manager import load_rules


def size(entry, stop, account, risk_pct, max_pos_pct):
    per_share = abs(entry - stop)
    if per_share <= 0:
        raise ValueError("stop must differ from entry")
    risk_dollars = account * risk_pct / 100
    by_risk = math.floor(risk_dollars / per_share)
    by_cap = math.floor(account * max_pos_pct / 100 / entry)
    shares = max(0, min(by_risk, by_cap))
    return {
        "shares": shares, "risk_per_share": c.r2(per_share), "planned_risk": c.r2(risk_dollars),
        "actual_risk": c.r2(shares * per_share), "position_value": c.r2(shares * entry),
        "limited_by": "position cap" if by_cap < by_risk else "risk",
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--entry", type=float, required=True)
    p.add_argument("--stop", type=float, required=True)
    p.add_argument("--account", type=float)
    p.add_argument("--risk-pct", type=float)
    p.add_argument("--symbol", default="", help="for currency formatting")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    rules = load_rules()
    out = size(a.entry, a.stop, a.account or rules["account_size"], a.risk_pct or rules["risk_per_trade_pct"], rules["max_position_pct"])
    if a.json:
        c.emit(out, True)
    else:
        m = lambda v: c.money(v, a.symbol)
        print(f"Buy {out['shares']} shares ({m(out['position_value'])}). A stop-out loses {m(out['actual_risk'])} "
              f"(plan {m(out['planned_risk'])}, {out['risk_per_share']}/share, limited by {out['limited_by']}).")


if __name__ == "__main__":
    main()
