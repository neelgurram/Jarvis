"""Teaching: does JARVIS teach, or does he hand you a finished sheet?

Three things were asked for and each has a way of silently not happening:

  * ALWAYS VISUAL. The model is told to return a hologram and usually does.
    "Usually" is the failure — a lesson with nothing to look at is exactly the
    complaint. So the guarantee is tested with the model returning nothing.
  * TAUGHT, NOT DUMPED. The old path published the entire finished board in one
    message and spoke one summary line over it. The board has to GROW under the
    narration, and the narration has to arrive in beats rather than as a wall.
  * CHECKED. A lesson that ends without making the student produce the idea has
    not taught anything.
"""
from __future__ import annotations

import asyncio
import json

import pytest

from server.teaching import CHARS_PER_UNIT, Teaching


class FakeBus:
    """Records everything published, in order."""

    def __init__(self) -> None:
        self.published: list[tuple[str, dict]] = []
        self.subs: dict[str, list] = {}

    def subscribe(self, topic, fn):
        self.subs.setdefault(topic, []).append(fn)

    async def publish(self, topic, data=None):
        self.published.append((topic, data if isinstance(data, dict) else {}))

    # -- helpers -----------------------------------------------------------
    def of(self, topic):
        return [d for t, d in self.published if t == topic]

    def topics(self):
        return [t for t, _ in self.published]


class FakeRouter:
    def __init__(self, payload):
        self.payload = payload

    async def generate(self, messages, path="fast"):
        self.messages = messages
        return (self.payload, "test")


LESSON = {
    "title": "How a CPU Works",
    "intro": "Every program you run comes down to one chip, sir.",
    "analogy": "It is like a very fast clerk following a list of orders.",
    "key_concepts": [
        {"term": "Clock", "definition": "The beat that paces every step",
         "say": "The clock is the drumbeat. Nothing moves between ticks."},
        {"term": "Register", "definition": "Tiny scratch space inside the chip",
         "say": "Registers are the clerk's hands — only a few things at once."},
    ],
    "takeaways": ["Fetch, decode, execute", "Clock speed is not everything"],
    "steps": ["Fetch the instruction", "Decode it", "Execute it"],
    "diagram": {
        "type": "flow",
        "nodes": [{"id": "f", "label": "Fetch"}, {"id": "d", "label": "Decode"}],
        "edges": [{"from": "f", "to": "d"}],
    },
    "check": "Walk me through what happens on a single clock tick, sir.",
    "check_answer": "Fetch, decode and execute one instruction.",
    "visuals": ["cpu"],
}


def build(payload=None, **kw):
    bus = FakeBus()
    router = FakeRouter(json.dumps(payload if payload is not None else LESSON))
    t = Teaching(memory=None, router=router, bus=bus)
    t.pace = 0            # no real waiting in tests
    return t, bus


def teach(t, topic="how a cpu works", depth=2):
    asyncio.run(t.on_request("teach.request", {"topic": topic, "depth": depth}))


# --------------------------------------------------------------- always visual
def test_a_lesson_always_projects_something():
    t, bus = build()
    teach(t)
    assert bus.of("hologram.load"), "a lesson with nothing to look at is not visual"


def test_the_visual_comes_up_before_the_talking_starts():
    """The point of the hologram is to have the thing in front of you WHILE it
    is explained. Projecting it after the explanation is decoration."""
    t, bus = build()
    teach(t)
    order = bus.topics()
    assert order.index("hologram.load") < order.index("chat.reply")


def test_a_model_that_forgets_the_visual_still_gets_one():
    """The prompt demands a visual; this is what happens when it is ignored."""
    payload = {**LESSON, "visuals": []}
    t, bus = build(payload)
    teach(t, topic="how the heart pumps blood")
    assert bus.of("hologram.load")[0]["object"] == "heart"


def test_the_visual_fallback_prefers_the_more_specific_match():
    """'solar system' contains neither 'planet' nor 'orbit' by luck — but a
    subject mentioning several hints must take the longest one."""
    assert Teaching._visual_fallback("the solar system and its orbits") == "solar_system"


