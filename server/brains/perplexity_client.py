"""Tier 3 brain — Perplexity live web search (master plan 4.4, Phase 10).

Used only when a request clearly needs current information (news, prices,
weather, scores). Gated by the budget governor upstream. Cost is estimated from
token usage plus a flat per-request fee; the real safety net is the monthly cap.
"""
from __future__ import annotations

import logging

import httpx

from ..config import settings

log = logging.getLogger("jarvis.brains.perplexity")

# Estimated sonar pricing: $1 per million tokens plus a per-request fee.
PERPLEXITY_PER_M = 1.00
PERPLEXITY_PER_REQUEST = 0.005

_ENDPOINT = "https://api.perplexity.ai/chat/completions"


async def search(query: str, system: str = "") -> tuple[str, float]:
    """Return (answer_text, estimated_cost_usd). Raise RuntimeError on failure."""
    if not settings.perplexity_api_key:
        raise RuntimeError("Perplexity API key is not configured.")

    messages: list[dict] = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": query or ""})

    payload = {"model": "sonar", "messages": messages}
    headers = {
        "Authorization": f"Bearer {settings.perplexity_api_key}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(_ENDPOINT, json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()
    except Exception as exc:
        raise RuntimeError(f"Perplexity request failed: {exc}") from exc

    try:
        text = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("Perplexity returned an unexpected response shape.") from exc

    usage = data.get("usage") or {}
    total = usage.get("total_tokens")
    if total is None:
        total = _as_int(usage.get("prompt_tokens")) + _as_int(usage.get("completion_tokens"))
    total = _as_int(total)
    cost = (total / 1_000_000) * PERPLEXITY_PER_M + PERPLEXITY_PER_REQUEST

    return (str(text).strip() if text else "", round(cost, 6))


def _as_int(value) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0
