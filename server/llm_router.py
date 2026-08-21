"""Tiered model router (master plan 4.4, Phase 10).

Decides which brain answers each request and degrades gracefully down the tiers:

    live -> Perplexity (current info)          \\
    deep -> Gemini, Grok, then deep local Ollama >  each falls through on failure
    fast -> Gemini, then local Ollama (quick)   /
    (all fail) -> offline rule-based brain

GEMINI IS THE PRIMARY BRAIN. It is free-tier, so unlike Grok and Perplexity it
is NOT budget-gated — a key is the only requirement — and it fronts BOTH the fast
and the deep path. Fast requests use the same model with a low thinking budget
and a tighter token cap; the brevity itself comes from the persona prompt. Token
usage is logged, never billed.

Below Gemini the old ladder is intact. The deep path keeps its FREE strong tier:
a larger local model (default ``qwen2.5:7b-instruct``) answers hard questions at
zero cost. It only fires if the model is actually installed in Ollama.

Paid tiers only fire when a key is present and the budget governor permits the
spend; on success the spend is booked. ``generate`` never raises.

``generate_tools`` is the agent's entry point (server/agent.py) and DOES raise
when no tool-capable tier is reachable, so the caller degrades to plain chat
deliberately instead of silently pretending it acted.
"""
from __future__ import annotations

import logging
import re
import time

from .brains import (
    gemini_client,
    offline_brain,
    ollama_client,
    openai_compat,
    perplexity_client,
    xai_client,
)
from .config import settings

log = logging.getLogger("jarvis.router")

# Token ceilings per path. gemini-3.x is a thinking model: its internal thought
# tokens draw on the same budget, so even the "fast" cap stays generous.
_FAST_MAX_TOKENS = 3072
_DEEP_MAX_TOKENS = 8192

# How long a Gemini model sits out after a 429. The free tier's hard limit is
# per model PER DAY, so a short bench would just burn the next request finding
# out again; 30 minutes is a compromise between that and recovering from a
# transient per-minute burst.
_QUOTA_BENCH_S = 1800

# Groq/Cerebras/OpenRouter meter per MINUTE (requests+tokens), not per day, so
# their 429s clear in seconds. Benching one for Gemini's 30 minutes threw away
# a perfectly healthy backup brain after a single burst — and with every model
# benched the agent lost tool calling entirely and answered "my local reasoning
# model appears to be offline" while holding real computed results.
_RATE_BENCH_S = 45.0


def _retry_after_s(exc: Exception) -> float | None:
    """Seconds the provider asked us to wait, if it said so ("try again in 1m2.5s")."""
    m = re.search(r"try again in\s+(?:(\d+)m)?([\d.]+)s", str(exc), re.I)
    if not m:
        return None
    mins = float(m.group(1) or 0)
    secs = float(m.group(2) or 0)
    return min(600.0, mins * 60 + secs + 1.0)


def _is_quota_error(exc: Exception) -> bool:
    blob = str(exc)
    return "429" in blob or "RESOURCE_EXHAUSTED" in blob or "quota" in blob.lower()