def test_a_visual_named_in_plain_english_still_finds_its_model():
    """The model asks for the thing ("jet engine"), not the asset id. Handing
    that straight to the molecule renderer produces "I couldn't build a
    structure for that, sir" — an apology where the visual should be."""
    payload = {**LESSON, "visuals": ["jet engine"]}
    t, bus = build(payload)
    teach(t, topic="how a jet turbine works")
    assert bus.of("hologram.load")[0]["object"] == "engine"
    assert not bus.of("molecule.request")


def test_a_real_chemical_still_goes_to_the_molecule_renderer():
    """The hint map must not swallow the names molsim exists to handle."""
    payload = {**LESSON, "visuals": ["caffeine"]}
    t, bus = build(payload)
    teach(t, topic="stimulants")
    assert bus.of("molecule.request")[0]["names"] == ["caffeine"]
    assert not bus.of("hologram.load")


def test_an_unmatched_subject_falls_through_to_the_molecule_renderer():
    payload = {**LESSON, "visuals": []}
    t, bus = build(payload)
    teach(t, topic="caffeine")
    assert bus.of("molecule.request"), "nothing matched the model library, so try chemistry"


def test_the_offline_fallback_lesson_is_still_visual():
    """No router at all — the board must not be blank AND must not be silent."""
    bus = FakeBus()
    t = Teaching(memory=None, router=None, bus=bus)
    t.pace = 0
    teach(t, topic="how an engine works")
    assert bus.of("hologram.load")[0]["object"] == "engine"


# ------------------------------------------------------- taught, not dumped
def test_the_board_is_drawn_in_stages_not_all_at_once():
    """The whole complaint: one publish containing the finished board."""
    t, bus = build()
    teach(t)
    assert len(bus.of("whiteboard.draw")) > 3


def test_speech_is_interleaved_with_the_drawing():
    """Draw, talk, draw, talk. Not: draw everything, then talk."""
    t, bus = build()
    teach(t)
    seq = [x for x in bus.topics() if x in ("whiteboard.draw", "chat.reply")]
    pairs = list(zip(seq, seq[1:]))
    assert ("whiteboard.draw", "chat.reply") in pairs
    assert ("chat.reply", "whiteboard.draw") in pairs, \
        "the board must keep growing AFTER he starts talking"


def test_no_single_spoken_line_is_a_wall_of_text():
    """'Do not throw a huge paragraph at my face.' Each beat stands alone."""
    t, bus = build()
    teach(t)
    for d in bus.of("chat.reply"):
        assert len(d["text"].split()) <= 90, f"paragraph dumped: {d['text'][:120]}"


def test_each_concept_gets_its_own_spoken_beat():
    t, bus = build()
    teach(t)
    said = " ".join(d["text"] for d in bus.of("chat.reply"))
    assert "drumbeat" in said and "clerk's hands" in said


def test_the_concept_teaching_is_spoken_not_the_board_text():
    """The board gets the tight definition; the voice gets the teaching. If the
    spoken line is just the definition read out, the board is redundant."""
    t, bus = build()
    teach(t)
    said = " ".join(d["text"] for d in bus.of("chat.reply"))
    assert "The beat that paces every step" not in said


def test_a_concept_with_no_spoken_line_falls_back_to_its_definition():
    """Better to read the board than to write something and say nothing."""
    payload = {**LESSON, "key_concepts": [
        {"term": "Clock", "definition": "The beat that paces every step"}]}
    t, bus = build(payload)
    teach(t)
    said = " ".join(d["text"] for d in bus.of("chat.reply"))
    assert "The beat that paces every step" in said


def test_long_rows_are_trimmed_to_their_budget_rather_than_overlapping():
    """Spacing rows by count alone put a two-line step 6.3 units below the one
    above it — less than two lines tall. Short text looked fine and long text
    printed over itself, which is the worst kind of layout bug."""
    long_step = ("Sunlight energy breaks apart the water molecule and releases "
                 "oxygen as a leftover product of the reaction")
    payload = {**LESSON,
               "steps": [long_step] * 6,
               "takeaways": [long_step] * 6}
    t, bus = build(payload)
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    rows = [o for o in ops if o.get("op") == "bullet"]
    assert rows
    for r in rows:
        # width * CHARS_PER_UNIT * lines_that_fit — anything longer overlaps
        assert len(r["text"]) <= r["w"] * CHARS_PER_UNIT * 2 + 6, \
            f"row too long for its budget: {r['text']!r}"


