"""Free tool-capable brains that speak the OpenAI chat-completions protocol.

Gemini's free tier meters requests PER MODEL PER DAY, and when every Gemini
model is exhausted JARVIS used to lose its ONLY tool-capable brain — the agent
(43 tools) went dark and a small local model answered instead. That is the
single largest cause of "JARVIS got dumb".

Groq, Cerebras and OpenRouter all expose the same OpenAI `/chat/completions`
shape, all have free tiers, and all support function calling — so one client
covers them and gives the agent several independent daily quotas to burn
through before it ever has to degrade.

Interface deliberately mirrors ``gemini_client.generate`` so ``llm_router`` can
treat the tiers interchangeably:

    generate(...) -> (text, tool_calls, usage)

``usage["parts"]`` is emitted in the SAME Gemini-style parts shape the agent
already replays, and ``_to_messages`` reads that shape back — so a conversation
started on Gemini can finish on Groq (and vice versa) without the agent loop
knowing anything changed.
"""
from __future__ import annotations

import json
import logging
from typing import Any

import httpx

from ..config import settings

log = logging.getLogger("jarvis.brains.openai_compat")

# provider key -> (base url, settings attr holding the API key)
PROVIDERS: dict[str, tuple[str, str]] = {
    "groq": ("https://api.groq.com/openai/v1", "groq_api_key"),
    "cerebras": ("https://api.cerebras.ai/v1", "cerebras_api_key"),
    "openrouter": ("https://openrouter.ai/api/v1", "openrouter_api_key"),
}


def api_key(provider: str) -> str:
    _, attr = PROVIDERS.get(provider, ("", ""))
    return str(getattr(settings, attr, "") or "") if attr else ""


def enabled(provider: str) -> bool:
    return bool(api_key(provider))


def _base(provider: str) -> str:
    base, _ = PROVIDERS.get(provider, ("", ""))
    return base


def _headers(provider: str) -> dict:
    return {
        "Authorization": f"Bearer {api_key(provider)}",
        "Content-Type": "application/json",
    }


# --------------------------------------------------------------- translation
def _parts_to_tool_calls(parts: list) -> list[dict]:
    """Gemini-style parts -> OpenAI tool_calls (cross-provider history replay)."""
    calls = []
    for idx, part in enumerate(parts or []):
        if not isinstance(part, dict):
            continue
        fc = part.get("functionCall")
        if isinstance(fc, dict) and fc.get("name"):
            args = fc.get("args")
            calls.append({
                "id": str(fc.get("id") or f"call_{idx}"),
                "type": "function",
                "function": {
                    "name": str(fc["name"]),
                    "arguments": json.dumps(args if isinstance(args, dict) else {}),
                },
            })
    return calls


def _to_messages(messages: list[dict]) -> list[dict]:
    """JARVIS/Gemini-shaped history -> OpenAI chat messages."""
    out: list[dict] = []
    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        content = msg.get("content")

        if role == "tool":
            payload = content if isinstance(content, str) else json.dumps(
                content, default=str)
            out.append({
                "role": "tool",
                "tool_call_id": str(msg.get("tool_call_id") or "call_0"),
                "name": str(msg.get("name") or "tool"),
                "content": payload[:8000],
            })
            continue

        if role == "assistant":
            entry: dict = {"role": "assistant", "content": str(content or "")}
            calls = _parts_to_tool_calls(msg.get("parts") or [])
            if calls:
                entry["tool_calls"] = calls
                # OpenAI requires content to be null-ish when tool_calls present
                entry["content"] = str(content or "") or None
            out.append(entry)
            continue

        if role == "system":
            if content:
                out.append({"role": "system", "content": str(content)})
            continue

        if content:
            out.append({"role": "user", "content": str(content)})
    return out


# ------------------------------------------------------------------- request
async def generate(
    messages: list[dict],
    model: str,
    provider: str = "groq",
    tools: list[dict] | None = None,
    temperature: float = 0.4,
    max_output_tokens: int = 8192,
    thinking: str | None = None,  # accepted for signature parity; unused
    timeout: float = 90.0,
) -> tuple[str, list[dict], dict]:
    """Call an OpenAI-compatible provider. Returns (text, tool_calls, usage).

    Raises RuntimeError on any failure so the router falls through to the next
    tier exactly as it does for Gemini.
    """
    key = api_key(provider)
    if not key:
        raise RuntimeError(f"{provider} API key is not configured.")

    chat = _to_messages(messages)
    if not any(m["role"] != "system" for m in chat):
        raise RuntimeError(f"{provider} needs at least one non-system message.")

    payload: dict = {
        "model": model,
        "messages": chat,
        "temperature": float(temperature),
        "max_tokens": int(max_output_tokens),
    }
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(
                f"{_base(provider)}/chat/completions",
                json=payload,
                headers=_headers(provider),
            )
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPStatusError as exc:
        body = ""
        try:
            body = exc.response.text[:300]
        except Exception:
            pass
        raise RuntimeError(
            f"{provider} HTTP {exc.response.status_code}: {body}"
        ) from exc
    except Exception as exc:
        raise RuntimeError(f"{provider} request failed: {exc}") from exc

    return _parse(data, model, provider)


