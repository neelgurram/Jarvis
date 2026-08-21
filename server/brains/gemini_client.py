"""Tier 0 brain — Google Gemini via the free generativelanguage REST API.

This is JARVIS's PRIMARY reasoner. It is free-tier, so unlike Grok it is not
budget-gated; the router simply logs token usage. It also supports FUNCTION
CALLING, which is what turns the conversation core from a hand-written regex
switchboard into a real tool-using agent (see server/agent.py).

The call shape mirrors the one already proven in ``desktop_control._gemini_vision``
(``/v1beta/models/{model}:generateContent?key=...``) but speaks the full chat
protocol: OpenAI-style message lists in, Gemini ``contents``/``parts`` on the
wire, text + tool calls back out.

Message translation
-------------------
    {"role": "system",    "content": str}        -> systemInstruction
    {"role": "user",      "content": str}        -> contents[role="user"]
    {"role": "assistant", "content": str}        -> contents[role="model"]
    {"role": "assistant", "parts": [...]}        -> contents[role="model"] verbatim
    {"role": "tool", "name": str, "content": any,
     "tool_call_id": str}                        -> functionResponse part

The verbatim ``parts`` form matters: gemini-3.x is a thinking model and returns a
``thoughtSignature`` alongside each ``functionCall``. That signature MUST be
echoed back on the next turn or the model loses its reasoning chain, so the agent
loop replays the raw parts it was handed (returned in ``usage["parts"]``).

Every failure — bad key, HTTP error, timeout, unexpected shape, empty answer —
raises RuntimeError so ``llm_router`` falls silently through to the next tier.
"""
from __future__ import annotations

import json
import logging
from typing import Any

import httpx

from ..config import settings

log = logging.getLogger("jarvis.brains.gemini")

_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

# JSON-schema keys Gemini's Schema proto has no field for. The API currently
# tolerates most of them, but stripping keeps us safe across model revisions.
_SCHEMA_DROP = {
    "$schema", "$id", "$ref", "additionalProperties", "definitions", "examples",
    "default", "const", "allOf", "anyOf", "oneOf", "not", "title",
}


# --------------------------------------------------------------- translation
def _split_messages(messages: list[dict]) -> tuple[str, list[dict]]:
    """Return (system_instruction_text, gemini_contents)."""
    system_parts: list[str] = []
    contents: list[dict] = []

    for msg in messages or []:
        if not isinstance(msg, dict):
            continue
        role = msg.get("role")
        content = msg.get("content")

        if role == "system":
            if content:
                system_parts.append(str(content))
            continue

        if role == "tool":
            response: Any = content
            if not isinstance(response, dict):
                response = {"result": content}
            fr: dict = {
                "name": str(msg.get("name") or "tool"),
                "response": response,
            }
            call_id = msg.get("tool_call_id")
            if call_id:
                fr["id"] = str(call_id)
            _append(contents, "user", [{"functionResponse": fr}])
            continue

        gem_role = "model" if role == "assistant" else "user"
        raw_parts = msg.get("parts")
        if isinstance(raw_parts, list) and raw_parts:
            _append(contents, gem_role, raw_parts)
        elif content:
            _append(contents, gem_role, [{"text": str(content)}])

    return "\n\n".join(system_parts).strip(), contents


def _append(contents: list[dict], role: str, parts: list) -> None:
    """Append parts, merging into the previous entry when the role repeats.

    Gemini expects alternating user/model turns; several tool results in a row
    must arrive as ONE user content, not several.
    """
    if contents and contents[-1].get("role") == role:
        contents[-1]["parts"].extend(parts)
    else:
        contents.append({"role": role, "parts": list(parts)})


def _clean_schema(schema: Any) -> Any:
    """Recursively drop JSON-schema keywords Gemini's Schema proto lacks."""
    if isinstance(schema, list):
        return [_clean_schema(s) for s in schema]
    if not isinstance(schema, dict):
        return schema
    out = {}
    for key, value in schema.items():
        if key in _SCHEMA_DROP:
            continue
        if key in ("properties", "items"):
            out[key] = _clean_schema(value)
        elif isinstance(value, dict):
            out[key] = _clean_schema(value)
        else:
            out[key] = value
    return out


def _to_declarations(tools: list[dict] | None) -> list[dict]:
    """OpenAI-style function specs -> Gemini functionDeclarations."""
    decls: list[dict] = []
    for spec in tools or []:
        if not isinstance(spec, dict):
            continue
        fn = spec.get("function") if "function" in spec else spec
        if not isinstance(fn, dict):
            continue
        name = fn.get("name")
        if not name:
            continue
        decl: dict = {
            "name": str(name),
            "description": str(fn.get("description", ""))[:1024],
        }
        params = fn.get("parameters") or fn.get("params")
        if isinstance(params, dict) and params.get("properties"):
            decl["parameters"] = _clean_schema(params)
        decls.append(decl)
    return decls


