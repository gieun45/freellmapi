import numpy as np
import pandas as pd
import pytest

import common as c
import edge_check
import entry_timer
import news_monitor
import order_executor
import position_sizer
import risk_manager
import time_machine
from conftest import make_session


# ------------------------------------------------------------------ edge math

def test_breakeven_matches_dead_edge_example():
    # +3 / -200 points: you must win 200/203 = 98.52% of the time just to break even
    assert edge_check.breakeven(3, 200) == pytest.approx(98.522, abs=1e-3)
    assert edge_check.breakeven(1, 1) == pytest.approx(50)
    assert edge_check.breakeven(2, 1, cost=0) == pytest.approx(100 / 3)


def test_claimed_96pct_is_dead():
    need = edge_check.breakeven(3, 200, 0)
    exp = 0.96 * 3 - 0.04 * 200
    assert edge_check.verdict(96, need, exp) == "DEAD EDGE"
    assert edge_check.verdict(99, need, 0.99 * 3 - 0.01 * 200) == "EDGE"


# ---------------------------------------------------------------- position size

def test_size_by_risk_and_cap():
    s = position_sizer.size(100, 98, 25_000, 1.0, 100)
    assert s["shares"] == 125 and s["actual_risk"] == 250
    capped = position_sizer.size(100, 98, 25_000, 1.0, 25)
    assert capped["shares"] == 62 and capped["limited_by"] == "position cap"


# ------------------------------------------------------------------ entry timer

def orb_day(breakout_at=20, late_volume=10_000):
    """Flat 100-101 range for 20 minutes, then a push to 102; later candles carry huge volume."""
    idx = pd.date_range("2026-12-15 09:30", periods=60, freq="1min", tz="America/New_York")
    close = np.where(np.arange(60) < breakout_at, 100.5, 102.0)
    close[:15] = np.r_[100.2, 100.8] .repeat(1).tolist() * 7 + [100.5]
    df = pd.DataFrame({"Open": close, "High": close + 0.1, "Low": close - 0.1, "Close": close,
                       "Volume": np.r_[np.full(30, 1000), np.full(30, late_volume)]}, index=idx)
    return df


def test_orb_triggers_on_completed_candle_without_lookahead():
    df = orb_day()
    rng, sig = entry_timer.find_entry(df, 15, "5m")
    assert rng.high == pytest.approx(100.9) and rng.low == pytest.approx(100.1)
    assert sig["side"] == "long" and sig["time"].strftime("%H:%M") == "09:55"
    # the same decision is reached when the future (heavy-volume) bars do not exist yet
    _, sig_cut = entry_timer.find_entry(df.iloc[:26], 15, "5m")
    assert sig_cut["time"] == sig["time"]


def test_orb_ignores_unfinished_candle():
    df = orb_day().iloc[:23]  # data through 09:52: the 09:50 candle is still forming
    _, sig = entry_timer.find_entry(df, 15, "5m")
    assert sig is None


# ------------------------------------------------------------------ time machine

def test_gbm_gamblers_ruin_probabilities():
    # driftless walk in log space: P(+a before -a) = 1/2, P(+2a before -a) ~ 1/3
    r = time_machine.simulate(100, 102, 98.0392, 5000, None, n=20_000, model="gbm", sigma_per_min=0.002)
    assert r["neither_pct"] < 1
    assert r["target_first_pct"] == pytest.approx(50, abs=2)
    r2 = time_machine.simulate(100, 104.04, 99.0099 ** 1, 20000, None, n=20_000, model="gbm", sigma_per_min=0.003)
    # log distances: up ln(1.0404)=0.0396, down 0.01 -> P(up first) = 0.01/(0.0496) ~ 20%
    assert r2["target_first_pct"] == pytest.approx(100 * 0.01 / (0.0396 + 0.01), abs=2.5)


def test_bootstrap_removes_drift():
    sessions = [make_session(day=f"2026-12-{d:02d}", seed=d, drift=0.0004) for d in range(8, 13)]  # strong uptrend history
    m = time_machine.minute_matrix(sessions, 390)
    r = time_machine.simulate(100, 101, 99, 300, m, start_minute=60, n=10_000)
    assert r["target_first_pct"] == pytest.approx(r["stop_first_pct"], abs=4)
    assert abs(r["expected_r"]) < 0.06


