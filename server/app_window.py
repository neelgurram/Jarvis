"""Ambient summon — the wake word raises the display itself (master plan §1:
one unified assistant, all modes opened THROUGH Jarvis).

When "Hey Jarvis" fires and no client window is connected, the host launches
the app window on the Victus. Launch is silent (the user is mid-command — the
wake chirp already confirmed); if the display is still locked after the
exchange, JARVIS asks for the access code out loud.
"""
from __future__ import annotations

import asyncio
import logging
import subprocess
import time

from pathlib import Path

from .config import settings

log = logging.getLogger("jarvis.appwindow")

_URL = "http://localhost:8020/"


def _launch_window() -> None:
    """Open the app window. Full msedge path — `start msedge` silently fails
    on this machine (no App Paths alias). Falls back to the default browser."""
    import os

    for candidate in (
        Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)"))
        / "Microsoft/Edge/Application/msedge.exe",
        Path(os.environ.get("ProgramFiles", "C:/Program Files"))
        / "Microsoft/Edge/Application/msedge.exe",
    ):
        if candidate.exists():
            subprocess.Popen(
                [str(candidate), f"--app={_URL}", "--window-size=1440,900"]
            )
            return
    import webbrowser

    webbrowser.open(_URL)  # plain browser tab — better than nothing


class AppWindowLauncher:
    def __init__(self, bus) -> None:
        self._bus = bus
        self._last_launch = 0.0
        self._last_hint = 0.0
        bus.subscribe("voice.wake", self._on_wake)
        bus.subscribe("ui.summon", self._on_summon)

    async def _on_summon(self, topic, data) -> None:
        """Explicit 'open the display' — always raises a window (10s cooldown),
        even when a lost/hidden one is technically connected."""
        now = time.monotonic()
        if now - self._last_launch < 10:
            return
        self._last_launch = now
        try:
            _launch_window()
            log.info("display summoned by spoken command")
        except Exception:
            log.exception("failed to launch app window")

    async def _on_wake(self, topic, data) -> None:
        from .main import hub

        now = time.monotonic()
        if len(hub.clients) > 0:
            return  # a live, unlocked display exists — nothing to do

        # No unlocked display: whenever we're about to ask for the code, a
        # keypad MUST actually be in front of the user. Locked/hidden/stale
        # windows don't count — launch a fresh one (20s anti-spam only).
        if now - self._last_launch >= 20:
            self._last_launch = now
            try:
                _launch_window()
                log.info("summoning the app window (no unlocked display)")
            except Exception:
                log.exception("failed to launch app window")
                return

        # The access ritual: prompt for the code right after the wake chirp.
        if settings.pin and now - self._last_hint > 15:
            self._last_hint = now
            asyncio.get_running_loop().create_task(self._code_prompt())

    async def _code_prompt(self) -> None:
        """Speak the access prompt once the wake chirp has landed."""
        await asyncio.sleep(1.2)
        from .main import hub

        if len(hub.clients) == 0:
            await self._bus.publish(
                "chat.ack",
                {"text": "Please enter your access code, sir.", "speak": True},
            )
