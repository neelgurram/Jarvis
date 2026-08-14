"""Hand-eye coordination: getting from "the Send button" to a coordinate.

JARVIS could already SEE the screen (describe_screen returns prose) and CLICK a
pixel (click_at takes x,y in 0..1) — with nothing in between. He could describe
your screen forever and never operate it.

The dangerous failure here is not "can't find it", it's "confidently clicks the
wrong thing": a locator that guesses centre-screen when it can't see the target
would have JARVIS clicking at random on a real machine. So most of these tests
are about refusing rather than finding.
"""
import asyncio

import pytest

from server import desktop_control as dc


# ------------------------------------------------------- reply parsing
@pytest.mark.parametrize("raw,expect", [
    ('{"found": true, "x": 0.5, "y": 0.5}', True),
    ('```json\n{"found": true, "x": 0.1, "y": 0.2}\n```', True),
    ('Certainly! {"found": false} — not on screen.', True),
    ("I could not find that anywhere.", False),
    ("", False),
    ("{not valid json", False),
])
def test_locator_json_survives_fences_and_prose(raw, expect):
    got = dc._extract_locate_json(raw)
    assert (got is not None) is expect


# ------------------------------------------------------------- locating
class _Control(dc.DesktopControl):
    """DesktopControl with the screen and the vision model stubbed out."""

    def __init__(self, reply):
        self._reply = reply
        self._bus = None
        self._stream_task = None
        self.clicked = []

    async def _capture_and_store(self):
        dc._last_frame = (b"jpeg", 1280, 720, 0.0)
        return 1280, 720

    async def _click_at(self, args):
        self.clicked.append((args["x"], args["y"]))
        return {"ok": True, "clicked": {"x": 1, "y": 2}}


def _run(reply, target="the Send button", monkeypatch=None):
    ctl = _Control(reply)
    return ctl, asyncio.run(ctl._find_on_screen({"target": target}))


@pytest.fixture(autouse=True)
def _stub_vision(monkeypatch):
    """Never hit the network; always look configured."""
    monkeypatch.setattr(dc, "_gemini_vision",
                        lambda key, b64, prompt: _stub_vision.reply)
    import server.config as cfg
    monkeypatch.setattr(cfg.settings, "gemini_api_key", "test-key")
    yield


def test_a_found_element_returns_usable_coordinates():
    _stub_vision.reply = '{"found": true, "x": 0.52, "y": 0.83, "label": "Send"}'
    _ctl, r = _run(_stub_vision.reply)
    assert r["found"] is True
    assert r["x"] == 0.52 and r["y"] == 0.83
    # rounded, not truncated — a pixel centre should land on the nearer pixel
    assert r["pixel"] == {"x": round(0.52 * 1279), "y": round(0.83 * 719)}


def test_a_missing_element_is_reported_not_guessed():
    """THE important one — never invent a coordinate."""
    _stub_vision.reply = '{"found": false}'
    _ctl, r = _run(_stub_vision.reply)
    assert r["found"] is False
    assert "x" not in r, "a not-found result must carry no coordinates at all"


@pytest.mark.parametrize("reply", [
    '{"found": true, "x": 1.7, "y": 0.5}',    # out of range
    '{"found": true, "x": -0.2, "y": 0.5}',
    '{"found": true, "x": "left", "y": "top"}',  # not numbers
    '{"found": true}',                        # no coordinates at all
    "the model rambled and returned no json",
])
def test_unusable_coordinates_are_refused(reply):
    _stub_vision.reply = reply
    _ctl, r = _run(reply)
    assert r["found"] is False


def test_an_empty_target_is_rejected_before_burning_a_vision_call():
    _stub_vision.reply = '{"found": true, "x": 0.5, "y": 0.5}'
    ctl = _Control(_stub_vision.reply)
    r = asyncio.run(ctl._find_on_screen({"target": "   "}))
    assert r["ok"] is False


# --------------------------------------------------------------- clicking
def test_click_on_clicks_exactly_where_it_found_the_element():
    _stub_vision.reply = '{"found": true, "x": 0.4, "y": 0.6, "label": "Send"}'
    ctl = _Control(_stub_vision.reply)
    r = asyncio.run(ctl._click_on({"target": "the Send button"}))
    assert r["ok"] is True
    assert ctl.clicked == [(0.4, 0.6)], "clicked somewhere other than the match"


def test_click_on_does_NOT_click_when_the_target_was_not_found():
    """A blind click on a real desktop can do anything. It must not happen."""
    _stub_vision.reply = '{"found": false}'
    ctl = _Control(_stub_vision.reply)
    r = asyncio.run(ctl._click_on({"target": "the Send button"}))
    assert r["found"] is False
    assert ctl.clicked == [], "it clicked despite not finding the target"


def test_click_on_tells_the_model_to_verify_afterwards():
    """Clicking is not evidence it worked — the loop has to close."""
    _stub_vision.reply = '{"found": true, "x": 0.4, "y": 0.6}'
    ctl = _Control(_stub_vision.reply)
    r = asyncio.run(ctl._click_on({"target": "x"}))
    assert "confirm" in r["hint"].lower() or "describe_screen" in r["hint"]
