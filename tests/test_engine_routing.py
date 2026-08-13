"""Engine dispatch: with an agent, and without one.

The design / scenario / R&D / teaching branches used to be a regex race decided
by declaration order — the R&D trigger alone is a 30-line pattern matching
"how strong", "is it possible", "verify" and "write code", so it routinely
claimed turns meant for another engine (or for a plain answer).

Now the AGENT chooses between them by reasoning, because every engine has a
tool. The regex ladder survives ONLY as the no-agent fallback, so an install
with no API keys still reaches every engine. Both paths are pinned here.
"""
import asyncio

import pytest

from server import conversation, wiring
from tests.test_routing import _FakeRouter, first, route, topics


class _FakeAgent:
    """Records that the turn reached the tool-using brain."""

    def __init__(self):
        self.calls: list[str] = []

    async def run(self, text, session="default", path="fast", extra_context=None,
                  modules=None):
        self.calls.append(text)
        return {"text": "handled by the agent", "steps": [], "spoke": False}


@pytest.fixture
def engines(monkeypatch):
    """Pretend every engine started (they are None in a bare test process)."""
    for name in ("design", "design_loop", "scenario", "rnd_mode", "simulation"):
        monkeypatch.setattr(wiring, name, object(), raising=False)


# --------------------------------------------- no agent: the regex ladder
@pytest.mark.parametrize("text,expected", [
    ("design a phone stand", "design.request"),
    ("run a swing test on spider silk", "scenario.request"),
    ("make it thinner and re-test", "design.adjust"),
])
def test_engines_still_reachable_without_an_agent(engines, text, expected):
    """A JARVIS with no API keys must keep every engine."""
    seen = route(text, agent=None, router=_FakeRouter())
    assert expected in topics(seen), f"{text!r} lost its engine: {topics(seen)}"


def test_teaching_still_reachable_without_an_agent(engines):
    seen = route("teach me photosynthesis", agent=None, router=_FakeRouter())
    assert "teach.request" in topics(seen)
    assert first(seen, "teach.request")["topic"].startswith("photosynthesis")


# ------------------------------------------------- with agent: it decides
@pytest.mark.parametrize("text", [
    "design a phone stand",
    "run a swing test on spider silk",
    "teach me photosynthesis",
])
def test_engine_requests_reach_the_agent(engines, text):
    """With the agent live, the engines are picked by REASONING (via tools),
    not by whichever regex is declared first."""
    a = _FakeAgent()
    seen = route(text, agent=a, router=_FakeRouter())
    assert a.calls == [text], (
        f"{text!r} was claimed by a regex branch instead of the agent: {topics(seen)}"
    )


def test_a_feasibility_question_is_answered_not_swallowed_by_rnd(engines):
    """"Is it possible to build X" is a QUESTION. It must get a straight answer
    from the brain — the R&D trigger used to claim it and reply "Verified, sir."
    Questions stay on the fast answer path; only imperatives drive engines."""
    r = _FakeRouter("Not with current materials, sir.")
    seen = route("is it possible to build a working web shooter",
                 agent=_FakeAgent(), router=r)
    assert r.calls, "the question never reached the brain"
    assert "rnd.request" not in topics(seen)
    assert first(seen, "chat.reply")["text"] == "Not with current materials, sir."


# ------------------------------- fast paths must SURVIVE the inversion
def test_agent_does_not_swallow_the_clock():
    a = _FakeAgent()
    reply = first(route("what time is it", agent=a), "chat.reply")
    assert reply["tier"] == "instant"
    assert not a.calls, "the clock must never wait on the agent"


def test_agent_does_not_swallow_hologram_verbs():
    a = _FakeAgent()
    seen = route("explode it", agent=a, holo={"object": "rocket", "parts": []})
    assert "hologram.explode" in topics(seen)
    assert not a.calls


def test_agent_does_not_swallow_hand_tracking():
    a = _FakeAgent()
    seen = route("use my hands", agent=a)
    assert first(seen, "gesture.toggle")["on"] is True
    assert not a.calls


def test_safety_confirmation_is_never_skipped(engines, monkeypatch):
    """The risk gate sits BELOW the engines. Routing engine traffic to the agent
    must not let a risky phrasing slip past confirmation."""
    asked = {}

    async def fake_confirm(category, title, detail):
        asked["category"] = category
        return False  # user denies

    monkeypatch.setattr(conversation.safety, "require_confirmation", fake_confirm)
    a = _FakeAgent()
    seen = route("delete all my notes", agent=a, router=_FakeRouter())
    assert asked.get("category") == "delete", "a destructive verb skipped the gate"
    assert not a.calls, "a denied action must not then be handed to the agent"
