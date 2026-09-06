"""Echo rejection: his own voice, transcribed, must not become a command.

Every "heard" line in the first block is lifted verbatim from data/jarvis.log on
the night JARVIS spent thirty seconds answering himself. The expected outputs
are what a person in the room would say he was told.

The second block is the other edge: things that share words with what he said
but are the USER talking. Getting these wrong is worse than the original bug,
because a dropped command is silent — nothing in a log says "I ignored you".
"""
from __future__ import annotations

import pytest

from server.voice.echo import EchoGuard

SAID = (
    "Standing by, Neel. Whenever you need me, just say the word.",
    "I am here, sir. What is the next step?",
    "One moment, sir.",
    "Working on it.",
    "Good to see you, Neel. How can I help.",
    "Let me know if you would like dimensions, mission stats, or a closer view.",
)


@pytest.fixture
def guard():
    g = EchoGuard()
    for line in SAID:
        g.note(line)
    return g


# ------------------------------------------------------ the night in question
@pytest.mark.parametrize("heard", [
    "just say the word.",          # tail of his sign-off
    "the next step.",              # tail of his question
    "moment. Sir.",                # tail of the holding line
    "working on it.",              # a whole holding line
    "a closer view",               # tail of a long reply, no "sir"
])
def test_his_own_tail_is_dropped(guard, heard):
    assert guard.strip(heard) == ""


def test_his_greeting_is_peeled_off_the_front_of_a_real_request(guard):
    """The important one. Left attached, "How can I help?" made the whole
    thing parse as a QUESTION, which sent a command down the tool-less path,
    where a model then narrated a projection that never happened."""
    got = guard.strip("How can I help? Pull up a hologram of a space shuttle.")
    assert got == "Pull up a hologram of a space shuttle."


# ------------------------------------------------------- the user, not him
def test_sharing_an_opener_with_him_is_not_an_echo(guard):
    """He asked "What is the next step?" — the user then asking "what is the
    next thing on my list" begins with the same four words. The first version
    of the guard returned "thing on my list"."""
    line = "what is the next thing on my list"
    assert guard.strip(line) == line


def test_a_word_he_used_mid_sentence_is_not_an_echo(guard):
    """Echo is the END of his sentence; the middle never reaches the mic. His
    "One moment, sir" must not eat the user's "one moment so open up YouTube",
    because "sir" is not where the user's line went."""
    line = "one moment so open up YouTube."
    assert guard.strip(line) == line


def test_a_command_with_none_of_his_words_passes_untouched(guard):
    line = "pull up a hologram of a rocket"
    assert guard.strip(line) == line


def test_a_single_word_is_never_judged(guard):
    """He asks "Shall I proceed?" and the user says "proceed" — the one word
    that IS the tail of his sentence, and also the answer. A one-word command
    is too cheap to risk losing, so single words are exempt outright."""
    guard.note("Shall I proceed?")
    guard.note("Say stop when you want me to stop.")
    assert guard.strip("proceed") == "proceed"
    assert guard.strip("stop") == "stop"


def test_two_shared_words_from_mid_sentence_do_not_drop_the_line(guard):
    """Whole-line drops for short transcripts are tail-anchored. "you need" sits
    inside his sign-off but is not how it ended."""
    assert guard.strip("you need") == "you need"


# --------------------------------------------------------------- housekeeping
def test_what_he_said_expires():
    clock = {"t": 0.0}
    g = EchoGuard(window_s=10.0, clock=lambda: clock["t"])
    g.note("Working on it.")
    clock["t"] = 5.0
    assert g.strip("working on it") == ""
    clock["t"] = 11.0
    assert g.strip("working on it") == "working on it"


def test_nothing_said_means_nothing_stripped():
    g = EchoGuard()
    assert g.strip("pull up a rocket") == "pull up a rocket"


def test_empty_and_junk_input_are_harmless():
    g = EchoGuard()
    g.note("")
    g.note("...")
    assert g.strip("") == ""
    assert g.strip("...") == "..."


def test_recent_lists_sentences_not_paragraphs():
    g = EchoGuard()
    g.note("I am here, sir. What is the next step?")
    assert g.recent() == ["i am here sir", "what is the next step"]
