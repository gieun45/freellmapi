#!/usr/bin/env python3
"""Export everything the Trader skills saved into the neon dashboard.

Writes ~/.trader-skill/dashboard/index.html and data.js (opens from file://,
no server needed) and prints the path to open.
"""
import argparse
import json
import shutil

import common as c
from risk_manager import load_rules, today_stats
from trade_journal import stats


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--symbol", help="symbol for the plan / Time Machine panels (default: latest)")
    p.add_argument("--demo", action="store_true", help="also use demo bars for the opening-range chart")
    a = p.parse_args()
    st = c.STATE_DIR

    def latest(prefix):
        files = sorted(st.glob(f"{prefix}_*.json"), key=lambda f: f.stat().st_mtime)
        if a.symbol:
            files = [f for f in files if f.stem.endswith("_" + a.symbol.upper())]
        return json.loads(files[-1].read_text()) if files else None

    led = c.load_json("paper_ledger.json", {"positions": {}, "trades": [], "orders": []})
    entry, plan, tm = latest("entry"), latest("exit"), latest("timemachine")
    sym = (plan or entry or tm or {}).get("symbol")
    orb = []
    if sym:
        try:
            bars = c.resample(c.intraday_bars(sym, a.demo, "1m"), "5m")
            orb = [{"o": c.r2(r.Open), "h": c.r2(r.High), "l": c.r2(r.Low), "c": c.r2(r.Close)} for r in bars.itertuples()]
        except (Exception, SystemExit) as e:  # noqa: BLE001
            print("note: no bars for the opening-range chart:", e)
    data = {
        "source": "trader-skill", "generated": c.now_str(),
        "account": load_rules()["account_size"], "cash": led.get("cash"),
        "scan": c.load_json("last_scan.json", None), "news": c.load_json("last_news.json", []),
        "entry": entry, "plan": plan, "timemachine": tm, "orb": orb,
        "positions": list(led["positions"].values()), "orders": led["orders"][-50:],
        "journal": stats(led["trades"]), "risk": today_stats(),
        "alerts": c.load_json("alerts_fired.json", [])[-20:], "edge": c.load_json("edge_check.json", None),
        "earnings": c.load_json("last_earnings.json", []), "sectors": c.load_json("last_sectors.json", None),
    }
    out = st / "dashboard"
    out.mkdir(exist_ok=True)
    shutil.copy(c.PACK_ROOT / "dashboard" / "index.html", out / "index.html")
    (out / "data.js").write_text("window.TRADER_DATA = " + json.dumps(data, default=str) + ";\n")
    print(out / "index.html")


if __name__ == "__main__":
    main()
