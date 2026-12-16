#!/usr/bin/env python3
"""News Monitor: pull the latest headlines for tickers and flag market-moving ones.

Sources: Yahoo Finance (via yfinance) and Google News RSS. Headlines are tagged
with a keyword-based catalyst type and a rough bullish / bearish lean, and new
ones (not seen on a previous run) are marked so Claude can alert on them.
"""
import argparse
import hashlib
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import common as c

CATALYSTS = {
    "earnings": r"earnings|\beps\b|revenue|guidance|quarter|\bq[1-4]\b|results|estimates|outlook|forecast",
    "m&a": r"merger|acquir|acquisition|buyout|takeover|deal",
    "analyst": r"upgrade|downgrade|price target|initiat|rating",
    "regulatory": r"sec\b|fda|ftc|doj|lawsuit|probe|investigation|antitrust|recall",
    "product": r"launch|unveil|release|announce|partnership|contract",
    "macro": r"fed\b|cpi|inflation|rate cut|rate hike|jobs report|tariff",
}
BULL = r"\b(beats?|surg\w*|soar\w*|jump\w*|rall\w*|upgrad\w*|record|strong|rais\w*|wins?|approv\w*|tops?|boost\w*|outperform\w*)\b"
BEAR = r"\b(miss\w*|plung\w*|fall\w*|drop\w*|slump\w*|downgrad\w*|weak\w*|probe\w*|recall\w*|lawsuit\w*|delay\w*|warn\w*|sink\w*|tumbl\w*|cuts? (guidance|outlook|forecast)|layoffs?)\b"


def classify(title: str):
    t = title.lower()
    kinds = [k for k, rx in CATALYSTS.items() if re.search(rx, t)]
    b, s = len(re.findall(BULL, t)), len(re.findall(BEAR, t))
    lean = "bullish" if b > s else "bearish" if s > b else "neutral"
    return kinds, lean


def from_yahoo(symbol):
    try:
        yf = c._yf()
    except SystemExit:  # yfinance not installed: Google News still works
        return []
    items = []
    for n in (yf.Ticker(symbol).news or [])[:15]:
        content = n.get("content", n)
        title = content.get("title")
        if not title:
            continue
        ts = content.get("pubDate") or n.get("providerPublishTime")
        if isinstance(ts, (int, float)):
            ts = datetime.fromtimestamp(ts, timezone.utc).isoformat()
        provider = (content.get("provider") or {}).get("displayName") if isinstance(content.get("provider"), dict) else n.get("publisher")
        link = (content.get("canonicalUrl") or {}).get("url") if isinstance(content.get("canonicalUrl"), dict) else n.get("link")
        items.append({"title": title, "source": provider or "Yahoo", "time": ts, "url": link})
    return items


def from_google(symbol):
    q = urllib.parse.quote(f"{symbol} stock")
    url = f"https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "trader-skill/1.0"}), timeout=10) as r:
            root = ET.fromstring(r.read())
    except Exception:  # noqa: BLE001
        return []
    items = []
    for it in root.iter("item"):
        title = re.sub(r"\s+-\s+[^-]+$", "", it.findtext("title") or "")  # Google appends " - Source"
        src = it.findtext("source") or "Google News"
        try:
            ts = parsedate_to_datetime(it.findtext("pubDate")).isoformat()
        except Exception:  # noqa: BLE001
            ts = None
        items.append({"title": title, "source": src, "time": ts, "url": it.findtext("link")})
        if len(items) >= 15:
            break
    return items


def demo_news(symbol):
    now = datetime.now(timezone.utc).isoformat()
    return [
        {"title": f"{symbol} shares surge after earnings beat and raised guidance", "source": "Demo Wire", "time": now, "url": None},
        {"title": f"Analyst upgrades {symbol}, lifts price target", "source": "Demo Street", "time": now, "url": None},
        {"title": f"{symbol} faces regulatory probe over product recall", "source": "Demo Journal", "time": now, "url": None},
    ]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("symbols", nargs="*")
    p.add_argument("--only-new", action="store_true", help="show only headlines not seen before")
    p.add_argument("--demo", action="store_true")
    p.add_argument("--json", action="store_true")
    a = p.parse_args()
    symbols = [s.upper() for s in a.symbols] or c.load_json("watchlist.json", {}).get("symbols") or ["TSLA", "NVDA", "AAPL"]

    seen = set(c.load_json("news_seen.json", []))
    out = []
    for sym in symbols:
        raw = demo_news(sym) if a.demo else from_yahoo(sym) + from_google(sym)
        dedup = {}
        for n in raw:
            key = hashlib.sha1(re.sub(r"\W+", "", n["title"].lower())[:80].encode()).hexdigest()[:16]
            if key in dedup:
                continue
            kinds, lean = classify(n["title"])
            n.update(symbol=sym, id=key, catalysts=kinds, lean=lean, new=key not in seen,
                     impact="high" if {"earnings", "m&a", "regulatory"} & set(kinds) else "medium" if kinds else "low")
            dedup[key] = n
        out.extend(dedup.values())
    seen.update(n["id"] for n in out)
    c.save_json("news_seen.json", sorted(seen)[-5000:])
    if a.only_new:
        out = [n for n in out if n["new"]]
    rank = {"high": 0, "medium": 1, "low": 2}
    out.sort(key=lambda n: n["time"] or "", reverse=True)          # newest first ...
    out.sort(key=lambda n: (not n["new"], rank[n["impact"]]))     # ... within new/high-impact groups
    c.save_json("last_news.json", out)
    if a.json:
        c.emit(out, True)
        return
    for n in out:
        flag = "NEW " if n["new"] else "    "
        print(f"{flag}[{n['symbol']}] {n['impact'].upper():6} {n['lean']:8} {n['title']}  ({n['source']})")
    if not out:
        print("no headlines")


if __name__ == "__main__":
    main()
