"""Unified event bus (master plan 4.3).

Every module — voice, hologram, whiteboard, HUD, smart home, lab, memory —
publishes and subscribes here so state and context stay consistent.
Topics use dotted names ("chat.reply", "smarthome.state"). A subscription to
"smarthome.*" receives every smarthome topic; "*" receives everything.
"""
from __future__ import annotations

import asyncio
import fnmatch
import logging
from collections import defaultdict
from typing import Any, Awaitable, Callable

log = logging.getLogger("jarvis.bus")

Handler = Callable[[str, Any], Awaitable[None]]


class EventBus:
    def __init__(self) -> None:
        self._subs: dict[str, list[Handler]] = defaultdict(list)
        self._loop: asyncio.AbstractEventLoop | None = None

    def attach_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        """Capture the running loop so worker threads can publish safely."""
        self._loop = loop

    def subscribe(self, pattern: str, handler: Handler) -> Callable[[], None]:
        self._subs[pattern].append(handler)

        def unsubscribe() -> None:
            try:
                self._subs[pattern].remove(handler)
            except ValueError:
                pass

        return unsubscribe

    async def publish(self, topic: str, data: Any = None) -> None:
        handlers = [
            h
            for pattern, hs in self._subs.items()
            for h in hs
            if fnmatch.fnmatch(topic, pattern)
        ]
        for h in handlers:
            try:
                await h(topic, data)
            except Exception:  # one bad handler must not break the bus
                log.exception("handler failed for topic %s", topic)

    def publish_soon(self, topic: str, data: Any = None) -> None:
        """Fire-and-forget publish from sync code already inside the loop."""
        loop = self._loop or asyncio.get_event_loop()
        loop.create_task(self.publish(topic, data))

    def publish_threadsafe(self, topic: str, data: Any = None) -> None:
        """Publish from a non-asyncio worker thread (voice pipeline, audio I/O).

        Safe on Py3.12 where get_event_loop() raises outside the main thread;
        requires attach_loop() to have been called at startup.
        """
        if self._loop is None:
            log.warning("publish_threadsafe before attach_loop: %s dropped", topic)
            return
        asyncio.run_coroutine_threadsafe(self.publish(topic, data), self._loop)


bus = EventBus()
