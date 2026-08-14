"""The class assistant — and the ways note-taking can quietly betray you.

Wrong notes are worse than no notes, because you revise from them. A fabricated
due date or an invented definition is a real cost to a student, so the rules
that matter here are about REFUSING: silence must produce nothing, and a model
that returns junk must not become a section in your study sheet.
"""
import asyncio
import json

import pytest

from server import lecture as L


class _Router:
    def __init__(self, reply):
        self.reply = reply
        self.calls = 0

    async def generate(self, messages, path="fast"):
        self.calls += 1
        return self.reply, "test"


GOOD = json.dumps({
    "topic": "Cellular Respiration",
    "points": ["Glycolysis nets 2 ATP, not 4"],
    "terms": [{"term": "ATP", "definition": "The energy currency of the cell"}],
    "formulas": ["glucose + 6 O2 -> 6 CO2 + 6 H2O + energy"],
    "todo": ["Read chapter 8, due Friday"],
    "questions": [],
})


def _lec(reply=GOOD):
    lec = L.Lecture(router=_Router(reply), memory=None)
    lec.recording = True
    return lec


def _feed(lec, *lines):
    for line in lines:
        asyncio.run(lec._on_audio("lecture.audio", {"text": line}))


# ------------------------------------------------------------- digesting
def test_a_real_chunk_becomes_structured_notes():
    lec = _lec()
    _feed(lec, "ATP is the energy currency of the cell.")
    asyncio.run(lec._digest(force=True))
    n = lec.notes[0]
    assert n["topic"] == "Cellular Respiration"
    assert n["terms"][0]["term"] == "ATP"
    assert n["todo"] == ["Read chapter 8, due Friday"]


def test_silence_produces_no_notes():
    """A quiet stretch must not be summarised into something."""
    lec = _lec()
    asyncio.run(lec._digest(force=True))
    assert lec.notes == []


def test_an_empty_digest_is_not_recorded_as_a_section():
    """The model finding nothing is a valid outcome — do not keep the shell."""
    lec = _lec(json.dumps({"topic": "Chit-chat", "points": [], "terms": [],
                           "formulas": [], "todo": [], "questions": []}))
    _feed(lec, "so anyway how was everyone's weekend")
    asyncio.run(lec._digest(force=True))
    assert lec.notes == [], "an empty digest became a note section"


@pytest.mark.parametrize("junk", [
    "I'm sorry, I can't help with that.",
    "{ this is not json",
    "",
])
def test_a_junk_reply_never_becomes_notes(junk):
    lec = _lec(junk)
    _feed(lec, "something was definitely said here")
    asyncio.run(lec._digest(force=True))
    assert lec.notes == []


def test_transcript_is_kept_verbatim_even_when_the_digest_fails():
    """The raw record is the thing that is actually true — never lose it."""
    lec = _lec("not json")
    _feed(lec, "the mitochondria is the powerhouse of the cell")
    asyncio.run(lec._digest(force=True))
    assert "powerhouse" in " ".join(lec.transcript)


def test_digests_do_not_fire_on_every_sentence():
    """One model call per sentence would burn the free quota in a single class."""
    lec = _lec()
    _feed(lec, "a short sentence.")
    assert lec.router.calls == 0, "digested before there was anything worth digesting"


# ------------------------------------------------------- capture control
def test_audio_is_ignored_when_not_recording():
    """Nothing is captured until you explicitly start. This is a microphone."""
    lec = _lec()
    lec.recording = False
    _feed(lec, "private conversation after class")
    assert lec.transcript == []


def test_marking_a_moment_is_timestamped_and_kept():
    lec = _lec()
    asyncio.run(lec.mark("this bit matters"))
    assert any("this bit matters" in p
               for n in lec.notes for p in n["points"])


# ---------------------------------------------------------------- output
def test_the_summary_leads_with_homework():
    """Deadlines are the thing a student most needs to not miss."""
    lec = _lec()
    lec.notes = [{"topic": "T", "points": ["p"], "terms": [],
                  "formulas": [], "todo": ["Essay due Monday"], "questions": []}]
    lec.transcript = ["..."]
    ops = []

    async def run():
        from server.event_bus import bus

        async def cap(t, d):
            if t == "whiteboard.draw":
                ops.extend(d["ops"])
        unsub = bus.subscribe("whiteboard.draw", cap)
        try:
            await lec.summarize()
        finally:
            unsub()

    asyncio.run(run())
    text = " ".join(str(o.get("text", "")) for o in ops)
    assert "Essay due Monday" in text
    sections = [o["text"] for o in ops if o.get("op") == "section"]
    assert "HOMEWORK / DEADLINES" in sections


def test_summarising_an_empty_session_says_so():
    lec = _lec()
    lec.recording = False
    replies = []

    async def run():
        from server.event_bus import bus

        async def cap(t, d):
            if t == "chat.reply":
                replies.append(d["text"])
        unsub = bus.subscribe("chat.reply", cap)
        try:
            await lec.summarize()
        finally:
            unsub()

    asyncio.run(run())
    assert replies and "didn't capture" in replies[0].lower()


# ------------------------------------------------------------- board reads
def test_an_unchanged_board_is_not_re_noted():
    lec = _lec()
    lec.board = ["Chapter 8: Cellular Respiration\n- glycolysis\n- krebs cycle"]
    assert L._similar(lec.board[0],
                      "Chapter 8: Cellular Respiration\n- glycolysis\n- krebs cycle")


def test_a_changed_board_is_treated_as_new():
    assert not L._similar("Chapter 8: Respiration",
                          "Chapter 9: Photosynthesis and light reactions")
