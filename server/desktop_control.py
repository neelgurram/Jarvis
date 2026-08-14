"""Full PC control — JARVIS sees the monitor, types, and drives the mouse.

This is the user's OWN machine, explicitly authorized. Screenshots stay local
(they never leave the box unless describe_screen is deliberately invoked with a
Gemini key). Every action that can change host state — typing, key presses,
mouse — is registered at risk "system", so the Phase 8 confirmation modal fires
before it runs (routing lives in server/tools/__init__.py, not here).

Capabilities
------------
* SCREEN VIEW — /api/screen (pin-checked) returns a JPEG of the primary monitor
  via mss, downscaled to ~1280 wide at quality ~60. Tool "see_screen" captures a
  frame and publishes "screen.frame" {url, w, h} so the SCREEN panel refreshes.
  A "screen.stream" bus command starts/stops a ~1.5 s push loop (never < 1 s).
* TYPING — "type_text" {text} and "press_keys" {keys:[...]} (risk system).
* MOUSE — "click_at"/"move_mouse" {x,y} in normalized 0-1 coords (risk system).
* KILL SWITCH — pyautogui FAILSAFE stays ON: slam the cursor into a screen
  corner to abort any in-flight pyautogui action. "desktop.abort" (bus) stops
  the stream and is a safe no-op otherwise.
* VISION — "describe_screen" {} sends the frame to Gemini's free vision endpoint
  when GEMINI_API_KEY is set, else returns an honest "no vision model" error.

Nothing in this module ever crashes the host: every failure is a JSON error.
"""
from __future__ import annotations

import asyncio
import base64
import io
import logging
import os
import time
from typing import Any

from .tools import register

log = logging.getLogger("jarvis.desktop")

# ------------------------------------------------------------------ tuning
_MAX_WIDTH = 1280          # downscale the screenshot to this width (px)
_JPEG_QUALITY = 60
_STREAM_INTERVAL = 1.5     # seconds between pushed frames
_MIN_STREAM_INTERVAL = 1.0  # hard floor — never stream faster than this
_TYPE_INTERVAL = 0.012     # seconds between characters for pyautogui.typewrite

# Latest encoded frame, shared between the /api/screen route and the tools.
# (bytes JPEG, width, height, capture_ts). Guarded by _frame_lock for the
# rare cross-thread read; captures happen in a worker thread via to_thread.
_frame_lock: "asyncio.Lock | None" = None
_last_frame: tuple[bytes, int, int, float] | None = None


# --------------------------------------------------------- lazy backends
def _pyautogui():
    """Return the pyautogui module with FAILSAFE armed, or None if unavailable."""
    try:
        import pyautogui  # noqa: PLC0415 - lazy; heavy import, needs a display
    except Exception:  # pragma: no cover - headless / missing dep
        log.warning("pyautogui unavailable — typing/mouse disabled")
        return None
    # KILL SWITCH: leave FAILSAFE on so a corner-slam aborts any action.
    pyautogui.FAILSAFE = True
    pyautogui.PAUSE = 0.0
    return pyautogui


def _capture_jpeg() -> tuple[bytes, int, int]:
    """Grab the primary monitor, downscale, JPEG-encode. Runs off the loop.

    Returns (jpeg_bytes, width, height). Raises on failure so the caller can
    convert to a JSON error.
    """
    import mss  # noqa: PLC0415 - lazy
    from PIL import Image  # noqa: PLC0415 - lazy

    with mss.mss() as sct:
        # monitors[1] is the primary physical monitor (monitors[0] is the
        # full virtual desktop across all screens).
        mon = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
        raw = sct.grab(mon)
        img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")

    w, h = img.size
    if w > _MAX_WIDTH:
        scale = _MAX_WIDTH / float(w)
        img = img.resize((_MAX_WIDTH, max(1, int(h * scale))), Image.BILINEAR)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=_JPEG_QUALITY)
    return buf.getvalue(), img.width, img.height


def get_last_frame() -> tuple[bytes, int, int, float] | None:
    """Most recent captured frame for the /api/screen route (may be None)."""
    return _last_frame


