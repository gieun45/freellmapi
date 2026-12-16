---
name: earnings-watch
description: Check upcoming earnings dates for stocks, how far away they are, past EPS surprises and how much the stock usually moves on earnings day, and warn about open positions or watchlist names reporting soon. Use when the person asks about earnings, a report date, whether to hold overnight, or before entering a swing or overnight trade.
---

# Earnings Watch

An earnings report can gap a stock straight through a stop. This skill makes sure that never happens by accident.

For each ticker (default: open paper positions plus the watchlist) it reports:
- **Next earnings date**, whether it is before the open or after the close, and how many trading days away it is
- **Recent reports**: EPS estimate, reported EPS, surprise %, and the beat rate
- **Typical earnings move**: median opening gap and day range on past reaction days (after-close reports move the next session), compared with a normal day's range
- A **warning** when a report falls inside `--warn-days` (default 3 trading days), with a louder one for names currently held

## Workflow

1. Run it before any trade that might be held overnight, and each morning for held names.
2. Lead with warnings: "You hold TSLA and it reports after the close tomorrow. Its earnings days usually gap 6% and range 2.4x a normal day."
3. Suggest the options plainly: close before the report, cut size so a gap of the typical size stays within the risk budget, or accept the gap risk knowingly.
4. Korean listings: Yahoo has no reliable earnings calendar for them; say so and point to DART (dart.fss.or.kr) or the company's IR page.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/earnings_watch.py [SYMBOLS...] [--warn-days 3]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
