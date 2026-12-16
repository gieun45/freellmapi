"""Every script runs end to end on demo data, in the order a trader would use them."""
import json
import os
import subprocess
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def run(*args, env):
    r = subprocess.run([sys.executable, *args], cwd=SCRIPTS, env=env, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return r.stdout


def test_full_workflow(tmp_path):
    env = {**os.environ, "TRADER_STATE_DIR": str(tmp_path)}
    run("chart_scanner.py", "--demo", "--top", "3", env=env)
    run("watchlist.py", "from-scan", "--top", "3", "--demo", env=env)
    run("news_monitor.py", "--demo", env=env)
    sym = json.loads((tmp_path / "watchlist.json").read_text())["symbols"][0]
    run("entry_timer.py", "TSLA", "--demo", env=env)
    run("exit_planner.py", "TSLA", "--demo", env=env)
    tm = json.loads(run("time_machine.py", "TSLA", "--demo", "--sims", "2000", "--json", env=env))
    assert abs(tm["target_first_pct"] + tm["stop_first_pct"] + tm["neither_pct"] - 100) < 0.05
    run("position_sizer.py", "--entry", "100", "--stop", "98", env=env)
    run("risk_manager.py", "status", env=env)
    opened = json.loads(run("order_executor.py", "open", "TSLA", "--demo", "--force", env=env))
    assert opened["placed"]
    run("order_executor.py", "sync", "--demo", env=env)
    if "TSLA" in json.loads(run("order_executor.py", "positions", "--demo", env=env)):
        run("order_executor.py", "close", "TSLA", "--demo", env=env)
    stats = json.loads(run("trade_journal.py", "stats", "--json", env=env))
    assert stats["trades"] == 1
    run("price_alerts.py", "add", sym, "range-break", env=env)
    run("price_alerts.py", "check", "--demo", env=env)
    edge = json.loads(run("edge_check.py", "TSLA", "--demo", "--target", "0.05", "--stop", "1", "--win-rate", "96", "--runs", "4", "--json", env=env))
    assert edge["claimed"]["verdict"] == "DEAD EDGE"
    run("earnings_watch.py", "TSLA", "NVDA", "--demo", env=env)
    run("sector_pulse.py", "TSLA", "--demo", env=env)
    run("sector_pulse.py", "005930.KS", "--demo", env=env)
    path = run("export_dashboard.py", "--demo", env=env).strip().splitlines()[-1]
    assert Path(path).exists() and (Path(path).parent / "data.js").exists()


def test_korean_symbol(tmp_path):
    env = {**os.environ, "TRADER_STATE_DIR": str(tmp_path)}
    out = run("entry_timer.py", "005930.KS", "--demo", env=env)
    assert "09:15" in out  # Seoul opens at 09:00
