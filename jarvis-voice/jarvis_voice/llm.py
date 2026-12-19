"""Tiny OpenAI-compatible client (stdlib only)."""

from __future__ import annotations

import json
import re
import threading
import urllib.error
import urllib.request
import uuid
from collections import OrderedDict

from .config import Settings

MAX_TURNS = 20  # user+assistant messages kept per conversation
MAX_SESSIONS = 200


class LLMError(RuntimeError):
    pass


def _headers(settings: Settings, content_type: str | None = "application/json") -> dict:
    h = {"Accept": "application/json"}
    if content_type:
        h["Content-Type"] = content_type
    if settings.llm_api_key:
        h["Authorization"] = f"Bearer {settings.llm_api_key}"
    return h


def _post(url: str, data: bytes, headers: dict, timeout: float = 60) -> dict:
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")[:300]
        raise LLMError(f"HTTP {exc.code} from {url}: {body}") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise LLMError(f"Cannot reach {url}: {exc}") from exc


_THINK = re.compile(r"<think>.*?</think>", re.S)
_MD = re.compile(r"[*_`#>]+")


def clean_for_speech(text: str) -> str:
    """Strip reasoning blocks and markdown so TTS reads it naturally."""
    text = _THINK.sub("", text)
    text = _MD.sub("", text)
    text = re.sub(r"^\s*[-•]\s+", "", text, flags=re.M)
    return re.sub(r"\s+", " ", text).strip()


def chat_completion(settings: Settings, messages: list[dict]) -> str:
    payload = {"model": settings.llm_model, "messages": messages, "temperature": 0.6}
    data = _post(
        f"{settings.llm_base_url}/chat/completions",
        json.dumps(payload).encode("utf-8"),
        _headers(settings),
    )
    try:
        content = data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError) as exc:
        raise LLMError(f"Unexpected response: {str(data)[:300]}") from exc
    return clean_for_speech(content)


def transcribe(settings: Settings, audio: bytes, filename: str, mime: str) -> str:
    """Speech-to-text via the OpenAI-compatible /audio/transcriptions."""
    boundary = uuid.uuid4().hex
    lang = settings.language.split("-")[0]
    parts = []
    for name, value in (("model", settings.stt_model), ("language", lang)):
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        )
    parts.append(
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: {mime}\r\n\r\n"
        ).encode()
        + audio
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    data = _post(
        f"{settings.llm_base_url}/audio/transcriptions",
        b"".join(parts),
        _headers(settings, f"multipart/form-data; boundary={boundary}"),
        timeout=120,
    )
    return (data.get("text") or "").strip()


class Conversations:
    """Per-session chat history (browser tab or phone call), bounded in size."""

    def __init__(self, settings: Settings, completer=chat_completion):
        self.settings = settings
        self._complete = completer
        self._sessions: OrderedDict[str, list[dict]] = OrderedDict()
        self._lock = threading.Lock()

    def start(self, session_id: str, context: str = "") -> None:
        with self._lock:
            history: list[dict] = []
            if context:
                history.append({"role": "system", "content": context})
            self._sessions[session_id] = history
            self._trim_sessions()

    def add_assistant(self, session_id: str, text: str) -> None:
        with self._lock:
            self._sessions.setdefault(session_id, []).append({"role": "assistant", "content": text})

    def reply(self, session_id: str, user_text: str) -> str:
        with self._lock:
            history = self._sessions.setdefault(session_id, [])
            self._sessions.move_to_end(session_id)
            history.append({"role": "user", "content": user_text})
            pinned = [m for m in history if m["role"] == "system"]
            turns = [m for m in history if m["role"] != "system"][-MAX_TURNS:]
            history[:] = pinned + turns
            messages = [{"role": "system", "content": self.settings.system_prompt}] + list(history)
            self._trim_sessions()
        answer = self._complete(self.settings, messages) or "죄송합니다, 다시 한 번 말씀해 주시겠어요?"
        self.add_assistant(session_id, answer)
        return answer

    def end(self, session_id: str) -> None:
        with self._lock:
            self._sessions.pop(session_id, None)

    def _trim_sessions(self) -> None:
        while len(self._sessions) > MAX_SESSIONS:
            self._sessions.popitem(last=False)
