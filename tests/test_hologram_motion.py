"""Animated holograms.

A static model of an engine is a diagram; one whose pistons pump is the thing
itself. Parts may carry a `motion` clause and the generator picks the motion the
real object actually does.

Two failure modes worth guarding: a malformed clause must leave the part still
rather than throwing mid-frame, and rates must be capped — a strobing model is
worse than a still one, and the cap cannot live only in the browser.
"""
import pytest

from server.design import MOTION_KINDS, _clamp_motion, validate_spec


def test_every_documented_motion_kind_is_accepted():
    for kind in MOTION_KINDS:
        assert _clamp_motion({"kind": kind}) is not None


def test_a_motion_clause_survives_validation_intact():
    m = _clamp_motion({"kind": "spin", "axis": "x", "rpm": 240})
    assert m["kind"] == "spin" and m["axis"] == "x" and m["rpm"] == 240


@pytest.mark.parametrize("bad", [
    None, "spin", 42, [], {}, {"kind": "teleport"}, {"kind": ""},
    {"type": "explode_violently"},
])
def test_a_malformed_clause_means_no_motion_not_a_crash(bad):
    assert _clamp_motion(bad) is None


def test_runaway_rates_are_capped_server_side():
    """The browser caps these too, but the cap must not depend on the client."""
    assert _clamp_motion({"kind": "spin", "rpm": 999_999})["rpm"] == 600
    assert _clamp_motion({"kind": "pulse", "hz": 999})["hz"] == 6
    assert _clamp_motion({"kind": "swing", "deg": 9_000})["deg"] == 180
    assert _clamp_motion({"kind": "orbit", "radius": 5_000})["radius"] == 20


def test_a_bad_axis_falls_back_rather_than_breaking_the_math():
    assert _clamp_motion({"kind": "spin", "axis": "diagonal"})["axis"] == "y"
    assert _clamp_motion({"kind": "spin", "axis": "Z"})["axis"] == "z"


def test_motion_reaches_the_renderer_through_the_spec():
    spec = validate_spec({"name": "Engine", "parts": [
        {"id": "crank", "shape": "cylinder", "size": [1, 5], "pos": [0, 0, 0],
         "motion": {"kind": "spin", "axis": "x", "rpm": 120}},
        {"id": "block", "shape": "box", "size": [5, 5, 4], "pos": [0, 0, 0]},
    ]})
    crank = next(p for p in spec["parts"] if p["id"] == "crank")
    block = next(p for p in spec["parts"] if p["id"] == "block")
    assert crank["motion"]["kind"] == "spin"
    assert block["motion"] is None, "a part with no motion must stay still"


def test_the_generator_is_told_to_animate_what_actually_moves():
    """An unused vocabulary is worth nothing — and a moving table leg is worse
    than a still one."""
    from server.holo_gen import _SYSTEM

    for kind in ("spin", "orbit", "oscillate", "swing", "pulse", "flow", "open"):
        assert f'"{kind}"' in _SYSTEM
    low = _SYSTEM.lower()
    assert "only move what genuinely moves" in low
    assert "table leg" in low, "the brief should name a thing that must NOT move"


def test_motion_is_optional_and_old_specs_still_validate():
    spec = validate_spec({"name": "Old", "parts": [
        {"id": "b", "shape": "box", "size": [2, 3, 4], "pos": [0, 0, 0]},
    ]})
    assert len(spec["parts"]) == 1 and spec["parts"][0]["motion"] is None
