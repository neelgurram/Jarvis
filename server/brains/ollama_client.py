"""Tier 1 brain — local Ollama model (master plan 4.4, Phase 2).

The default everyday reasoner. Runs entirely on the host, costs nothing, and is
preferred for all steady-state conversation. Model name is auto-detected from
the running Ollama instance and cached for the process lifetime.
"""
from __future__ import annotations

import logging

import httpx

from ..config import settings

log = logging.getLogger("jarvis.brains.ollama")

_MODEL_CACHE: str | None = None


async def detect_model() -> str | None:
    """Return the local model to use, or None if Ollama is unreachable (3s timeout).

    Honours ``OLLAMA_MODEL`` when set; otherwise picks the first installed model
    from ``/api/tags``. Only successful detections are cached, so a later-started
    Ollama can still be picked up on the next call.
    """
    global _MODEL_CACHE
    if _MODEL_CACHE:
        return _MODEL_CACHE

    if settings.ollama_model:
        _MODEL_CACHE = settings.ollama_model
        return _MODEL_CACHE

    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(f"{settings.ollama_url}/api/tags")
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return None

    models = data.get("models") if isinstance(data, dict) else None
    if isinstance(models, list) and models:
        first = models[0]
        if isinstance(first, dict):
            name = first.get("name") or first.get("model")
            if name:
                _MODEL_CACHE = str(name)
                return _MODEL_CACHE
    return None


async def list_models() -> list[str] | None:
    """Return installed model names from ``/api/tags``, or None if unreachable.

    None (vs an empty list) lets callers distinguish "Ollama is down" from
    "Ollama answered and the model genuinely isn't installed".
    """
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(f"{settings.ollama_url}/api/tags")
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        return None

    models = data.get("models") if isinstance(data, dict) else None
    names: list[str] = []
    if isinstance(models, list):
        for entry in models:
            if isinstance(entry, dict):
                name = entry.get("name") or entry.get("model")
                if name:
                    names.append(str(name))
    return names


async def generate(
    messages: list[dict], model: str | None = None, timeout: float = 180.0
) -> str:
    """POST a chat completion to Ollama and return the assistant text.

    Raises RuntimeError if no model is available or the request fails, so the
    router can fall back to the offline brain.
    """
    mdl = model or await detect_model()
    if not mdl:
        raise RuntimeError("No local Ollama model is available.")

    payload = {"model": mdl, "messages": messages, "stream": False}
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{settings.ollama_url}/api/chat", json=payload)
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        raise RuntimeError(f"Ollama request failed: {exc}") from exc

    message = data.get("message") if isinstance(data, dict) else None
    content = message.get("content", "") if isinstance(message, dict) else ""
    if not content:
        raise RuntimeError("Ollama returned an empty response.")
    return str(content).strip()