def test_a_trimmed_row_says_so_instead_of_ending_mid_word():
    payload = {**LESSON, "takeaways": ["word " * 60] * 6}
    t, bus = build(payload)
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    trimmed = [o for o in ops if o.get("op") == "bullet" and o.get("check")]
    assert trimmed and all(o["text"].endswith("...") for o in trimmed)


def test_a_crowded_concept_column_keeps_both_the_term_and_the_definition():
    """Six two-line boxes cannot be given clearance, so they become one-line
    rows. Degrading the SHAPE is fine; losing half the content is not."""
    payload = {**LESSON, "key_concepts": [
        {"term": f"Term{i}", "definition": f"Definition{i} of the idea",
         "say": f"Teaching line {i}."} for i in range(6)]}
    t, bus = build(payload)
    teach(t)
    written = " ".join(
        str(o.get("text", "")) + str(o.get("term", "")) + str(o.get("def", ""))
        for d in bus.of("whiteboard.draw") for o in d["ops"])
    for i in range(6):
        assert f"Term{i}" in written and f"Definition{i}" in written


def test_a_concept_rendered_as_a_row_still_gets_its_own_spoken_beat():
    """Otherwise the degraded shape would also silently demote it to a takeaway
    and its teaching line would never be said."""
    payload = {**LESSON, "key_concepts": [
        {"term": f"Term{i}", "definition": f"Definition{i}",
         "say": f"Teaching line {i}."} for i in range(6)]}
    t, bus = build(payload)
    teach(t)
    said = " ".join(d["text"] for d in bus.of("chat.reply"))
    for i in range(6):
        assert f"Teaching line {i}." in said


def test_the_analogy_is_written_up_as_well_as_said():
    t, bus = build()
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    text_ops = [o for o in ops if o.get("op") == "text"]
    assert any("clerk" in o["text"] for o in text_ops)


def test_the_board_is_cleared_exactly_once_at_the_start():
    """Streaming the board in stages makes it very easy to clear it repeatedly
    and wipe out everything already written."""
    t, bus = build()
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    assert [o["op"] for o in ops].count("clear") == 1
    assert ops[0]["op"] == "clear"


def test_every_op_of_the_finished_board_still_gets_drawn():
    """Splitting into beats must not drop anything on the floor."""
    t, bus = build()
    teach(t)
    lesson = t._parse(json.dumps(LESSON))
    expected = t._build_ops(lesson)
    drawn = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    assert drawn == expected


def test_nothing_the_lesson_produced_is_silently_dropped_from_the_board():
    """The right column holds both lists. A fixed row pitch ran off the bottom
    and dropped the tail with no sign anything was missing — which is worse
    than an ugly board, because you cannot tell you are missing something."""
    payload = {**LESSON,
               "steps": [f"Step {i}" for i in range(6)],
               "takeaways": [f"Takeaway {i}" for i in range(6)]}
    t, bus = build(payload)
    teach(t)
    written = " ".join(
        str(o.get("text", "")) for d in bus.of("whiteboard.draw") for o in d["ops"])
    for i in range(6):
        assert f"Step {i}" in written, f"step {i} never reached the board"
        assert f"Takeaway {i}" in written, f"takeaway {i} never reached the board"


def test_a_full_board_still_keeps_every_row_inside_the_text_band():
    """Fitting everything must not mean writing over the diagram."""
    payload = {**LESSON,
               "steps": [f"Step {i}" for i in range(6)],
               "takeaways": [f"Takeaway {i}" for i in range(6)]}
    t, bus = build(payload)
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    diagram_y = next(o["y"] for o in ops
                     if o.get("op") == "section" and o.get("text") == "DIAGRAM")
    band = [o for o in ops if o.get("op") in ("bullet", "concept")]
    assert band and all(o["y"] < diagram_y for o in band), \
        "text spilled into the diagram band"


def test_the_three_lists_do_not_share_a_column():
    """Concepts, steps and takeaways in one column forced the row pitch down
    until the TAKEAWAYS header printed on top of the last step."""
    payload = {**LESSON,
               "steps": [f"Step {i}" for i in range(5)],
               "takeaways": [f"Takeaway {i}" for i in range(4)]}
    t, bus = build(payload)
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    heads = {o["text"]: o["x"] for o in ops
             if o.get("op") == "section" and o["text"] != "DIAGRAM"}
    assert len(set(heads.values())) == len(heads), f"columns overlap: {heads}"


