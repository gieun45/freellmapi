"""Phone calls through Twilio: place calls, build TwiML, verify webhooks.

Flow when Jarvis calls you:
  1. `place_call()` asks Twilio to dial OWNER_PHONE_NUMBER.
  2. When you pick up, Twilio fetches PUBLIC_BASE_URL/twilio/voice.
  3. Jarvis speaks, then <Gather input="speech"> listens; you just talk
     (no keypad). Twilio posts the transcript to /twilio/gather.
  4. The LLM answers, Jarvis speaks and listens again, until you say bye.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

from .config import Settings

TWILIO_API = "https://api.twilio.com/2010-04-01"
GOODBYE_WORDS = ("끊어", "끊을게", "끊자", "그만", "바이", "잘 있어", "수고해", "bye", "goodbye", "hang up")


class PhoneError(RuntimeError):
    pass


# ---------------------------------------------------------------- signature

def compute_signature(auth_token: str, url: str, params: dict[str, str]) -> str:
    """Twilio's X-Twilio-Signature: HMAC-SHA1(url + sorted k+v), base64."""
    payload = url + "".join(k + params[k] for k in sorted(params))
    digest = hmac.new(auth_token.encode(), payload.encode("utf-8"), hashlib.sha1).digest()
    return base64.b64encode(digest).decode()


def is_valid_signature(auth_token: str, url: str, params: dict[str, str], signature: str) -> bool:
    if not auth_token or not signature:
        return False
    return hmac.compare_digest(compute_signature(auth_token, url, params), signature)


def normalize_number(number: str) -> str:
    return "".join(ch for ch in number if ch.isdigit() or ch == "+")


def is_goodbye(text: str) -> bool:
    t = text.lower().replace(" ", "")
    return any(w.replace(" ", "") in t for w in GOODBYE_WORDS)


# ---------------------------------------------------------------- TwiML

def _say(settings: Settings, text: str) -> str:
    return (
        f"<Say voice={quoteattr(settings.twilio_voice)} language={quoteattr(settings.language)}>"
        f"{escape(text)}</Say>"
    )


def twiml_speak_and_listen(settings: Settings, text: str, silence_count: int = 0) -> str:
    """Speak `text`, then listen for speech. Speaking over Jarvis interrupts it."""
    gather = (
        f'<Gather input="speech" language={quoteattr(settings.language)} '
        f'speechTimeout="auto" action="/twilio/gather" method="POST">'
        f"{_say(settings, text)}</Gather>"
    )
    redirect = f'<Redirect method="POST">/twilio/silence?n={silence_count + 1}</Redirect>'
    return f'<?xml version="1.0" encoding="UTF-8"?><Response>{gather}{redirect}</Response>'


def twiml_hangup(settings: Settings, text: str) -> str:
    return f'<?xml version="1.0" encoding="UTF-8"?><Response>{_say(settings, text)}<Hangup/></Response>'


# ---------------------------------------------------------------- call guard

class CallLog:
    """Remembers when Jarvis called, so it only calls when it matters."""

    def __init__(self, state_dir: Path):
        self.path = Path(state_dir) / "calls.json"

    def _load(self) -> list[float]:
        try:
            return [float(t) for t in json.loads(self.path.read_text())]
        except (OSError, ValueError, TypeError):
            return []

    def record(self, now: float | None = None) -> None:
        now = now or time.time()
        times = [t for t in self._load() if now - t < 86400] + [now]
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(times))

    def blocked_reason(self, settings: Settings, now: float | None = None) -> str | None:
        now = now or time.time()
        recent = [t for t in self._load() if now - t < 86400]
        if len(recent) >= settings.max_calls_per_day:
            return f"오늘 이미 {len(recent)}번 전화했습니다 (하루 최대 {settings.max_calls_per_day}번)."
        if recent:
            gap = (now - max(recent)) / 60
            if gap < settings.min_minutes_between_calls:
                return (
                    f"마지막 전화 후 {gap:.0f}분밖에 지나지 않았습니다 "
                    f"(최소 {settings.min_minutes_between_calls}분 간격)."
                )
        return None


# ---------------------------------------------------------------- REST

def place_call(settings: Settings, reason: str, to: str | None = None, force: bool = False,
               opener=urllib.request.urlopen) -> dict:
    """Ask Twilio to call the owner. `reason` is what Jarvis opens with."""
    missing = settings.missing_twilio_settings()
    if missing:
        raise PhoneError("전화 설정이 빠졌습니다: " + ", ".join(missing))
    log = CallLog(settings.state_dir)
    if not force:
        blocked = log.blocked_reason(settings)
        if blocked:
            raise PhoneError(blocked + " 꼭 필요하면 --force 를 쓰세요.")

    query = urllib.parse.urlencode({"reason": reason[:600]})
    form = urllib.parse.urlencode(
        {
            "To": to or settings.owner_phone_number,
            "From": settings.twilio_from_number,
            "Url": f"{settings.public_base_url}/twilio/voice?{query}",
            "Method": "POST",
        }
    ).encode()
    token = base64.b64encode(f"{settings.twilio_account_sid}:{settings.twilio_auth_token}".encode()).decode()
    req = urllib.request.Request(
        f"{TWILIO_API}/Accounts/{settings.twilio_account_sid}/Calls.json",
        data=form,
        headers={"Authorization": f"Basic {token}", "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with opener(req, timeout=30) as resp:
            data = json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        raise PhoneError(f"Twilio 오류 {exc.code}: {exc.read().decode('utf-8', 'replace')[:300]}") from exc
    except urllib.error.URLError as exc:
        raise PhoneError(f"Twilio에 연결할 수 없습니다: {exc}") from exc
    log.record()
    return {"sid": data.get("sid"), "status": data.get("status")}
