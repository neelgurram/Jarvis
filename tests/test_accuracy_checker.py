"""Can the accuracy checker be fooled?

JARVIS says "Verified, sir." out loud. That phrase is only worth anything if
the checker actually FAILS things that are wrong — a validator that always
returns green is worse than no validator, because it manufactures confidence.

So every test here feeds it something deliberately WRONG and demands a failure,
or something genuinely right and demands a pass. The interesting cases are the
false ones.
"""
import pytest

from server import accuracy


def _rdkit_or_skip(result):
    """These checks need RDKit; an honest indeterminate is not a failure."""
    if result.get("passed") is None and "rdkit" in str(result.get("detail", "")).lower():
        pytest.skip("RDKit unavailable — check is honestly indeterminate")


# ------------------------------------------------------------- molecules
def test_a_real_molecule_passes():
    r = accuracy.check_molecule("caffeine")
    _rdkit_or_skip(r)
    assert r["passed"] is True, r


def test_nonsense_smiles_is_rejected():
    r = accuracy.check_molecule("this is not a molecule!!!")
    _rdkit_or_skip(r)
    assert r["passed"] is False, "garbage was accepted as a valid structure"


def test_an_impossible_valence_is_rejected():
    """Five bonds on a carbon. A rubber-stamp checker would wave this through."""
    r = accuracy.check_molecule("C(C)(C)(C)(C)C")
    _rdkit_or_skip(r)
    assert r["passed"] is False, "a 5-valent carbon was accepted"


# -------------------------------------------------------------- reactions
def test_a_balanced_reaction_passes():
    # 2 H2 + O2 -> 2 H2O  (atoms: H4 O2 both sides)
    r = accuracy.check_reaction(["[H][H]", "[H][H]", "O=O"], ["O", "O"])
    _rdkit_or_skip(r)
    assert r["passed"] is True, r


def test_an_unbalanced_reaction_is_caught():
    """H2 + O2 -> H2O loses an oxygen. Conservation of mass is the one thing
    this check exists to enforce."""
    r = accuracy.check_reaction(["[H][H]", "O=O"], ["O"])
    _rdkit_or_skip(r)
    assert r["passed"] is False, "mass was allowed to vanish"


def test_atoms_cannot_be_created_from_nothing():
    r = accuracy.check_reaction(["O"], ["O", "O"])
    _rdkit_or_skip(r)
    assert r["passed"] is False, "an extra water molecule appeared from nowhere"


# ------------------------------------------------------------ calculations
def test_a_correct_claim_is_verified():
    """1 m pendulum, small swing -> ~2.006 s."""
    r = accuracy.check_calculation("pendulum_swing", {"length_m": 1.0,
                                                      "amplitude_deg": 5.0},
                                   claimed_value=2.006, tolerance=0.02)
    assert r["passed"] is True, r


def test_a_wrong_claim_is_caught():
    """THE test. Claim a 1 m pendulum swings in 5 seconds and see if the
    checker agrees out of politeness."""
    r = accuracy.check_calculation("pendulum_swing", {"length_m": 1.0},
                                   claimed_value=5.0, tolerance=0.01)
    assert r["passed"] is False, "the checker accepted a 150%-wrong figure"


def test_a_subtly_wrong_claim_is_still_caught():
    """10% off — the plausible-looking kind of wrong that actually ships."""
    r = accuracy.check_calculation("pendulum_swing", {"length_m": 1.0,
                                                      "amplitude_deg": 5.0},
                                   claimed_value=2.2, tolerance=0.01)
    assert r["passed"] is False, "a 10% error slipped through a 1% tolerance"


def test_an_unknown_calculator_fails_rather_than_passing():
    r = accuracy.check_calculation("definitely_not_a_real_function", {},
                                   claimed_value=1.0)
    assert r["passed"] is False


# ----------------------------------------------------------------- units
@pytest.mark.parametrize("value,dim", [
    (-5.0, "length"),        # negative length
    (1.5, "probability"),    # probability > 1
    (150.0, "percent"),      # percent > 100
])
def test_physically_impossible_quantities_are_rejected(value, dim):
    r = accuracy.check_units(value, dim)
    if r.get("passed") is None:
        pytest.skip(f"{dim} not checked by this build")
    assert r["passed"] is False, f"{value} accepted as a valid {dim}"


@pytest.mark.parametrize("value,dim", [(5.0, "length"), (0.5, "probability"),
                                       (50.0, "percent")])
def test_sane_quantities_pass(value, dim):
    r = accuracy.check_units(value, dim)
    if r.get("passed") is None:
        pytest.skip(f"{dim} not checked by this build")
    assert r["passed"] is True


# ---------------------------------------------------------------- report
def test_one_failure_prevents_a_verified_verdict():
    """The headline claim. A single real failure must stop "Verified, sir."."""
    rep = accuracy.report([
        {"name": "a", "passed": True, "detail": ""},
        {"name": "b", "passed": True, "detail": ""},
        {"name": "c", "passed": False, "detail": "this one is wrong"},
    ])
    assert rep["verdict"] != "verified"
    assert rep["verdict"] == "partial"
    assert rep["score"] < 1.0


def test_all_passing_is_verified():
    rep = accuracy.report([{"name": "a", "passed": True, "detail": ""}])
    assert rep["verdict"] == "verified" and rep["score"] == 1.0


def test_nothing_determinate_is_unverified_not_verified():
    """If every check was indeterminate, the honest answer is "unverified" —
    NOT a green tick earned by default."""
    rep = accuracy.report([
        {"name": "a", "passed": None, "detail": "sandbox missing"},
        {"name": "b", "passed": None, "detail": "rdkit missing"},
    ])
    assert rep["verdict"] == "unverified"


def test_everything_failing_reads_as_failed():
    rep = accuracy.report([{"name": "a", "passed": False, "detail": ""}])
    assert rep["verdict"] == "failed" and rep["score"] == 0.0


def test_indeterminate_checks_do_not_dilute_a_real_failure():
    """Padding a bad result with unknowns must not average it back to green."""
    rep = accuracy.report([
        {"name": "real", "passed": False, "detail": "wrong"},
        {"name": "unknown1", "passed": None, "detail": ""},
        {"name": "unknown2", "passed": None, "detail": ""},
    ])
    assert rep["verdict"] == "failed"


def test_an_empty_report_is_not_verified():
    assert accuracy.report([])["verdict"] == "unverified"