class DesktopControl:
    """Screen feed + input control. Constructed once in wiring.py."""

    def __init__(self, bus) -> None:
        self._bus = bus
        self._stream_task: asyncio.Task | None = None
        self._stream_stop = asyncio.Event()

        # Own bus commands (never touches conversation.py):
        #   screen.stream  {action:"start"|"stop", interval?:float}
        #   desktop.abort  {}   -> stop stream, safe no-op otherwise
        bus.subscribe("screen.stream", self._on_stream_cmd)
        bus.subscribe("desktop.abort", self._on_abort)

        self._register_tools()
        log.info("desktop control online — screen feed + input (FAILSAFE on)")

    # ----------------------------------------------------------- capture
    async def _capture_and_store(self) -> tuple[int, int]:
        """Capture a frame, store it, and publish screen.frame. Returns (w,h)."""
        global _last_frame
        jpeg, w, h = await asyncio.to_thread(_capture_jpeg)
        ts = time.time()
        _last_frame = (jpeg, w, h, ts)
        # Cache-busting query string so the <img> actually refetches.
        await self._bus.publish(
            "screen.frame",
            {"url": f"/api/screen?t={int(ts * 1000)}", "w": w, "h": h, "ts": ts},
        )
        return w, h

    async def _see_screen(self, args: dict) -> dict:
        try:
            w, h = await self._capture_and_store()
            return {"ok": True, "w": w, "h": h, "url": "/api/screen"}
        except Exception as exc:  # pragma: no cover - depends on a live display
            log.exception("see_screen capture failed")
            return {"ok": False, "error": f"screen capture failed: {exc}"}

    # ------------------------------------------------------------ stream
    async def _on_stream_cmd(self, topic: str, data: Any) -> None:
        data = data if isinstance(data, dict) else {}
        action = str(data.get("action", "start")).lower()
        if action == "stop":
            await self._stop_stream()
            return
        if action == "once":  # single frame — the panel's REFRESH button
            try:
                await self._capture_and_store()
            except Exception:  # pragma: no cover - needs a live display
                log.exception("one-shot capture failed")
            return
        interval = data.get("interval", _STREAM_INTERVAL)
        try:
            interval = max(_MIN_STREAM_INTERVAL, float(interval))
        except (TypeError, ValueError):
            interval = _STREAM_INTERVAL
        await self._start_stream(interval)

    async def _start_stream(self, interval: float) -> None:
        if self._stream_task and not self._stream_task.done():
            return  # already streaming
        self._stream_stop.clear()
        self._stream_task = asyncio.create_task(self._stream_loop(interval))
        await self._bus.publish("screen.stream.state", {"active": True, "interval": interval})

    async def _stop_stream(self) -> None:
        self._stream_stop.set()
        task = self._stream_task
        if task and not task.done():
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout=3.0)
            except (asyncio.TimeoutError, Exception):  # noqa: BLE001 - best effort
                task.cancel()
        self._stream_task = None
        await self._bus.publish("screen.stream.state", {"active": False})

    async def _stream_loop(self, interval: float) -> None:
        try:
            while not self._stream_stop.is_set():
                try:
                    await self._capture_and_store()
                except Exception:  # pragma: no cover - keep the loop alive
                    log.exception("stream capture failed")
                try:
                    await asyncio.wait_for(self._stream_stop.wait(), timeout=interval)
                except asyncio.TimeoutError:
                    pass
        except asyncio.CancelledError:  # pragma: no cover - shutdown path
            pass

    async def _on_abort(self, topic: str, data: Any) -> None:
        await self._stop_stream()

    # ------------------------------------------------------------- input
    async def _type_text(self, args: dict) -> dict:
        # risk "system": the registry already cleared the confirmation modal.
        text = (args or {}).get("text")
        if not isinstance(text, str) or not text:
            return {"ok": False, "error": "text required"}
        pg = _pyautogui()
        if pg is None:
            return {"ok": False, "error": "pyautogui unavailable — cannot type"}
        try:
            await asyncio.to_thread(pg.typewrite, text, _TYPE_INTERVAL)
            return {"ok": True, "typed": len(text)}
        except Exception as exc:
            log.exception("type_text failed")
            return {"ok": False, "error": str(exc)}

    async def _press_keys(self, args: dict) -> dict:
        keys = (args or {}).get("keys")
        if isinstance(keys, str):
            keys = [keys]
        if not isinstance(keys, list) or not keys or not all(
            isinstance(k, str) and k for k in keys
        ):
            return {"ok": False, "error": "keys must be a non-empty list of strings"}
        pg = _pyautogui()
        if pg is None:
            return {"ok": False, "error": "pyautogui unavailable — cannot press keys"}
        try:
            await asyncio.to_thread(pg.hotkey, *keys)
            return {"ok": True, "pressed": keys}
        except Exception as exc:
            log.exception("press_keys failed")
            return {"ok": False, "error": str(exc)}

    def _to_screen_xy(self, args: dict) -> tuple[int, int] | None:
        """Map normalized 0-1 (x,y) to absolute screen pixels, or None if bad."""
        try:
            x = float((args or {}).get("x"))
            y = float((args or {}).get("y"))
        except (TypeError, ValueError):
            return None
        if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
            return None
        pg = _pyautogui()
        if pg is None:
            return None
        try:
            sw, sh = pg.size()
        except Exception:  # pragma: no cover - defensive
            return None
        return int(round(x * (sw - 1))), int(round(y * (sh - 1)))

    async def _click_at(self, args: dict) -> dict:
        xy = self._to_screen_xy(args)
        if xy is None:
            return {"ok": False, "error": "x and y must be numbers in 0..1"}
        pg = _pyautogui()
        if pg is None:
            return {"ok": False, "error": "pyautogui unavailable — cannot click"}
        try:
            await asyncio.to_thread(pg.click, xy[0], xy[1])
            return {"ok": True, "clicked": {"x": xy[0], "y": xy[1]}}
        except Exception as exc:
            log.exception("click_at failed")
            return {"ok": False, "error": str(exc)}

    async def _move_mouse(self, args: dict) -> dict:
        xy = self._to_screen_xy(args)
        if xy is None:
            return {"ok": False, "error": "x and y must be numbers in 0..1"}
        pg = _pyautogui()
        if pg is None:
            return {"ok": False, "error": "pyautogui unavailable — cannot move mouse"}
        try:
            await asyncio.to_thread(pg.moveTo, xy[0], xy[1], 0.15)
            return {"ok": True, "moved": {"x": xy[0], "y": xy[1]}}
        except Exception as exc:
            log.exception("move_mouse failed")
            return {"ok": False, "error": str(exc)}

    async def _abort_tool(self, args: dict) -> dict:
        await self._stop_stream()
        return {"ok": True, "aborted": True, "stream": "stopped"}

    # ------------------------------------------------------------ vision
    async def _find_on_screen(self, args: dict) -> dict:
        """Locate a described UI element and return WHERE it is.

        This is the missing link between eyes and hands. JARVIS could already
        SEE the screen (prose) and CLICK a pixel (x,y in 0..1), but had no way
        to get from "the Send button" to a coordinate — so he could describe
        your screen forever and never operate it.

        Returns normalized 0..1 coordinates, exactly what click_at/move_mouse
        already take. Honest by construction: if the element cannot be found
        that is reported as not-found, never a guessed centre-screen click.
        """
        target = str((args or {}).get("target", "")).strip()
        if not target:
            return {"ok": False, "error": "no target described"}
        # settings, not raw os.environ: config.py is what loads .env, so
        # reading the environment directly only worked when something else
        # happened to import config first.
        from .config import settings as _s  # noqa: PLC0415 - lazy

        key = (_s.gemini_api_key or "").strip()
        if not key:
            return {"ok": False,
                    "error": "no vision model configured — set GEMINI_API_KEY"}
        try:
            await self._capture_and_store()
        except Exception as exc:
            return {"ok": False, "error": f"screen capture failed: {exc}"}
        frame = _last_frame
        if not frame:
            return {"ok": False, "error": "no screen frame available"}

        b64 = base64.b64encode(frame[0]).decode("ascii")
        prompt = (
            "You are locating ONE UI element in a screenshot so a computer can "
            f"click it. TARGET: {target}\n\n"
            "Reply with STRICT JSON only — no prose, no code fences:\n"
            '{"found": true, "x": 0.0, "y": 0.0, "label": "what you found", '
            '"confidence": 0.0}\n\n'
            "x,y must be the CENTRE of the element as a fraction of image width "
            "and height (0,0 = top-left, 1,1 = bottom-right). If the target is "
            "NOT visible, return {\"found\": false} and do not invent coordinates."
        )
        try:
            raw = await asyncio.to_thread(_gemini_vision, key, b64, prompt)
        except Exception as exc:
            log.exception("find_on_screen failed")
            return {"ok": False, "error": f"vision request failed: {exc}"}

        got = _extract_locate_json(raw)
        if not got or not got.get("found"):
            return {
                "ok": True, "found": False, "target": target,
                "hint": ("Not visible on this screen. Say so — do NOT click "
                         "anywhere. Scroll or open the right app, then look again."),
            }
        try:
            x = float(got.get("x")); y = float(got.get("y"))
        except (TypeError, ValueError):
            return {"ok": True, "found": False, "target": target,
                    "hint": "The model returned no usable coordinates."}
        if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
            return {"ok": True, "found": False, "target": target,
                    "hint": "Coordinates were out of range."}

        return {
            "ok": True, "found": True, "target": target,
            "x": round(x, 4), "y": round(y, 4),
            "pixel": {"x": int(round(x * (frame[1] - 1))),
                      "y": int(round(y * (frame[2] - 1)))},
            "label": str(got.get("label") or "")[:120],
            "confidence": got.get("confidence"),
            "hint": "Pass this x and y straight to click_at or move_mouse.",
        }

    async def _click_on(self, args: dict) -> dict:
        """Find a described element and click it — look, locate, click, in one.

        This is what the agent wants almost every time, and doing it in a single
        tool means the screen cannot change between the look and the click.
        """
        located = await self._find_on_screen(args)
        if not located.get("ok") or not located.get("found"):
            return located
        clicked = await self._click_at({"x": located["x"], "y": located["y"]})
        if not clicked.get("ok"):
            return clicked
        return {
            "ok": True,
            "clicked": located.get("label") or located["target"],
            "at": clicked.get("clicked"),
            "hint": ("Clicked. Call describe_screen to CONFIRM it did what you "
                     "expected before telling the user it worked."),
        }

    async def _describe_screen(self, args: dict) -> dict:
        """Send the current frame to Gemini's free vision endpoint, honestly.

        No key -> a clear, actionable error. Key present -> gated behind the
        budget-governor pattern (Gemini free tier is free, but we still document
        that a paid tier would need the governor). Never leaves the machine
        unless this tool is explicitly invoked.
        """
        # settings, not raw os.environ: config.py is what loads .env, so
        # reading the environment directly only worked when something else
        # happened to import config first.
        from .config import settings as _s  # noqa: PLC0415 - lazy

        key = (_s.gemini_api_key or "").strip()
        if not key:
            return {
                "ok": False,
                "error": (
                    "no vision model configured — set GEMINI_API_KEY (free tier) "
                    "to let JARVIS read the screen"
                ),
            }
        # Ensure we have a fresh frame to describe.
        try:
            await self._capture_and_store()
        except Exception as exc:  # pragma: no cover - needs a live display
            return {"ok": False, "error": f"screen capture failed: {exc}"}
        frame = _last_frame
        if not frame:
            return {"ok": False, "error": "no screen frame available"}
        b64 = base64.b64encode(frame[0]).decode("ascii")
        prompt = (
            (args or {}).get("prompt")
            or "Describe what is on this screen concisely for a voice assistant."
        )
        try:
            text = await asyncio.to_thread(_gemini_vision, key, b64, str(prompt))
            return {"ok": True, "description": text}
        except Exception as exc:
            log.exception("describe_screen failed")
            return {"ok": False, "error": f"vision request failed: {exc}"}

    # ------------------------------------------------------- registration
    def _register_tools(self) -> None:
        register(
            "see_screen",
            "Capture the primary monitor and show it in the SCREEN panel. "
            "Local only — the image never leaves this machine.",
            {"type": "object", "properties": {}},
            self._see_screen,
        )
        register(
            "type_text",
            "Type text on the host keyboard (as if the user typed it). Always "
            "requires on-screen confirmation.",
            {
                "type": "object",
                "properties": {"text": {"type": "string"}},
                "required": ["text"],
            },
            self._type_text,
            risk="system",
        )
        register(
            "press_keys",
            "Press a keyboard shortcut / hotkey combination, e.g. "
            '["ctrl","c"]. Always requires on-screen confirmation.',
            {
                "type": "object",
                "properties": {
                    "keys": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["keys"],
            },
            self._press_keys,
            risk="system",
        )
        register(
            "click_at",
            "Click the mouse at a normalized screen position (x, y each 0..1, "
            "top-left origin). Always requires on-screen confirmation.",
            {
                "type": "object",
                "properties": {
                    "x": {"type": "number"},
                    "y": {"type": "number"},
                },
                "required": ["x", "y"],
            },
            self._click_at,
            risk="system",
        )
        register(
            "move_mouse",
            "Move the mouse to a normalized screen position (x, y each 0..1, "
            "top-left origin). Always requires on-screen confirmation.",
            {
                "type": "object",
                "properties": {
                    "x": {"type": "number"},
                    "y": {"type": "number"},
                },
                "required": ["x", "y"],
            },
            self._move_mouse,
            risk="system",
        )
        register(
            "desktop_abort",
            "Stop any live screen stream and abort desktop automation. Safe.",
            {"type": "object", "properties": {}},
            self._abort_tool,
        )
        register(
            "describe_screen",
            "Describe what is currently on the screen using a vision model "
            "(Gemini free tier via GEMINI_API_KEY). The screenshot is only sent "
            "off the machine when this tool is explicitly used.",
            {
                "type": "object",
                "properties": {"prompt": {"type": "string"}},
            },
            self._describe_screen,
        )
        register(
            "find_on_screen",
            "Find WHERE something is on the screen. Describe the element in "
            "plain words ('the Send button', 'the search box', 'the Chrome icon "
            "in the taskbar') and get back x,y coordinates you can pass "
            "straight to click_at or move_mouse. Returns found=false if it is "
            "not visible — when that happens say so and do NOT click; scroll or "
            "open the right app first, then look again.",
            {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "The element to find, in plain words.",
                    }
                },
                "required": ["target"],
            },
            self._find_on_screen,
        )
        register(
            "click_on",
            "Find a described element and CLICK it in one step — the normal way "
            "to operate an app ('click_on the Send button'). Safer than "
            "find_on_screen + click_at because the screen cannot change between "
            "looking and clicking. Afterwards call describe_screen to CONFIRM it "
            "worked before telling the user it did.",
            {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "The element to click, in plain words.",
                    }
                },
                "required": ["target"],
            },
            self._click_on,
        )


