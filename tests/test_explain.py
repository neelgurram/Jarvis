"""Explaining chemistry so it lands.

The complaint was "he is right and I cannot follow him", and the failure modes
of a fix for that are all quiet ones:

  * OVER-FIRING. If every mention of salt is chemistry, ordinary conversation
    gets a lecture and a molecule thrown at it. Half these tests are about
    things that must NOT trigger.
  * SHOWING THE WRONG THING. "How many protons does carbon have" must project
    the drillable atom, not molsim's single grey ball. "Carbon dioxide" must
    never be found as "carbon".
  * THE ESCAPE HATCH SWALLOWING QUESTIONS. "I don't get it" re-teaches the last
    topic; "I don't understand covalent bonds" is a new question and must not
    be routed backwards into whatever was said before it.
"""
from __future__ import annotations

import pytest

from server import explain


# --------------------------------------------------------------- is it chemistry
def test_a_chemistry_question_is_recognised():
    assert explain.subject_of("why does salt dissolve in water") == "chemistry"
    assert explain.subject_of("how does covalent bonding work") == "chemistry"
    assert explain.subject_of("what is electronegativity") == "chemistry"


def test_ordinary_talk_is_not_chemistry():
    """The brief costs tokens on every turn it fires, and a lecture-shaped
    answer to "is the water hot" is its own bug."""
    for line in ("what time is it", "is the water hot", "play some music",
                 "open my email", "how far is the moon"):
        assert explain.subject_of(line) == "", line


def test_chemistrys_everyday_homonyms_do_not_fire():
    """Every one of these is a chemistry word AND an ordinary English word, and
    each was capable of turning a normal question into a chemistry lesson.
    They now need corroboration before they count."""
    for line in ("how do bonds work",
                 "what is the element of surprise",
                 "what was their reaction to the news",
                 "what is the base of this triangle",
                 "tell me about polar bears",
                 "how do I improve my concentration"):
        assert explain.subject_of(line) == "", line


def test_the_same_words_do_fire_in_company():
    """The other half of the rule: corroborated, they are chemistry again."""
    assert explain.subject_of("what is an ionic bond") == "chemistry"
    assert explain.subject_of("what element is table salt made of") == "chemistry"
    assert explain.subject_of("why is water polar") == "chemistry"


def test_a_substance_alone_is_not_enough():
    """`water` and `salt` are kitchen words as often as chemistry ones."""
    assert explain.subject_of("add salt to the pasta water") == ""


def test_a_substance_plus_a_chemistry_ask_is_chemistry():
    assert explain.subject_of("what is the formula for salt") == "chemistry"
    assert explain.subject_of("what is glucose made of") == "chemistry"


# ------------------------------------------------------- lesson or plain answer
def test_a_mechanism_question_wants_the_board():
    for line in ("why does salt dissolve in water",
                 "how does a catalyst work",
                 "what is the difference between ionic and covalent bonds",
                 "what happens when you mix an acid and a base"):
        assert explain.is_concept_question(line), line


def test_asking_for_the_short_version_skips_the_lesson():
    """A lesson is a minute of someone's life. Without an opt-out the fix for
    "too hard to follow" becomes its own complaint."""
    for line in ("quickly, why does salt dissolve in water",
                 "in one sentence, how does a catalyst work",
                 "just tell me what a mole is",
                 "short answer: why is water polar"):
        assert not explain.is_concept_question(line), line


def test_a_follow_up_does_not_restart_the_lesson():
    """Re-teaching from scratch for "why does that matter" would wipe the board
    he is looking at and repeat what he just heard."""
    for line in ("why does that matter", "so how does that speed it up",
                 "and why is it polar", "what makes them stick together"):
        assert not explain.is_concept_question(line), line


def test_a_new_topic_is_not_mistaken_for_a_follow_up():
    for line in ("why does salt dissolve in water",
                 "so why is carbon dioxide a greenhouse gas",
                 "what is the difference between an ionic and a covalent bond"):
        assert explain.is_concept_question(line), line


def test_the_short_version_still_gets_the_simple_brief():
    """Skipping the board must not mean skipping the plain language — that is
    the part he actually asked for."""
    note = " ".join(explain.notes("quickly, why is water polar"))
    assert "electronegativity" in note


