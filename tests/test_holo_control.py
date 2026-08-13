"""Every hologram must be hand-controllable — enforced at the source level.

Five separate modules can own the pedestal (library models, generated design
models, molecules, physics rigs, process animations). The gesture handler used
to live INSIDE the library viewer, so hands worked on built-in models and
silently did nothing on everything else: ask for a sword and you could not
touch it.

These are static checks rather than behaviour tests — the renderers are browser
modules (THREE, WebGL, the DOM) and the behaviour is verified live in-browser.
What they defend is the ARCHITECTURE, which is what actually regressed: a sixth
renderer added later must not be able to ship without hand control, and the
gesture handler must not fragment back out into per-renderer copies.
"""
import re
from pathlib import Path

import pytest

CLIENT = Path(__file__).resolve().parent.parent / "client" / "js"

# Every module that can put something on the pedestal.
RENDERERS = [
    CLIENT / "stage" / "hologram" / "viewer.js",
    CLIENT / "stage" / "hologram" / "design.js",
    CLIENT / "stage" / "hologram" / "molecule.js",
    CLIENT / "stage" / "sim" / "scenario.js",
    CLIENT / "stage" / "sim" / "process.js",
    CLIENT / "stage" / "sim" / "impact.js",
]

ROUTER = CLIENT / "gestures" / "holo-control.js"


def src(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


@pytest.mark.parametrize("path", RENDERERS, ids=lambda p: p.name)
def test_every_renderer_exposes_a_control_surface(path):
    """__manip (preferred) or an __edit adapter with a `group` the generic
    adapter can drive. Without one of these, hands do nothing on it."""
    text = src(path)
    has_manip = "__manip" in text
    has_edit_group = bool(re.search(r"__edit\s*:\s*\{", text)) and "group" in text
    assert has_manip or has_edit_group, (
        f"{path.name} can hold the pedestal but exposes no way to control it. "
        "Add a __manip block (see design.js) or an __edit adapter with a group."
    )


@pytest.mark.parametrize("path", RENDERERS, ids=lambda p: p.name)
def test_no_renderer_handles_gestures_privately(path):
    """The handler lives in ONE place. A renderer growing its own copy is how
    this broke the first time: the library viewer had one, nobody else did."""
    assert 'JBus.on("gesture.action"' not in src(path), (
        f"{path.name} subscribes to gesture.action directly. Hologram gestures "
        "belong in gestures/holo-control.js so every renderer benefits."
    )


def test_exactly_one_hologram_gesture_router_exists():
    hits = sorted(
        p.relative_to(CLIENT).as_posix()
        for p in CLIENT.rglob("*.js")
        if 'JBus.on("gesture.action"' in src(p)
    )
    # The reticle (cursor) and the whiteboard are different surfaces, not the
    # pedestal — they legitimately have their own handlers.
    assert "gestures/holo-control.js" in hits
    pedestal = [h for h in hits if "stage/" in h]
    assert pedestal == [], f"a renderer is still handling gestures itself: {pedestal}"


@pytest.mark.parametrize("view", [
    "HoloView", "DesignView", "MolSim", "ImpactView", "Scenario", "ProcessView",
])
def test_every_pedestal_renderer_is_known_to_the_router(view):
    """A renderer the router has never heard of is invisible to your hands —
    exactly how the impact simulation shipped uncontrollable the first time."""
    assert f"window.{view}" in src(ROUTER), (
        f"{view} can own the pedestal but is not in holo-control.js SOURCES"
    )


def test_router_is_loaded_at_boot():
    """A router nothing imports would silently do nothing."""
    assert "gestures/holo-control.js" in src(CLIENT / "main.js"), (
        "holo-control.js is not in main.js FEATURES — it would never load."
    )


def test_router_feature_detects_optional_abilities():
    """A molecule has no explode and a physics rig has no part-drag. The router
    must probe rather than assume, or it throws on the renderers that differ."""
    text = src(ROUTER)
    for optional in ("setExplode", "nudgeSelected", "cycle", "selectAt"):
        assert re.search(rf"{optional}\?\.|\.{optional}\s*&&|if \(m\.{optional}", text), (
            f"router calls {optional} without feature-detecting it"
        )


def test_pedestal_renderers_clear_one_another():
    """Two live holograms make 'which one do my hands control' ambiguous. The
    projectors that share the pedestal must stand each other down."""
    design = src(CLIENT / "stage" / "hologram" / "design.js")
    molecule = src(CLIENT / "stage" / "hologram" / "molecule.js")
    assert "HoloView?.close" in design, "design.js must clear the library viewer"
    assert "HoloView?.close" in molecule, "molecule.js must clear the library viewer"
