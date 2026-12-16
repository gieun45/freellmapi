---
name: entry-timer
description: Time a day-trade entry with an opening-range breakout: build the first N minutes' range and report the first candle that closes outside it with VWAP and volume confirmation. Use when the person asks when to get in, for an entry signal, or about the opening range.
---

# Entry Timer

Opening-range breakout (ORB) timing:

1. The **opening range** is the high and low of the first 15 minutes (change with `--or-minutes`).
2. After that, every 5-minute candle (change with `--candle`) is checked.
3. A **long** triggers when a *completed* candle closes above the range high, above VWAP, on volume at least the median of the candles before it (no look-ahead: the still-forming candle is never used). A **short** is the mirror image.
4. The suggested stop is the other side of the range.

## Workflow

1. Run it for the symbol. If the status is `waiting`, say what level must break and offer a `price-alerts` range-break alert.
2. If `triggered`, report it the way a trader would: "The 10:10 candle just closed above the opening range at 364.18. Here's the plan."
3. Hand off to **Exit Planner** (it reads the saved signal automatically).

Use `--days-back N` to look at an earlier session. If the output warns that the range is already over 60% of the daily ATR, tell the person the breakout has less room to run.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/entry_timer.py SYMBOL [--or-minutes 15] [--candle 5m] [--side both|long|short]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
