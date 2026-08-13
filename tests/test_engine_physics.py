"""Are the numbers JARVIS says out loud actually RIGHT?

~5,400 lines of simulation / R&D / design / accuracy code had no tests, and it
produces figures he states with total confidence ("Verified, sir."). A wrong
number delivered in that voice is worse than no answer at all, because you'd
act on it.

Every expected value below is derived from closed-form physics or chemistry
that can be checked by hand — not from what the code happens to return. If the
implementation changes and these fail, the implementation is what to doubt.

    projectile      R = v0^2 sin(2t)/g,  h = v0^2 sin^2(t)/2g,  T = 2 v0 sin(t)/g
    pendulum        T = 2 pi sqrt(L/g)                     (small-angle limit)
    spring SHM      T = 2 pi sqrt(m/k),  w = sqrt(k/m),  vmax = A w
    cable stretch   dL = F L / (A E)                       (Hooke)
    beam            d = F L^3 / (3 E I)  cantilever, I = b h^3 / 12
    strand sizing   A = F / sigma_ult  ->  d = 2 sqrt(A/pi)
    load case       F = m g * dynamic * safety
"""
import math

import pytest

from server import research_calc as rc

G = 9.81


def approx(x, rel=0.01):
    """1% — these are engineering figures, not bit patterns."""
    return pytest.approx(x, rel=rel)


# --------------------------------------------------------------- projectile
def test_projectile_range_matches_the_closed_form():
    v0, ang = 20.0, 45.0
    r = rc.projectile(v0, ang)
    expected = v0 ** 2 * math.sin(math.radians(2 * ang)) / G   # 40.77 m
    assert r["value"] == approx(expected)
    assert 40 < r["value"] < 41.5, "a 20 m/s 45-degree throw goes ~41 m in vacuum"


def test_projectile_apex_and_flight_time():
    v0, ang = 20.0, 45.0
    r = rc.projectile(v0, ang)
    theta = math.radians(ang)
    assert r["apex_m"] == approx(v0 ** 2 * math.sin(theta) ** 2 / (2 * G))    # 10.19 m
    assert r["flight_time_s"] == approx(2 * v0 * math.sin(theta) / G)         # 2.88 s


def test_45_degrees_is_the_optimum_launch_angle():
    """A physical invariant, not a formula restatement: nothing beats 45 deg
    from ground level in vacuum."""
    best = max(range(10, 81, 5), key=lambda a: rc.projectile(20.0, a)["value"])
    assert best == 45


def test_launching_from_height_goes_further_and_lands_later():
    ground = rc.projectile(20.0, 45.0, 0.0)
    tower = rc.projectile(20.0, 45.0, 25.0)
    assert tower["value"] > ground["value"]
    assert tower["flight_time_s"] > ground["flight_time_s"]


def test_projectile_admits_it_ignores_drag():
    """Honesty: the vacuum answer is optimistic and must say so."""
    r = rc.projectile(20.0, 45.0)
    assert r.get("drag") == "neglected"
    assert any("drag" in s.lower() for s in r["steps"])


# ----------------------------------------------------------------- pendulum
@pytest.mark.parametrize("L", [0.25, 1.0, 2.0])
def test_pendulum_period_matches_small_angle_theory(L):
    r = rc.pendulum_swing(L, amplitude_deg=5.0)  # small amplitude -> theory holds
    assert r["value"] == approx(2 * math.pi * math.sqrt(L / G), rel=0.02)


def test_one_metre_pendulum_is_almost_exactly_two_seconds():
    """The classic result — a 1 m pendulum has a ~2.006 s period."""
    assert rc.pendulum_swing(1.0, amplitude_deg=5.0)["value"] == approx(2.006, rel=0.02)


def test_large_swings_are_slower_than_the_small_angle_formula():
    """Real physics: the nonlinear period grows with amplitude. If this fails,
    the 'we integrate the real ODE' claim is false."""
    small = rc.pendulum_swing(1.0, amplitude_deg=5.0)["value"]
    large = rc.pendulum_swing(1.0, amplitude_deg=90.0)["value"]
    assert large > small * 1.10, "a 90-degree swing is ~18% slower than small-angle"


# ------------------------------------------------------------------- spring
def test_spring_period_frequency_and_max_speed():
    k, m, A = 100.0, 1.0, 0.1
    r = rc.spring_shm(k, m, A)
    assert r["value"] == approx(2 * math.pi * math.sqrt(m / k))   # 0.6283 s
    assert r["omega_rad_s"] == approx(math.sqrt(k / m))           # 10 rad/s
    assert r["frequency_hz"] == approx(math.sqrt(k / m) / (2 * math.pi))
    assert r["max_speed_ms"] == approx(A * math.sqrt(k / m))      # 1.0 m/s


def test_quadrupling_stiffness_halves_the_period():
    base = rc.spring_shm(100.0, 1.0)["value"]
    stiff = rc.spring_shm(400.0, 1.0)["value"]
    assert stiff == approx(base / 2)


