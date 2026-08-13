"""The brain must stay smart when Gemini's free quota runs out.

Gemini's free tier is metered per model per day. In six days of real logs there
were 437 quota exhaustions, and the local model served MORE turns than Gemini
(214 vs 208) — every one of those a turn where the agent's tools were offline
and answers degraded. These tests pin the failover so that can't regress.
"""
import asyncio

import pytest

from server import llm_router
from server.brains import openai_compat
from server.config import settings


# ----------------------------------------------------------------- helpers
class _Boom(Exception):
    """Stand-in for a provider failure."""


def _quota_error():
    return RuntimeError("Gemini HTTP 429: RESOURCE_EXHAUSTED quota exceeded")


def _router(monkeypatch, *, gemini_ok, free_ok, providers=("groq",)):
    """Router with both cloud tiers stubbed; no network, no Ollama."""
    r = llm_router.Router(budget=None)
    r._provider_models = {p: ["test-model"] for p in providers}
    monkeypatch.setattr(settings, "gemini_api_key", "test-key")
    monkeypatch.setattr(settings, "groq_api_key", "test-key" if providers else "")
    monkeypatch.setattr(settings, "free_provider_order", ",".join(providers))

    async def fake_gemini(messages, model=None, **kw):
        if gemini_ok:
            return "gemini answer", [], {"model": model, "total_tokens": 10, "parts": []}
        raise _quota_error()

    async def fake_free(messages, model=None, provider="groq", **kw):
        if free_ok:
            return ("free answer", [],
                    {"model": model, "provider": provider, "total_tokens": 7,
                     "parts": []})
        raise _quota_error()

    monkeypatch.setattr(llm_router.gemini_client, "generate", fake_gemini)
    monkeypatch.setattr(openai_compat, "generate", fake_free)
    # Local tiers must never be reached in these tests; make them loud if they are.
    async def no_local(*a, **kw):
        raise AssertionError("fell through to a local model — failover is broken")
    monkeypatch.setattr(r, "_fast", no_local)
    monkeypatch.setattr(r, "_try_local_deep", no_local)
    return r


# ------------------------------------------------------------------- tests
@pytest.mark.parametrize("path", ["fast", "deep"])
def test_gemini_serves_when_healthy(monkeypatch, path):
    r = _router(monkeypatch, gemini_ok=True, free_ok=True)
    text, tier = asyncio.run(r.generate([{"role": "user", "content": "hi"}], path))
    assert tier == "gemini"
    assert text == "gemini answer"


@pytest.mark.parametrize("path", ["fast", "deep"])
def test_falls_over_to_free_tier_when_gemini_is_out_of_quota(monkeypatch, path):
    """THE regression this whole change exists to prevent."""
    r = _router(monkeypatch, gemini_ok=False, free_ok=True)
    text, tier = asyncio.run(r.generate([{"role": "user", "content": "hi"}], path))
    assert tier == "groq", "quota-dead Gemini must fall to a free tier, not local"
    assert text == "free answer"


def test_agent_keeps_its_tools_when_gemini_is_out_of_quota(monkeypatch):
    """generate_tools used to raise the moment Gemini died, taking all 43 tools
    with it — that is what made JARVIS 'dumb' for a third of the day."""
    r = _router(monkeypatch, gemini_ok=False, free_ok=True)
    text, calls, usage, tier = asyncio.run(
        r.generate_tools([{"role": "user", "content": "hi"}], tools=[{"type": "function",
              "function": {"name": "t", "description": "d",
                           "parameters": {"type": "object", "properties": {}}}}])
    )
    assert tier == "groq"
    assert usage["provider"] == "groq"


def test_the_agent_keeps_its_tools_locally_when_the_whole_cloud_is_down(monkeypatch):
    """With no internet at all, JARVIS must still have HANDS. Local models do
    support Ollama's tools parameter, so he can RUN the simulation instead of
    only talking about it — that is the difference between degraded and dumb."""
    r = _router(monkeypatch, gemini_ok=False, free_ok=False)

    async def fake_local(messages, model=None, tools=None, timeout=240.0):
        return "", [{"id": "c1", "name": "get_time", "args": {}}], {
            "model": model, "provider": "ollama", "total_tokens": 5, "parts": []}

    monkeypatch.setattr(llm_router.ollama_client, "generate_with_tools", fake_local)
    monkeypatch.setattr(r, "_local_ladder", lambda: _aslist(["qwen2.5:14b-instruct"]))
    text, calls, usage, tier = asyncio.run(
        r.generate_tools([{"role": "user", "content": "hi"}], tools=[]))
    assert tier == "local-tools" and calls, "offline JARVIS lost his tools"


def test_local_tools_are_reached_even_with_no_backup_keys_at_all(monkeypatch):
    """The bug this pins: generate_tools re-raised the moment Gemini failed if
    no free provider was configured — written before local tools existed — so
    a keyless offline host never reached the local tier that was sitting there.
    """
    r = _router(monkeypatch, gemini_ok=False, free_ok=False, providers=())
    monkeypatch.setattr(settings, "free_provider_order", "")

    async def fake_local(messages, model=None, tools=None, timeout=240.0):
        return "", [{"id": "c1", "name": "simulate_impact", "args": {}}], {
            "model": model, "provider": "ollama", "total_tokens": 5, "parts": []}

    monkeypatch.setattr(llm_router.ollama_client, "generate_with_tools", fake_local)
    monkeypatch.setattr(r, "_local_ladder", lambda: _aslist(["qwen2.5:7b-instruct"]))
    _t, calls, _u, tier = asyncio.run(
        r.generate_tools([{"role": "user", "content": "hi"}], tools=[]))
    assert tier == "local-tools" and calls


