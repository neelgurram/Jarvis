"""Shape-making primitives — so models stop looking like stacked blocks.

Generated holograms only had box/cylinder/sphere/cone/torus, so a sword read as
a sword but was visibly a pile of cuboids. Real objects are defined by profiles:
a horn tapers, a pommel is turned on a lathe, a blade is an outline with
thickness.

The risk in adding them is silent corruption: `size` stops being a flat list of
numbers and becomes nested [x,y] pairs, and every downstream consumer
(enveloping, analysis, STL export) reads `size`. These tests pin that the
profiles survive validation intact and that nothing downstream chokes.
"""
import pytest

from server.design import (PROFILE_SHAPES, SHAPES, _clamp_size, _part_extent,
                           analyze, export_stl, validate_spec)

BLADE = {"id": "blade", "name": "Blade", "function": "cuts", "shape": "extrude",
         "size": [0.6, [0, 0], [0.9, 1.2], [1.0, 14], [0, 17], [-1.0, 14]],
         "pos": [0, 6, 0], "color": "#c8d8e8"}
POMMEL = {"id": "pommel", "name": "Pommel", "function": "balances", "shape": "revolve",
          "size": [[0.1, -1.2], [0.9, -0.6], [1.0, 0], [0.7, 0.7], [0.1, 1.0]],
          "pos": [0, -6, 0], "color": "#a8801f"}
HORN = {"id": "horn", "name": "Horn", "function": "holds mead", "shape": "taper",
        "size": [3.0, 0.4, 20, 0.6], "pos": [0, 0, 0], "color": "#d8c8a8"}


def test_the_new_shapes_are_actually_allowed():
    for s in ("revolve", "extrude", "taper"):
        assert s in SHAPES


# --------------------------------------------------------- profile integrity
def test_a_revolve_profile_survives_validation_as_pairs():
    """Flattening this would turn a bottle outline into one meaningless number."""
    size = _clamp_size("revolve", POMMEL["size"])
    assert len(size) == 5
    assert all(isinstance(p, list) and len(p) == 2 for p in size)
    assert size[2] == [1.0, 0.0]


def test_an_extrude_keeps_its_leading_depth_and_its_outline():
    size = _clamp_size("extrude", BLADE["size"])
    assert isinstance(size[0], float), "depth must stay a scalar"
    assert all(isinstance(p, list) for p in size[1:])


def test_a_taper_curve_factor_is_not_clamped_like_a_dimension():
    """[rBase, rTip, length, curve] — curve is a 0-1 shape factor. Clamping it
    to a minimum SIZE would silently straighten every taper."""
    size = _clamp_size("taper", [3.0, 0.4, 20, 0.0])
    assert size[3] == 0.0
    assert _clamp_size("taper", [3, 0.4, 20, 5.0])[3] == 1.0   # clamped to 1


def test_a_taper_tip_may_be_much_finer_than_the_minimum_dimension():
    """A spike's point is the whole point of a spike."""
    assert _clamp_size("taper", [2.0, 0.002, 10, 0.5])[1] < 0.01


@pytest.mark.parametrize("shape,size", [
    ("revolve", [[1, 0]]),              # a single point is not a profile
    ("revolve", []),
    ("extrude", [0.4, [0, 0], [1, 1]]),  # 2 points cannot close a shape
    ("extrude", [0.4]),
])
def test_an_unusable_profile_is_rejected(shape, size):
    assert _clamp_size(shape, size) == []


def test_parts_with_unusable_profiles_are_dropped_not_shipped_broken():
    spec = validate_spec({"name": "T", "parts": [
        POMMEL,
        {"id": "junk", "shape": "revolve", "size": [[1, 0]], "pos": [0, 0, 0]},
    ]})
    assert [p["id"] for p in spec["parts"]] == ["pommel"]


# ------------------------------------------------------ downstream safety
def test_enveloping_handles_profiles_without_crashing():
    """_part_extent used to do max(size) — which throws on nested lists."""
    spec = validate_spec({"name": "Sword", "parts": [BLADE, POMMEL, HORN]})
    for p in spec["parts"]:
        assert _part_extent(p) > 0


def test_analysis_and_stl_export_survive_the_new_shapes():
    spec = validate_spec({"name": "Sword", "parts": [BLADE, POMMEL, HORN]})
    assert analyze(spec)["type"]
    path, url = export_stl(spec, "shape-primitive-test")
    assert path and url


def test_old_specs_still_validate_unchanged():
    """Every existing model uses the flat shapes — none may regress."""
    spec = validate_spec({"name": "Old", "parts": [
        {"id": "b", "shape": "box", "size": [2, 3, 4], "pos": [0, 0, 0]},
        {"id": "c", "shape": "cylinder", "size": [1, 5], "pos": [0, 0, 0]},
        {"id": "s", "shape": "sphere", "size": [2], "pos": [0, 0, 0]},
    ]})
    assert len(spec["parts"]) == 3
    assert spec["parts"][0]["size"] == [2.0, 3.0, 4.0]


# --------------------------------------------------------------- the prompt
def test_the_generator_is_told_when_to_use_them():
    """An unused primitive is worth nothing — the brief has to teach the choice."""
    from server.holo_gen import _SYSTEM

    for s in ("revolve", "extrude", "taper"):
        assert s in _SYSTEM
    assert "stacking boxes" in _SYSTEM or "instead of stacking" in _SYSTEM
    assert "mirror" in _SYSTEM.lower() or "both sides" in _SYSTEM.lower()
