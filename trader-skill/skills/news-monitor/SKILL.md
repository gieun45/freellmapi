---
name: news-monitor
description: Track breaking news for stocks and flag market-moving headlines (earnings, M&A, analyst moves, regulators) with a bullish or bearish lean. Use when the person asks for news on a ticker, why a stock is moving, or to watch for catalysts.
---

# News Monitor

Pulls headlines from Yahoo Finance and Google News for each ticker, removes duplicates, and tags every headline with:
- **catalysts**: earnings, m&a, analyst, regulatory, product, macro
- **lean**: bullish / bearish / neutral (keyword based, so read the headline yourself too)
- **impact**: high for earnings, M&A and regulatory news
- **new**: not seen on a previous run (use `--only-new` for alerts)

## Workflow

1. Run it for the tickers the person named, or the watchlist if none.
2. Lead with high-impact new headlines, as in: "TSLA · Tesla-SpaceX merger mania strikes Wall Street ahead of earnings (Barron's, 8:04 AM)".
3. Say whether the news supports or argues against the setup from Chart Scanner.
4. When asked to keep watching, run with `--only-new` on each check.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/news_monitor.py [SYMBOLS...] [--only-new]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
