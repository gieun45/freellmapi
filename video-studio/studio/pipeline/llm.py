"""The writer's brain. In order of preference:

1. claude  - the Claude Code CLI (`claude -p`), the same Claude you run the skill from.
2. openai  - any OpenAI-compatible endpoint, e.g. a local FreeLLMAPI router (http://localhost:3001/v1).
3. offline - a deterministic template writer, so the studio still works with no model at all.

Pick explicitly with BLOCKREEL_LLM=claude|openai|offline.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
import urllib.request

_status_cache = {"t": 0, "v": None}


def openai_cfg():
    return {
        "url": os.environ.get("BLOCKREEL_LLM_URL", "http://localhost:3001/v1").rstrip("/"),
        "key": os.environ.get("BLOCKREEL_LLM_KEY", os.environ.get("FREELLMAPI_KEY", "")),
        "model": os.environ.get("BLOCKREEL_LLM_MODEL", "auto"),
    }


def _openai_up(timeout=1.5):
    cfg = openai_cfg()
    try:
        req = urllib.request.Request(cfg["url"] + "/models", headers={"Authorization": f"Bearer {cfg['key']}"} if cfg["key"] else {})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def backend() -> str:
    forced = os.environ.get("BLOCKREEL_LLM")
    if forced in ("claude", "openai", "offline"):
        return forced
    now = time.time()
    if _status_cache["v"] and now - _status_cache["t"] < 600:
        return _status_cache["v"]
    v = "offline"
    if shutil.which("claude") and _claude_up():
        v = "claude"
    elif _openai_up():
        v = "openai"
    _status_cache.update(t=now, v=v)
    return v


def _claude_up(timeout=60):
    """A real round trip, so the badge never claims a connection that cannot answer."""
    try:
        r = subprocess.run(["claude", "-p", "--output-format", "json"], input="Reply with the single word OK.",
                           capture_output=True, text=True, timeout=timeout)
        data = json.loads(r.stdout or "{}")
        return bool(data.get("result")) and not data.get("is_error")
    except Exception:
        return False


def label(b=None) -> str:
    b = b or backend()
    return {"claude": "Claude connected", "openai": "LLM connected", "offline": "Offline writer"}[b]


class LLMError(RuntimeError):
    pass


def complete(prompt: str, system: str = "", timeout: int = 240) -> str:
    b = backend()
    if b == "claude":
        cmd = ["claude", "-p", "--output-format", "json"]
        model = os.environ.get("BLOCKREEL_CLAUDE_MODEL")
        if model:
            cmd += ["--model", model]
        full = (system + "\n\n" + prompt) if system else prompt
        try:
            r = subprocess.run(cmd, input=full, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired as e:
            raise LLMError("Claude took too long to answer") from e
        try:
            data = json.loads(r.stdout)
        except json.JSONDecodeError:
            raise LLMError(f"Claude CLI returned no JSON (exit {r.returncode}): {(r.stderr or r.stdout)[-300:]}")
        if data.get("is_error") or data.get("subtype", "success") != "success" or not data.get("result"):
            raise LLMError(f"Claude CLI error: {data.get('result') or data.get('terminal_reason') or r.stderr[-300:]}")
        return data["result"]
    if b == "openai":
        cfg = openai_cfg()
        body = {"model": cfg["model"], "temperature": 0.8,
                "messages": ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]}
        req = urllib.request.Request(cfg["url"] + "/chat/completions", data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {cfg['key']}"} if cfg["key"] else {})})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                data = json.loads(r.read())
        except Exception as e:
            raise LLMError(f"LLM endpoint failed: {e}") from e
        return data["choices"][0]["message"]["content"]
    raise LLMError("offline")
