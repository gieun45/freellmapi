import os
from pathlib import Path

HOME = Path(os.environ.get("BLOCKREEL_HOME", Path.home() / ".blockreel"))
MODELS = HOME / "models"
PROJECTS = HOME / "projects"
STUDIO = Path(__file__).resolve().parent.parent
ENGINE = STUDIO / "engine"
WEB = STUDIO / "web"

KOKORO = MODELS / "kokoro.onnx"
VOICES = MODELS / "voices.bin"
ASR = MODELS / "asr"

MODEL_URLS = {
    "kokoro": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
    "voices": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
    "asr": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-zipformer-en-2023-06-26.tar.bz2",
}


def project_dir(pid: str) -> Path:
    d = PROJECTS / pid
    d.mkdir(parents=True, exist_ok=True)
    return d


def new_pid(idea: str) -> str:
    import re
    import secrets
    slug = re.sub(r"[^a-z0-9]+", "-", str(idea).lower()).strip("-")[:24].strip("-") or "video"
    return f"{slug}-{secrets.token_hex(3)}"