def test_a_lookup_stays_a_lookup():
    """A fact has no parts to lay out, and putting one on a whiteboard is
    ceremony. These are phrased as questions the concept patterns match, so the
    lookup rule has to win."""
    for line in ("what is the formula for water",
                 "what is the atomic number of oxygen",
                 "how many protons does carbon have",
                 "what is the molar mass of glucose"):
        assert not explain.is_concept_question(line), line


def test_the_request_wrapper_is_not_part_of_the_topic():
    """A lesson titled "I don't understand covalent bonds" reads as a diary
    entry. The question words stay, though — see below."""
    assert explain.topic_of("I don't understand covalent bonds") == "covalent bonds"
    assert explain.topic_of("explain electronegativity") == "electronegativity"
    assert explain.topic_of("teach me about the mole") == "mole"


def test_a_question_word_is_left_alone():
    """Stripping "why does" leaves "salt dissolve in water" — a worse topic,
    not a cleaner one."""
    assert explain.topic_of(
        "why does salt dissolve in water") == "why does salt dissolve in water"


def test_a_bare_request_still_yields_something():
    assert explain.topic_of("explain") == "explain"


# ------------------------------------------------------------ what gets shown
def test_a_named_substance_is_projected():
    topic, payload, what = explain.visual_plan("why does salt dissolve in water")
    assert topic == "molecule.request"
    assert payload["names"] == ["salt", "water"]
    assert payload["quiet"] is True, "scenery must not talk over the answer"
    assert "salt" in what


def test_substances_are_projected_in_the_order_they_were_said():
    _t, payload, _w = explain.visual_plan(
        "does sodium chloride dissolve better than glucose")
    assert payload["names"] == ["sodium chloride", "glucose"]


def test_a_two_word_name_is_not_found_as_its_first_word():
    """Matching short-first turns a question about CO2 into a lone carbon."""
    _t, payload, _w = explain.visual_plan(
        "why is carbon dioxide a greenhouse gas")
    assert payload["names"] == ["carbon dioxide"]


def test_a_subatomic_question_gets_the_atom_not_a_molecule():
    """molsim answers "carbon" with one grey ball and nothing inside it — the
    wrong picture entirely for a question about what is in an atom."""
    topic, payload, _w = explain.visual_plan("how many protons does carbon have")
    assert topic == "hologram.load"
    assert payload["object"] == "atom"
    assert payload["element"] == "carbon"


def test_a_compound_beats_the_subatomic_rule():
    """"Why does water dissolve salt into ions" is about the two structures,
    even though it says "ions"."""
    topic, payload, _w = explain.visual_plan(
        "why does water break salt apart into ions")
    assert topic == "molecule.request"
    assert set(payload["names"]) == {"water", "salt"}


def test_an_abstract_topic_still_gets_something_concrete():
    """Nothing renderable is named in "how does covalent bonding work", and an
    empty stage is the complaint being fixed. A real example stands in."""
    topic, payload, what = explain.visual_plan("how does covalent bonding work")
    assert topic == "molecule.request"
    assert payload["names"] == ["water"]
    assert "example" in what, "the model must not think water WAS the question"


def test_a_non_chemistry_question_projects_nothing():
    assert explain.visual_plan("what time is it") is None
    assert explain.visual_plan("remind me at five") is None


# ------------------------------------------------------------------ the brief
def test_the_brief_names_the_words_that_lose_him():
    """Generic "use simple language" is what already failed. The list of terms
    is the part that bites, because these read as plain words to the model."""
    note = " ".join(explain.notes("why does salt dissolve in water"))
    for term in ("ion", "mole", "polar", "electronegativity"):
        assert term in note, term


def test_no_brief_for_a_subject_with_no_profile():
    assert explain.notes("what time is it") == []


def test_a_projected_visual_is_named_in_the_brief():
    note = " ".join(explain.notes("why is water polar", projected="water"))
    assert "water" in note and "ALREADY" in note


def test_he_is_not_told_to_project_something_he_cannot():
    """On the plain path there are no tools. Telling the model to project
    something it cannot invites it to say it did — the exact bug the hologram
    fallback was written for."""
    note = " ".join(explain.notes("why is water polar", visual_possible=False))
    assert "tool" not in note.lower()