class Router:
    """Routes a request to the appropriate model tier with graceful fallback."""

    def __init__(self, budget) -> None:
        self.budget = budget  # may be None — every use is guarded
        self.ollama_model: str | None = None
        # None = not yet checked. True is cached forever; a definitive False
        # (Ollama answered, model absent) is also cached so we don't hammer
        # /api/tags — an unreachable Ollama leaves it None to re-check later.
        self.deep_local_available: bool | None = None
        # Cumulative Gemini usage this process. Free tier — we log, never bill.
        self.gemini_calls: int = 0
        self.gemini_tokens: int = 0
        # "model" or "provider:model" -> unix time it may be tried again
        # (free-tier 429 bench, shared by Gemini and the OpenAI-compatible tiers)
        self._gemini_benched: dict[str, float] = {}
        # Per-provider verified model lists, filled at startup from each
        # provider's /models endpoint so a stale configured name is dropped
        # instead of burning a request per call to rediscover a 404.
        self._provider_models: dict[str, list[str]] = {}
        self._local_models: list[str] | None = None  # installed ladder, strongest first
        self.free_calls: int = 0

    async def startup(self) -> None:
        try:
            self.ollama_model = await ollama_client.detect_model()
        except Exception:
            self.ollama_model = None
        await self._deep_local_check()
        await self._verify_free_providers()
        log.info(
            "router online — gemini=%s free=%s local=%s deep-local=%s grok=%s perplexity=%s",
            settings.gemini_text_model if settings.gemini_enabled else "no key",
            ",".join(f"{p}({len(m)})" for p, m in self._provider_models.items()) or "none",
            self.ollama_model or "offline",
            settings.ollama_deep_model if self.deep_local_available else "absent",
            bool(settings.xai_api_key),
            bool(settings.perplexity_api_key),
        )

    async def _verify_free_providers(self) -> None:
        """Keep only configured models the provider actually serves today."""
        for provider in settings.free_providers:
            wanted = settings.provider_models(provider)
            available = await openai_compat.list_models(provider)
            if available is None:  # unreachable — trust the config, try anyway
                self._provider_models[provider] = wanted
                continue
            good = [m for m in wanted if m in available]
            missing = [m for m in wanted if m not in available]
            if missing:
                log.warning(
                    "router: %s does not serve %s — dropping (set %s_MODELS to "
                    "override)", provider, ", ".join(missing), provider.upper(),
                )
            if not good and available:
                # Every configured name is stale: fall back to the provider's
                # own catalog so the tier still works instead of going dark.
                good = available[:1]
                log.warning("router: %s falling back to %s", provider, good[0])
            self._provider_models[provider] = good

    def describe(self) -> dict:
        return {
            "primary": "gemini" if settings.gemini_enabled else "local",
            "gemini_enabled": settings.gemini_enabled,
            "gemini_model": settings.gemini_text_model,
            "gemini_models": settings.gemini_models,
            "gemini_benched": sorted(
                m for m, until in self._gemini_benched.items() if until > time.time()
            ),
            "gemini_calls": self.gemini_calls,
            "gemini_tokens": self.gemini_tokens,
            "free_providers": settings.free_providers,
            "free_provider_models": dict(self._provider_models),
            "free_calls": self.free_calls,
            "tool_calling": bool(settings.gemini_enabled or settings.free_providers),
            "ollama_model": self.ollama_model,
            "ollama_deep_model": settings.ollama_deep_model,
            "ollama_deep_available": bool(self.deep_local_available),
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
                result = await self._try_gemini(messages, "deep")
                if result is not None:
                    return result
                result = await self._try_free(messages, "deep")
                if result is not None:
                    return result
                result = await self._try_deep(messages)
                if result is not None:
                    return result
                return await self._fast(messages)

            if path == "deep":
                result = await self._try_gemini(messages, "deep")
                if result is not None:
                    return result
                result = await self._try_free(messages, "deep")
                if result is not None:
                    return result
                result = await self._try_deep(messages)
                if result is not None:
                    return result
                result = await self._try_local_deep(messages)
                if result is not None:
                    return result
                return await self._fast(messages, skip_deep_local=True)

            result = await self._try_gemini(messages, "fast")
            if result is not None:
                return result
            result = await self._try_free(messages, "fast")
            if result is not None:
                return result
            return await self._fast(messages)
        except Exception:
            # Absolute backstop — the pipeline must always return something.
            log.exception("router: unexpected failure, using offline brain")
            return self._offline(messages)

    async def generate_stream(self, messages: list[dict], path: str = "fast"):
        """Yield (delta, tier) as the answer is written. Never raises.

        This is the SPOKEN path. Waiting for a whole reply before saying a word
        cost 2.6s of silence on a plain question and 5s on anything the agent
        touched; streaming turns that into time-to-first-SENTENCE.

        Falls through the same waterfall as generate(), and if nothing can
        stream it degrades to the buffered call and yields the reply in one
        piece — so a provider without SSE is slower, never broken.

        A provider is only allowed to fall through BEFORE its first delta. Once
        audio can have started, switching provider would splice two different
        answers together mid-sentence, so a mid-stream failure ends the stream
        and the caller keeps what it has.
        """
        fast = path == "fast"
        max_tokens = _FAST_MAX_TOKENS if fast else _DEEP_MAX_TOKENS
        now = time.time()

        # SPOKEN PATH ORDER: fastest-to-first-token first, which is NOT the
        # order the buffered path uses. Measured against both providers:
        #   groq/gpt-oss-120b   0.72s to first token, 126 deltas
        #   gemini-3.5-flash    2.65s to first token, 1 delta
        # Gemini barely streams a short reply at all — it buffers and flushes —
        # so leading with it threw away almost the whole benefit. Gemini stays
        # primary everywhere else (tools, deep path); here the only thing that
        # matters is how soon he can start talking.
        for provider in settings.free_providers:
            models = self._provider_models.get(
                provider, settings.provider_models(provider)
            )
            for model in models:
                if self._gemini_benched.get(f"{provider}:{model}", 0.0) > now:
                    continue
                started = False
                try:
                    async for piece in openai_compat.generate_stream(
                        messages, model=model, provider=provider,
                        temperature=0.4, max_output_tokens=max_tokens,
                        timeout=45.0 if fast else 120.0,
                    ):
                        started = True
                        yield piece, provider
                    if started:
                        self.free_calls += 1
                        return
                except Exception as exc:
                    if started:
                        log.warning("router: %s stream cut short (%s)", provider, exc)
                        return
                    log.warning("router: %s stream unavailable (%s)", provider, exc)

        if settings.gemini_enabled:
            for model in settings.gemini_models:
                if self._gemini_benched.get(model, 0.0) > now:
                    continue
                started = False
                try:
                    async for piece in gemini_client.generate_stream(
                        messages, model=model, temperature=0.4,
                        max_output_tokens=max_tokens,
                        thinking="low" if fast else None,
                        timeout=45.0 if fast else 120.0,
                    ):
                        started = True
                        yield piece, "gemini"
                    if started:
                        return
                except Exception as exc:
                    if started:
                        log.warning("router: gemini stream cut short (%s)", exc)
                        return
                    log.warning("router: gemini stream unavailable (%s)", exc)

        # Nothing could stream — local models and the offline brain have no SSE
        # path. Answer buffered rather than not at all.
        text, tier = await self.generate(messages, path=path)
        if text:
            yield text, tier

    async def generate_tools(
        self, messages: list[dict], tools: list[dict], path: str = "deep"
    ) -> tuple[str, list[dict], dict, str]:
        """One tool-calling turn for the agent loop (server/agent.py).

        Returns (text, tool_calls, usage, tier). Gemini, then the other FREE
        tool-capable providers, then LOCAL models — losing a tier must never
        take the agent's tools offline, which is what made JARVIS dumb. Every
        rung is tried before giving up; only a total failure raises, so the
        agent degrades to a plain completion rather than faking an action.
        """
        if settings.gemini_enabled:
            try:
                text, calls, usage = await self._gemini_call(
                    messages, path, tools=tools
                )
                self._book_gemini(usage, "agent")
                return text, calls, usage, "gemini"
            except Exception as exc:
                log.warning(
                    "router: gemini tool call failed (%s) — falling through", exc
                )

        if settings.free_providers:
            try:
                text, calls, usage = await self._free_call(
                    messages, path, tools=tools)
                self.free_calls += 1
                tier = str(usage.get("provider") or "free")
                log.info(
                    "router: agent served by %s (%s, %d tokens)",
                    tier, usage.get("model"), usage.get("total_tokens") or 0,
                )
                return text, calls, usage, tier
            except Exception as exc:
                log.warning("router: free tool tiers failed (%s) — trying local", exc)

        # LAST RESORT, AND THE POINT OF IT: local tool calling. Every cloud tier
        # can be down and JARVIS still keeps his HANDS — he can run the
        # simulation instead of only talking about it. Without this, an offline
        # host degrades to a chatbot that narrates actions it cannot take.
        text, calls, usage = await self._local_tool_call(messages, tools)
        log.info("router: agent served by LOCAL %s (offline-capable)",
                 usage.get("model"))
        return text, calls, usage, "local-tools"

    async def _local_tool_call(
        self, messages: list[dict], tools: list[dict] | None
    ) -> tuple[str, list[dict], dict]:
        """Walk the installed local models until one returns a tool turn."""
        last: Exception | None = None
        for model in await self._local_ladder():
            try:
                return await ollama_client.generate_with_tools(
                    messages, model=model, tools=tools
                )
            except Exception as exc:
                last = exc
                log.warning("router: local tools via %s failed (%s)", model, exc)
        raise last or RuntimeError("no local model can call tools")

    # ---- tiers -----------------------------------------------------------

    async def _try_gemini(
        self, messages: list[dict], path: str
    ) -> tuple[str, str] | None:
        """PRIMARY tier — free, so a key is the only gate (no budget check)."""
        if not settings.gemini_enabled:
            return None
        try:
            text, _calls, usage = await self._gemini_call(messages, path)
        except Exception as exc:
            log.warning("router: gemini tier failed (%s), falling through", exc)
            return None
        if not text:
            return None
        self._book_gemini(usage, path)
        return text, "gemini"

    async def _try_free(
        self, messages: list[dict], path: str
    ) -> tuple[str, str] | None:
        """Tier 0.5 — the other FREE tool-capable brains (Groq/Cerebras/...).

        Sits directly under Gemini on every path: when Gemini's daily quota is
        gone these still answer at full quality, instead of dropping straight
        to a small local model.
        """
        try:
            text, _calls, usage = await self._free_call(messages, path)
        except Exception as exc:
            log.warning("router: free tiers failed (%s), falling through", exc)
            return None
        if not text:
            return None
        self.free_calls += 1
        log.info(
            "router: served by %s (%s, %s path, %d tokens)",
            usage.get("provider"), usage.get("model"), path,
            usage.get("total_tokens") or 0,
        )
        return text, str(usage.get("provider") or "free")

    async def _free_call(
        self, messages: list[dict], path: str, tools: list[dict] | None = None
    ) -> tuple[str, list[dict], dict]:
        """Walk every configured free provider/model. Raises if all refuse."""
        fast = path == "fast"
        kwargs = dict(
            tools=tools,
            temperature=0.3 if tools else 0.4,
            max_output_tokens=_FAST_MAX_TOKENS if fast else _DEEP_MAX_TOKENS,
            timeout=(60.0 if tools else 45.0) if fast else 120.0,
        )
        now = time.time()
        last: Exception | None = None
        tried = False
        for provider in settings.free_providers:
            models = self._provider_models.get(
                provider, settings.provider_models(provider)
            )
            for model in models:
                if self._gemini_benched.get(f"{provider}:{model}", 0.0) > now:
                    continue
                tried = True
                try:
                    return await openai_compat.generate(
                        messages, model=model, provider=provider, **kwargs
                    )
                except Exception as exc:
                    last = exc
                    if _is_quota_error(exc):
                        wait = _retry_after_s(exc) or _RATE_BENCH_S
                        self._gemini_benched[f"{provider}:{model}"] = now + wait
                        log.warning(
                            "router: %s/%s rate-limited — benched %.0fs",
                            provider, model, wait,
                        )
                    else:
                        log.warning("router: %s/%s failed (%s)", provider, model, exc)
        if not tried:
            if last is None and not settings.free_providers:
                raise RuntimeError("no free provider is configured")
            # Everything is briefly rate-limited rather than absent. Say so
            # accurately — "not configured" sent people hunting for a missing key.
            raise last or RuntimeError(
                "every free provider model is rate-limited right now")
        raise last or RuntimeError("no free provider answered")

    async def _gemini_call(
        self, messages: list[dict], path: str, tools: list[dict] | None = None
    ) -> tuple[str, list[dict], dict]:
        """Try each free-tier Gemini model in turn. Raises if they all refuse.

        The free tier meters requests per model per day, so an exhausted primary
        does NOT mean Gemini is unavailable — its siblings usually still answer.
        A model that returns 429 is benched briefly so the next request doesn't
        pay the round trip to rediscover it.
        """
        fast = path == "fast"
        kwargs = dict(
            tools=tools,
            temperature=0.3 if tools else 0.4,
            max_output_tokens=_FAST_MAX_TOKENS if fast else _DEEP_MAX_TOKENS,
            thinking="low" if fast else None,
            timeout=(60.0 if tools else 45.0) if fast else 120.0,
        )
        now = time.time()
        models = settings.gemini_models
        live = [m for m in models if self._gemini_benched.get(m, 0.0) <= now]
        if not live:
            # Every Gemini model is benched. Retrying anyway is only worth a
            # wasted round trip when there is nothing else — with a free
            # tool-capable backup configured, hand over immediately instead of
            # paying a doomed Gemini call on every request for the next 30 min.
            if settings.free_providers:
                raise RuntimeError("all Gemini models are out of free quota")
            live = models  # no alternative: try anyway, the bench expires
        last: Exception | None = None
        for model in live:
            try:
                return await gemini_client.generate(messages, model=model, **kwargs)
            except Exception as exc:
                last = exc
                if _is_quota_error(exc):
                    self._gemini_benched[model] = now + _QUOTA_BENCH_S
                    log.warning(
                        "router: gemini model %s is out of free quota — benched "
                        "for %d min, trying the next one", model, _QUOTA_BENCH_S // 60,
                    )
                else:
                    log.warning("router: gemini model %s failed (%s)", model, exc)
        raise last or RuntimeError("no Gemini model answered")

    def _book_gemini(self, usage: dict, path: str) -> None:
        """Free tier — only ever LOG the spend, never gate on it."""
        try:
            total = int((usage or {}).get("total_tokens") or 0)
        except (TypeError, ValueError):
            total = 0
        self.gemini_calls += 1
        self.gemini_tokens += total
        log.info(
            "router: served by gemini (%s, %s path, %d tokens; %d total this run)",
            (usage or {}).get("model"), path, total, self.gemini_tokens,
        )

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

    async def _try_local_deep(self, messages: list[dict]) -> tuple[str, str] | None:
        """FREE deep tier — the larger local model, only if actually installed."""
        if not await self._deep_local_check():
            return None
        try:
            text = await ollama_client.generate(
                messages, model=settings.ollama_deep_model, timeout=300.0
            )
            log.info(
                "router: served by deep local model (%s)", settings.ollama_deep_model
            )
            return text, "local-deep"
        except Exception:
            log.exception("router: deep local tier failed, falling through")
            return None

    # Bigger/instruct-tuned models first. Everything installed is a rung, so
    # adding a model with `ollama pull` strengthens the floor with no code
    # change — and one bad model can no longer drop JARVIS to the rule-based
    # brain, because the next rung is tried first.
    _SIZE_HINTS = (("70b", 70), ("32b", 32), ("27b", 27), ("14b", 14), ("13b", 13),
                   ("12b", 12), ("9b", 9), ("8b", 8), ("7b", 7), ("4b", 4),
                   ("3b", 3), ("1b", 1))

    @staticmethod
    def _rank_local(name: str) -> tuple:
        low = name.lower()
        size = next((v for tag, v in Router._SIZE_HINTS if tag in low), 5)
        instruct = 1 if ("instruct" in low or "-it" in low) else 0
        # Coder-tuned models are weaker at general reasoning — keep them last.
        coder = -1 if "coder" in low else 0
        return (coder, instruct, size)

    async def _local_ladder(self) -> list[str]:
        """Installed local models, strongest first. Cached per process."""
        if self._local_models is None:
            names = await ollama_client.list_models()
            if names is None:
                self._local_models = []
                return [n for n in (self.ollama_model,) if n]
            preferred = [settings.ollama_deep_model, self.ollama_model]
            ladder = sorted(set(names), key=Router._rank_local, reverse=True)
            for p in reversed([p for p in preferred if p and p in names]):
                ladder.remove(p)
                ladder.insert(0, p)
            self._local_models = ladder
            log.info("router: local ladder = %s", ", ".join(ladder) or "none")
        return self._local_models

    async def _deep_local_check(self) -> bool:
        """Is the deep model installed? Cached; unreachable Ollama re-checks."""
        if self.deep_local_available is None:
            names = await ollama_client.list_models()
            if names is not None:  # Ollama answered — cache the verdict
                self.deep_local_available = settings.ollama_deep_model in names
        return bool(self.deep_local_available)

    async def _fast(
        self, messages: list[dict], skip_deep_local: bool = False
    ) -> tuple[str, str]:
        # Prefer the BIGGER local model when it's installed. This is the last
        # stop before the rule-based brain, so quality matters more than speed:
        # answering from a 3B model here is exactly what "talks in circles"
        # sounded like. The small model stays the fallback of the fallback.
        # skip_deep_local: the deep path already tried it — don't pay twice.
        if not skip_deep_local and await self._deep_local_check():
            result = await self._try_local_deep(messages)
            if result is not None:
                return result
        # Walk EVERY installed model before conceding to the rule-based brain.
        # One model being missing, corrupt or busy used to end the conversation
        # at "my local reasoning model appears to be offline".
        for model in await self._local_ladder():
            try:
                text = await ollama_client.generate(messages, model=model)
                log.info("router: served by local model (%s)", model)
                return text, "local"
            except Exception as exc:
                log.warning("router: local model %s failed (%s)", model, exc)
        log.info("router: no local model answered, using offline brain")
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