def test_rows_in_a_column_never_print_on_top_of_each_other():
    """At the caps — six of everything — not just at the comfortable sizes."""
    payload = {**LESSON,
               "key_concepts": [
                   {"term": f"Concept {i}",
                    "definition": "A definition long enough to wrap onto a "
                                  "second line on the board",
                    "say": f"Talking about concept {i}."} for i in range(6)],
               "steps": [f"Step {i}" for i in range(6)],
               "takeaways": [f"Takeaway {i}" for i in range(6)]}
    t, bus = build(payload)
    teach(t)
    ops = [o for d in bus.of("whiteboard.draw") for o in d["ops"]]
    # A concept box carries a term AND a wrapped definition, so it needs far
    # more clearance than a one-line bullet. Testing both at a bullet's pitch
    # let four concept boxes overlap while the suite stayed green.
    NEEDS = {"concept": 9.0, "bullet": 5.0, "section": 5.0}
    by_x: dict[float, list[tuple[float, str]]] = {}
    for o in ops:
        kind = o.get("op")
        if kind in NEEDS and o.get("text") != "DIAGRAM":
            by_x.setdefault(o["x"], []).append((o["y"], kind))
    assert by_x
    for x, rows in by_x.items():
        rows.sort()
        for (y0, k0), (y1, _k1) in zip(rows, rows[1:]):
            assert y1 - y0 >= NEEDS[k0], \
                f"a {k0} at y={y0} runs into the row at y={y1} (column x={x})"


def test_the_takeaways_and_the_diagram_do_not_land_in_one_dump():
    """They are two different parts of the board. Piling them into a single
    publish at the end is the handout the beats exist to avoid — and it was
    happening even after the rest of the lesson was properly paced."""
    t, bus = build()
    teach(t)
    for d in bus.of("whiteboard.draw"):
        kinds = {o["op"] for o in d["ops"]}
        assert not ("bullet" in kinds and "node" in kinds), \
            f"takeaways and diagram published together: {kinds}"


def test_no_single_draw_carries_most_of_the_board():
    t, bus = build()
    teach(t)
    draws = bus.of("whiteboard.draw")
    total = sum(len(d["ops"]) for d in draws)
    biggest = max(len(d["ops"]) for d in draws)
    assert biggest <= total * 0.5, "one publish carried half the board"


def test_steps_are_walked_one_at_a_time():
    t, bus = build()
    teach(t)
    said = [d["text"] for d in bus.of("chat.reply")]
    for step in LESSON["steps"]:
        assert any(step in s for s in said), f"never said: {step}"


# ------------------------------------------------------------------ checked
def test_the_lesson_ends_by_asking_the_student_to_explain_it_back():
    t, bus = build()
    teach(t)
    assert bus.of("chat.reply")[-1]["text"] == LESSON["check"]


def test_the_pending_check_is_recorded_so_the_answer_can_be_marked():
    t, _bus = build()
    teach(t)
    assert t.pending_check["question"] == LESSON["check"]
    assert t.pending_check["topic"] == "how a cpu works"


def test_the_check_becomes_a_review_card():
    """Otherwise the question is a rhetorical flourish nobody ever marks — the
    thing he was just taught should come back and be graded for real."""
    class Mem:
        def __init__(self): self.cards = []
        def card_add(self, topic, q, a, source=""):
            self.cards.append((topic, q, a, source)); return True
        def study_log_add(self, *a, **k): pass

    bus = FakeBus()
    mem = Mem()
    t = Teaching(memory=mem, router=FakeRouter(json.dumps(LESSON)), bus=bus)
    t.pace = 0
    teach(t)
    assert mem.cards == [("how a cpu works", LESSON["check"],
                          LESSON["check_answer"], "teach")]


