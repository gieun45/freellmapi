---
name: exit-planner
description: Plan exits for a trade: stop, profit targets as R multiples, scale-out and trailing rules. Use when the person asks where to take profit, where to put a stop, or how to get out of a trade.
---

# Exit Planner

Turns an entry into a full exit plan before the trade is placed.

- **Entry**: `--entry`, else the saved Entry Timer signal, else the last price.
- **Stop**: `--stop`, else the far side of the opening range (`--method range`), else `--atr-mult` x ATR of 5-minute bars (`--method atr`).
- **Targets**: R multiples of the risk (default 1R and 2R).
- **Rules**: sell half at 1R and move the stop to break-even, exit the rest at the final target or on a 5-minute close back through VWAP, flatten by 15:55.

## Workflow

1. Run it and show "Get in / Stop / Target" plainly, e.g. "Get in $364.18 · Target $370.04 · Stop $361.25".
2. Run **Time Machine** next so the person sees the odds before risking money.
3. Then **Position Sizer** and **Risk Manager**.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/exit_planner.py SYMBOL [--entry P] [--stop P | --method range|atr] [--targets 1,2]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
