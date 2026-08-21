"""Sentence chunking for streamed speech.

This decides when a half-written reply is safe to start saying out loud, and
both failure modes are audible:

  * too eager -> "In nineteen forty five. Point two percent of the budget"
  * too late  -> he stalls again and the whole feature buys nothing

The tests are therefore mostly about periods that are NOT sentence ends, and
about never emitting a piece that a later delta could have changed.
"""
from __future__ import annotations

from server.speech import SentenceChunker, split_sentences


def stream(text: str, size: int = 7) -> list[str]:
    """Feed text through the chunker in fixed-size deltas, like a real stream."""
    ch = SentenceChunker()
    out: list[str] = []
    for i in range(0, len(text), size):
        out.extend(ch.feed(text[i:i + size]))
    out.extend(ch.flush())
    return out


# ------------------------------------------------------------- the basic job
def test_a_complete_sentence_comes_out_whole():
    assert split_sentences("A transistor is a switch.") == ["A transistor is a switch."]


def test_several_sentences_split_in_order():
    got = split_sentences("It is a switch. It has three pins. That is all.")
    assert got == ["It is a switch.", "It has three pins.", "That is all."]


def test_questions_and_exclamations_end_sentences():
    assert split_sentences("Ready to go? Absolutely! Let us begin.") == [
        "Ready to go?", "Absolutely! Let us begin."]


def test_nothing_is_lost_however_the_deltas_land():
    text = ("The clock paces every step. Registers hold a few values. "
            "Everything else waits, sir.")
    for size in (1, 2, 3, 5, 11, 40, 500):
        joined = " ".join(stream(text, size))
        assert joined == text, f"delta size {size} mangled it: {joined!r}"


# ------------------------------------------- periods that are NOT boundaries
#
# Every case here puts MORE than MIN_SPEAKABLE characters before the suspect
# period on purpose. Shorter phrasings pass even with the abbreviation list
# disabled, because the too-short-fragment rule holds the bad split and flush
# silently glues it back together — so the test looks green while the logic it
# is supposed to cover does nothing.
def test_a_decimal_is_not_a_sentence_end():
    assert split_sentences("The regulator supplies 3.3 volts to the board.") == [
        "The regulator supplies 3.3 volts to the board."]


def test_an_abbreviation_is_not_a_sentence_end():
    assert split_sentences("Please go and ask Dr. Banner about the reactor.") == [
        "Please go and ask Dr. Banner about the reactor."]


def test_a_latin_abbreviation_is_not_a_sentence_end():
    got = split_sentences("Add a small resistor, e.g. a 10k, in series with it.")
    assert got == ["Add a small resistor, e.g. a 10k, in series with it."]


def test_an_initial_is_not_a_sentence_end():
    assert split_sentences("The paper was signed by J. Robert himself, sir.") == [
        "The paper was signed by J. Robert himself, sir."]


def test_a_dotted_acronym_is_not_a_sentence_end():
    assert split_sentences("The whole assembly was built in the U.S. by hand.") == [
        "The whole assembly was built in the U.S. by hand."]


def test_a_domain_is_not_a_sentence_end():
    assert split_sentences("You can fetch the datasheet from example.com today.") == [
        "You can fetch the datasheet from example.com today."]


def test_an_ellipsis_does_not_split_three_ways():
    assert split_sentences("Well... it depends.") == ["Well... it depends."]


# ------------------------------------------------- streaming-specific safety
def test_a_terminator_at_the_buffer_edge_waits_for_more():
    """The single most important rule: '3.' must never be emitted, because the
    next delta may make it '3.14'."""
    ch = SentenceChunker()
    assert ch.feed("It draws 3.") == []
    # Still nothing: the trailing period is at the buffer edge too, and the next
    # delta could just as easily continue it. It is released on flush.
    assert ch.feed("3 volts and no more.") == []
    assert ch.flush() == ["It draws 3.3 volts and no more."]


def test_an_abbreviation_split_across_deltas_still_holds():
    ch = SentenceChunker()
    assert ch.feed("Ask Dr") == []
    assert ch.feed(". Banner about the reactor core.") == []
    assert ch.flush() == ["Ask Dr. Banner about the reactor core."]


