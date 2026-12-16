---
name: price-alerts
description: Set and check price alerts: price above or below a level, opening-range breaks, and relative-volume spikes. Use when the person says tell me when, alert me, or let me know if a stock breaks a level.
---

# Price Alerts

Alert kinds:
- `above 370` / `below 360`: price levels
- `range-break`: price leaves the opening range after it forms
- `rvol 2`: today's volume reaches 2x the 20-day average

`check` returns the alerts that fired (and removes them; they are one-shot). Fired alerts are logged in `alerts_fired.json`.

## Workflow

Add the alert and confirm it in one line. When the person wants to be told, run `check` on a schedule (for example every 5 minutes during market hours) and report only alerts that fired, each as one line: "TSLA broke its opening range 358.10-362.18 (now 364.20)."

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/price_alerts.py add SYMBOL above|below|range-break|rvol [VALUE] | list | remove ID | check
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
