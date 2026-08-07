"""Tiered model router (master plan 4.4, Phase 10).

Decides which brain answers each request and degrades gracefully down the tiers:

    live -> Perplexity (current info)  \\
    deep -> Grok (hard reasoning)       >  each falls through on miss or failure
    fast -> local Ollama                /
    (all fail) -> offline rule-based brain

Paid tiers only fire when a key is present and the budget governor permits the
spend; on success the spend is booked. ``generate`` never raises.
"""
from __future__ import annotations

import logging

from .brains import offline_brain, ollama_client, perplexity_client, xai_client
from .config import settings

log = logging.getLogger("jarvis.router")


class Router:
    """Routes a request to the appropriate model tier with graceful fallback."""

    def __init__(self, budget) -> None:
        self.budget = budget  # may be None — every use is guarded
        self.ollama_model: str | None = None

    async def startup(self) -> None:
        try:
            self.ollama_model = await ollama_client.detect_model()
        except Exception:
            self.ollama_model = None
        log.info(
            "router online — local=%s grok=%s perplexity=%s",
            self.ollama_model or "offline",
            bool(settings.xai_api_key),
            bool(settings.perplexity_api_key),
        )

    def describe(self) -> dict:
        return {
            "ollama_model": self.ollama_model,
            "grok_enabled": bool(settings.xai_api_key),
            "perplexity_enabled": bool(settings.perplexity_api_key),
        }

    async def generate(self, messages: list[dict], path: str = "fast") -> tuple[str, str]:
        """Return (text, tier_used). Walks the waterfall; never raises."""
        try:
            if path == "live":
                result = await self._try_live(messages)
                if result is not None:
                    return result
                result = await self._try_deep(messages)
                if result is not None:
                    return result
                return await self._fast(messages)

            if path == "deep":
                result = await self._try_deep(messages)
                if result is not None:
                    return result
                return await self._fast(messages)

            return await self._fast(messages)
        except Exception:
            # Absolute backstop — the pipeline must always return something.
            log.exception("router: unexpected failure, using offline brain")
            return self._offline(messages)

    # ---- tiers -----------------------------------------------------------

    async def _try_live(self, messages: list[dict]) -> tuple[str, str] | None:
        if not settings.perplexity_api_key:
            return None
        if self.budget is not None:
            ok, reason = self.budget.can_spend("perplexity", 0.01)
            if not ok:
                log.info("router: perplexity blocked (%s), falling through", reason)
                return None
        try:
            query, system = self._split(messages)
            text, cost = await perplexity_client.search(query, system)
            if self.budget is not None:
                self.budget.record("perplexity", cost, "live web query")
            log.info("router: served by perplexity ($%.4f)", cost)
            return text, "perplexity"
        except Exception:
            log.exception("router: perplexity tier failed, falling through")
            return None

    async def _try_deep(self, messages: list[dict]) -> tuple[str, str] | None:
        if not settings.xai_api_key:
            return None
        if self.budget is not None:
            ok, reason = self.budget.can_spend("grok", 0.02)
            if not ok:
                log.info("router: grok blocked (%s), falling through", reason)
                return None
        try:
            text, cost = await xai_client.generate(messages)
            if self.budget is not None:
                self.budget.record("grok", cost, "deep reasoning")
            log.info("router: served by grok ($%.4f)", cost)
            return text, "grok"
        except Exception:
            log.exception("router: grok tier failed, falling through")
            return None

    async def _fast(self, messages: list[dict]) -> tuple[str, str]:
        try:
            model = self.ollama_model or await ollama_client.detect_model()
            if model:
                self.ollama_model = model
            text = await ollama_client.generate(messages, model=model)
            log.info("router: served by local model")
            return text, "local"
        except Exception:
            log.info("router: local model unavailable, using offline brain")
            return self._offline(messages)

    def _offline(self, messages: list[dict]) -> tuple[str, str]:
        try:
            return offline_brain.reply(messages), "offline"
        except Exception:
            log.exception("router: offline brain failed")
            return "My local systems remain online, sir.", "offline"

    # ---- helpers ---------------------------------------------------------

    @staticmethod
    def _split(messages: list[dict]) -> tuple[str, str]:
        """Flatten a chat transcript into (user_query, system_context) for search."""
        system_parts: list[str] = []
        user_parts: list[str] = []
        if isinstance(messages, list):
            for msg in messages:
                if not isinstance(msg, dict):
                    continue
                role = msg.get("role")
                content = str(msg.get("content", ""))
                if role == "system":
                    system_parts.append(content)
                elif role == "user":
                    user_parts.append(content)
        query = user_parts[-1] if user_parts else ""
        return query, "\n\n".join(system_parts)
