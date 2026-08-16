"""Simulations should be watched, not taken on faith.

A run that ends with one verdict makes you trust the whole thing blind. Calling
each stage as it lands — what ran, whether it passed, and WHEN IT PASSED, why —
means you see which part carried the result.

The reasons must come from measured numbers. A "why" that reads well but is not
traceable to a figure the engine produced is exactly the confident-sounding
fabrication this codebase spends its effort avoiding.
"""
import pytest

from server.simulation import Simulation as S


# ------------------------------------------------------------ did it build?
def test_a_real_build_is_recognised_by_what_the_builder_actually_sets():
    """The keys differ by target kind — a polymer animates frames, a molecule
    names itself. Checking one hopeful field reported PASS as FAIL."""
    assert S._built_ok({"monomer": "glycine", "chain_mw": 2252})
    assert S._built_ok({"molecule": "caffeine"})
    assert S._built_ok({"animated": True, "frame_count": 12})


@pytest.mark.parametrize("build", [
    {}, {"visual_unavailable": "molsim offline"}, {"build_note": "RDKit failed"},
])
def test_a_failed_build_is_not_reported_as_success(build):
    assert not S._built_ok(build)


def test_the_build_reason_cites_the_real_chemistry():
    why = S._why_built({"monomer": "glycine", "chain_mw": 2252.0})
    assert "glycine" in why and "2,252" in why


# --------------------------------------------------------- why it succeeded
def test_a_passing_load_test_says_what_carried_it():
    why = S._why_holds({"material_name": "Spider dragline silk",
                        "design_load_N": 9417.6, "factor_of_safety_2mm": 3.4})
    assert "Spider dragline silk" in why
    assert "9,418" in why, "the actual load must be quoted, not paraphrased"
    assert "3.4x" in why


def test_a_passing_swing_quotes_both_tension_and_breaking_force():
    why = S._why_swing_holds({"peak_tension_N": 1948, "break_force_N": 9987,
                              "safety_factor": 5.1})
    assert "1,948" in why and "9,987" in why and "5.1x" in why


# ----------------------------------------------------- why it failed, honestly
def test_a_failed_load_test_names_the_standard_it_failed():
    """The design load carries 6x dynamic and 2x safety, so a strand can fail
    this and still survive the real swing. Without that, the two stages read as
    contradicting each other."""
    why = S._why_fails({"material_name": "Nylon 6,6",
                        "diameter_mm_at_ultimate": 7.8})
    assert "7.8" in why
    assert "design load" in why.lower()
    assert "six times" in why.lower() and "two times" in why.lower()


def test_a_failed_swing_quotes_the_numbers_that_broke_it():
    why = S._why_swing_fails({"peak_tension_N": 5200, "break_force_N": 4100})
    assert "5,200" in why and "4,100" in why


# ------------------------------------------------- degrade without inventing
@pytest.mark.parametrize("fn,arg", [
    (S._why_holds, {}), (S._why_fails, {}),
    (S._why_swing_holds, {}), (S._why_swing_fails, {}), (S._why_built, {}),
])
def test_missing_numbers_produce_a_plain_line_not_a_fabricated_one(fn, arg):
    why = fn(arg)
    assert why and not any(ch.isdigit() for ch in why), (
        f"invented a figure with nothing to draw on: {why!r}"
    )