def test_bootstrap_keeps_time_of_day_volatility():
    a = make_session(seed=1, vol=0.004).iloc[:60]
    b = make_session(seed=1, vol=0.0005).iloc[60:]
    day = pd.concat([a, b])
    m = time_machine.minute_matrix([day] * 5, 390)
    early = time_machine.simulate(100, 200, 50, 30, m, start_minute=0, n=4000)
    late = time_machine.simulate(100, 200, 50, 30, m, start_minute=200, n=4000)
    spread = lambda r: r["close_percentiles"]["p95"] - r["close_percentiles"]["p5"]
    assert spread(early) > 4 * spread(late)


# --------------------------------------------------------------- order executor

def bars(rows):
    idx = pd.date_range("2026-12-15 10:00", periods=len(rows), freq="1min", tz="America/New_York")
    return pd.DataFrame(rows, columns=["High", "Low", "Close"], index=idx)


def new_pos(led, targets=(102, 104)):
    pos = {"id": "t", "symbol": "TEST", "side": "long", "shares": 10, "initial_shares": 10, "entry": 100.0, "stop": 98.0,
           "initial_stop": 98.0, "targets": list(targets), "scaled": False, "realized": 0.0, "opened_at": "2026-12-15T10:00:00"}
    led["positions"]["TEST"] = pos
    return pos


def test_scale_out_then_break_even():
    led = {"cash": 0, "positions": {}, "trades": [], "orders": []}
    pos = new_pos(led)
    t = order_executor.manage(led, pos, bars([[101, 99.5, 100.5], [102.2, 101, 102], [101, 99.9, 100]]), None)
    assert t["exit_reason"] == "break-even stop"
    assert t["pnl"] == pytest.approx(5 * 2)            # half sold at +2, rest flat
    assert t["r_multiple"] == pytest.approx(10 / 20)


def test_stop_wins_when_bar_touches_both():
    led = {"cash": 0, "positions": {}, "trades": [], "orders": []}
    pos = new_pos(led, targets=(104,))
    t = order_executor.manage(led, pos, bars([[104.5, 97.5, 100]]), None)
    assert t["exit_reason"] == "stop" and t["pnl"] == pytest.approx(-20)


def test_end_of_day_flatten():
    led = {"cash": 0, "positions": {}, "trades": [], "orders": []}
    pos = new_pos(led)
    b = bars([[100.5, 99.5, 100.3], [100.6, 99.6, 100.4]])
    t = order_executor.manage(led, pos, b, b.index[1])
    assert t["exit_reason"] == "end of day" and t["exit"] == pytest.approx(100.4)


# ---------------------------------------------------------------- risk manager

def test_risk_blocks_oversize_and_closed_market():
    v = risk_manager.check(100, 98, 104, 500, "10:30", "AAPL")
    assert not v["approved"] and any("per-trade" in r for r in v["reasons"])
    ok = risk_manager.check(100, 98, 104, 60, "10:30", "AAPL")
    assert ok["approved"], ok["reasons"]
    assert not risk_manager.check(100, 98, 104, 60, "17:00", "AAPL")["approved"]
    # 10:30 is fine in New York and Seoul; 15:10 is inside Seoul's last 30 minutes
    assert not risk_manager.check(100, 98, 104, 60, "15:10", "005930.KS")["approved"]


# ------------------------------------------------------------------ markets / data

def test_markets():
    assert c.market("005930.KS").name == "KR" and c.market("AAPL").name == "US"
    assert c.market("035720.KQ").session_minutes == 390
    assert c.hhmm_to_minutes_left("AAPL", "10:10") == 350
    assert c.hhmm_to_minutes_left("005930.KS", "10:10") == 320


def test_live_intraday_path(fake_yf, monkeypatch):
    utc = make_session(day="2026-12-15", start="09:00", minutes=440).tz_convert("UTC")  # includes 30 min pre-market
    utc["Dividends"] = 0.0
    fake_yf[("AAPL", "1m")] = utc
    monkeypatch.setenv("TRADER_NOW", "2026-12-15T11:00:30")
    df = c.intraday_bars("AAPL", demo=False)
    assert str(df.index.tz) == "America/New_York"
    assert df.index[0].strftime("%H:%M") == "09:30"           # pre-market dropped
    assert df.index[-1].strftime("%H:%M") == "10:59"          # the 11:00 bar is still forming
    assert list(df.columns) == ["Open", "High", "Low", "Close", "Volume"]