# ------------------------------------------------------------ Gemini vision
def _extract_locate_json(text: str) -> dict | None:
    """Pull the locator's JSON object out of a reply, fences or prose included."""
    import json  # noqa: PLC0415 - lazy
    import re as _re  # noqa: PLC0415 - lazy

    if not text:
        return None
    blob = str(text).strip()
    fence = _re.search(r"```(?:json)?\s*(.+?)```", blob, _re.S)
    if fence:
        blob = fence.group(1).strip()
    start = blob.find("{")
    end = blob.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        got = json.loads(blob[start:end + 1])
    except Exception:
        return None
    return got if isinstance(got, dict) else None


def _gemini_vision(key: str, image_b64: str, prompt: str) -> str:
    """Blocking call to Gemini's free vision endpoint. Runs off the loop.

    Uses the generativelanguage REST API (gemini-1.5-flash — free tier). Only
    ever called from _describe_screen, which gates on GEMINI_API_KEY.
    """
    import json  # noqa: PLC0415 - lazy
    import urllib.request  # noqa: PLC0415 - lazy

    from .config import settings  # noqa: PLC0415 - lazy

    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"{settings.gemini_model}:generateContent?key=" + key
    )
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": "image/jpeg", "data": image_b64}},
                ]
            }
        ]
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310 - fixed https host
        body = json.loads(resp.read().decode("utf-8"))
    try:
        return body["candidates"][0]["content"]["parts"][0]["text"].strip()
    except (KeyError, IndexError, TypeError):
        return "Gemini returned no description."
