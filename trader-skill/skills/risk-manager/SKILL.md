---
name: risk-manager
description: Enforce trading risk rules: per-trade risk, daily loss limit, max positions, position size cap, minimum reward:risk and trading hours. Use before any order, when the person asks if a trade is allowed, or to set or view risk limits.
---

# Risk Manager

The gate every trade must pass. Rules are stored in `~/.trader-skill/risk.json`:

| rule | default |
|---|---|
| account_size | 25000 |
| risk_per_trade_pct | 1.0 |
| daily_loss_limit_pct | 3.0 |
| max_open_positions | 3 |
| max_position_pct | 25.0 |
| min_reward_risk | 1.5 |
| max_trades_per_day | 6 |
| no_trade_before | 09:45 |
| no_new_trades_after | 15:30 |

## Workflow

- `check` before every order and show APPROVED or BLOCKED with each reason. Never place a blocked trade unless the person explicitly overrides it.
- `status` for today's realized P&L against the daily limit.
- `set account_size 50000` etc. when the person gives their own numbers. Ask for account size the first time if it is still the default.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/risk_manager.py check --entry P --stop P --target P --shares N [--time HH:MM] | status | set KEY VALUE
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
