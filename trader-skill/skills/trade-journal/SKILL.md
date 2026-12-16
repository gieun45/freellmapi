---
name: trade-journal
description: Review closed trades: win rate, profit factor, average R, drawdown, results by symbol and exit type, plus journal notes; also exports everything to the Trader dashboard. Use when the person asks how their trading is going, for stats, a review, a journal entry, or the dashboard.
---

# Trade Journal

Reads closed trades from the paper ledger and reports what they say about the edge: win rate, net P&L, average win and loss, profit factor, average R, max drawdown, exits by target/stop/manual, P&L by symbol, and an equity curve.

- `note TRADE_ID "why I took it"` stores a journal note on a trade.

## Dashboard

`python3 scripts/export_dashboard.py` writes `~/.trader-skill/dashboard/data.json` next to a copy of the neon Trader dashboard (`index.html`) and prints its path. Open that file in a browser to see the scan heatmap, Time Machine fan, positions, equity curve and news in one screen.

## Workflow

Lead with the one number that matters most (net P&L or average R), then the breakdown. Point out patterns, for example "every stop-out was a short after 2 PM".

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/trade_journal.py stats | list [--last 20] | note TRADE_ID "text"
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