def test_a_check_with_no_expected_answer_is_not_filed_as_an_ungradeable_card():
    """A card whose answer is blank marks every response wrong forever."""
    class Mem:
        def __init__(self): self.cards = []
        def card_add(self, topic, q, a, source=""):
            self.cards.append((topic, q, a)); return True
        def study_log_add(self, *a, **k): pass

    bus = FakeBus()
    mem = Mem()
    payload = {**LESSON, "check_answer": ""}
    t = Teaching(memory=mem, router=FakeRouter(json.dumps(payload)), bus=bus)
    t.pace = 0
    teach(t)
    assert mem.cards == []


# ------------------------------------------------------------------ pacing
def test_beats_wait_for_speech_to_finish_before_writing_the_next_thing():
    """With pace on, a beat must not return until the line has been spoken —
    otherwise the whole lesson lands in one frame again."""
    bus = FakeBus()
    t = Teaching(memory=None, router=FakeRouter(json.dumps(LESSON)), bus=bus)
    t.pace = 1.0

    async def run():
        task = asyncio.create_task(t._say_and_wait("a short line"))
        await asyncio.sleep(0.05)
        assert not task.done(), "returned before the line could have been spoken"
        await t._on_speaking_end("voice.speaking_end", {})
        await asyncio.wait_for(task, timeout=3)

    asyncio.run(run())


def test_a_missing_tts_cannot_hang_the_lesson():
    """voice.speaking_end never arrives when there is no Piper. The estimate is
    the backstop; without it a lesson would stop dead on its first beat."""
    bus = FakeBus()
    t = Teaching(memory=None, router=FakeRouter(json.dumps(LESSON)), bus=bus)
    t.pace = 0.02          # squash the real timings, keep the code path

    async def run():
        await asyncio.wait_for(t._say_and_wait("one two three"), timeout=3)

    asyncio.run(run())


# ------------------------------------------------------------------ prompt
def test_the_model_is_told_to_speak_in_beats_not_essays():
    t, _bus = build()
    teach(t)
    system = t.router.messages[0]["content"]
    assert "NOT writing an essay" in system
    assert "MUST NEVER BE EMPTY" in system      # the visual guarantee


# ----------------------------------------------------- teaching a hard subject
# Chemistry gets its own brief. Its working vocabulary reads as elementary to a
# model — `ion`, `mole` and `polar` feel like plain words from the inside — so
# "keep it simple" alone produced answers that were correct and unfollowable.
def test_a_chemistry_lesson_gets_the_chemistry_brief():
    t, _bus = build()
    teach(t, topic="why does salt dissolve in water")
    system = t.router.messages[0]["content"]
    assert "CHEMISTRY, SPECIFICALLY" in system
    assert "electronegativity" in system


def test_a_lesson_outside_a_profiled_subject_is_taught_as_before():
    """The briefs are appended, never substituted. A subject with no profile
    must reach the model with exactly the prompt it always had."""
    t, _bus = build()
    teach(t, topic="how a cpu works")
    assert "CHEMISTRY, SPECIFICALLY" not in t.router.messages[0]["content"]


def test_being_told_he_was_not_followed_changes_the_lesson():
    """Re-running the same lesson at the same level teaches nothing. "simpler"
    has to reach the prompt or the second attempt is the first one again."""
    t, _bus = build()
    asyncio.run(t.on_request("teach.request", {
        "topic": "how covalent bonding works", "depth": 2, "simpler": True}))
    system = t.router.messages[0]["content"]
    assert "did not follow" in system
    assert "Drop one whole level" in system


def test_an_ordinary_lesson_is_not_told_he_was_lost():
    t, _bus = build()
    teach(t, topic="how covalent bonding works")
    assert "did not follow" not in t.router.messages[0]["content"]


def test_a_chemistry_lesson_shows_the_real_substances():
    """The hint map can only offer the generic `molecule` model. A lesson on
    why salt dissolves in water must show salt and water, not a stock caffeine
    molecule captioned "chemistry"."""
    t, bus = build({**LESSON, "visuals": []})
    teach(t, topic="why does salt dissolve in water")
    assert set(bus.of("molecule.request")[0]["names"]) == {"salt", "water"}


def test_a_junk_reply_does_not_raise_and_still_teaches():
    t, bus = build(payload=None)
    t.router = FakeRouter("I'm sorry, I can't do that.")
    teach(t, topic="how a rocket works")
    assert bus.of("whiteboard.draw")
    assert bus.of("hologram.load")[0]["object"] == "rocket"
