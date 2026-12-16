---
name: chart-scanner
description: Scan thousands of stock charts and rank the best day-trading setups (gappers, relative volume, 20-day breakouts, trend, RSI, ATR). Use when the person asks what to trade today, for a stock scan or screener, or which tickers are moving.
---

# Chart Scanner

Scans a list of tickers (the watchlist, or a built-in universe of liquid US stocks, or symbols the person names) and ranks them by a setup score.

For each symbol it measures:
- **Gap %**: today's open versus yesterday's close
- **RVOL**: today's volume versus the 20-day average, scaled to the share of the session that has elapsed while the market is open
- **20-day breakout**: close above the prior 20-day high
- **Trend**: up when close > SMA20 > SMA50, down when the reverse
- **RSI(14)** and **ATR %** (how much it moves in a day)

## Workflow

1. Run the scan. Pass the person's tickers if they gave any; for a wide scan put tickers in a file and pass `--file tickers.txt` (Yahoo is queried in batches of 200). Names under $20M average daily dollar volume are skipped as illiquid (`--min-dollar-volume`).
2. Present the top results as a table: symbol, price, gap, RVOL, tags, score.
3. Explain in one line each why the top 3 stand out.
4. Offer to put them on the watchlist (`watchlist` skill: `from-scan`) and run **News Monitor** on them.

The last scan is saved to `~/.trader-skill/last_scan.json`.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/chart_scanner.py [SYMBOLS...] [--top 10] [--min-price 5]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
