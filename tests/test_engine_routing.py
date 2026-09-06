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


@pytest.mark.parametrize("text", [
    "create me a 3d model of a web shooter",
    "design a web shooter",
    "make me a web shooter model i can print",
])
def test_a_web_shooter_MODEL_request_is_not_hijacked_into_a_silk_lecture(engines, text):
    """"web shooter" was hardcoded into a keyword list that force-routed to the
    MATERIAL synthesiser, so asking for a 3D MODEL of one produced a lecture on
    how spider silk is made. The object being fictional says nothing about what
    the user wants DONE with it."""
    a = _FakeAgent()
    seen = route(text, agent=a, router=_FakeRouter())
    assert "simulate.request" not in topics(seen), (
        f"{text!r} was force-fed to the material synthesiser: {topics(seen)}"
    )
    assert a.calls, "the agent never got to choose the right tool"


def test_an_explicit_hologram_request_is_not_hijacked_and_not_left_to_the_agent(engines):
    """Same bug, different resolution. The silk lecture must still not fire —
    but "show me a hologram of X" is no longer the agent's to decide either.
    It stepped aside once and the model announced a projection over an empty
    stage; now the request is honoured in code, and an honest refusal with the
    real library is the worst case."""
    a = _FakeAgent()
    seen = route("show me a hologram of a web shooter", agent=a, router=_FakeRouter())
    assert "simulate.request" not in topics(seen)
    assert not a.calls, "a plain hologram request must not be a judgement call"
    replies = [d["text"] for t, d in seen if t == "chat.reply"]
    assert replies[0].startswith("Building a web shooter")     # answered at once
    assert replies[-1].startswith("I wasn't able")              # and honestly, after


def test_actually_asking_to_MAKE_web_fluid_still_reaches_an_engine(engines):
    """The fix must not cost the legitimate case: with no agent, wanting to
    MAKE the stuff still reaches a real engine rather than falling through to
    plain chat."""
    seen = route("make web fluid", agent=None, router=_FakeRouter())
    fired = [t for t in topics(seen) if t.endswith(".request")]
    assert fired, f"the legitimate 'make it' case lost its engine: {topics(seen)}"


def test_with_an_agent_the_make_it_case_is_the_agents_call(engines):
    """Not a regression — deciding between synthesising, designing and
    projecting is exactly what the agent is for."""
    a = _FakeAgent()
    route("make web fluid", agent=a, router=_FakeRouter())
    assert a.calls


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
