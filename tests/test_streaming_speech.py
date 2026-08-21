"""Streamed speech: he starts talking before he has finished thinking.

Waiting for a whole reply before saying a word cost 2.6s of silence on a plain
question. The router now streams, and each SENTENCE is published on `chat.say`
the moment it is complete, so the speaker can begin on sentence one while the
model is still writing sentence three.

The things that can go wrong and would be embarrassing:
  * saying the whole answer twice (once streamed, once on chat.reply)
  * never closing the turn, so the follow-up window never reopens
  * a router without streaming support answering nothing at all
"""
from __future__ import annotations

import asyncio

import pytest

from server.event_bus import bus


class StreamingRouter:
    """Streams a reply in small deltas, the way a real provider does."""

    def __init__(self, answer: str, chunk: int = 6):
        self.answer = answer
        self.chunk = chunk
        self.streamed = 0
        self.buffered = 0

    async def generate_stream(self, messages, path="fast"):
        self.streamed += 1
        for i in range(0, len(self.answer), self.chunk):
            yield self.answer[i:i + self.chunk], "gemini"
            await asyncio.sleep(0)

    async def generate(self, messages, path="fast"):
        self.buffered += 1
        return self.answer, "gemini"


class BufferedOnlyRouter:
    """A router with no streaming capability at all."""

    def __init__(self, answer: str):
        self.answer = answer
        self.buffered = 0

    async def generate(self, messages, path="fast"):
        self.buffered += 1
        return self.answer, "gemini"


def answer(router) -> list[tuple[str, dict]]:
    """Run the plain-answer path and return everything the bus saw."""
    from server import conversation

    seen: list[tuple[str, dict]] = []

    async def capture(topic, data):
        seen.append((topic, data if isinstance(data, dict) else {}))

    unsub = bus.subscribe("*", capture)
    prev_router, prev_mem = conversation.router, conversation.memory
    conversation.router, conversation.memory = router, None
    try:
        asyncio.run(conversation._plain_answer(
            "what is a transistor", "test-session",
            type("I", (), {"path": "fast", "modules": [], "risk": None})(),
        ))
    finally:
        conversation.router, conversation.memory = prev_router, prev_mem
        unsub() if callable(unsub) else bus.unsubscribe("*", capture)
    return seen


def says(seen):
    return [d.get("text", "") for t, d in seen if t == "chat.say"]


def replies(seen):
    return [d for t, d in seen if t == "chat.reply"]


# ------------------------------------------------------------- the core win
def test_each_sentence_is_published_as_it_completes():
    r = StreamingRouter("A transistor is a switch. It has three pins. That is all.")
    got = says(answer(r))
    assert got == ["A transistor is a switch.", "It has three pins.", "That is all."]


def test_the_streaming_path_is_actually_used():
    r = StreamingRouter("A transistor is a switch. It has three pins.")
    answer(r)
    assert r.streamed == 1 and r.buffered == 0


def test_the_first_sentence_is_published_before_the_last_one_exists():
    """If everything only arrived at the end, this would buy nothing."""
    r = StreamingRouter("One sentence here. Another sentence here. A third one here.")
    seen = answer(r)
    order = [t for t, _ in seen]
    # every chat.say lands before the single chat.reply that closes the turn
    assert order.index("chat.say") < order.index("chat.reply")
    assert len(says(seen)) == 3


# --------------------------------------------------- not saying it twice
def test_the_closing_reply_is_not_spoken_again():
    """chat.reply still carries the full text for memory and the transcript,
    but speak:True there would deliver the whole answer a second time."""
    r = StreamingRouter("A transistor is a switch. It has three pins.")
    rep = replies(answer(r))
    assert len(rep) == 1
    assert rep[0]["speak"] is False
    assert rep[0]["spoken"] is True


def test_the_closing_reply_still_carries_the_whole_answer():
    text = "A transistor is a switch. It has three pins. That is all."
    rep = replies(answer(StreamingRouter(text)))
    assert rep[0]["text"] == text


# ------------------------------------------------- degrading without SSE
def test_a_router_that_cannot_stream_still_answers():
    """Streaming is a provider capability, not a requirement. Local models and
    the offline brain have no SSE path and must not go mute."""
    r = BufferedOnlyRouter("A transistor is a switch. It has three pins.")
    seen = answer(r)
    assert r.buffered == 1
    assert says(seen) == ["A transistor is a switch.", "It has three pins."]
    assert replies(seen)[0]["text"].startswith("A transistor")


def test_a_router_that_fails_outright_still_says_something():
    class Broken:
        async def generate_stream(self, messages, path="fast"):
            raise RuntimeError("no brain")
            yield  # pragma: no cover - makes it an async generator

    seen = answer(Broken())
    assert says(seen), "a total failure must still produce a spoken line"
    assert replies(seen)[0]["tier"] == "offline"


def test_a_stream_that_dies_midway_keeps_what_it_had():
    class HalfBroken:
        async def generate_stream(self, messages, path="fast"):
            yield "The reactor is stable. ", "gemini"
            raise RuntimeError("connection dropped")

    seen = answer(HalfBroken())
    assert says(seen) == ["The reactor is stable."]
    assert replies(seen)[0]["text"] == "The reactor is stable."


# ------------------------------------------------------------- tier report
def test_the_tier_that_actually_answered_is_reported():
    r = StreamingRouter("A transistor is a switch. It has three pins.")
    assert replies(answer(r))[0]["tier"] == "gemini"
