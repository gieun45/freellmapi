#!/usr/bin/env python3
"""Trade Journal: what your closed trades actually say about your edge."""
import argparse
from collections import defaultdict

import common as c


def stats(trades):
    if not trades:
        return {"trades": 0}
    wins = [t for t in trades if t["pnl"] > 0]
    losses = [t for t in trades if t["pnl"] <= 0]
    gross_win = sum(t["pnl"] for t in wins)
    gross_loss = -sum(t["pnl"] for t in losses)
    rs = [t["r_multiple"] for t in trades if t.get("r_multiple") is not None]
    equity, peak, dd = 0.0, 0.0, 0.0
    curve = []
    for t in trades:
        equity += t["pnl"]
        peak = max(peak, equity)
        dd = min(dd, equity - peak)
        curve.append(round(equity, 2))
    by_sym = defaultdict(float)
    for t in trades:
        by_sym[t["symbol"]] += t["pnl"]
    return {
        "trades": len(trades), "win_rate_pct": c.r2(len(wins) / len(trades) * 100),
        "net_pnl": c.r2(sum(t["pnl"] for t in trades)), "avg_win": c.r2(gross_win / len(wins)) if wins else 0,
        "avg_loss": c.r2(-gross_loss / len(losses)) if losses else 0,
        "profit_factor": c.r2(gross_win / gross_loss) if gross_loss else None,
        "avg_r": c.r2(sum(rs) / len(rs)) if rs else None, "max_drawdown": c.r2(dd),
        "expectancy": c.r2(sum(t["pnl"] for t in trades) / len(trades)),
        "needed_win_rate_pct": c.r2(abs(gross_loss / len(losses)) / (gross_win / len(wins) + gross_loss / len(losses)) * 100) if wins and losses else None,
        "by_exit": {k: sum(1 for t in trades if t.get("exit_reason") == k) for k in sorted({t.get("exit_reason", "?") for t in trades})},
        "by_symbol": {k: c.r2(v) for k, v in sorted(by_sym.items(), key=lambda x: -x[1])},
        "equity_curve": curve,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    flags = c.shared_flags()
    sub.add_parser("stats", parents=[flags])
    ls = sub.add_parser("list", parents=[flags])
    ls.add_argument("--last", type=int, default=20)
    nt = sub.add_parser("note", parents=[flags])
    nt.add_argument("trade_id")
    nt.add_argument("text")
    p.add_argument("--json", action="store_true", default=False)
    a = p.parse_args()
    led = c.load_json("paper_ledger.json", {"trades": [], "positions": {}})
    trades = led["trades"]
    if a.cmd == "note":
        for t in trades:
            if t["id"] == a.trade_id:
                t["journal"] = a.text
                c.save_json("paper_ledger.json", led)
                c.emit(t, True)
                return
        c.fail("no such trade id")
    if a.cmd == "list":
        c.emit(trades[-a.last:] if a.json else [f"{t['closed_at']} {t['symbol']:5} {t['side']:5} {t['entry']} -> {t['exit']} {t['exit_reason']:15} {t['pnl']:>9} ({t.get('r_multiple')}R)" for t in trades[-a.last:]], a.json)
        return
    s = stats(trades)
    if a.json:
        c.emit(s, True)
        return
    if not s["trades"]:
        print("no closed trades yet")
        return
    print(f"{s['trades']} trades  win rate {s['win_rate_pct']}% (break-even {s['needed_win_rate_pct']}%)  net {s['net_pnl']:,}  "
          f"expectancy {s['expectancy']}/trade  PF {s['profit_factor']}  avg {s['avg_r']}R  max DD {s['max_drawdown']:,}")
    if s["trades"] < 30:
        print(f"  only {s['trades']} trades: too few to tell skill from luck (aim for 30+).")
    print(f"exits: {s['by_exit']}")
    print(f"by symbol: {s['by_symbol']}")


if __name__ == "__main__":
    main()
