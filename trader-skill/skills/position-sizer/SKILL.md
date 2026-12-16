---
name: position-sizer
description: Calculate how many shares to buy so a stop-out loses exactly the planned risk, capped by the max position size. Use when the person asks how many shares, how big a position, or how much to risk.
---

# Position Sizer

shares = (account x risk %) / |entry - stop|, capped so the position is at most `max_position_pct` of the account. Defaults come from the Risk Manager rules.

## Workflow

Run it with the plan's entry and stop and answer in one sentence: "Buy 85 shares ($30,955). A stop-out loses $248 (1% of the account)." Say when the cap, not the risk, limited the size.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/position_sizer.py --entry P --stop P [--account N] [--risk-pct 1] [--symbol 005930.KS]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
