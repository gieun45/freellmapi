"""Settings, read from environment variables (and an optional .env file)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def load_dotenv(path: Path) -> None:
    """Minimal .env loader: KEY=VALUE lines; existing env vars win."""
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


DEFAULT_SYSTEM_PROMPT = (
    "당신은 자비스(Jarvis)입니다. 주인을 '보스'라고 부르는 유능하고 침착한 개인 비서입니다. "
    "항상 한국어로, 소리 내어 읽기 좋은 짧은 문장 1~3개로 답하세요. "
    "마크다운, 목록 기호, 이모지, URL은 쓰지 마세요."
)


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass
class Settings:
    # LLM: any OpenAI-compatible endpoint (freellmapi, Ollama, OpenAI...).
    llm_base_url: str = "http://localhost:3001/v1"
    llm_api_key: str = ""
    llm_model: str = "auto"
    stt_model: str = "whisper-1"
    system_prompt: str = DEFAULT_SYSTEM_PROMPT
    language: str = "ko-KR"

    # Local web server.
    host: str = "127.0.0.1"
    port: int = 8765

    # Phone calls (Twilio).
    public_base_url: str = ""  # e.g. https://xxxx.trycloudflare.com
    twilio_account_sid: str = ""
    twilio_auth_token: str = ""
    twilio_from_number: str = ""
    owner_phone_number: str = ""
    twilio_voice: str = "Polly.Seoyeon-Neural"
    validate_twilio_signature: bool = True

    # "Only call when it matters" guard.
    max_calls_per_day: int = 3
    min_minutes_between_calls: int = 60
    state_dir: Path = field(default_factory=lambda: Path.home() / ".jarvis-voice")

    @property
    def twilio_configured(self) -> bool:
        return all(
            [
                self.twilio_account_sid,
                self.twilio_auth_token,
                self.twilio_from_number,
                self.owner_phone_number,
                self.public_base_url,
            ]
        )

    def missing_twilio_settings(self) -> list[str]:
        names = {
            "TWILIO_ACCOUNT_SID": self.twilio_account_sid,
            "TWILIO_AUTH_TOKEN": self.twilio_auth_token,
            "TWILIO_FROM_NUMBER": self.twilio_from_number,
            "OWNER_PHONE_NUMBER": self.owner_phone_number,
            "PUBLIC_BASE_URL": self.public_base_url,
        }
        return [k for k, v in names.items() if not v]


def load_settings(env_file: Path | None = None) -> Settings:
    load_dotenv(env_file or Path.cwd() / ".env")
    e = os.environ.get
    s = Settings()
    s.llm_base_url = e("LLM_BASE_URL", s.llm_base_url).rstrip("/")
    s.llm_api_key = e("LLM_API_KEY", s.llm_api_key)
    s.llm_model = e("LLM_MODEL", s.llm_model)
    s.stt_model = e("STT_MODEL", s.stt_model)
    s.system_prompt = e("JARVIS_SYSTEM_PROMPT", s.system_prompt)
    s.language = e("JARVIS_LANGUAGE", s.language)
    s.host = e("JARVIS_HOST", s.host)
    s.port = _int("JARVIS_PORT", s.port)
    s.public_base_url = e("PUBLIC_BASE_URL", "").rstrip("/")
    s.twilio_account_sid = e("TWILIO_ACCOUNT_SID", "")
    s.twilio_auth_token = e("TWILIO_AUTH_TOKEN", "")
    s.twilio_from_number = e("TWILIO_FROM_NUMBER", "")
    s.owner_phone_number = e("OWNER_PHONE_NUMBER", "")
    s.twilio_voice = e("TWILIO_VOICE", s.twilio_voice)
    s.validate_twilio_signature = e("TWILIO_VALIDATE_SIGNATURE", "1") not in ("0", "false", "no")
    s.max_calls_per_day = _int("MAX_CALLS_PER_DAY", s.max_calls_per_day)
    s.min_minutes_between_calls = _int("MIN_MINUTES_BETWEEN_CALLS", s.min_minutes_between_calls)
    if e("JARVIS_STATE_DIR"):
        s.state_dir = Path(e("JARVIS_STATE_DIR"))
    return s
