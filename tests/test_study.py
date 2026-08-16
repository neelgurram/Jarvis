"""Studying: retrieval practice and spaced review.

The two best-evidenced study techniques are making yourself RECALL something
and reviewing it just as it starts to fade. Re-reading notes — what students
actually do — is close to useless. So JARVIS asks instead of re-explaining.

The failure that would quietly ruin the whole thing is marking a wrong answer
correct: the card then leaves the rotation and you never see the thing you do
not know again. Most of these tests are about that.
"""
import asyncio
import tempfile
import uuid
from pathlib import Path

import pytest

from server.memory import Memory
from server.study import Study


@pytest.fixture
def mem():
    return Memory(Path(tempfile.gettempdir()) / f"study_{uuid.uuid4().hex}.db")


def _deck(mem, n=4):
    for i in range(n):
        mem.card_add("Bio", f"Question {i}?", f"Answer {i} about mitochondria")


# ------------------------------------------------------------- the schedule
def test_a_new_card_is_due_immediately(mem):
    mem.card_add("Bio", "What is ATP?", "The energy currency of the cell")
    assert len(mem.cards_due()) == 1


def test_a_correct_answer_pushes_the_card_into_the_future(mem):
    mem.card_add("Bio", "q", "a")
    card = mem.cards_due()[0]
    after = mem.card_grade(card["id"], correct=True)
    assert after["interval_d"] >= 1
    assert mem.cards_due() == [], "a card answered correctly should not be due again now"


def test_intervals_expand_as_you_keep_getting_it_right(mem):
    """Spacing only works if the gaps GROW."""
    mem.card_add("Bio", "q", "a")
    cid = mem.cards_due()[0]["id"]
    seen = []
    for _ in range(4):
        seen.append(mem.card_grade(cid, correct=True)["interval_d"])
    assert seen == sorted(seen) and seen[-1] > seen[0]


def test_getting_it_wrong_resets_the_ladder(mem):
    """Forgetting has to restart the clock, or a card you keep failing drifts
    out of sight while you never learn it."""
    mem.card_add("Bio", "q", "a")
    cid = mem.cards_due()[0]["id"]
    for _ in range(3):
        mem.card_grade(cid, correct=True)
    after = mem.card_grade(cid, correct=False)
    assert after["reps"] == 0
    assert after["interval_d"] < 1
    assert after["lapses"] == 1


def test_repeated_failure_makes_a_card_come_back_harder_not_softer(mem):
    mem.card_add("Bio", "q", "a")
    cid = mem.cards_due()[0]["id"]
    e1 = mem.card_grade(cid, correct=False)["ease"]
    e2 = mem.card_grade(cid, correct=False)["ease"]
    assert e2 < e1


def test_ease_never_collapses_to_zero(mem):
    """A floor stops one bad night burying a card forever."""
    mem.card_add("Bio", "q", "a")
    cid = mem.cards_due()[0]["id"]
    for _ in range(20):
        row = mem.card_grade(cid, correct=False)
    assert row["ease"] >= 1.3


def test_duplicate_questions_are_not_added_twice(mem):
    assert mem.card_add("Bio", "What is ATP?", "energy currency")
    assert not mem.card_add("Bio", "What is ATP?", "energy currency")
    assert len(mem.cards_due()) == 1


def test_a_card_needs_both_a_question_and_an_answer(mem):
    assert not mem.card_add("Bio", "", "a")
    assert not mem.card_add("Bio", "q", "")


# ------------------------------------------------------------ the session
def test_a_failed_card_returns_within_the_same_session(mem):
    """Its next scheduled sighting may be after you have stopped studying, and
    getting something wrong then never being asked again teaches nothing."""
    _deck(mem)
    st = Study(memory=mem, router=None)
    asyncio.run(st.review())
    first = st.current["question"]
    asyncio.run(st.answer("total nonsense unrelated"))
    assert any(c["question"] == first for c in st.queue)


def test_a_failed_card_is_not_asked_again_immediately(mem):
    """Back-to-back repetition is cramming; the point is to hold something else
    in between."""
    _deck(mem)
    st = Study(memory=mem, router=None)
    asyncio.run(st.review())
    first = st.current["question"]
    asyncio.run(st.answer("nonsense"))
    assert st.current["question"] != first


def test_skipping_defers_rather_than_discards(mem):
    _deck(mem)
    st = Study(memory=mem, router=None)
    asyncio.run(st.review())
    first = st.current["question"]
    asyncio.run(st.next_card(skipped=True))
    assert any(c["question"] == first for c in st.queue)


def test_the_session_tracks_what_you_actually_got(mem):
    _deck(mem, 2)
    st = Study(memory=mem, router=None)
    asyncio.run(st.review())
    asyncio.run(st.answer(st.current["answer"]))     # right
    assert st.session["right"] == 1 and st.session["asked"] == 1


# -------------------------------------------------------------- fallback
def test_grading_without_a_brain_still_rejects_a_blank_answer(mem):
    """With no model it falls back to token overlap — that must not degrade to
    'everything is correct', which would silently empty the deck."""
    mem.card_add("Bio", "What is ATP?", "adenosine triphosphate energy currency cell")
    st = Study(memory=mem, router=None)
    asyncio.run(st.review())
    ok, _m, _n = asyncio.run(st._grade(st.current, "banana helicopter"))
    assert ok is False


def test_grading_without_a_brain_accepts_a_substantially_right_answer(mem):
    mem.card_add("Bio", "What is ATP?", "adenosine triphosphate energy currency cell")
    st = Study(memory=mem, router=None)
    asyncio.run(st.review())
    ok, _m, _n = asyncio.run(
        st._grade(st.current, "adenosine triphosphate, the energy currency"))
    assert ok is True


# ---------------------------------------------------------------- stats
def test_stats_surface_the_topic_that_is_fighting_you(mem):
    mem.card_add("Bio", "q1", "a1")
    mem.card_add("Chem", "q2", "a2")
    bio = [c for c in mem.cards_due() if c["topic"] == "Bio"][0]
    for _ in range(3):
        mem.card_grade(bio["id"], correct=False)
    weak = mem.card_stats()["weak_topics"]
    assert weak and weak[0]["topic"] == "Bio"


def test_an_empty_deck_reports_empty_rather_than_crashing(mem):
    s = mem.card_stats()
    assert s["total"] == 0 and s["due"] == 0 and s["weak_topics"] == []
