import os
import sys
import types
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS))


@pytest.fixture(autouse=True)
def state_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("TRADER_STATE_DIR", str(tmp_path))
    import common
    monkeypatch.setattr(common, "STATE_DIR", tmp_path)
    return tmp_path


def make_session(day="2026-12-15", tz="America/New_York", start="09:30", minutes=390, p0=100.0, vol=0.001, seed=0, drift=0.0):
    rng = np.random.default_rng(seed)
    idx = pd.date_range(f"{day} {start}", periods=minutes, freq="1min", tz=tz)
    close = p0 * np.exp(np.cumsum(rng.normal(drift, vol, minutes)))
    open_ = np.r_[p0, close[:-1]]
    return pd.DataFrame({"Open": open_, "High": np.maximum(open_, close) * 1.0002, "Low": np.minimum(open_, close) * 0.9998,
                         "Close": close, "Volume": np.full(minutes, 1000)}, index=idx)


class FakeTicker:
    def __init__(self, frames, symbol):
        self.frames, self.symbol = frames, symbol
        self.news = [{"id": "1", "content": {"title": f"{symbol} beats estimates", "pubDate": "2026-12-15T13:00:00Z",
                                             "provider": {"displayName": "Fake"}, "canonicalUrl": {"url": "https://example.com"}}}]

    def history(self, period=None, interval="1d", prepost=False, auto_adjust=True, **kw):
        return self.frames[(self.symbol, interval)].copy()


@pytest.fixture
def fake_yf(monkeypatch):
    """A stand-in for yfinance that returns frames shaped like Yahoo's (tz-aware, extra columns, pre-market bars)."""
    frames = {}
    mod = types.SimpleNamespace()
    mod.Ticker = lambda s: FakeTicker(frames, s)

    def download(tickers, **kw):
        cols = {}
        for t in tickers:
            if (t, "1d") not in frames:
                continue
            df = frames[(t, "1d")]
            for col in df.columns:
                cols[(t, col)] = df[col]
        return pd.DataFrame(cols)
    mod.download = download
    import common
    monkeypatch.setattr(common, "_yf", lambda: mod)
    return frames
