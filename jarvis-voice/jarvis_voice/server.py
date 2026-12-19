"""HTTP servers.

Two listeners, on purpose:
  * UI server  (JARVIS_PORT, default 127.0.0.1:8765): the hands-free voice
    page and its JSON API. Keep it on localhost.
  * Phone server (TWILIO_WEBHOOK_PORT, default 8766): only /twilio/* webhooks,
    every request checked against Twilio's signature. This is the only port
    you expose through a tunnel.
"""

from __future__ import annotations

import json
import logging
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import phone
from .config import Settings
from .llm import Conversations, LLMError, transcribe

log = logging.getLogger("jarvis_voice")
WEB_DIR = Path(__file__).resolve().parent.parent / "web"
MAX_AUDIO_BYTES = 15 * 1024 * 1024


class App:
    def __init__(self, settings: Settings, conversations: Conversations | None = None, transcriber=transcribe):
        self.settings = settings
        self.conversations = conversations or Conversations(settings)
        self.transcriber = transcriber

    # ------------------------------------------------------------ phone
    def phone_voice(self, params: dict[str, str], reason: str) -> str:
        s = self.settings
        call_sid = params.get("CallSid", "")
        outbound = params.get("Direction", "").startswith("outbound")
        if not outbound:
            caller = phone.normalize_number(params.get("From", ""))
            if caller != phone.normalize_number(s.owner_phone_number):
                log.warning("Rejected inbound call from %s", caller)
                return phone.twiml_hangup(s, "죄송합니다. 등록된 번호만 자비스와 통화할 수 있습니다.")
        if outbound and reason:
            context = (
                f"지금 당신이 보스에게 직접 전화를 걸었습니다. 전화한 이유: {reason} "
                "보스의 답을 듣고, 필요한 확인을 받은 뒤 짧게 마무리하세요."
            )
            opener = f"보스, 자비스입니다. {reason}"
        else:
            context = "보스가 당신에게 전화했습니다. 전화 통화이므로 아주 짧게 답하세요."
            opener = "네 보스, 자비스입니다. 무엇을 도와드릴까요?"
        self.conversations.start(call_sid, context)
        self.conversations.add_assistant(call_sid, opener)
        return phone.twiml_speak_and_listen(s, opener)

    def phone_gather(self, params: dict[str, str]) -> str:
        s = self.settings
        call_sid = params.get("CallSid", "")
        heard = (params.get("SpeechResult") or "").strip()
        if not heard:
            return phone.twiml_speak_and_listen(s, "잘 못 들었습니다. 다시 말씀해 주세요.")
        if phone.is_goodbye(heard):
            self.conversations.end(call_sid)
            return phone.twiml_hangup(s, "알겠습니다, 보스. 나머지는 제가 처리하겠습니다.")
        try:
            answer = self.conversations.reply(call_sid, heard)
        except LLMError as exc:
            log.error("LLM failed during call: %s", exc)
            answer = "지금 두뇌 서버에 연결이 안 됩니다. 잠시 후 다시 말씀해 주세요."
        return phone.twiml_speak_and_listen(s, answer)

    def phone_silence(self, params: dict[str, str], n: int) -> str:
        if n >= 3:
            self.conversations.end(params.get("CallSid", ""))
            return phone.twiml_hangup(self.settings, "말씀이 없으셔서 끊겠습니다. 필요하시면 다시 불러 주세요.")
        return phone.twiml_speak_and_listen(self.settings, "듣고 있습니다, 보스.", silence_count=n)

    # ------------------------------------------------------------ UI API
    def config(self) -> dict:
        s = self.settings
        return {
            "language": s.language,
            "model": s.llm_model,
            "phone": {"configured": s.twilio_configured, "missing": s.missing_twilio_settings()},
        }


def _read_body(handler: BaseHTTPRequestHandler, limit: int = 1024 * 1024) -> bytes:
    length = int(handler.headers.get("Content-Length") or 0)
    if length > limit:
        raise ValueError("body too large")
    return handler.rfile.read(length) if length else b""


class _Base(BaseHTTPRequestHandler):
    app: App
    server_version = "JarvisVoice/0.1"

    def log_message(self, fmt, *args):  # route through logging
        log.info("%s %s", self.address_string(), fmt % args)

    def _send(self, status: int, body: bytes, ctype: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, data: dict) -> None:
        self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")