def test_the_first_sentence_is_released_before_the_rest_arrives():
    """The entire point of the feature — audio has to be able to start while
    the model is still writing."""
    ch = SentenceChunker()
    got = ch.feed("A transistor is a tiny switch. It is made")
    assert got == ["A transistor is a tiny switch."]


# ------------------------------------------------------------- pacing rules
def test_a_very_short_sentence_waits_to_join_the_next():
    """'Yes.' on its own is a clipped stab of audio; held and joined instead."""
    ch = SentenceChunker()
    assert ch.feed("Yes. ") == []
    out = ch.feed("The reactor is stable, sir. ")
    assert out == ["Yes. The reactor is stable, sir."]


def test_a_long_run_on_breaks_at_a_natural_pause():
    """No terminator at all must not stall forever, or the feature buys
    nothing on exactly the replies that take longest."""
    text = ("first item and then another one after it, " * 8)
    out = stream(text, 40)
    assert len(out) > 1
    assert " ".join(out).split() == text.split()


def test_a_run_on_break_lands_on_a_separator_not_mid_word():
    out = stream("alpha beta gamma delta epsilon " * 12, 30)
    for piece in out:
        assert piece == piece.strip()
        assert not piece.startswith(",")


# ------------------------------------------------------------------ flushing
def test_a_reply_with_no_final_period_is_still_spoken():
    ch = SentenceChunker()
    ch.feed("Everything is running normally")
    assert ch.flush() == ["Everything is running normally"]


def test_flush_on_an_empty_stream_says_nothing():
    assert SentenceChunker().flush() == []


def test_a_held_fragment_is_released_by_flush():
    ch = SentenceChunker()
    ch.feed("Yes. ")
    assert ch.flush() == ["Yes."]


def test_whitespace_only_input_produces_nothing():
    assert split_sentences("   \n  ") == []


# -------------------------------------------------------------- punctuation
def test_a_closing_quote_stays_with_its_sentence():
    got = split_sentences('He said "no." Then he left.')
    assert got[0].endswith('"'), got


# --------------------------------------------------------------- reasoning
# gpt-oss, qwen3 and friends emit their chain of thought inline in <think>
# tags. Nothing stripped it, so the moment the Groq tier started working JARVIS
# read his own reasoning out loud — sixty-six sentences of "the user is asking
# about transistors" before the actual answer.
from server.speech import ReasoningFilter, strip_reasoning


def test_a_think_block_is_not_spoken():
    assert strip_reasoning(
        "<think>The user wants a definition.</think>A transistor is a switch."
    ) == "A transistor is a switch."


def test_text_without_reasoning_is_untouched():
    assert strip_reasoning("A transistor is a switch.") == "A transistor is a switch."


def test_reasoning_split_across_deltas_is_still_stripped():
    """The tag itself can straddle two deltas, which is the whole difficulty."""
    f = ReasoningFilter()
    out = "".join(f.feed(d) for d in ["<thi", "nk>secret rea", "soning</thi",
                                      "nk>The answer is forty two."])
    assert (out + f.flush()).strip() == "The answer is forty two."


def test_several_reasoning_blocks_are_all_stripped():
    got = strip_reasoning("<think>one</think>Alpha. <think>two</think>Beta.")
    assert "one" not in got and "two" not in got
    assert "Alpha." in got and "Beta." in got


def test_an_unclosed_reasoning_block_is_discarded_not_spoken():
    """A stream that dies mid-thought must not dump the thought as speech."""
    f = ReasoningFilter()
    f.feed("<think>I should start by explaining")
    assert f.flush() == ""


def test_a_lone_angle_bracket_is_not_swallowed():
    assert strip_reasoning("Use 5 < 7 as the condition.") == "Use 5 < 7 as the condition."


def test_reasoning_is_stripped_before_sentences_are_cut():
    """Order matters: chunking first would emit '<think>Here's a thinking
    process.' as a perfectly well-formed sentence."""
    f = ReasoningFilter()
    ch = SentenceChunker()
    said = []
    for delta in ["<think>Step one. Step two.</think>", "A transistor is a switch. ",
                  "It has three pins. "]:
        said.extend(ch.feed(f.feed(delta)))
    said.extend(ch.feed(f.flush()))
    said.extend(ch.flush())
    assert said == ["A transistor is a switch.", "It has three pins."]
