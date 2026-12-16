---
name: edge-check
description: Test whether a trading strategy's win rate is a real edge or a "dead edge" - compute the break-even win rate for its target and stop, run a coin-flip random-entry baseline with the same exits, and judge claimed or journal win rates by expectancy. Use when the person cites a high win rate, asks if a strategy or bot works, compares setups, or before trusting any backtest.
---

# Edge Check

A 96% win rate can still lose money. With a +3 point target and a -200 point stop, one loss wipes out 67 wins, so you need about 98.5% wins just to break even. Random entries with those exits also "win" around 96%, so the win rate says nothing about skill.

This skill makes that visible:

1. **Break-even win rate**: `needed = (stop + costs) / (target + stop)`.
2. **Coin-flip baseline**: one random entry per session at a random minute and side, with the same target and stop, held to the close at most (stop checked first inside a bar, which is conservative). Repeated `--runs` times over `--sessions` days.
3. **Verdict**: a claimed or journal win rate is `EDGE` only when expectancy per trade is positive and the win rate beats the break-even rate; anything else is `DEAD EDGE`. The coin-flip baseline itself is never an edge: if random entries made money, that is luck or a trend in the sample, and the strategy must beat that baseline to count.
4. `--grid` tests 12 target/stop pairs to show that "the best one won 98.8%" can still be dead.
5. `--from-journal` judges the person's own closed paper trades the same way.

## Workflow

1. Get the target and stop (in % of price) and the claimed win rate if any. Ask for costs if the person trades futures or uses a broker with commissions; the default is 0.02% per trade.
2. Run, for example `edge_check.py NQ --target 0.05 --stop 1 --win-rate 96 --grid` (live data: use a liquid proxy like QQQ for NQ).
3. Lead with the verdict and the two numbers that matter: "We win 96%, we need 97.1%. Random entries win 96% too. Dead edge."
4. Suggest what would make it viable: a wider target, a tighter stop, or a filter that beats the coin-flip baseline.
5. Run it before trusting any strategy, bot or course that sells a win rate.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/edge_check.py [SYMBOL] [--target 0.1] [--stop 1.0] [--cost 0.02] [--win-rate 96] [--grid] [--from-journal]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy` (Yahoo gives about 60 days of 5-minute bars).
- Works for US and Korean tickers (`005930.KS`). Targets, stops and costs are in % of price; to judge a claim given in points (for example NQ +3/-200), pass `--target 3 --stop 200 --win-rate 96 --units pts` (the break-even rate does not depend on units; the coin-flip baseline needs %).

## Guardrails

- This is decision support, not financial advice. A positive baseline over 60 days is not proof of an edge either; say so.