def test_a_failing_local_model_falls_to_the_next_rung(monkeypatch):
    """One empty/corrupt model must not end the turn — observed live: the 14b
    returned an empty response and the 7b answered."""
    r = _router(monkeypatch, gemini_ok=False, free_ok=False, providers=())
    monkeypatch.setattr(settings, "free_provider_order", "")
    seen = []

    async def flaky(messages, model=None, tools=None, timeout=240.0):
        seen.append(model)
        if model == "big":
            raise RuntimeError("Ollama returned an empty response.")
        return "", [{"id": "c1", "name": "get_time", "args": {}}], {
            "model": model, "provider": "ollama", "total_tokens": 1, "parts": []}

    monkeypatch.setattr(llm_router.ollama_client, "generate_with_tools", flaky)
    monkeypatch.setattr(r, "_local_ladder", lambda: _aslist(["big", "small"]))
    _t, calls, usage, tier = asyncio.run(
        r.generate_tools([{"role": "user", "content": "hi"}], tools=[]))
    assert seen == ["big", "small"] and usage["model"] == "small" and calls


def test_agent_raises_only_when_even_local_tools_are_gone(monkeypatch):
    """It must still refuse honestly rather than fake an action."""
    r = _router(monkeypatch, gemini_ok=False, free_ok=False)
    monkeypatch.setattr(r, "_local_ladder", lambda: _aslist([]))
    with pytest.raises(Exception):
        asyncio.run(r.generate_tools([{"role": "user", "content": "hi"}], tools=[]))


async def _aslist(v):
    return v


def test_quota_error_benches_the_model(monkeypatch):
    r = _router(monkeypatch, gemini_ok=False, free_ok=True)
    asyncio.run(r.generate([{"role": "user", "content": "hi"}], "fast"))
    benched = [k for k in r._gemini_benched if k.startswith("groq:")] + \
              [k for k in r._gemini_benched if ":" not in k]
    assert r._gemini_benched, "a 429 must bench the model so the next call skips it"


def test_all_gemini_benched_hands_over_immediately(monkeypatch):
    """With a backup configured, re-probing a quota-dead Gemini is a wasted
    round trip on EVERY request for the next 30 minutes. Hand over instead."""
    r = _router(monkeypatch, gemini_ok=True, free_ok=True)  # gemini would answer
    for m in settings.gemini_models:
        r._gemini_benched[m] = 9e18  # benched far into the future
    text, tier = asyncio.run(r.generate([{"role": "user", "content": "hi"}], "fast"))
    assert tier == "groq", "a fully benched Gemini must not be probed again"


def test_all_gemini_benched_still_retries_when_there_is_no_backup(monkeypatch):
    """Without an alternative, a stale bench must NOT lock out the only brain."""
    r = _router(monkeypatch, gemini_ok=True, free_ok=False, providers=())
    monkeypatch.setattr(settings, "free_provider_order", "")
    for m in settings.gemini_models:
        r._gemini_benched[m] = 9e18
    text, tier = asyncio.run(r.generate([{"role": "user", "content": "hi"}], "fast"))
    assert tier == "gemini", "with no backup, Gemini must still be tried"


def test_rate_limited_backup_is_benched_briefly_not_for_half_an_hour():
    """Gemini meters per DAY, Groq per MINUTE. Applying Gemini's 30-minute
    bench to Groq threw away a healthy backup brain after one burst — and with
    every model benched the agent lost tool calling entirely."""
    assert llm_router._RATE_BENCH_S <= 120, "a per-minute limit needs a short bench"
    assert llm_router._QUOTA_BENCH_S >= 600, "a per-day quota still needs a long one"


@pytest.mark.parametrize("msg,expected", [
    ("Rate limit reached. Please try again in 1m23.456s", 84.456),
    ("try again in 8.5s", 9.5),
    ("no hint at all", None),
])
def test_provider_retry_hint_is_honoured(msg, expected):
    """If the provider says when to come back, believe it rather than guess."""
    got = llm_router._retry_after_s(Exception(msg))
    assert got == pytest.approx(expected) if expected else got is None


def test_all_models_rate_limited_says_so_accurately(monkeypatch):
    """The old message claimed "no free provider is configured", which sent you
    hunting for a missing key that was never missing."""
    r = _router(monkeypatch, gemini_ok=False, free_ok=True)
    for m in r._provider_models["groq"]:
        r._gemini_benched[f"groq:{m}"] = 9e18
    with pytest.raises(Exception) as exc:
        asyncio.run(r._free_call([{"role": "user", "content": "hi"}], "fast"))
    assert "not configured" not in str(exc.value).lower()


def test_no_free_keys_configured_is_a_clean_noop(monkeypatch):
    """With no keys the tier must vanish silently — old behavior, unchanged."""
    monkeypatch.setattr(settings, "groq_api_key", "")
    monkeypatch.setattr(settings, "cerebras_api_key", "")
    monkeypatch.setattr(settings, "openrouter_api_key", "")
    assert settings.free_providers == []
    r = llm_router.Router(budget=None)
    with pytest.raises(Exception):
        asyncio.run(r._free_call([{"role": "user", "content": "hi"}], "fast"))
