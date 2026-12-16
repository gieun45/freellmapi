---
name: sector-pulse
description: Rank market sectors by today's, 5-day and 20-day performance and relative strength versus the S&P 500 (or KOSPI 200 for Korean stocks), call the market risk-on or risk-off, and say whether a ticker is moving with or against its sector. Use when the person asks what sectors are hot, where money is flowing, about market breadth, or to confirm a trade with sector strength.
---

# Sector Pulse

Day trades work best with the tide. This skill shows where the tide is going.

- Ranks the SPDR sector ETFs (XLK, XLF, XLE, XLV, XLY, XLP, XLI, XLB, XLU, XLRE, XLC) plus semiconductors (SMH) by a blend of relative strength versus SPY: 50% today, 30% five days, 20% twenty days.
- Labels each sector **leading**, **lagging**, **turning up** or **turning down**, counts how many sectors are up, and calls the tape **risk-on** (growth sectors lead, most sectors up), **risk-off** (defensives lead) or **mixed**.
- For each ticker given (or the watchlist) it finds its sector, its rank, and whether the stock is stronger or weaker than the sector today. Unknown tickers take `--sector XLK`.
- `--kr` (automatic for .KS/.KQ tickers) uses KODEX sector ETFs against KOSPI 200 (069500.KS).

## Workflow

1. Run it at the open and before taking a setup from Chart Scanner.
2. Lead with the tape: "Risk-on: semis and tech lead, 9 of 12 sectors up."
3. For a trade, say whether it has the sector's tailwind: a long in the top three sectors, stronger than its sector, is the best case; a long against a lagging sector deserves a smaller size or a pass.

## How to run

The script is in this skill's `scripts/` folder. Run it from there:

```bash
python3 scripts/sector_pulse.py [SYMBOLS...] [--kr] [--sector XLK]
```

- Add `--json` when you need to read the result yourself; show the person the text version or a short summary.
- Add `--demo` to use synthetic offline data (no network, no yfinance). Say clearly when results come from demo data.
- State (watchlist, plans, paper ledger, alerts) is shared by all Trader skills in `~/.trader-skill/` (override with `TRADER_STATE_DIR`).
- Live data needs `pip install yfinance pandas numpy`. Yahoo data is free but can be delayed about 15 minutes; say so when timing matters.
- US tickers (`AAPL`) use New York hours 09:30-16:00; Korean tickers (`005930.KS`, `035720.KQ`) use Seoul hours 09:00-15:30 and won amounts.

## Guardrails

- This is decision support, not financial advice. Never claim a setup will win.
- Orders are paper orders unless the person has set up an Alpaca **paper** account; never route real-money orders.
