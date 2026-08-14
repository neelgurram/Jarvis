"""The design engine must not present a web shooter as your phone stand.

When LLM spec generation fails, design.py falls back to a deterministic,
always-valid spec so the flow never dies — and that spec is a WEB SHOOTER.
The name was kept regardless of the request, so a failed "design a phone stand"
put a model literally titled "Web Shooter" on screen. Combined with a routing
bug that force-fed anything mentioning a web shooter to the material
synthesiser, that is why JARVIS seemed permanently stuck on web fluid.
"""
import asyncio

import pytest

from server.design import DesignEngine, fallback_spec, validate_spec


class _DeadRouter:
    """Stands in for a model that returns nothing usable."""

    async def generate(self, messages, path="fast"):
        return "I'm afraid I can't do that.", "offline"


def _spec_for(query: str) -> dict:
    eng = DesignEngine(memory=None, router=_DeadRouter(), bus=None)
    return asyncio.run(eng._design_spec(query))


def test_the_raw_fallback_is_still_a_valid_printable_spec():
    """It exists so the flow never dies — that must keep working."""
    spec = validate_spec(fallback_spec())
    assert spec and spec["parts"], "the deterministic fallback stopped being valid"


def test_a_failed_unrelated_design_is_not_titled_web_shooter():
    spec = _spec_for("a phone stand for my desk")
    assert "web shooter" not in spec["name"].lower(), (
        f"a phone stand request produced a model named {spec['name']!r}"
    )


def test_a_failed_design_says_plainly_that_it_is_a_placeholder():
    spec = _spec_for("a phone stand for my desk")
    blob = (spec["name"] + " " + spec.get("summary", "")).lower()
    assert "placeholder" in blob or "could not" in blob
    assert "phone stand" in blob, "it should name what was actually asked for"


def test_a_genuine_web_shooter_request_keeps_the_real_name():
    """The fallback is the RIGHT answer here — don't apologise for it."""
    spec = _spec_for("design a web shooter")
    assert spec["name"] == "Web Shooter"
    assert "placeholder" not in spec.get("summary", "").lower()


def test_the_placeholder_is_still_renderable():
    """Honest labelling must not cost the geometry — the user still sees a
    model rather than an empty pedestal."""
    spec = _spec_for("a lamp shade")
    assert spec["parts"], "the placeholder lost its geometry"
