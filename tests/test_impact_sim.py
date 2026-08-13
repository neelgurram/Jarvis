"""Impact physics — checked against closed-form mechanics.

"Simulate someone punching someone" had no honest home: simulation.py makes
MATERIALS, scenario.py tests STRANDS. With no tool that fit, the agent
improvised, and at worst answered a punch question with a lecture on spider
silk. This module is the missing capability, so it has to be right.

Every expectation below is impulse-momentum mechanics computed by hand.
"""
import math

import pytest

from server import impact_sim as im

G = 9.81


def approx(x, rel=0.01):
    return pytest.approx(x, rel=rel)


# ------------------------------------------------------------------ strikes
def test_a_fully_specified_punch_matches_hand_calculation():
    """m=3 kg at 8 m/s stopping in 12 ms — every quantity checkable."""
    r = im.strike("punch", mass_kg=3.0, speed_ms=8.0, contact_ms=12.0)
    assert r["energy_J"][0] == approx(0.5 * 3 * 8 ** 2)        # 96 J
    assert r["impulse_kgms"][0] == approx(3 * 8)               # 24 kg m/s
    assert r["avg_force_N"][0] == approx(24 / 0.012, rel=0.02)  # 2000 N
    assert r["peak_force_N"][0] == approx(2000 * math.pi / 2, rel=0.02)


def test_target_acceleration_is_force_over_target_mass():
    r = im.strike("punch", mass_kg=3.0, speed_ms=8.0, contact_ms=12.0, target="head")
    expected_g = (24 / 0.012) / 4.5 / G       # ~45 g
    assert r["target_accel_g"][0] == approx(expected_g, rel=0.03)


def test_defaults_produce_a_range_not_false_precision():
    """The honest answer to 'how hard is a punch' is a range."""
    r = im.strike("punch")
    lo, hi = r["peak_force_N"]
    assert hi > lo, "a punch with no given parameters must report a range"
    assert r["assumptions"], "assumed values must be stated, not hidden"


def test_default_punch_lands_in_the_published_ballpark():
    """Measured boxing peak forces sit in the low thousands of newtons. If the
    model says 50 N or 500 kN, the model is wrong."""
    lo, hi = im.strike("punch")["peak_force_N"]
    assert 500 < lo < 5000, f"lower bound implausible: {lo} N"
    assert 1000 < hi < 20000, f"upper bound implausible: {hi} N"


def test_given_values_are_reported_as_given_not_assumed():
    r = im.strike("punch", mass_kg=3.0, speed_ms=8.0, contact_ms=12.0)
    assert r["given"] and not r["assumptions"]


def test_a_shorter_contact_time_means_a_bigger_force():
    """F = J/dt — the single most important intuition here."""
    soft = im.strike("punch", mass_kg=3, speed_ms=8, contact_ms=40)
    hard = im.strike("punch", mass_kg=3, speed_ms=8, contact_ms=5)
    assert hard["avg_force_N"][0] > soft["avg_force_N"][0] * 5


def test_energy_scales_with_the_square_of_speed():
    slow = im.strike("punch", mass_kg=3, speed_ms=5, contact_ms=10)
    fast = im.strike("punch", mass_kg=3, speed_ms=10, contact_ms=10)
    assert fast["energy_J"][0] == approx(4 * slow["energy_J"][0])


def test_a_slap_is_faster_but_lighter_than_a_cross():
    assert im.STRIKES["slap"][1][1] > im.STRIKES["cross"][1][1]   # faster
    assert im.STRIKES["slap"][0][1] < im.STRIKES["cross"][0][1]   # lighter


def test_an_unknown_strike_falls_back_without_crashing():
    r = im.strike("windmill uppercut of doom")
    assert r["peak_force_N"][1] > 0


def test_every_strike_carries_the_not_an_injury_model_caveat():
    """It must never be read as predicting harm."""
    for kind in im.STRIKES:
        r = im.strike(kind)
        assert "injury" in r["caveat"].lower()
        assert any("injury" in s.lower() or "damage" in s.lower() for s in r["steps"])


# --------------------------------------------------------------- collisions
def test_inelastic_collision_conserves_momentum():
    """1000 kg at 20 m/s into a stationary 1000 kg -> both at 10 m/s."""
    r = im.collision(1000, 20, 1000, 0, contact_ms=100)
    assert r["v_final_ms"][0] == approx(10.0)
    assert r["momentum_kgms"] == approx(20000)


def test_inelastic_collision_loses_kinetic_energy():
    """Half the energy goes into deformation in an equal-mass inelastic hit."""
    r = im.collision(1000, 20, 1000, 0)
    assert r["energy_before_J"] == approx(200_000)
    assert r["energy_after_J"] == approx(100_000)
    assert r["energy_absorbed_J"] == approx(100_000)


def test_elastic_equal_mass_collision_swaps_velocities():
    """The classic Newton's-cradle result — a strong correctness signal."""
    r = im.collision(1.0, 5.0, 1.0, 0.0, elastic=True)
    assert r["v_final_ms"][0] == approx(0.0, rel=1) or abs(r["v_final_ms"][0]) < 1e-9
    assert r["v_final_ms"][1] == approx(5.0)


def test_elastic_collision_conserves_kinetic_energy():
    r = im.collision(2.0, 6.0, 3.0, -2.0, elastic=True)
    assert r["energy_after_J"] == approx(r["energy_before_J"], rel=0.001)
    assert r["energy_absorbed_J"] == approx(0.0, rel=1) or r["energy_absorbed_J"] < 0.5


def test_hitting_an_immovable_wall_stops_the_body():
    r = im.collision(1000, 20, 1e12, 0, contact_ms=100)
    assert abs(r["v_final_ms"][0]) < 0.01


def test_crash_force_scales_inversely_with_crumple_time():
    quick = im.collision(1000, 20, 0, 0, contact_ms=50)
    slow = im.collision(1000, 20, 0, 0, contact_ms=200)
    assert quick["avg_force_N"] == approx(4 * slow["avg_force_N"], rel=0.02)


# --------------------------------------------------------------------- fall
def test_fall_impact_speed_is_sqrt_2gh():
    r = im.fall(80, 10, contact_ms=100)
    assert r["impact_speed_ms"] == approx(math.sqrt(2 * G * 10))   # 14.0 m/s


def test_fall_energy_is_mgh():
    r = im.fall(80, 10)
    assert r["energy_J"] == approx(80 * G * 10)                     # 7848 J


def test_landing_softer_reduces_the_force():
    stiff = im.fall(80, 3, contact_ms=20)
    soft = im.fall(80, 3, contact_ms=200)
    assert stiff["avg_force_N"] == approx(10 * soft["avg_force_N"], rel=0.02)


def test_zero_height_is_harmless_and_does_not_divide_by_zero():
    r = im.fall(80, 0)
    assert r["impact_speed_ms"] == 0 and r["avg_force_N"] == 0
