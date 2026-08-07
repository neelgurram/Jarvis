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

        if hub.sockets > 0:
            # A window is connected but locked (or a stale pre-update window).
            # Don't stack more windows — tell the user what's needed.
            if settings.pin and now - self._last_hint > 30:
                self._last_hint = now
                await self._bus.publish(
                    "chat.ack",
                    {"text": "The display is waiting for your access code, sir.",
                     "speak": True},
                )
            return

        if now - self._last_launch < 60:
            return
        self._last_launch = now
        try:
            _launch_window()
            log.info("wake with no display connected — summoning the app window")
        except Exception:
            log.exception("failed to launch app window")
            return
        if settings.pin:
            asyncio.get_running_loop().create_task(self._code_hint())

    async def _code_hint(self) -> None:
        """If nobody unlocked the display shortly after summoning, say why."""
        await asyncio.sleep(8)
        from .main import hub

        if len(hub.clients) == 0 and hub.sockets > 0:
            await self._bus.publish(
                "chat.ack",
                {"text": "The display is waiting for your access code, sir.",
                 "speak": True},
            )
