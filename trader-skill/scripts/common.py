"""Shared helpers for the Trader skill pack.

Market data comes from Yahoo Finance through `yfinance` when it is installed
and the network allows it. Every script also accepts `--demo`, which swaps in
a seeded synthetic market so the whole pack can be tried offline.
"""
from __future__ import annotations

import json
import math
import os
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path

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


# --------------------------------------------------------------------------- io

def load_json(name: str, default):
    path = STATE_DIR / name
    if not path.exists():
        return default
    with path.open() as f:
        return json.load(f)


def save_json(name: str, data) -> Path:
    path = STATE_DIR / name
    tmp = path.with_suffix(".tmp")
    with tmp.open("w") as f:
        json.dump(data, f, indent=2, default=str)
    tmp.replace(path)
    return path


def emit(obj, as_json: bool) -> None:
    """Print a result either as JSON (for Claude / the dashboard) or as text."""
    if as_json:
        print(json.dumps(obj, indent=2, default=str))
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


# ------------------------------------------------------------------------- data

def _seed(symbol: str) -> int:
    return sum(ord(c) * (i + 1) for i, c in enumerate(symbol)) % (2**31)


def demo_daily(symbol: str, days: int = 260) -> pd.DataFrame:
    rng = np.random.default_rng(_seed(symbol))
    start = 20 + rng.random() * 400
    vol = 0.015 + rng.random() * 0.03
    rets = rng.normal(0.0004, vol, days)
    close = start * np.exp(np.cumsum(rets))
    open_ = np.r_[start, close[:-1]] * np.exp(rng.normal(0, vol / 3, days))
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, vol / 2, days)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, vol / 2, days)))
    volume = rng.lognormal(16, 0.5, days).astype(int)
    idx = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=days)
    return pd.DataFrame({"Open": open_, "High": high, "Low": low, "Close": close, "Volume": volume}, index=idx)


def demo_intraday(symbol: str, minutes: int = 390, day_offset: int = 0) -> pd.DataFrame:
    rng = np.random.default_rng(_seed(symbol) + day_offset)
    daily = demo_daily(symbol)
    start = float(daily["Close"].iloc[-2]) * (1 + rng.normal(0.003, 0.012))
    vol = 0.0012 + rng.random() * 0.0015
    rets = rng.normal(0.00002, vol, minutes)
    # opening volatility is higher, as in real sessions
    rets[:30] *= 2.2
    close = start * np.exp(np.cumsum(rets))
    open_ = np.r_[start, close[:-1]]
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, vol / 2, minutes)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, vol / 2, minutes)))
    volume = (rng.lognormal(10, 0.6, minutes) * np.r_[np.full(30, 3.0), np.ones(minutes - 30)]).astype(int)
    session = pd.Timestamp.today().normalize() - pd.offsets.BDay(day_offset)
    idx = pd.date_range(session + pd.Timedelta(hours=9, minutes=30), periods=minutes, freq="1min")
    return pd.DataFrame({"Open": open_, "High": high, "Low": low, "Close": close, "Volume": volume}, index=idx)


def _yf():
    try:
        import yfinance as yf  # type: ignore
        return yf
    except ImportError:
        fail("yfinance is not installed. Run `pip install -r requirements.txt`, or add --demo.")


def daily_bars(symbol: str, demo: bool, days: int = 260) -> pd.DataFrame:
    if demo:
        return demo_daily(symbol, days)
    yf = _yf()
    df = yf.Ticker(symbol).history(period="1y" if days <= 260 else "2y", interval="1d", auto_adjust=False)
    if df.empty:
        raise ValueError(f"no daily data for {symbol}")
    return df[["Open", "High", "Low", "Close", "Volume"]].tail(days)


def intraday_bars(symbol: str, demo: bool, interval: str = "1m", days_back: int = 0) -> pd.DataFrame:
    """Regular-session bars for one day (0 = most recent session)."""
    if demo:
        df = demo_intraday(symbol, day_offset=days_back)
        if interval != "1m":
            df = resample(df, interval)
        return df
    yf = _yf()
    period = "7d" if interval == "1m" else "30d"
    df = yf.Ticker(symbol).history(period=period, interval=interval, prepost=False)
    if df.empty:
        raise ValueError(f"no intraday data for {symbol}")
    df = df[["Open", "High", "Low", "Close", "Volume"]]
    sessions = sorted({ts.date() for ts in df.index})
    day = sessions[-1 - days_back]
    return df[[ts.date() == day for ts in df.index]]


def resample(df: pd.DataFrame, interval: str) -> pd.DataFrame:
    rule = interval.replace("m", "min") if interval.endswith("m") else interval
    out = df.resample(rule, label="left", closed="left").agg(
        {"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}
    )
    return out.dropna()


# ------------------------------------------------------------------- indicators

def atr(df: pd.DataFrame, n: int = 14) -> float:
    prev = df["Close"].shift(1)
    tr = pd.concat([df["High"] - df["Low"], (df["High"] - prev).abs(), (df["Low"] - prev).abs()], axis=1).max(axis=1)
    return float(tr.rolling(n).mean().iloc[-1])


def rsi(series: pd.Series, n: int = 14) -> float:
    delta = series.diff()
    up = delta.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    down = (-delta.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    rs = up / down.replace(0, np.nan)
    val = 100 - 100 / (1 + rs.iloc[-1])
    return float(val) if not math.isnan(val) else 50.0


def vwap(df: pd.DataFrame) -> pd.Series:
    typical = (df["High"] + df["Low"] + df["Close"]) / 3
    return (typical * df["Volume"]).cumsum() / df["Volume"].cumsum()


@dataclass
class OpeningRange:
    high: float
    low: float
    end: pd.Timestamp

    @property
    def width(self) -> float:
        return self.high - self.low


def opening_range(df: pd.DataFrame, minutes: int = 15) -> OpeningRange:
    first = df.index[0]
    window = df[df.index < first + pd.Timedelta(minutes=minutes)]
    return OpeningRange(float(window["High"].max()), float(window["Low"].min()), first + pd.Timedelta(minutes=minutes))


def r2(x: float) -> float:
    return round(float(x), 2)


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


__all__ = [n for n in dir() if not n.startswith("_")] + ["timedelta"]


def shared_flags():
    """Parent parser so --demo / --json work before or after a subcommand."""
    import argparse
    parent = argparse.ArgumentParser(add_help=False)
    parent.add_argument("--demo", action="store_true", default=argparse.SUPPRESS, help="use synthetic offline data")
    parent.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="machine-readable output")
    return parent


def intraday_history(symbol: str, demo: bool, interval: str = "5m", sessions: int = 60) -> list:
    """List of per-session regular-hours DataFrames, oldest first."""
    if demo:
        return [resample(demo_intraday(symbol, day_offset=d), interval) if interval != "1m" else demo_intraday(symbol, day_offset=d)
                for d in range(sessions - 1, -1, -1)]
    yf = _yf()
    period = "7d" if interval == "1m" else "60d"
    df = yf.Ticker(symbol).history(period=period, interval=interval, prepost=False)
    if df.empty:
        raise ValueError(f"no intraday data for {symbol}")
    df = df[["Open", "High", "Low", "Close", "Volume"]]
    days = {}
    for ts in df.index:
        days.setdefault(ts.date(), []).append(ts)
    return [df.loc[idx] for _, idx in sorted(days.items())][-sessions:]
