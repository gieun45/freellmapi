---
name: time-machine
description: Replay the rest of the trading day 10,000 times (Monte Carlo from real recent 1-minute moves) to show how often a trade hits its target first, its stop first, or neither by the close. Use before placing a trade, or when the person asks about odds, probability or expected value.
---

# Time Machine

Simulates every plausible way the rest of the session could go before you risk a dollar.

- Paths are built from real 1-minute returns of the last 5 sessions, **matched to the time of day** (10:15 is sampled from past 10:15 minutes, so the opening burst and the lunch lull are kept) and drawn in 5-minute blocks. Local drift is removed, so the result reflects how far price travels, not a forecast of direction.
- Today's realized volatility rescales the history automatically (`--vol-scale auto`, clipped to 0.5x-2x). `--model gbm` uses a plain random walk instead. `--cost-r 0.05` subtracts costs.
- Default: 10,000 sessions, from the entry time to the 4:00 PM close.
- Every path ends as **target first**, **stop first**, or **neither by 4 PM**.

Output includes the three percentages, expected result in R with a 95% confidence interval, median minutes to target and to stop, close percentiles, plus a percentile fan and sample paths (used by the dashboard).

## Workflow

1. Run after Exit Planner (it reads the saved plan), or pass `--entry --target --stop`.
2. Report: "10,000 simulated sessions: target first 29.3%, stop first 23.5%, neither by 4 PM 28.7%. Expected result +0.12R."
3. Explain it honestly: because drift is removed, the expected R of the exits alone is close to zero for any target/stop. That is the point: the exits do not create an edge, the entry has to. If most runs end with neither level hit, the target is too far for the time left; suggest a closer one.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/time_machine.py SYMBOL [--entry P --target P --stop P] [--minutes M] [--sims 10000]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
