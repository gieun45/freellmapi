---
name: watchlist
description: Keep the short list of tickers the other Trader skills work from, and show quick quotes. Use when the person adds or removes tickers, asks what is on their list, or wants to keep the top scan results.
---

# Watchlist

The shared ticker list in `~/.trader-skill/watchlist.json`. Chart Scanner and News Monitor use it when no symbols are given.

- `add TSLA NVDA`, `remove NVDA`, `list`
- `from-scan --top 5`: replace the list with the best results of the last Chart Scanner run
- `quotes`: price and daily change for each ticker

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/watchlist.py add SYM... | remove SYM... | list | from-scan [--top 5] | quotes
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
