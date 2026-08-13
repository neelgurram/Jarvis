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


def _to_ollama_messages(messages: list[dict]) -> list[dict]:
    """JARVIS/Gemini-shaped history -> Ollama chat messages.

    Assistant turns carry Gemini-style `parts`; any functionCall in them becomes
    Ollama tool_calls, so a conversation that began on a cloud tier can be
    continued locally without the agent loop knowing anything changed.
    """
    import json as _json

    out: list[dict] = []
    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        content = msg.get("content")
        if role == "tool":
            payload = content if isinstance(content, str) else _json.dumps(
                content, default=str)
            out.append({"role": "tool", "content": payload[:8000]})
            continue
        if role == "assistant":
            entry: dict = {"role": "assistant", "content": str(content or "")}
            calls = []
            for part in msg.get("parts") or []:
                fc = part.get("functionCall") if isinstance(part, dict) else None
                if isinstance(fc, dict) and fc.get("name"):
                    calls.append({"function": {"name": str(fc["name"]),
                                               "arguments": fc.get("args") or {}}})
            if calls:
                entry["tool_calls"] = calls
            out.append(entry)
            continue
        if content:
            out.append({"role": "system" if role == "system" else "user",
                        "content": str(content)})
    return out


async def generate_with_tools(
    messages: list[dict], model: str, tools: list[dict] | None = None,
    timeout: float = 240.0,
) -> tuple[str, list[dict], dict]:
    """Local tool-calling turn. Returns (text, tool_calls, usage).

    This is what keeps JARVIS's HANDS attached with no internet at all: the
    installed qwen2.5 / llama3.x models all support Ollama's tools parameter,
    so an offline host can still run simulations, project holograms and drive
    the engines instead of only being able to talk about them.

    Emits Gemini-shaped ``usage["parts"]`` like the other clients, so the
    agent's history replay stays provider-agnostic.
    """
    import json as _json

    payload: dict = {
        "model": model,
        "messages": _to_ollama_messages(messages),
        "stream": False,
    }
    if tools:
        payload["tools"] = tools
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{settings.ollama_url}/api/chat", json=payload)
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        raise RuntimeError(f"Ollama tool request failed: {exc}") from exc

    message = data.get("message") if isinstance(data, dict) else None
    message = message if isinstance(message, dict) else {}
    text = str(message.get("content") or "").strip()

    calls: list[dict] = []
    parts: list[dict] = []
    for idx, call in enumerate(message.get("tool_calls") or []):
        fn = (call or {}).get("function") or {}
        name = fn.get("name")
        if not name:
            continue
        args = fn.get("arguments")
        if isinstance(args, str):
            try:
                args = _json.loads(args or "{}")
            except Exception:
                args = {}
        args = args if isinstance(args, dict) else {}
        cid = str(call.get("id") or f"call_{idx}")
        calls.append({"id": cid, "name": str(name), "args": args})
        parts.append({"functionCall": {"id": cid, "name": str(name), "args": args}})

    if text:
        parts.insert(0, {"text": text})
    if not text and not calls:
        raise RuntimeError("Ollama returned an empty response.")

    p_tok = int(data.get("prompt_eval_count") or 0)
    o_tok = int(data.get("eval_count") or 0)
    return text, calls, {
        "model": model, "provider": "ollama",
        "prompt_tokens": p_tok, "output_tokens": o_tok,
        "total_tokens": p_tok + o_tok, "parts": parts,
    }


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
