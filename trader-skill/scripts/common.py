"""Shared helpers for the Trader skill pack.

Market data comes from Yahoo Finance through `yfinance` when it is installed
and the network allows it. Every script also accepts `--demo`, which swaps in
a seeded synthetic market so the whole pack can be tried offline.

Markets: US tickers (AAPL) trade 09:30-16:00 America/New_York; Korean tickers
(005930.KS, 035720.KQ) trade 09:00-15:30 Asia/Seoul. All intraday bars are
returned in the exchange's own time zone.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from dataclasses import dataclass
from datetime import datetime, time as dtime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

PACK_ROOT = Path(__file__).resolve().parent.parent
STATE_DIR = Path(os.environ.get("TRADER_STATE_DIR", Path.home() / ".trader-skill"))
STATE_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_UNIVERSE = [
    "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "AMD", "NFLX", "AVGO",
    "PLTR", "COIN", "MSTR", "SMCI", "SHOP", "UBER", "CRM", "INTC", "MU", "BA",
    "SOFI", "RIVN", "HOOD", "ARM", "SNOW", "PYPL", "DIS", "NKE", "JPM", "XOM",
]


# ---------------------------------------------------------------------- markets

@dataclass(frozen=True)
class Market:
    name: str
    tz: ZoneInfo
    open: dtime
    close: dtime
    currency: str

    @property
    def session_minutes(self) -> int:
        return (self.close.hour * 60 + self.close.minute) - (self.open.hour * 60 + self.open.minute)


US = Market("US", ZoneInfo("America/New_York"), dtime(9, 30), dtime(16, 0), "USD")
KR = Market("KR", ZoneInfo("Asia/Seoul"), dtime(9, 0), dtime(15, 30), "KRW")


def market(symbol: str) -> Market:
    return KR if symbol.upper().endswith((".KS", ".KQ")) else US


def now_in(mkt: Market) -> datetime:
    override = os.environ.get("TRADER_NOW")  # for tests, e.g. "2026-12-16T10:15"
    if override:
        return datetime.fromisoformat(override).replace(tzinfo=mkt.tz)
    return datetime.now(mkt.tz)


def market_open_now(symbol: str) -> bool:
    mkt = market(symbol)
    now = now_in(mkt)
    return now.weekday() < 5 and mkt.open <= now.time() < mkt.close


def minutes_to_close(symbol: str, at: datetime | None = None) -> int:
    mkt = market(symbol)
    at = at or now_in(mkt)
    if at.time() < mkt.open:
        return mkt.session_minutes
    close = at.replace(hour=mkt.close.hour, minute=mkt.close.minute, second=0, microsecond=0)
    return max(0, int((close - at).total_seconds() // 60))


def hhmm_to_minutes_left(symbol: str, hhmm: str) -> int:
    h, m = map(int, hhmm.split(":"))
    mkt = market(symbol)
    return max(0, mkt.close.hour * 60 + mkt.close.minute - (h * 60 + m))


def money(x: float, symbol: str = "") -> str:
    return f"₩{x:,.0f}" if market(symbol).currency == "KRW" else f"${x:,.2f}"


# --------------------------------------------------------------------------- io

def load_json(name: str, default):
    path = STATE_DIR / name
    if not path.exists():
        return default
    try:
        with path.open() as f:
            return json.load(f)
    except json.JSONDecodeError:
        return default


def save_json(name: str, data) -> Path:
    path = STATE_DIR / name
    tmp = path.with_suffix(".tmp")
    with tmp.open("w") as f:
        json.dump(data, f, indent=2, default=str, ensure_ascii=False)
    tmp.replace(path)
    return path


def emit(obj, as_json: bool) -> None:
    """Print a result either as JSON (for Claude / the dashboard) or as text."""
    if as_json:
        print(json.dumps(obj, indent=2, default=str, ensure_ascii=False))
    elif isinstance(obj, (list, tuple)):
        for row in obj:
            print(row)
    elif isinstance(obj, dict):
        for k, v in obj.items():
            print(f"{k}: {v}")
    else:
        print(obj)


def fail(msg: str) -> None:
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(1)


def shared_flags():
    """Parent parser so --demo / --json work before or after a subcommand."""
    parent = argparse.ArgumentParser(add_help=False)
    parent.add_argument("--demo", action="store_true", default=argparse.SUPPRESS, help="use synthetic offline data")
    parent.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="machine-readable output")
    return parent


# ------------------------------------------------------------------------- data

def _seed(symbol: str) -> int:
    return sum(ord(ch) * (i + 1) for i, ch in enumerate(symbol)) % (2**31)


def demo_daily(symbol: str, days: int = 260) -> pd.DataFrame:
    rng = np.random.default_rng(_seed(symbol))
    start = (20 + rng.random() * 400) * (200 if market(symbol).currency == "KRW" else 1)
    vol = 0.015 + rng.random() * 0.03
    rets = rng.normal(0.0004, vol, days)
    close = start * np.exp(np.cumsum(rets))
    open_ = np.r_[start, close[:-1]] * np.exp(rng.normal(0, vol / 3, days))
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, vol / 2, days)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, vol / 2, days)))
    volume = rng.lognormal(16, 0.5, days).astype(int)
    idx = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=days)
    return pd.DataFrame({"Open": open_, "High": high, "Low": low, "Close": close, "Volume": volume}, index=idx)


def intraday_vol_profile(n: int) -> np.ndarray:
    """U-shaped intraday volatility: high at the open, quiet at lunch, rising into the close."""
    x = np.linspace(0, 1, n)
    return 0.7 + 1.6 * np.exp(-x * 12) + 0.5 * x**3


def demo_intraday(symbol: str, day_offset: int = 0) -> pd.DataFrame:
    mkt = market(symbol)
    minutes = mkt.session_minutes
    rng = np.random.default_rng(_seed(symbol) + 7919 * day_offset)
    daily = demo_daily(symbol)
    start = float(daily["Close"].iloc[-1 - min(day_offset, 200)]) * (1 + rng.normal(0.002, 0.01))
    vol = 0.0004 + rng.random() * 0.0006
    prof = intraday_vol_profile(minutes)
    rets = rng.normal(0.0, 1.0, minutes) * vol * prof
    close = start * np.exp(np.cumsum(rets))
    open_ = np.r_[start, close[:-1]]
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, vol / 2, minutes)) * prof)
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, vol / 2, minutes)) * prof)
    volume = (rng.lognormal(10, 0.6, minutes) * prof**2).astype(int)
    today = pd.Timestamp.now(tz=mkt.tz).tz_localize(None).normalize()
    session = today - pd.offsets.BDay(day_offset) if day_offset else today
    first = session + pd.Timedelta(hours=mkt.open.hour, minutes=mkt.open.minute)
    idx = pd.date_range(first, periods=minutes, freq="1min").tz_localize(mkt.tz)
    return pd.DataFrame({"Open": open_, "High": high, "Low": low, "Close": close, "Volume": volume}, index=idx)


def _yf():
    try:
        import yfinance as yf  # type: ignore
        return yf
    except ImportError:
        fail("yfinance is not installed. Run `pip install -r requirements.txt`, or add --demo.")


def _ohlcv(df: pd.DataFrame) -> pd.DataFrame:
    return df[["Open", "High", "Low", "Close", "Volume"]].dropna(subset=["Close"])


def daily_bars(symbol: str, demo: bool, days: int = 260) -> pd.DataFrame:
    if demo:
        return demo_daily(symbol, days)
    df = _yf().Ticker(symbol).history(period="1y" if days <= 250 else "2y", interval="1d", auto_adjust=False)
    if df is None or df.empty:
        raise ValueError(f"no daily data for {symbol}")
    return _ohlcv(df).tail(days)


def daily_bars_many(symbols: list[str], demo: bool, days: int = 260) -> dict[str, pd.DataFrame]:
    """Daily bars for many symbols at once (one batched Yahoo request when live)."""
    if demo:
        return {s: demo_daily(s, days) for s in symbols}
    out: dict[str, pd.DataFrame] = {}
    for i in range(0, len(symbols), 200):  # keep each request a sane size
        chunk = symbols[i:i + 200]
        df = _yf().download(chunk, period="1y", interval="1d", group_by="ticker", auto_adjust=False,
                            threads=True, progress=False)
        if df is None or df.empty:
            continue
        for s in chunk:
            try:
                sub = df[s] if isinstance(df.columns, pd.MultiIndex) else df
                sub = _ohlcv(sub)
            except KeyError:
                continue
            if len(sub):
                out[s] = sub.tail(days)
    return out


def _to_market_tz(df: pd.DataFrame, mkt: Market) -> pd.DataFrame:
    idx = df.index
    idx = idx.tz_localize(mkt.tz) if idx.tz is None else idx.tz_convert(mkt.tz)
    df = df.copy()
    df.index = idx
    return df


def _regular_hours(df: pd.DataFrame, mkt: Market) -> pd.DataFrame:
    t = df.index.time
    return df[(t >= mkt.open) & (t < mkt.close)]


def _step(interval: str) -> pd.Timedelta:
    return pd.Timedelta(interval.replace("m", "min"))


def drop_unfinished(df: pd.DataFrame, interval: str, mkt: Market) -> pd.DataFrame:
    """The newest bar is still forming during the session: never act on it."""
    if df.empty:
        return df
    now = pd.Timestamp(now_in(mkt))
    return df[df.index + _step(interval) <= now]


def intraday_history(symbol: str, demo: bool, interval: str = "1m", sessions: int = 5) -> list[pd.DataFrame]:
    """Regular-session bars per session, oldest first, in exchange time; unfinished bars dropped."""
    mkt = market(symbol)
    if demo:
        days = [demo_intraday(symbol, day_offset=d) for d in range(sessions - 1, -1, -1)]
        return [resample(d, interval) if interval != "1m" else d for d in days]
    period = "7d" if interval == "1m" else "60d"
    df = _yf().Ticker(symbol).history(period=period, interval=interval, prepost=False, auto_adjust=False)
    if df is None or df.empty:
        raise ValueError(f"no intraday data for {symbol}")
    df = drop_unfinished(_regular_hours(_to_market_tz(_ohlcv(df), mkt), mkt), interval, mkt)
    groups = [g for _, g in df.groupby(df.index.date) if len(g)]
    return groups[-sessions:]


def intraday_bars(symbol: str, demo: bool, interval: str = "1m", days_back: int = 0) -> pd.DataFrame:
    """Regular-session bars for one day (0 = most recent session)."""
    hist = intraday_history(symbol, demo, interval, sessions=days_back + 1)
    if len(hist) <= days_back:
        raise ValueError(f"only {len(hist)} sessions of intraday data for {symbol}")
    return hist[-1 - days_back]


def resample(df: pd.DataFrame, interval: str) -> pd.DataFrame:
    """Aggregate to `interval` candles anchored at the first bar (the session open)."""
    out = df.resample(_step(interval), label="left", closed="left", origin=df.index[0]).agg(
        {"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}
    )
    return out.dropna()


def last_price(symbol: str, demo: bool) -> float:
    return float(intraday_bars(symbol, demo, "1m")["Close"].iloc[-1])


# ------------------------------------------------------------------- indicators

def atr(df: pd.DataFrame, n: int = 14) -> float:
    prev = df["Close"].shift(1)
    tr = pd.concat([df["High"] - df["Low"], (df["High"] - prev).abs(), (df["Low"] - prev).abs()], axis=1).max(axis=1)
    return float(tr.rolling(max(1, min(n, len(tr)))).mean().iloc[-1])


def rsi(series: pd.Series, n: int = 14) -> float:
    delta = series.diff()
    up = delta.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    down = (-delta.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    if down.iloc[-1] == 0:
        return 100.0 if up.iloc[-1] > 0 else 50.0
    return float(100 - 100 / (1 + up.iloc[-1] / down.iloc[-1]))


def vwap(df: pd.DataFrame) -> pd.Series:
    typical = (df["High"] + df["Low"] + df["Close"]) / 3
    vol = df["Volume"].astype(float).clip(lower=1e-9)
    return (typical * vol).cumsum() / vol.cumsum()


@dataclass
class OpeningRange:
    high: float
    low: float
    end: pd.Timestamp
    complete: bool

    @property
    def width(self) -> float:
        return self.high - self.low


def opening_range(df: pd.DataFrame, minutes: int = 15) -> OpeningRange:
    first = df.index[0]
    end = first + pd.Timedelta(minutes=minutes)
    window = df[df.index < end]
    return OpeningRange(float(window["High"].max()), float(window["Low"].min()), end, len(df) > len(window))


def r2(x) -> float | None:
    if x is None:
        return None
    x = float(x)
    return round(x, 2) if math.isfinite(x) else None


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")
