---
name: time-machine
description: Replay the rest of the trading day 10,000 times (Monte Carlo from real recent 1-minute moves) to show how often a trade hits its target first, its stop first, or neither by the close. Use before placing a trade, or when the person asks about odds, probability or expected value.
---

# Time Machine

Simulates every plausible way the rest of the session could go before you risk a dollar.

- Paths are built by block-bootstrapping real 1-minute returns from the last 5 sessions (`--model gbm` uses a random walk at the same volatility instead). Drift is removed, so the result reflects the range, not a forecast.
- Default: 10,000 sessions, from the entry time to the 4:00 PM close.
- Every path ends as **target first**, **stop first**, or **neither by 4 PM**.

Output includes the three percentages, expected result in R, median minutes to target and to stop, close percentiles, plus a percentile fan and sample paths (used by the dashboard).

## Workflow

1. Run after Exit Planner (it reads the saved plan), or pass `--entry --target --stop`.
2. Report: "10,000 simulated sessions: target first 29.3%, stop first 23.5%, neither by 4 PM 28.7%. Expected result +0.12R."
3. If expected R is negative or stop-first dominates, say so plainly and suggest a closer target, a tighter stop, or skipping the trade.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/time_machine.py SYMBOL [--entry P --target P --stop P] [--minutes M] [--sims 10000]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
