# Trader: a Claude skill pack for day trading

14 Claude skills that each do one job of a day trader, plus a neon dashboard
that shows all of them on one screen. Built after four reference videos:
a "Trader" Claude skill pack (scanner, news, entry, exit, 10,000-session
replays, paper orders), neon "AI trading bot" dashboards, and the "dead edge"
lesson (a 96% win rate that still loses money).

> Decision support only, not financial advice. Orders are **paper** orders.

![dashboard](dashboard/preview.png)

## 스킬 구성 (Skills)

| # | Skill | 하는 일 |
|---|---|---|
| 1 | `chart-scanner` | 수천 개 차트를 훑어 갭, 상대거래량, 20일 돌파, 추세, RSI, ATR로 순위 |
| 2 | `news-monitor` | Yahoo/Google 뉴스 헤드라인을 모아 실적·M&A·규제 등 촉매와 호재/악재 표시 |
| 3 | `entry-timer` | 시가 범위(첫 15분) 돌파: 5분봉이 범위 밖에서 마감하면 진입 신호 (VWAP·거래량 확인) |
| 4 | `exit-planner` | 손절가, 1R·2R 목표가, 분할 청산과 본절 이동 규칙 |
| 5 | `time-machine` | 남은 장을 실제 1분 움직임으로 10,000번 재생: 목표 먼저 / 손절 먼저 / 둘 다 아님 확률 |
| 6 | `risk-manager` | 1회 위험 1%, 일일 손실 한도 3%, 최대 포지션 수, 손익비, 매매 시간 규칙 검사 |
| 7 | `order-executor` | 모의(paper) 주문 자동 실행, 손절·목표 도달 시 자동 청산 (Alpaca 모의계좌 선택 지원) |
| 8 | `position-sizer` | 손절 시 계획한 금액만 잃도록 주식 수 계산 |
| 9 | `watchlist` | 관심 종목 목록, 스캔 상위 종목 가져오기, 시세 |
| 10 | `price-alerts` | 가격 위/아래, 시가 범위 이탈, 거래량 급증 알림 |
| 11 | `trade-journal` | 승률, 손익비(PF), 평균 R, 최대 낙폭, 종목별 성과 + 대시보드 내보내기 |
| 12 | `edge-check` | "승률의 함정" 검사: 손익분기 승률, 동전 던지기(무작위 진입) 기준선, DEAD EDGE 판정 |
| 13 | `earnings-watch` | 다음 실적 발표일, 과거 실적일 평균 갭·변동폭, 보유 종목이 실적을 앞두면 경고 |
| 14 | `sector-pulse` | 섹터 ETF 강약 순위(오늘·5일·20일, S&P 500 대비), 위험 선호/회피 판단, 종목이 섹터와 같은 방향인지 |

All skills share state in `~/.trader-skill/` (watchlist, plans, paper ledger, alerts).

## 설치 (Install)

```bash
git clone https://github.com/gieun45/freellmapi.git
cd freellmapi/trader-skill
pip install -r requirements.txt
./install.sh            # copies every skill into ~/.claude/skills and builds dist/<skill>.zip
```

- **Claude Code**: after `install.sh`, the skills are live in `~/.claude/skills`.
- **claude.ai / Claude app**: upload each `dist/<skill>.zip` under Settings > Capabilities > Skills.

## 웹앱 (Web app)

`app/index.html` is a single-file version for using it without installing anything: trade plan with position size, risk check and 10,000 Monte Carlo replays, Edge Check with a coin-flip baseline, a paper trade journal, and optional CSV price bars (drag in 1- or 5-minute bars from TradingView, Yahoo or a broker) that drive the simulations and an opening-range breakout check. Open it in any browser.

## 써 보기 (Try it)

Talk to Claude normally, for example:

1. "오늘 시장 분위기 어때?" → Sector Pulse, "오늘 뭐가 움직여? 스캔해줘" → Chart Scanner
2. "상위 5개 관심종목에 넣고 뉴스 확인해줘" → Watchlist, News Monitor
3. "TSLA 실적 언제야?" → Earnings Watch, "TSLA 진입 타이밍 알려줘" → Entry Timer
4. "청산 계획 세우고 만 번 시뮬레이션 돌려줘" → Exit Planner, Time Machine
5. "이 전략 승률 96%라는데 진짜야?" → Edge Check
6. "리스크 확인하고 모의 주문 넣어줘" → Risk Manager, Position Sizer, Order Executor
7. "대시보드 보여줘" → Trade Journal (`export_dashboard.py`)

Or run the scripts directly. Every script takes `--demo` (synthetic offline
data) and `--json`:

```bash
cd scripts
python3 chart_scanner.py --demo
python3 entry_timer.py TSLA --demo
python3 exit_planner.py TSLA --demo
python3 time_machine.py TSLA --demo
python3 edge_check.py QQQ --target 0.05 --stop 1 --win-rate 96 --grid --demo
python3 order_executor.py open TSLA --demo
python3 export_dashboard.py --demo      # prints the dashboard path to open
```

Open `dashboard/index.html` directly to see the dashboard with built-in demo data.

## 품질 검증 (Tests)

```bash
pip install pytest
python -m pytest -q tests
```

The suite checks the math and the trading logic, not just that scripts run:
break-even win rates, position sizing caps, opening-range signals that never
use a still-forming candle or future volume, Monte Carlo odds against the
gambler's-ruin formula, drift removal and time-of-day volatility in the
bootstrap, scale-outs / break-even stops / end-of-day flattening, risk rules
in New York and Seoul hours, and the live Yahoo code path against a stand-in
for yfinance that returns Yahoo-shaped data (UTC timestamps, pre-market bars,
an unfinished last bar). CI runs it on Python 3.10 and 3.13.

## Live data and brokers

- Market data and news: Yahoo Finance through `yfinance` (free, can be delayed about 15 minutes, about 7 days of 1-minute and 60 days of 5-minute bars), plus Google News RSS. Korean stocks work with Yahoo's suffixes: `005930.KS` (KOSPI), `035720.KQ` (KOSDAQ), on Seoul hours and in won.
- Paper broker: local ledger by default. To use an Alpaca **paper** account set `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY`; orders go to `paper-api.alpaca.markets` only.
- Risk rules: `python3 scripts/risk_manager.py set account_size 50000` (see `skills/risk-manager/SKILL.md`).
