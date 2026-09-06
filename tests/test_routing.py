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


def route(text: str, *, holo=None, agent=None, router=None,
          memory=None) -> list[tuple[str, dict]]:
    """Send one utterance through the real dispatcher; return everything the bus
    saw, in order, as [(topic, data)].

    `memory` defaults to None — the real store is never touched by a test. Pass
    a fake for the branches that read history back.
    """
    seen: list[tuple[str, dict]] = []

    async def capture(topic, data):
        seen.append((topic, data if isinstance(data, dict) else {}))

    unsub = bus.subscribe("*", capture)
    prev_holo = dict(conversation._holo)
    prev_agent, prev_router = conversation.agent, conversation.router
    prev_memory = conversation.memory
    conversation.memory = memory
    conversation.agent = agent
    conversation.router = router or _FakeRouter()
    if holo is not None:
        conversation._holo.update(holo)
    async def _turn():
        await conversation.on_chat_user("chat.user", {"text": text, "session": "test"})
        # A generated hologram is built in the background so the turn can
        # answer at once. The test wants the whole story, and asyncio.run
        # would otherwise cancel the build with the loop.
        await conversation.settle()

    try:
        asyncio.run(_turn())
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


# --------------------------------------------------- teaching hard subjects
# "He is good at chemistry but I cannot follow him" is a teaching failure, not
# a knowledge one, and both halves of the fix live in this chain: the subject
# gets PROJECTED before the answer is spoken, and a mechanism question gets the
# whiteboard rather than a paragraph.
class _FakeMemory:
    """Just enough memory for the branches under test."""

    def __init__(self, history=()):
        self.history = [dict(m) for m in history]

    def recent_messages(self, session, n=10):
        return self.history[-n:]

    def add_message(self, role, text, session="test"):
        self.history.append({"role": role, "content": text})

    def context_block(self, session):
        return ""

    def observe(self, *a, **k):
        pass


def route_with_memory(text, memory, **kw):
    return route(text, memory=memory, **kw)


def test_a_chemistry_question_puts_the_thing_on_screen_first():
    """The visual has to be up while it is being explained, not after — and it
    has to happen in code, because "the model usually asks for one" is the
    exact gap being closed."""
    seen = route("is glucose more soluble than benzene", router=_FakeRouter())
    shown = first(seen, "molecule.request")
    assert set(shown["names"]) == {"glucose", "benzene"}
    assert shown["quiet"] is True, "scenery must not talk over the answer"
    assert topics(seen).index("molecule.request") < topics(seen).index("chat.reply")


def test_the_brain_is_told_how_to_explain_it():
    r = _FakeRouter()
    route("is glucose more soluble than benzene", router=r)
    system = " ".join(m["content"] for m in r.calls[0]["messages"]
                      if m["role"] == "system")
    assert "electronegativity" in system, "the jargon list never reached the model"
    assert "glucose and benzene" in system, "he was not told what is on screen"


def test_an_ordinary_question_gets_no_lecture_and_no_molecule():
    r = _FakeRouter()
    seen = route("what is a transistor", router=r)
    assert "molecule.request" not in topics(seen)
    system = " ".join(m["content"] for m in r.calls[0]["messages"]
                      if m["role"] == "system")
    assert "CHEMISTRY, SPECIFICALLY" not in system


def test_a_chemistry_mechanism_question_goes_to_the_whiteboard():
    """Without an agent this is decided here. "Why does X happen" never matched
    the old teach pattern — it opens with "why" — so it was answered as a
    spoken paragraph with nothing to look at."""
    seen = route("why does salt dissolve in water")
    assert "teach.request" in topics(seen)
    assert first(seen, "ui.open")["panel"] == "whiteboard"


def test_a_chemistry_lookup_is_still_just_answered():
    """A fact has no parts to lay out. Putting one on a whiteboard is ceremony
    and costs thirty seconds."""
    r = _FakeRouter("Sodium chloride, NaCl.")
    seen = route("what is the formula for salt", router=r)
    assert "teach.request" not in topics(seen)
    assert r.calls, "the question never reached the brain"


