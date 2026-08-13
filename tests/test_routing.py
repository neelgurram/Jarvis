"""The routing table: what each utterance is supposed to DO.

`on_chat_user` is an ordered chain of ~15 mutually-hostile regex branches where
correctness depends entirely on branch ORDER — the comments in that function are
all battle scars ("must outrank every R&D engine or...", "placed above the
single-intent regexes on purpose"). Every bug fixed in this area was the same
shape: one branch stealing traffic from another.

Each test below is a bug that actually shipped. They exist so the next branch
added to that chain cannot silently re-break them, and so the chain can later be
replaced by agent-first routing with proof that behavior held.
"""
import asyncio

import pytest

from server import conversation
from server.event_bus import bus


# ----------------------------------------------------------------- harness
class _FakeRouter:
    """Stands in for the LLM tiers; records that the brain was reached."""

    def __init__(self, answer="a plain answer"):
        self.answer = answer
        self.calls: list[dict] = []

    async def generate(self, messages, path="fast"):
        self.calls.append({"messages": messages, "path": path})
        return self.answer, "gemini"


def route(text: str, *, holo=None, agent=None, router=None) -> list[tuple[str, dict]]:
    """Send one utterance through the real dispatcher; return everything the bus
    saw, in order, as [(topic, data)]."""
    seen: list[tuple[str, dict]] = []

    async def capture(topic, data):
        seen.append((topic, data if isinstance(data, dict) else {}))

    unsub = bus.subscribe("*", capture)
    prev_holo = dict(conversation._holo)
    prev_agent, prev_router = conversation.agent, conversation.router
    prev_memory = conversation.memory
    conversation.memory = None  # never touch the real memory store in tests
    conversation.agent = agent
    conversation.router = router or _FakeRouter()
    if holo is not None:
        conversation._holo.update(holo)
    try:
        asyncio.run(
            conversation.on_chat_user("chat.user", {"text": text, "session": "test"})
        )
    finally:
        unsub()
        conversation._holo.clear()
        conversation._holo.update(prev_holo)
        conversation.agent, conversation.router = prev_agent, prev_router
        conversation.memory = prev_memory
    return seen


def topics(seen) -> list[str]:
    return [t for t, _ in seen]


def first(seen, topic) -> dict:
    for t, d in seen:
        if t == topic:
            return d
    raise AssertionError(f"{topic!r} was never published; got {topics(seen)}")


# ------------------------------------------------- real data, never the LLM
@pytest.mark.parametrize("text", ["what time is it", "what's the time"])
def test_time_comes_from_the_clock_not_the_model(text):
    """Gemini has no clock and HALLUCINATED the time. The instant branch must
    win over the question guard, which would otherwise send this to the brain."""
    reply = first(route(text), "chat.reply")
    assert reply["tier"] == "instant"
    assert ":" in reply["text"]


def test_date_comes_from_the_clock():
    reply = first(route("what is the date"), "chat.reply")
    assert reply["tier"] == "instant"


def test_arithmetic_is_computed_not_guessed():
    reply = first(route("what's 15% of 240"), "chat.reply")
    assert reply["tier"] == "instant"
    assert "36" in reply["text"]


# ------------------------------------------------------------- holograms
def test_element_atom_builds_the_real_bohr_atom():
    """'hydrogen atom' used to render an H2 MOLECULE via molsim — nothing
    subatomic to reveal, which broke every 'show me the protons' follow-up."""
    load = first(route("show me a hydrogen atom"), "hologram.load")
    assert load["object"] == "atom"
    assert load["element"] == "hydrogen"


def test_a_different_element_is_a_different_atom():
    load = first(route("show me a carbon atom"), "hologram.load")
    assert load["element"] == "carbon"


def test_bare_atom_still_works():
    load = first(route("show me an atom"), "hologram.load")
    assert load["object"] == "atom"


def test_follow_up_targets_the_live_projection():
    """With an atom up, 'show me the protons and electrons' must manipulate the
    CURRENT hologram, not start a new search or answer in prose."""
    seen = route("show me the protons and electrons",
                 holo={"object": "atom", "parts": ["Proton", "Valence Electron"]})
    cmd = first(seen, "hologram.command")
    assert cmd["action"] == "highlight"
    assert "proton" in cmd["query"] and "electron" in cmd["query"]


def test_the_word_hologram_does_not_mean_chemistry():
    """"show me a hologram of a sword" was read as a CHEMICAL request — it went
    to PubChem, found no compound called "sword", and answered "I couldn't build
    a structure for that, sir." "hologram"/"3d" are projection words."""
    seen = route("show me a hologram of a sword", router=_FakeRouter())
    assert "molecule.request" not in topics(seen)


def test_a_real_chemical_still_reaches_the_molecular_lab():
    """The fix above must not cost us real chemistry."""
    seen = route("show me a caffeine molecule", router=_FakeRouter())
    assert "molecule.request" in topics(seen)
    assert "caffeine" in first(seen, "molecule.request")["names"]


@pytest.mark.parametrize("text,expected", [
    ("explode it", "hologram.explode"),
    ("put it back together", "hologram.reassemble"),
])
def test_direct_hologram_verbs_are_instant(text, expected):
    seen = route(text, holo={"object": "rocket", "parts": []})
    assert expected in topics(seen)


def test_zoom_is_a_viewer_command():
    seen = route("zoom in", holo={"object": "rocket", "parts": []})
    assert first(seen, "hologram.command")["action"] == "zoom"


# ------------------------------------------------------------ hand control
@pytest.mark.parametrize("text", [
    "use my hands", "enable hand tracking", "turn on gesture control",
])
def test_hand_tracking_can_be_turned_on_by_voice(text):
    """The gesture->hologram loop was fully wired but had NO trigger: the
    camera never auto-started and nothing ever emitted gesture.toggle."""
    assert first(route(text), "gesture.toggle")["on"] is True


@pytest.mark.parametrize("text", [
    "turn off hand tracking", "disable gesture control",
])
def test_hand_tracking_can_be_turned_off(text):
    assert first(route(text), "gesture.toggle")["on"] is False


# --------------------------------------------------------------- questions
def test_a_plain_question_reaches_the_brain():
    """'what is a transistor' used to be captured by the R&D engine, which
    replied 'Verified, sir.'"""
    r = _FakeRouter("A transistor is a semiconductor switch.")
    seen = route("what is a transistor", router=r)
    assert r.calls, "the question never reached the brain"
    assert first(seen, "chat.reply")["text"] == "A transistor is a semiconductor switch."


def test_a_how_question_is_not_dragged_into_the_simulator():
    """'what materials do I need to make X' took forever because the embedded
    'make' pulled it into the full synthesis pipeline."""
    r = _FakeRouter()
    seen = route("what materials do I need to make web fluid", router=r)
    assert "simulate.request" not in topics(seen)
    assert r.calls, "the question never reached the brain"


def test_questions_do_not_summon_holograms():
    """A question ABOUT a thing is not a command to project it."""
    seen = route("why did you project a rocket", router=_FakeRouter())
    assert "hologram.load" not in topics(seen)


# ------------------------------------------------------------ housekeeping
def test_empty_input_does_nothing():
    assert route("") == []
