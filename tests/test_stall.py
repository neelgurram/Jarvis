"""Holding lines: the thing that removes dead air without adding noise.

Streaming can only ever be as fast as the model's first token, and that varies
from 0.7s to several seconds. The remaining gap is silence. But a holding line
on a turn that was answered in six milliseconds is worse than the silence — he
would be talking over himself about work he never did. So the whole feature is
"deferred, and cancelled by the first real output".
"""
from __future__ import annotations

import asyncio

from server.stall import PHRASES, StallFiller


def run(coro):
    return asyncio.run(coro)


class Recorder:
    def __init__(self):
        self.sent: list[tuple[str, dict]] = []

    async def __call__(self, topic, data):
        self.sent.append((topic, data))

    @property
    def texts(self):
        return [d.get("text") for _t, d in self.sent]


# --------------------------------------------------------------- it fires
def test_a_slow_answer_gets_a_holding_line():
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.02)
        f.arm()
        await asyncio.sleep(0.12)          # the answer never starts
        return f

    f = run(go())
    assert f.fired
    assert rec.texts and rec.texts[0] in PHRASES


def test_the_holding_line_is_marked_as_filler():
    """It is pacing, not content: it must not reach memory, the log, or the
    text of the reply."""
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.02)
        f.arm()
        await asyncio.sleep(0.12)

    run(go())
    assert rec.sent[0][0] == "chat.say"
    assert rec.sent[0][1]["filler"] is True


# ------------------------------------------------------------ it stays quiet
def test_a_fast_answer_gets_no_holding_line():
    """The important half. Plenty of turns are answered from rules in single
    digit milliseconds."""
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.20)
        f.arm()
        await asyncio.sleep(0.01)          # the answer starts almost at once
        f.cancel()
        await asyncio.sleep(0.30)          # well past when it would have fired
        return f

    f = run(go())
    assert not f.fired
    assert rec.sent == []


def test_cancelling_before_arming_is_harmless():
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.02)
        f.cancel()
        await asyncio.sleep(0.05)

    run(go())
    assert rec.sent == []


# ------------------------------------------------------- reuse across turns
def test_it_still_fires_on_a_later_turn_after_firing_once():
    """One filler is shared across every turn. If arming were a no-op while a
    previous task still existed, this would work once and then go silent for
    the rest of the session."""
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.02)
        f.arm()
        await asyncio.sleep(0.10)          # turn one: fires
        f.arm()
        await asyncio.sleep(0.10)          # turn two: must fire again
        return f

    run(go())
    assert len(rec.sent) == 2


def test_it_still_fires_on_a_later_turn_after_being_cancelled():
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.05)
        f.arm()
        f.cancel()                          # turn one: fast, stays quiet
        await asyncio.sleep(0.10)
        f.arm()
        await asyncio.sleep(0.15)           # turn two: slow, must speak
        return f

    run(go())
    assert len(rec.sent) == 1


def test_re_arming_restarts_the_clock():
    """A new turn should get a full window, not inherit the old one's."""
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.15)
        f.arm()
        await asyncio.sleep(0.10)           # 100ms into turn one
        f.arm()                             # turn two starts here
        await asyncio.sleep(0.10)           # only 100ms into turn two
        return f

    f = run(go())
    assert not f.fired, "the second turn inherited the first turn's clock"


# ------------------------------------------------------------------ variety
def test_it_does_not_repeat_itself_back_to_back():
    """A stock phrase that repeats starts sounding like a recording."""
    rec = Recorder()

    async def go():
        f = StallFiller(rec, delay=0.01)
        for _ in range(8):
            f.arm()
            await asyncio.sleep(0.05)

    run(go())
    texts = rec.texts
    assert len(texts) == 8
    assert all(a != b for a, b in zip(texts, texts[1:])), texts


def test_a_publish_failure_does_not_escape():
    async def boom(topic, data):
        raise RuntimeError("bus down")

    async def go():
        f = StallFiller(boom, delay=0.01)
        f.arm()
        await asyncio.sleep(0.08)
        return f

    assert run(go()).fired          # it tried, and the failure stayed contained
