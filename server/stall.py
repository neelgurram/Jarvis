"""Holding lines — the thing that removes dead air.

Streaming got time-to-first-sentence down, but it can only ever be as fast as
the model's first token, and that varies wildly: 0.7s from Groq, 2.6s from
Gemini, and worse from a reasoning model that thinks at length before writing
anything visible. The gap that remains is silence, and silence is what makes an
assistant feel broken rather than busy.

So: if the answer has not started within a short window, say something short
first. "One moment, sir." Then the real answer follows.

The design point that matters is that this is DEFERRED AND CANCELLABLE, not
unconditional. Plenty of turns are answered from rules in single-digit
milliseconds, and prefixing those with "let me think" would be worse than the
silence — the assistant would be talking over itself about work it never did.
The filler is armed, and the first real output cancels it. If he is fast, you
never hear it; if he is slow, you never wait in silence.
"""
from __future__ import annotations

import asyncio
import logging
import random

log = logging.getLogger("jarvis.stall")

# How long the answer gets to start before a holding line is worth saying.
# Under this, silence reads as immediacy; over it, as a hang. Measured against
# the real providers: Groq usually beats it, Gemini usually does not.
DELAY_S = 0.55

# Short, neutral, and true regardless of what was asked. Nothing here promises
# an action ("right away, sir") because the turn might be a plain question, and
# nothing implies difficulty, because most of them are not.
PHRASES = (
    "One moment, sir.",
    "Let me have a look.",
    "Checking now.",
    "Give me a second, sir.",
    "Working on it.",
    "Just a moment.",
)


class StallFiller:
    """Says a holding line if the real answer is slow, and nothing if it is not.

    One per turn. `arm()` starts the clock, `cancel()` stops it — whichever
    comes first wins, and cancelling after it has already spoken is harmless.
    """

    def __init__(self, publish, delay: float = DELAY_S,
                 phrases: tuple[str, ...] = PHRASES) -> None:
        self._publish = publish
        self._delay = delay
        self._phrases = phrases
        self._task: asyncio.Task | None = None
        self._fired = False
        self._last = ""

    @property
    def fired(self) -> bool:
        return self._fired

    def arm(self) -> None:
        """Start the clock for a new turn.

        Re-arming has to RESET rather than no-op. One filler is shared across
        every turn, and after it fires its task stays set — an early return on
        "already armed" meant it worked exactly once and then went quiet for
        the rest of the session.
        """
        self.cancel()
        self._fired = False
        try:
            self._task = asyncio.get_running_loop().create_task(self._run())
        except RuntimeError:                      # no loop — nothing to arm
            self._task = None

    def cancel(self) -> None:
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()

    async def _run(self) -> None:
        try:
            await asyncio.sleep(self._delay)
        except asyncio.CancelledError:
            return
        line = self._pick()
        self._fired = True
        try:
            # Goes out on chat.say so it is spoken through exactly the same path
            # as a real sentence and queues ahead of the answer. `filler` marks
            # it as pacing rather than content: it must not reach memory, the
            # conversation log, or the text of the reply.
            await self._publish("chat.say", {"text": line, "filler": True})
        except Exception:
            log.exception("stall filler failed to publish")

    def _pick(self) -> str:
        """Never the same line twice running — that is what makes a stock
        phrase start sounding like a recording."""
        options = [p for p in self._phrases if p != self._last] or list(self._phrases)
        self._last = random.choice(options)
        return self._last


def install(bus, delay: float = DELAY_S) -> "StallFiller":
    """Wire the holding line to the bus. Returns the shared filler.

    The clock starts on `chat.user` — the moment the request lands — NOT on
    `chat.thinking`. Thinking is published well into dispatch, after intent
    classification and engine routing, which measured 1.8s on its own: the
    filler then fired 2408ms into a turn whose answer arrived at 2415ms, seven
    milliseconds later. Timing a "please wait" against the wrong start makes it
    land on top of the thing it was supposed to cover.

    chat.say / chat.reply / chat.ack cover every way he can begin answering, so
    driving cancellation off those means no route can be forgotten and adding a
    new one needs no change here.
    """
    filler = StallFiller(bus.publish, delay=delay)

    async def _on_thinking(topic, data):
        filler.arm()

    async def _on_output(topic, data):
        # A filler cancelling itself would defeat the point.
        if not (data or {}).get("filler"):
            filler.cancel()

    bus.subscribe("chat.user", _on_thinking)
    for topic in ("chat.say", "chat.reply", "chat.ack"):
        bus.subscribe(topic, _on_output)
    return filler