def test_the_board_is_only_offered_when_it_is_reachable():
    ask = "why does salt dissolve in water"
    assert any("teach" in n for n in explain.notes(ask, can_teach=True))
    assert not any("`teach`" in n for n in explain.notes(ask, can_teach=False))


# ------------------------------------------------------------ "I don't get it"
def test_being_lost_is_recognised():
    for line in ("simpler", "I don't get it", "that was too complicated",
                 "explain that more simply", "you lost me", "dumb it down",
                 "break that down for me", "can you say that in plain english"):
        assert explain.wants_simpler(line), line


def test_a_real_question_is_not_a_cry_for_help():
    """The dangerous confusion: "I don't understand covalent bonds" NAMES a
    topic, so it is a question, and re-teaching the previous one instead would
    answer something he did not ask."""
    for line in ("I don't understand covalent bonds",
                 "explain electronegativity simply",
                 "what is a simpler way to balance this equation",
                 "why is that complicated"):
        assert not explain.wants_simpler(line), line


def test_the_topic_to_re_explain_is_the_last_real_question():
    history = [
        {"role": "user", "content": "what is the weather"},
        {"role": "assistant", "content": "Clear, sir."},
        {"role": "user", "content": "how does covalent bonding work"},
        {"role": "assistant", "content": "Two atoms share a pair of electrons."},
        {"role": "user", "content": "I don't get it"},
    ]
    assert explain.last_topic(history) == "how does covalent bonding work"


def test_repeated_confusion_does_not_lose_the_topic():
    """Saying "still don't get it" twice must not re-teach the phrase "simpler"."""
    history = [
        {"role": "user", "content": "why is water polar"},
        {"role": "assistant", "content": "The oxygen pulls harder."},
        {"role": "user", "content": "simpler"},
        {"role": "assistant", "content": "One end is a bit negative."},
        {"role": "user", "content": "I still don't get it"},
    ]
    assert explain.last_topic(history) == "why is water polar"


def test_no_history_yields_no_topic():
    assert explain.last_topic([]) == ""
    assert explain.last_topic(None) == ""
    assert explain.last_topic([{"role": "assistant", "content": "Hello."}]) == ""


# ------------------------------------------------------------- measuring it
def test_a_bare_hard_term_is_flagged():
    assert "electronegativity" in explain.unexplained(
        "Water is polar because of the electronegativity difference between "
        "oxygen and hydrogen, which drives the whole thing.")


def test_a_longer_word_is_not_the_hard_term():
    """`mole` matched inside `molecules` and reported a plain-English answer as
    jargon — the measurement inventing the problem it measures."""
    assert explain.unexplained(
        "Most molecules just bounce off each other harmlessly.") == []
    assert explain.readability("molecules bounce")["hard_terms"] == 0


def test_a_plural_is_still_the_hard_term():
    assert "ion" in explain.unexplained("Water pulls the ions apart.")


def test_a_glossed_term_is_not_flagged():
    assert explain.unexplained(
        "Oxygen has stronger electronegativity — meaning it pulls electrons "
        "harder than hydrogen does.") == []


def test_a_term_glossed_before_it_is_used_is_not_flagged():
    """A spoken explanation often lands the plain words first and names the
    thing afterwards, which is good teaching and must not read as a miss."""
    assert explain.unexplained(
        "The oxygen end pulls the shared electrons much harder, and that "
        "tug-of-war is called electronegativity.") == []


def test_a_term_the_user_used_is_not_flagged():
    """Defining his own word back at him is its own kind of failure."""
    assert explain.unexplained(
        "Electronegativity is highest at fluorine.",
        asked="which element has the highest electronegativity") == []


def test_readability_reports_a_usable_shape():
    got = explain.readability("Water is bent. One end is a bit negative.")
    assert got["sentences"] == 2
    assert got["words"] == 9
    assert got["avg_sentence"] == 4.5


def test_readability_survives_an_empty_reply():
    got = explain.readability("")
    assert got["words"] == 0 and got["hard_per_100"] == 0.0


if __name__ == "__main__":       # pragma: no cover
    raise SystemExit(pytest.main([__file__, "-q"]))
