"""Tier 2 brain — Grok via the xAI API (master plan 4.4, Phase 10).

Premium reasoning for hard coding, long-context synthesis, and agentic tasks.
Gated by the budget governor upstream; this module only performs the call and
reports the dollar cost derived from the response's token usage.

Pricing constants below are estimates for grok-3-mini and may drift from xAI's
current rates — the budget cap is the real safety net, not these numbers.
"""
from __future__ import annotations

import logging

import httpx

from ..config import settings

log = logging.getLogger("jarvis.brains.xai")

# Estimated grok-3-mini pricing, US dollars per million tokens.
GROK_INPUT_PER_M = 0.30
GROK_OUTPUT_PER_M = 0.50

_ENDPOINT = "https://api.x.ai/v1/chat/completions"


async def generate(messages: list[dict]) -> tuple[str, float]:
    """Return (assistant_text, estimated_cost_usd). Raise RuntimeError on failure."""
    if not settings.xai_api_key:
        raise RuntimeError("xAI API key is not configured.")

    payload = {"model": settings.xai_model, "messages": messages, "stream": False}
    headers = {
        "Authorization": f"Bearer {settings.xai_api_key}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(_ENDPOINT, json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        raise RuntimeError(f"xAI request failed: {exc}") from exc

    try:
        text = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("xAI returned an unexpected response shape.") from exc

    usage = data.get("usage") or {}
    in_tokens = _as_int(usage.get("prompt_tokens"))
    out_tokens = _as_int(usage.get("completion_tokens"))
    cost = (in_tokens / 1_000_000) * GROK_INPUT_PER_M + (
        out_tokens / 1_000_000
    ) * GROK_OUTPUT_PER_M

    return (str(text).strip() if text else "", round(cost, 6))


def _as_int(value) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0
