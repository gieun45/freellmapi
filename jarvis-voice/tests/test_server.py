import json
import threading
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

import pytest

from jarvis_voice import phone
from jarvis_voice.config import Settings
from jarvis_voice.llm import Conversations, LLMError, clean_for_speech
from jarvis_voice.server import App, make_servers


class FakeBrain:
    def __init__(self):
        self.calls = []
        self.fail = False

    def __call__(self, settings, messages):
        if self.fail:
            raise LLMError("down")
        self.calls.append(messages)
        return f"답변 {len(self.calls)}"


@pytest.fixture
def env(tmp_path):
    s = Settings(
        public_base_url="https://jarvis.example.com",
        twilio_account_sid="AC1",
        twilio_auth_token="tok",
        twilio_from_number="+15550001111",
        owner_phone_number="+82 10-1234-5678",
        state_dir=tmp_path,
    )
    brain = FakeBrain()
    app = App(s, Conversations(s, completer=brain), transcriber=lambda st, a, f, m: f"들림:{len(a)}:{m}")
    ui, ph = make_servers(app, 0, 0)
    for srv in (ui, ph):
        threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield s, brain, f"http://127.0.0.1:{ui.server_address[1]}", f"http://127.0.0.1:{ph.server_address[1]}"
    ui.shutdown()
    ph.shutdown()


def post(url, data: bytes, headers=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method="POST")
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def twilio_post(s, base, path, params, sign=True):
    headers = {"Content-Type": "application/x-www-form-urlencoded"}
    if sign:
        headers["X-Twilio-Signature"] = phone.compute_signature(s.twilio_auth_token, s.public_base_url + path, params)
    return post(base + path, urllib.parse.urlencode(params).encode(), headers)


def test_ui_page_and_chat_keep_history(env):
    s, brain, ui, _ = env
    with urllib.request.urlopen(ui + "/") as r:
        assert "J.A.R.V.I.S" in r.read().decode()
    cfg = json.loads(urllib.request.urlopen(ui + "/api/config").read())
    assert cfg["phone"]["configured"] is True
    h = {"Content-Type": "application/json"}
    assert json.loads(post(ui + "/api/chat", json.dumps({"session": "a", "text": "안녕"}).encode(), h)[1])["reply"] == "답변 1"
    post(ui + "/api/chat", json.dumps({"session": "a", "text": "두번째"}).encode(), h)
    roles = [m["role"] for m in brain.calls[-1]]
    assert roles == ["system", "user", "assistant", "user"]


def test_ui_refuses_cross_origin_post(env):
    _, _, ui, _ = env
    status, _ = post(ui + "/api/chat", b'{"text":"x"}', {"Origin": "https://evil.example", "Content-Type": "application/json"})
    assert status == 403


def test_transcribe_passes_audio(env):
    _, _, ui, _ = env
    status, body = post(ui + "/api/transcribe", b"abc", {"Content-Type": "audio/webm;codecs=opus"})
    assert status == 200 and json.loads(body)["text"] == "들림:3:audio/webm"


def test_phone_rejects_unsigned_requests(env):
    s, _, _, ph = env
    status, _ = twilio_post(s, ph, "/twilio/voice", {"CallSid": "CA1"}, sign=False)
    assert status == 403


def test_phone_port_does_not_serve_ui(env):
    _, _, _, ph = env
    with pytest.raises(urllib.error.HTTPError):
        urllib.request.urlopen(ph + "/")


def test_outbound_call_conversation(env):
    s, brain, _, ph = env
    path = "/twilio/voice?" + urllib.parse.urlencode({"reason": "광고 승인이 필요합니다."})
    status, xml = twilio_post(s, ph, path, {"CallSid": "CA1", "Direction": "outbound-api"})
    assert status == 200
    say = ET.fromstring(xml).find("Gather/Say").text
    assert "광고 승인이 필요합니다." in say

    status, xml = twilio_post(s, ph, "/twilio/gather", {"CallSid": "CA1", "SpeechResult": "응 진행해"})
    assert ET.fromstring(xml).find("Gather/Say").text == "답변 1"
    sent = brain.calls[-1]
    assert any("광고 승인" in m["content"] for m in sent if m["role"] == "system")
    assert sent[-1] == {"role": "user", "content": "응 진행해"}

    status, xml = twilio_post(s, ph, "/twilio/gather", {"CallSid": "CA1", "SpeechResult": "고마워 이제 끊어"})
    assert ET.fromstring(xml).find("Hangup") is not None


def test_inbound_only_from_owner(env):
    s, _, _, ph = env
    _, xml = twilio_post(s, ph, "/twilio/voice", {"CallSid": "CA2", "Direction": "inbound", "From": "+15559999999"})
    assert ET.fromstring(xml).find("Hangup") is not None
    _, xml = twilio_post(s, ph, "/twilio/voice", {"CallSid": "CA3", "Direction": "inbound", "From": "+821012345678"})
    assert ET.fromstring(xml).find("Gather") is not None


def test_llm_failure_and_silence_keep_call_alive(env):
    s, brain, _, ph = env
    brain.fail = True
    _, xml = twilio_post(s, ph, "/twilio/gather", {"CallSid": "CA4", "SpeechResult": "날씨 어때"})
    assert "연결" in ET.fromstring(xml).find("Gather/Say").text
    _, xml = twilio_post(s, ph, "/twilio/silence?n=1", {"CallSid": "CA4"})
    assert ET.fromstring(xml).find("Redirect").text == "/twilio/silence?n=2"
    _, xml = twilio_post(s, ph, "/twilio/silence?n=3", {"CallSid": "CA4"})
    assert ET.fromstring(xml).find("Hangup") is not None


def test_clean_for_speech():
    assert clean_for_speech("<think>hmm</think>**네**, 보스.\n- 항목") == "네, 보스. 항목"