class UIHandler(_Base):
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path in ("/", "/index.html"):
            self._send(200, (WEB_DIR / "index.html").read_bytes(), "text/html; charset=utf-8")
        elif path == "/api/config":
            self._json(200, self.app.config())
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        # Browsers send Origin on cross-site POSTs; refuse those (CSRF guard).
        origin = self.headers.get("Origin")
        host = self.headers.get("Host", "")
        if origin and urllib.parse.urlsplit(origin).netloc != host:
            return self._json(403, {"error": "cross-origin request refused"})
        try:
            if path == "/api/chat":
                data = json.loads(_read_body(self) or b"{}")
                text = str(data.get("text", "")).strip()
                session = str(data.get("session", "web"))[:64]
                if not text:
                    return self._json(400, {"error": "text is required"})
                self._json(200, {"reply": self.app.conversations.reply(session, text)})
            elif path == "/api/reset":
                data = json.loads(_read_body(self) or b"{}")
                self.app.conversations.end(str(data.get("session", "web"))[:64])
                self._json(200, {"ok": True})
            elif path == "/api/transcribe":
                audio = _read_body(self, MAX_AUDIO_BYTES)
                mime = (self.headers.get("Content-Type") or "audio/webm").split(";")[0]
                ext = {"audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/wav": "wav"}.get(mime, "webm")
                self._json(200, {"text": self.app.transcriber(self.app.settings, audio, f"speech.{ext}", mime)})
            elif path == "/api/call":
                data = json.loads(_read_body(self) or b"{}")
                reason = str(data.get("reason", "")).strip() or "확인하실 일이 있어서 전화드렸습니다."
                result = phone.place_call(self.app.settings, reason, force=bool(data.get("force")))
                self._json(200, result)
            else:
                self._json(404, {"error": "not found"})
        except (LLMError, phone.PhoneError) as exc:
            self._json(502, {"error": str(exc)})
        except ValueError as exc:
            self._json(400, {"error": str(exc)})


class PhoneHandler(_Base):
    def do_GET(self):
        self._json(404, {"error": "not found"})

    def do_POST(self):
        s = self.app.settings
        split = urllib.parse.urlsplit(self.path)
        try:
            raw = _read_body(self).decode("utf-8")
        except ValueError:
            return self._json(413, {"error": "too large"})
        params = dict(urllib.parse.parse_qsl(raw, keep_blank_values=True))
        if s.validate_twilio_signature:
            signed_url = s.public_base_url + self.path
            if not phone.is_valid_signature(
                s.twilio_auth_token, signed_url, params, self.headers.get("X-Twilio-Signature", "")
            ):
                log.warning("Bad Twilio signature for %s", signed_url)
                return self._json(403, {"error": "invalid signature"})
        query = dict(urllib.parse.parse_qsl(split.query))
        if split.path == "/twilio/voice":
            xml = self.app.phone_voice(params, query.get("reason", ""))
        elif split.path == "/twilio/gather":
            xml = self.app.phone_gather(params)
        elif split.path == "/twilio/silence":
            try:
                n = int(query.get("n", "1"))
            except ValueError:
                n = 1
            xml = self.app.phone_silence(params, n)
        else:
            return self._json(404, {"error": "not found"})
        self._send(200, xml.encode("utf-8"), "text/xml; charset=utf-8")


def make_servers(app: App, ui_port: int, phone_port: int, host: str = "127.0.0.1", phone_host: str = "127.0.0.1"):
    ui_handler = type("BoundUI", (UIHandler,), {"app": app})
    phone_handler = type("BoundPhone", (PhoneHandler,), {"app": app})
    return (
        ThreadingHTTPServer((host, ui_port), ui_handler),
        ThreadingHTTPServer((phone_host, phone_port), phone_handler),
    )


def serve(settings: Settings, phone_port: int) -> None:
    app = App(settings)
    ui, ph = make_servers(app, settings.port, phone_port, settings.host)
    threading.Thread(target=ph.serve_forever, daemon=True).start()
    print(f"자비스 음성 페이지:  http://{settings.host}:{settings.port}")
    print(f"전화 웹훅 포트:      http://127.0.0.1:{phone_port}  (이 포트만 터널로 공개하세요)")
    if not settings.twilio_configured:
        print("전화 기능 꺼짐. 빠진 설정: " + ", ".join(settings.missing_twilio_settings()))
    try:
        ui.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ui.shutdown()
        ph.shutdown()