# ------------------------------------------------------------------- request
async def generate(
    messages: list[dict],
    model: str | None = None,
    tools: list[dict] | None = None,
    temperature: float = 0.4,
    max_output_tokens: int = 8192,
    thinking: str | None = None,
    timeout: float = 90.0,
) -> tuple[str, list[dict], dict]:
    """Call Gemini and return (text, tool_calls, usage).

    ``tool_calls`` is a list of ``{"id", "name", "args"}``. ``usage`` carries
    token counts, the model name, and ``parts`` — the model's RAW response parts,
    which the agent loop must replay verbatim to preserve thought signatures.

    Raises RuntimeError on any failure so the router can fall through.
    """
    key = settings.gemini_api_key
    if not key:
        raise RuntimeError("Gemini API key is not configured.")

    mdl = str(model or settings.gemini_text_model or "gemini-3.5-flash")
    system, contents = _split_messages(messages)
    if not contents:
        raise RuntimeError("Gemini needs at least one non-system message.")

    payload: dict = {
        "contents": contents,
        "generationConfig": {
            "temperature": float(temperature),
            "maxOutputTokens": int(max_output_tokens),
        },
    }
    if system:
        payload["systemInstruction"] = {"parts": [{"text": system}]}
    if thinking:
        payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": thinking}
    decls = _to_declarations(tools)
    if decls:
        payload["tools"] = [{"functionDeclarations": decls}]

    url = f"{_BASE}/{mdl}:generateContent"
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(
                url,
                json=payload,
                params={"key": key},
                headers={"Content-Type": "application/json"},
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
            f"Gemini HTTP {exc.response.status_code}: {body}"
        ) from exc
    except Exception as exc:
        raise RuntimeError(f"Gemini request failed: {exc}") from exc

    return _parse(data, mdl)


def _parse(data: Any, model: str) -> tuple[str, list[dict], dict]:
    if not isinstance(data, dict):
        raise RuntimeError("Gemini returned a non-JSON body.")
    if data.get("promptFeedback", {}).get("blockReason"):
        raise RuntimeError(
            f"Gemini blocked the prompt: {data['promptFeedback']['blockReason']}"
        )

    candidates = data.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        raise RuntimeError("Gemini returned no candidates.")
    cand = candidates[0] if isinstance(candidates[0], dict) else {}
    parts = ((cand.get("content") or {}).get("parts")) or []
    if not isinstance(parts, list):
        parts = []

    text_bits: list[str] = []
    tool_calls: list[dict] = []
    for idx, part in enumerate(parts):
        if not isinstance(part, dict):
            continue
        if part.get("thought"):  # internal reasoning — never spoken
            continue
        call = part.get("functionCall")
        if isinstance(call, dict) and call.get("name"):
            args = call.get("args")
            if isinstance(args, str):  # defensive: some revisions send JSON text
                try:
                    args = json.loads(args)
                except Exception:
                    args = {}
            tool_calls.append(
                {
                    "id": str(call.get("id") or f"call_{idx}"),
                    "name": str(call["name"]),
                    "args": args if isinstance(args, dict) else {},
                }
            )
            continue
        chunk = part.get("text")
        if chunk:
            text_bits.append(str(chunk))

    text = "\n".join(t.strip() for t in text_bits if t.strip()).strip()
    if not text and not tool_calls:
        reason = cand.get("finishReason") or "unknown"
        raise RuntimeError(f"Gemini returned an empty answer (finish={reason}).")

    meta = data.get("usageMetadata") or {}
    usage = {
        "model": data.get("modelVersion") or model,
        "prompt_tokens": _as_int(meta.get("promptTokenCount")),
        "output_tokens": _as_int(meta.get("candidatesTokenCount")),
        "thought_tokens": _as_int(meta.get("thoughtsTokenCount")),
        "total_tokens": _as_int(meta.get("totalTokenCount")),
        "finish_reason": cand.get("finishReason"),
        # RAW parts — replay these as the assistant turn so gemini-3's thought
        # signatures survive the next round trip.
        "parts": parts,
    }
    return text, tool_calls, usage


def _as_int(value) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


async def generate_stream(
    messages: list[dict],
    model: str | None = None,
    temperature: float = 0.4,
    max_output_tokens: int = 8192,
    thinking: str | None = None,
    timeout: float = 90.0,
):
    """Yield text deltas from Gemini as they arrive. No tools — spoken path.

    Uses :streamGenerateContent with alt=sse, which frames each partial as a
    normal SSE `data:` line. Raises before the first yield if Gemini is
    unusable so the router can fall through.
    """
    key = settings.gemini_api_key
    if not key:
        raise RuntimeError("Gemini API key is not configured.")

    mdl = str(model or settings.gemini_text_model or "gemini-3.5-flash")
    system, contents = _split_messages(messages)
    if not contents:
        raise RuntimeError("Gemini needs at least one non-system message.")

    payload: dict = {
        "contents": contents,
        "generationConfig": {
            "temperature": float(temperature),
            "maxOutputTokens": int(max_output_tokens),
        },
    }
    if system:
        payload["systemInstruction"] = {"parts": [{"text": system}]}
    if thinking:
        payload["generationConfig"]["thinkingConfig"] = {"thinkingLevel": thinking}

    url = f"{_BASE}/{mdl}:streamGenerateContent"
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream(
                "POST", url, json=payload,
                params={"key": key, "alt": "sse"},
                headers={"Content-Type": "application/json"},
            ) as resp:
                if resp.status_code >= 400:
                    body = (await resp.aread())[:300].decode("utf-8", "replace")
                    raise RuntimeError(f"Gemini HTTP {resp.status_code}: {body}")
                async for line in resp.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    blob = line[5:].strip()
                    if not blob:
                        continue
                    try:
                        chunk = json.loads(blob)
                    except Exception:
                        continue
                    for cand in chunk.get("candidates") or []:
                        for part in ((cand.get("content") or {}).get("parts") or []):
                            piece = part.get("text")
                            if piece:
                                yield piece
    except RuntimeError:
        raise
    except Exception as exc:
        raise RuntimeError(f"Gemini stream failed: {exc}") from exc