def _parse(data: Any, model: str, provider: str) -> tuple[str, list[dict], dict]:
    if not isinstance(data, dict):
        raise RuntimeError(f"{provider} returned a non-JSON body.")
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        raise RuntimeError(f"{provider} returned no choices.")
    choice = choices[0] if isinstance(choices[0], dict) else {}
    message = choice.get("message") or {}

    # These providers serve reasoning models that emit their chain of thought
    # inline in <think> tags and expect the client to hide it. Stripped here so
    # EVERY caller is clean, not just the spoken path.
    from ..speech import strip_reasoning
    text = strip_reasoning(str(message.get("content") or ""))

    tool_calls: list[dict] = []
    parts: list[dict] = []
    for idx, call in enumerate(message.get("tool_calls") or []):
        if not isinstance(call, dict):
            continue
        fn = call.get("function") or {}
        name = fn.get("name")
        if not name:
            continue
        raw = fn.get("arguments")
        if isinstance(raw, str):
            try:
                args = json.loads(raw or "{}")
            except Exception:
                args = {}
        else:
            args = raw if isinstance(raw, dict) else {}
        cid = str(call.get("id") or f"call_{idx}")
        tool_calls.append({"id": cid, "name": str(name), "args": args})
        # Emit Gemini-shaped parts so the agent's replay stays provider-agnostic.
        parts.append({"functionCall": {"id": cid, "name": str(name), "args": args}})

    if text:
        parts.insert(0, {"text": text})

    if not text and not tool_calls:
        raise RuntimeError(
            f"{provider} returned an empty answer "
            f"(finish={choice.get('finish_reason') or 'unknown'})."
        )

    meta = data.get("usage") or {}
    usage = {
        "model": data.get("model") or model,
        "provider": provider,
        "prompt_tokens": _as_int(meta.get("prompt_tokens")),
        "output_tokens": _as_int(meta.get("completion_tokens")),
        "total_tokens": _as_int(meta.get("total_tokens")),
        "finish_reason": choice.get("finish_reason"),
        "parts": parts,
    }
    return text, tool_calls, usage


async def list_models(provider: str, timeout: float = 10.0) -> list[str] | None:
    """Model ids the provider will actually serve, or None if unreachable.

    Used at startup to verify the configured names still exist — provider model
    catalogs churn, and a stale name would otherwise burn a request per call to
    rediscover a 404.
    """
    if not enabled(provider):
        return None
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(
                f"{_base(provider)}/models", headers=_headers(provider)
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        log.debug("%s model listing failed", provider, exc_info=True)
        return None
    items = data.get("data") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return None
    return [str(m.get("id")) for m in items if isinstance(m, dict) and m.get("id")]


def _as_int(value) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


async def generate_stream(
    messages: list[dict],
    model: str,
    provider: str = "groq",
    temperature: float = 0.4,
    max_output_tokens: int = 8192,
    timeout: float = 90.0,
):
    """Yield text deltas as they arrive. No tools — this is the SPOKEN path.

    Streaming exists so the first sentence can be spoken while the rest is
    still being written; a tool-calling turn has nothing to say until it
    finishes, so it stays on the buffered `generate` above.

    Raises RuntimeError before yielding anything if the provider is unusable,
    so the router can fall through exactly as it does for the buffered call.
    Once the first delta is out the caller is committed — a mid-stream failure
    ends the stream rather than silently switching provider halfway through a
    sentence.
    """
    key = api_key(provider)
    if not key:
        raise RuntimeError(f"{provider} API key is not configured.")

    chat = _to_messages(messages)
    if not any(m["role"] != "system" for m in chat):
        raise RuntimeError(f"{provider} needs at least one non-system message.")

    payload = {
        "model": model,
        "messages": chat,
        "temperature": float(temperature),
        "max_tokens": int(max_output_tokens),
        "stream": True,
    }

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream(
                "POST", f"{_base(provider)}/chat/completions",
                json=payload, headers=_headers(provider),
            ) as resp:
                if resp.status_code >= 400:
                    body = (await resp.aread())[:300].decode("utf-8", "replace")
                    raise RuntimeError(
                        f"{provider} HTTP {resp.status_code}: {body}")
                async for line in resp.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    blob = line[5:].strip()
                    if not blob or blob == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(blob)
                    except Exception:
                        continue          # a partial frame; the next one follows
                    for choice in chunk.get("choices") or []:
                        piece = (choice.get("delta") or {}).get("content")
                        if piece:
                            yield piece
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"{provider} stream failed: {exc}") from exc
