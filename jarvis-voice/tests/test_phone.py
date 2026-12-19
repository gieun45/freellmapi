import io
import json
import urllib.parse
import xml.etree.ElementTree as ET

import pytest

from jarvis_voice import phone
from jarvis_voice.config import Settings


def make_settings(tmp_path, **kw):
    s = Settings(
        public_base_url="https://jarvis.example.com",
        twilio_account_sid="AC123",
        twilio_auth_token="secret",
        twilio_from_number="+15550001111",
        owner_phone_number="+821012345678",
        state_dir=tmp_path,
    )
    for k, v in kw.items():
        setattr(s, k, v)
    return s


def test_signature_matches_twilio_reference_example():
    # Example from Twilio's webhook security docs (checked against twilio-python RequestValidator).
    url = "https://mycompany.com/myapp.php?foo=1&bar=2"
    params = {
        "CallSid": "CA1234567890ABCDE",
        "Caller": "+12349013030",
        "Digits": "1234",
        "From": "+12349013030",
        "To": "+18005551212",
    }
    assert phone.compute_signature("12345", url, params) == "0/KCTR6DLpKmkAf8muzZqo1nDgQ="
    assert phone.is_valid_signature("12345", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")
    assert not phone.is_valid_signature("12345", url, params, "nope")
    assert not phone.is_valid_signature("", url, params, "")


def test_twiml_listens_for_speech_and_escapes_text(tmp_path):
    s = make_settings(tmp_path)
    xml = phone.twiml_speak_and_listen(s, "A & B <확인>")
    root = ET.fromstring(xml)
    gather = root.find("Gather")
    assert gather.get("input") == "speech"
    assert gather.get("language") == "ko-KR"
    assert gather.get("speechTimeout") == "auto"
    assert gather.find("Say").text == "A & B <확인>"
    assert root.find("Redirect").text == "/twilio/silence?n=1"


def test_hangup_twiml(tmp_path):
    root = ET.fromstring(phone.twiml_hangup(make_settings(tmp_path), "안녕"))
    assert root.find("Hangup") is not None


@pytest.mark.parametrize("text,expected", [("이제 끊어", True), ("그만해도 돼", True), ("Okay bye", True),
                                           ("광고 진행해", False), ("사진 써도 돼", False)])
def test_goodbye(text, expected):
    assert phone.is_goodbye(text) is expected


def test_call_log_limits(tmp_path):
    s = make_settings(tmp_path, max_calls_per_day=2, min_minutes_between_calls=60)
    log = phone.CallLog(tmp_path)
    assert log.blocked_reason(s, now=1_000_000) is None
    log.record(now=1_000_000)
    assert "분" in log.blocked_reason(s, now=1_000_000 + 600)
    assert log.blocked_reason(s, now=1_000_000 + 3700) is None
    log.record(now=1_000_000 + 3700)
    assert "2번" in log.blocked_reason(s, now=1_000_000 + 9000)
    assert log.blocked_reason(s, now=1_000_000 + 90000) is None


class FakeResp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_place_call_posts_to_twilio(tmp_path):
    s = make_settings(tmp_path)
    seen = {}

    def opener(req, timeout):
        seen["url"] = req.full_url
        seen["form"] = dict(urllib.parse.parse_qsl(req.data.decode()))
        seen["auth"] = req.get_header("Authorization")
        return FakeResp(json.dumps({"sid": "CA999", "status": "queued"}).encode())

    out = phone.place_call(s, "광고 승인이 필요합니다.", opener=opener)
    assert out == {"sid": "CA999", "status": "queued"}
    assert seen["url"].endswith("/Accounts/AC123/Calls.json")
    assert seen["form"]["To"] == "+821012345678"
    assert seen["form"]["From"] == "+15550001111"
    voice_url = urllib.parse.urlsplit(seen["form"]["Url"])
    assert voice_url.path == "/twilio/voice"
    assert dict(urllib.parse.parse_qsl(voice_url.query))["reason"] == "광고 승인이 필요합니다."
    assert seen["auth"].startswith("Basic ")
    # Second call within the interval is refused unless forced.
    with pytest.raises(phone.PhoneError):
        phone.place_call(s, "또", opener=opener)
    phone.place_call(s, "또", opener=opener, force=True)


def test_place_call_requires_settings(tmp_path):
    s = make_settings(tmp_path, twilio_auth_token="", public_base_url="")
    with pytest.raises(phone.PhoneError) as exc:
        phone.place_call(s, "x")
    assert "TWILIO_AUTH_TOKEN" in str(exc.value) and "PUBLIC_BASE_URL" in str(exc.value)
