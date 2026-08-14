"""Conversation: remembering more, saying enough, and learning from correction.

Three limits made JARVIS feel like a command line rather than an assistant:
he saw only 10 past messages (so he forgot what you said five turns ago), every
reply was capped at 45 words (so he could not explain anything without being
asked twice), and being told he was wrong changed nothing — you could correct
the same mistake forever.
"""
import tempfile
import uuid
from pathlib import Path

import pytest

from server import agent as agent_mod
from server import conversation, persona
from server.memory import Memory


@pytest.fixture
def mem():
    store = Memory(Path(tempfile.gettempdir()) / f"conv_{uuid.uuid4().hex}.db")
    yield store


# ------------------------------------------------------------ memory window
def test_the_brain_sees_more_than_a_couple_of_exchanges():
    assert conversation._HISTORY_TURNS >= 24
    assert agent_mod._HISTORY_TURNS >= 24


def test_both_paths_use_the_same_window():
    """The agent and the plain-answer path must not disagree about history."""
    assert conversation._HISTORY_TURNS == agent_mod._HISTORY_TURNS


def test_history_actually_comes_back_in_order(mem):
    for i in range(40):
        mem.add_message("user", f"message {i}", "s")
    got = mem.recent_messages("s", conversation._HISTORY_TURNS)
    assert len(got) == conversation._HISTORY_TURNS
    assert got[-1]["content"] == "message 39", "most recent must be last"


# ----------------------------------------------------------- reply length
def test_length_is_tied_to_the_question_not_a_fixed_cap():
    p = persona.SYSTEM_PROMPT
    assert "HARD LIMIT" not in p, "a hard cap cannot explain anything"
    assert "LENGTH FOLLOWS THE QUESTION" in p


def test_explaining_is_explicitly_allowed_to_run_long():
    p = persona.SYSTEM_PROMPT.lower()
    assert "teach me" in p and "walk me through" in p
    assert "too brief" in p, "being too short must be named as the failure"


def test_one_line_answers_are_still_expected_for_simple_things():
    """Adaptive must not become 'always verbose'."""
    assert "ONE sentence" in persona.SYSTEM_PROMPT


# -------------------------------------------------------------- corrections
@pytest.mark.parametrize("said,expect", [
    ("No, I meant the graphics card", "graphics card"),
    ("That's wrong, it's spelled with two Ls", "two Ls"),
    ("Actually I meant Tuesday", "Tuesday"),
    ("stop calling me sir every single time", "sir"),
])
def test_a_correction_is_remembered(mem, said, expect):
    mem.observe(said, "s")
    facts = mem.get_facts("correction")
    assert facts, f"nothing learned from {said!r}"
    assert any(expect.lower() in f["value"].lower() for f in facts)


@pytest.mark.parametrize("said", [
    "no thanks", "not now", "no", "nope, later",
    "I don't want to do that right now",
])
def test_ordinary_disagreement_is_not_a_standing_correction(mem, said):
    """Every 'no' becoming a permanent rule is how memory got poisoned before."""
    mem.observe(said, "s")
    assert mem.get_facts("correction") == []


def test_corrections_reach_the_prompt_as_context(mem):
    """Learning is pointless if it never gets injected."""
    mem.observe("No, I meant the graphics card", "s")
    block = mem.context_block("s") or ""
    assert "graphics card" in block, "the correction never reaches the brain"