# ----------------------------------------------------------- "I don't get it"
def test_being_lost_re_teaches_the_previous_topic():
    mem = _FakeMemory([
        {"role": "user", "content": "how does covalent bonding work"},
        {"role": "assistant", "content": "Two atoms share a pair of electrons."},
    ])
    seen = route_with_memory("I don't get it", mem)
    req = first(seen, "teach.request")
    assert req["topic"] == "how does covalent bonding work"
    assert req["simpler"] is True, "a re-run at the same level teaches nothing"


def test_being_lost_never_reaches_the_brain():
    """Sent to the model, "simpler" is a vague remark it answers politely — and
    the topic it refers to is two turns back."""
    r = _FakeRouter()
    mem = _FakeMemory([{"role": "user", "content": "why is water polar"}])
    route_with_memory("that was too complicated", mem, router=r)
    assert not r.calls


def test_with_nothing_to_go_back_to_he_asks():
    seen = route_with_memory("I don't get it", _FakeMemory())
    assert "teach.request" not in topics(seen)
    assert "lost you" in first(seen, "chat.reply")["text"]


def test_a_named_topic_is_a_question_not_a_cry_for_help():
    """"I don't understand covalent bonds" must teach COVALENT BONDS, not
    whatever was being discussed before it."""
    mem = _FakeMemory([{"role": "user", "content": "how do rockets work"}])
    seen = route_with_memory("I don't understand covalent bonds", mem)
    req = first(seen, "teach.request")
    assert "covalent" in req["topic"]
    assert "rocket" not in req["topic"]


# ------------------------------------------------------ explicit holograms
# "Pull up a hologram of X" is honoured in code, whether or not an agent is
# configured. With an agent present the old branch stepped aside and let the
# model decide whether to call the tool; the model decided not to and said
# "Projecting a hologram of the Space Shuttle on the display, sir" over an
# empty stage. These pin the four rungs: library, generated, nearest, honest.
import json


class _StubAgent:
    """An agent that must NOT be reached for these turns."""

    def __init__(self):
        self.calls: list[str] = []

    async def run(self, text, session="default", path="fast", extra_context=None):
        self.calls.append(text)
        return {"text": "agent spoke", "tier": "agent", "steps": [], "presented": False,
                "tools": []}


_SHUTTLE_SPEC = json.dumps({
    "name": "Space Shuttle",
    "parts": [
        {"name": "Orbiter", "function": "crew cabin and cargo bay", "shape": "box",
         "size": [10, 3, 3], "pos": [0, 0, 0], "color": "#dddddd"},
        {"name": "External tank", "function": "fuel for ascent", "shape": "cylinder",
         "size": [3, 14, 3], "pos": [0, 0, -3], "color": "#c8742a"},
    ],
})


def test_a_library_object_under_an_alias_loads_even_with_an_agent():
    a = _StubAgent()
    seen = route("pull up a hologram of a spaceship", agent=a, router=_FakeRouter())
    assert first(seen, "hologram.load")["object"] == "rocket"
    assert not a.calls


def _replies(seen):
    return [d["text"] for t, d in seen if t == "chat.reply"]


def test_an_unknown_object_gets_a_stand_in_at_once_and_the_real_thing_after():
    """Generating a model is a model call — 16 s on a good day, two minutes on
    a bad one — and "building that now" followed by silence reads as a crash.
    So the nearest library model goes up in the same turn, the build runs in
    the background, and the generated one replaces it. Nothing here is a model
    CLAIMING to have projected something; the renderer did."""
    a = _StubAgent()
    seen = route("pull up a hologram of a space shuttle", agent=a,
                 router=_FakeRouter(_SHUTTLE_SPEC))
    order = topics(seen)
    assert first(seen, "hologram.load")["object"] == "rocket"
    assert order.index("hologram.load") < order.index("design.model"), order
    now, later = _replies(seen)[:2]
    assert "rocket" in now and "while I build" in now
    assert "Space Shuttle" in later and "sketch" in later
    assert not a.calls


