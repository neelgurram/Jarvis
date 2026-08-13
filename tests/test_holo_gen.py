"""Projecting objects outside the 15-model library.

The viewer's library is frozen (ironman, pc, gpu, ... turbine), so "show me a
sword" used to be a flat refusal. The renderer could always draw an arbitrary
parts spec — only the spec was missing. These tests pin the new path AND, more
importantly, the honesty rule: a failed generation must never look like a
successful projection.
"""
import asyncio

import pytest

from server import holo_gen
from server.event_bus import bus


class _Router:
    def __init__(self, reply):
        self.reply = reply
        self.calls = []

    async def generate(self, messages, path="fast"):
        self.calls.append(messages)
        return self.reply, "gemini"


GOOD = """{"name": "Sword", "summary": "A longsword.", "parts": [
  {"id":"blade","name":"Blade","function":"The cutting edge","shape":"box",
   "size":[1,18,0.4],"pos":[0,6,0],"color":"#c8d8e8","group":"blade"},
  {"id":"guard","name":"Crossguard","function":"Stops a blade sliding down",
   "shape":"box","size":[7,0.8,0.8],"pos":[0,-3,0],"color":"#a8801f","group":"hilt"},
  {"id":"grip","name":"Grip","function":"Where the hand holds","shape":"cylinder",
   "size":[0.7,4],"pos":[0,-5.4,0],"color":"#5a3a1a","group":"hilt"},
  {"id":"pommel","name":"Pommel","function":"Counterweights the blade",
   "shape":"sphere","size":[1.1],"pos":[0,-7.6,0],"color":"#a8801f","group":"hilt"}
]}"""


def run(obj, router, extra=""):
    """Project and return (spec, published topics)."""
    seen = []

    async def capture(topic, data):
        seen.append(topic)

    unsub = bus.subscribe("*", capture)
    try:
        spec = asyncio.run(holo_gen.project(obj, router, extra))
    finally:
        unsub()
    return spec, seen


def test_an_object_outside_the_library_gets_built():
    spec, seen = run("a sword", _Router(GOOD))
    assert spec is not None
    assert spec["name"] == "Sword"
    assert len(spec["parts"]) == 4
    assert "design.model" in seen, "the renderer was never handed the spec"


def test_parts_keep_their_names_and_functions():
    """Part names/functions are shown to the user on select — they must survive
    validation, not be replaced by 'Part 3'."""
    spec, _ = run("a sword", _Router(GOOD))
    names = {p["name"] for p in spec["parts"]}
    assert {"Blade", "Crossguard", "Grip", "Pommel"} <= names


def test_json_wrapped_in_prose_is_still_recovered():
    router = _Router("Here is the model you asked for:\n```json\n" + GOOD + "\n```")
    spec, seen = run("a sword", router)
    assert spec is not None and "design.model" in seen


def test_the_user_detail_reaches_the_model():
    router = _Router(GOOD)
    run("a sword", router, extra="make it a katana")
    brief = router.calls[0][-1]["content"]
    assert "katana" in brief


# ------------------------------------------------------- honesty on failure
@pytest.mark.parametrize("reply", [
    "I'm sorry, I can't do that.",   # no JSON at all
    "{}",                            # JSON, but no parts
    '{"name": "X", "parts": []}',    # explicitly empty
])
def test_a_bad_generation_projects_nothing(reply):
    """Never fake a projection: no spec AND nothing sent to the renderer."""
    spec, seen = run("a sword", _Router(reply))
    assert spec is None
    assert "design.model" not in seen


def test_a_router_failure_is_swallowed_not_raised():
    class Boom:
        async def generate(self, messages, path="fast"):
            raise RuntimeError("every tier is down")

    spec, seen = run("a sword", Boom())
    assert spec is None
    assert "design.model" not in seen


def test_no_router_is_a_clean_noop():
    spec, seen = run("a sword", None)
    assert spec is None and "design.model" not in seen


def test_empty_object_name_does_nothing():
    router = _Router(GOOD)
    spec, _ = run("   ", router)
    assert spec is None
    assert not router.calls, "an empty name must not burn a model call"
