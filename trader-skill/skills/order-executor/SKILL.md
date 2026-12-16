---
name: order-executor
description: Place and manage paper trades automatically: bracket orders with stop and target, position tracking, closing at stop or target. Use when the person says buy, sell, short, place the trade, close a position, or asks for open positions.
---

# Order Executor

Places **paper** orders. Two brokers:
- **Local paper ledger** (default): fills at the plan's entry or the last price, tracked in `~/.trader-skill/paper_ledger.json`.
- **Alpaca paper account**: used automatically when `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` are set. Sends a bracket order to `paper-api.alpaca.markets` only.

`open` reads the saved Exit Planner plan (side, entry, stop, target), sizes the position with Position Sizer if `--shares` is missing, and runs Risk Manager first (blocked trades are not placed; `--force` skips the check only when the person explicitly asks).

## Workflow

1. Confirm symbol, side, shares, stop and target with the person before `open`.
2. Report the fill like a trade ticket: "Closed above $362.18 at 10:15 AM, so I placed a paper order: BUY TSLA 10:15 AM $364.18."
3. Run `sync` on each check-in. It walks every 1-minute bar since the last check: at the first target it sells half and moves the stop to break-even, exits the rest at the final target or the stop (a bar that touches both counts as the stop), and flattens 5 minutes before the close.
4. `close SYMBOL` to exit manually. `reset --yes` wipes the paper ledger (ask first).

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/order_executor.py open SYMBOL [--side] [--shares N] [--stop P] [--target P] | sync | close SYMBOL | positions | orders
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