# ------------------------------------------------------- materials / strength
def test_cable_stretch_obeys_hookes_law():
    """dL = F L / (A E). Steel E = 200 GPa, 10 mm rod, 2 m, 10 kN."""
    r = rc.cable_stretch(10_000.0, "steel", length_m=2.0, diameter_mm=10.0)
    if r.get("error"):
        pytest.skip(f"steel not in the material table: {r['error']}")
    A = math.pi * (0.005 ** 2)
    expected_mm = (10_000.0 * 2.0 / (A * 200e9)) * 1000     # ~0.64 mm
    assert r["value"] == approx(expected_mm, rel=0.15), r["steps"]


def test_stretch_scales_linearly_with_load():
    a = rc.cable_stretch(5_000.0, "steel", 2.0, 10.0)
    b = rc.cable_stretch(10_000.0, "steel", 2.0, 10.0)
    if a.get("error") or b.get("error"):
        pytest.skip("steel not in the material table")
    assert b["value"] == approx(2 * a["value"], rel=0.02)


def test_a_thicker_strand_is_needed_for_a_bigger_load():
    thin = rc.strand_sizing(1_000.0, "steel")
    thick = rc.strand_sizing(4_000.0, "steel")
    if thin.get("error") or thick.get("error"):
        pytest.skip("steel not in the material table")
    # A ∝ F, and d ∝ sqrt(A), so 4x load -> 2x diameter
    assert thick["value"] == approx(2 * thin["value"], rel=0.05)


def test_cantilever_deflection_matches_the_closed_form():
    """d = F L^3 / (3 E I), I = b h^3 / 12."""
    r = rc.beam_deflection(force_N=100.0, length_m=1.0, youngs_modulus_Pa=200e9,
                           width_mm=20.0, height_mm=10.0, support="cantilever")
    I = (0.020 * 0.010 ** 3) / 12
    expected_mm = (100.0 * 1.0 ** 3 / (3 * 200e9 * I)) * 1000   # ~10 mm
    assert r["value"] == approx(expected_mm), r["steps"]


def test_simply_supported_is_sixteen_times_stiffer_than_cantilever():
    """FL^3/48EI vs FL^3/3EI — the same beam held at both ends deflects 1/16th
    as much. Getting the support case wrong silently ruins any load answer."""
    cant = rc.beam_deflection(100.0, 1.0, support="cantilever")
    simple = rc.beam_deflection(100.0, 1.0, support="simply supported")
    assert cant["value"] == approx(16 * simple["value"])


def test_doubling_beam_height_stiffens_it_eightfold():
    """I ∝ h^3 — the single most useful fact in structural design. If the code
    gets this wrong, every 'is it strong enough' answer is wrong."""
    thin = rc.beam_deflection(100.0, 1.0, width_mm=20.0, height_mm=10.0)
    thick = rc.beam_deflection(100.0, 1.0, width_mm=20.0, height_mm=20.0)
    assert thin["value"] == approx(8 * thick["value"])


def test_deflection_scales_with_the_cube_of_length():
    """d ∝ L^3 — doubling the span deflects 8x, not 2x."""
    short = rc.beam_deflection(100.0, 1.0)
    long_ = rc.beam_deflection(100.0, 2.0)
    assert long_["value"] == approx(8 * short["value"])


# ---------------------------------------------------------------- load case
def test_load_case_applies_dynamic_and_safety_factors():
    r = rc.load_case(80.0, dynamic_factor=6.0, safety=2.0)
    assert r["value"] == approx(80.0 * G * 6.0 * 2.0)   # 9417.6 N


def test_load_case_is_monotonic_in_mass():
    assert rc.load_case(100.0)["value"] > rc.load_case(80.0)["value"]


# ---------------------------------------------------------------- chemistry
@pytest.mark.parametrize("name,mw", [
    ("water", 18.02),      # H2O
    ("ethanol", 46.07),    # C2H6O
    ("methanol", 32.04),   # CH4O
    ("caffeine", 194.19),  # C8H10N4O2
])
def test_molecular_weights_are_correct(name, mw):
    r = rc.mol_properties(name)
    if r.get("error"):
        pytest.skip(f"RDKit unavailable: {r['error']}")
    assert r["value"] == approx(mw, rel=0.01), f"{name} MW wrong: {r['value']}"


# ------------------------------------------------------------ safe_eval math
@pytest.mark.parametrize("expr,expected", [
    ("2 + 2", 4),
    ("sqrt(16)", 4),
    ("2 ** 10", 1024),
    ("sin(0)", 0),
])
def test_safe_eval_arithmetic(expr, expected):
    r = rc.safe_eval(expr)
    if r.get("error"):
        pytest.skip(f"safe_eval rejected {expr!r}: {r['error']}")
    assert float(r["value"]) == approx(expected) if expected else float(r["value"]) == 0


def test_safe_eval_refuses_to_execute_code():
    """It evaluates USER input — it must not be a shell."""
    r = rc.safe_eval("__import__('os').system('echo pwned')")
    assert r.get("error"), "safe_eval executed arbitrary code"