def test_when_generation_fails_the_stand_in_stays_and_he_says_so():
    a = _StubAgent()
    seen = route("pull up a hologram of a space shuttle", agent=a,
                 router=_FakeRouter("I am afraid I cannot produce that."))
    assert first(seen, "hologram.load")["object"] == "rocket"
    assert "design.model" not in topics(seen)
    later = _replies(seen)[-1]
    assert "couldn't build" in later and "rocket stays up" in later
    assert not a.calls


def test_with_nothing_close_he_builds_and_then_says_what_he_does_have():
    seen = route("pull up a hologram of a saxophone", agent=_StubAgent(),
                 router=_FakeRouter("no"))
    assert "hologram.load" not in topics(seen)
    now, later = _replies(seen)[:2]
    assert now.startswith("Building a saxophone")
    assert later.startswith("I wasn't able") and "rocket" in later


def test_asking_again_mid_build_does_not_start_a_second_build():
    """One build per object. The second request is acknowledged, not
    duplicated — a second 16-second model call for the same thing is waste,
    and two specs racing for the same stage is worse."""
    import asyncio

    calls = []

    class _SlowRouter(_FakeRouter):
        async def generate(self, messages, path="fast"):
            calls.append(path)
            await asyncio.sleep(0.05)
            return _SHUTTLE_SPEC, "gemini"

    seen: list = []

    async def capture(topic, data):
        seen.append((topic, data if isinstance(data, dict) else {}))

    unsub = bus.subscribe("*", capture)
    prev = conversation.memory, conversation.agent, conversation.router
    conversation.memory, conversation.agent, conversation.router = None, None, _SlowRouter()

    async def _twice():
        msg = {"text": "pull up a hologram of a space shuttle", "session": "test"}
        await conversation.on_chat_user("chat.user", msg)
        await conversation.on_chat_user("chat.user", msg)
        await conversation.settle()

    try:
        asyncio.run(_twice())
    finally:
        unsub()
        conversation.memory, conversation.agent, conversation.router = prev
    assert calls == ["fast"], calls
    assert any("Still building" in r for r in _replies(seen))
    assert topics(seen).count("design.model") == 1


def test_give_me_counts_as_asking_to_see_it():
    seen = route("give me a hologram of a rocket", router=_FakeRouter())
    assert first(seen, "hologram.load")["object"] == "rocket"


# ------------------------------------------------ the tool-less path is honest
def test_a_plain_answer_that_claims_to_project_is_corrected_sentence_by_sentence():
    """Questions go to a completion with NO tools. Told "you have screens, use
    them" by the persona, Groq wrote "Projecting a hologram of the Space
    Shuttle on the display, sir" — and because this path streams, the lie was
    spoken before the answer was finished, with nothing to scrub it. Each
    sentence is now judged on its way out."""
    r = _FakeRouter("Projecting a hologram of the Space Shuttle on the display, sir. "
                    "The orbiter is thirty-seven metres long.")
    seen = route("how big is the space shuttle", router=r)
    said = [d["text"] for t, d in seen if t == "chat.say"]
    assert not any("Projecting" in s for s in said), said
    assert said[0].startswith("I can't put that on the display")
    assert "thirty-seven metres" in " ".join(said), "the true part must survive"


def test_a_plain_answer_is_told_it_has_no_tools():
    r = _FakeRouter("Just words.")
    route("how big is the space shuttle", router=r)
    system = " ".join(m["content"] for m in r.calls[0]["messages"]
                      if m["role"] == "system")
    assert "NO tools" in system


def test_a_true_reference_to_something_projected_is_not_scrubbed():
    """When the structure really is on screen, "look at the display" is the
    truth. The judge must only fire when nothing was put up."""
    r = _FakeRouter("Look at the two structures on the display, sir. "
                    "Glucose dissolves far more readily.")
    seen = route("is glucose more soluble than benzene", router=r)
    said = [d["text"] for t, d in seen if t == "chat.say"]
    assert any("on the display" in s for s in said), said


# ------------------------------------------------------------ housekeeping
def test_empty_input_does_nothing():
    assert route("") == []