def test_batch_daily_download(fake_yf):
    for s in ("AAA", "BBB"):
        fake_yf[(s, "1d")] = c.demo_daily(s)
    out = c.daily_bars_many(["AAA", "BBB", "MISSING"], demo=False)
    assert set(out) == {"AAA", "BBB"}


def test_news_lean():
    assert news_monitor.classify("Fed signals rate cut as inflation cools")[1] != "bearish"
    assert news_monitor.classify("Retailer cuts guidance, shares tumble")[1] == "bearish"
    kinds, lean = news_monitor.classify("Nvidia beats estimates and raises outlook")
    assert "earnings" in kinds and lean == "bullish"


def test_yahoo_news_shape(fake_yf):
    items = news_monitor.from_yahoo("AAPL")
    assert items and items[0]["source"] == "Fake" and items[0]["url"].startswith("https://")


# ------------------------------------------------------- earnings / sectors

import earnings_watch
import sector_pulse


def test_earnings_reaction_day_mapping():
    idx = pd.bdate_range("2026-10-01", periods=40)
    close = np.full(40, 100.0)
    df = pd.DataFrame({"Open": close, "High": close * 1.01, "Low": close * 0.99, "Close": close, "Volume": 1}, index=idx)
    df.loc[pd.Timestamp("2026-10-16"), ["Open", "High", "Low"]] = [110, 112, 108]   # day after an after-close report
    df.loc[pd.Timestamp("2026-11-03"), ["Open", "High", "Low"]] = [95, 96, 92]      # same day as a pre-open report
    after_close = pd.Timestamp("2026-10-15 16:05", tz="America/New_York")
    before_open = pd.Timestamp("2026-11-03 07:00", tz="America/New_York")
    m = earnings_watch.earnings_moves(df, [after_close, before_open])
    assert m["reports_measured"] == 2
    assert m["median_gap_pct"] == pytest.approx((10 + 5) / 2)
    assert m["range_multiple"] == pytest.approx(2.0)  # 4% earnings-day range vs a normal 2% day


def test_sector_ranking_and_relative_strength(fake_yf):
    idx = pd.bdate_range("2026-10-01", periods=60)
    def series(daily):
        close = 100 * np.cumprod(np.full(60, 1 + daily))
        return pd.DataFrame({"Open": close, "High": close, "Low": close, "Close": close, "Volume": 1}, index=idx)
    for etf in sector_pulse.US_SECTORS:
        fake_yf[(etf, "1d")] = series(0.0)
    fake_yf[("SPY", "1d")] = series(0.001)
    fake_yf[("XLK", "1d")] = series(0.004)
    fake_yf[("XLU", "1d")] = series(-0.003)
    out = sector_pulse.pulse(False, demo=False)
    assert out["sectors"][0]["etf"] == "XLK" and out["sectors"][0]["trend"] == "leading"
    assert out["sectors"][-1]["etf"] == "XLU" and out["sectors"][-1]["trend"] == "lagging"
    assert out["sectors"][0]["rs_vs_benchmark"]["20d"] > 0


def test_earnings_live_shape(fake_yf, monkeypatch):
    dates = pd.DatetimeIndex([pd.Timestamp.now(tz="America/New_York").normalize() + pd.offsets.BDay(2) + pd.Timedelta(hours=16, minutes=5),
                              pd.Timestamp("2026-10-15 16:05", tz="America/New_York")])
    frame = pd.DataFrame({"EPS Estimate": [1.0, 0.9], "Reported EPS": [np.nan, 1.0], "Surprise(%)": [np.nan, 11.1]}, index=dates)
    import conftest
    monkeypatch.setattr(conftest.FakeTicker, "get_earnings_dates", lambda self, limit=12: frame, raising=False)
    fake_yf[("AAPL", "1d")] = c.demo_daily("AAPL")
    r = earnings_watch.analyse("AAPL", demo=False, warn_days=3)
    assert r["timing"] == "after the close" and r["trading_days_away"] == 2 and r["warning"]
    assert r["last_reports"][0]["surprise_pct"] == pytest.approx(11.1) and r["beat_rate_pct"] == 100
