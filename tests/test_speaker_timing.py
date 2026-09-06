"""When does "speaking" end?

The microphone policy is "only the wake word can interrupt him while he
speaks", so `speaking` has to mean the room is still not quiet. It used to mean
"the last chunk has been handed to a buffer" — a buffer holding about a second
of audio — and the mic opened into that second and heard him.

The speaker's queue and timing logic is tested here with a fake voice and a fake
player: no model, no sound card, no sleeping. What is pinned is the ORDER of
things, because the bug was an ordering bug.
"""
from __future__ import annotations

import threading
import time

import numpy as np
import pytest

from server.voice.speaker import PiperSpeaker


class _Bus:
    def __init__(self):
        self.events: list[tuple[str, dict]] = []
        self.lock = threading.Lock()
        self.speaker = None          # set by the fixture once the speaker exists

    def publish_threadsafe(self, topic, data=None):
        # Snapshot the flag AT PUBLISH TIME. The pipeline's mic loop reads it
        # continuously, so what matters is its value at each moment — a flag
        # that drops and is re-raised a microsecond later is a gap the mic can
        # fall into, and only a snapshot taken in that gap can see it.
        with self.lock:
            entry = dict(data or {})
            if self.speaker is not None:
                entry["_speaking"] = self.speaker.speaking
            self.events.append((topic, entry))

    def of(self, topic):
        with self.lock:
            return [d for t, d in self.events if t == topic]


class _Chunk:
    def __init__(self, n):
        self.audio_int16_bytes = np.zeros(n, dtype=np.int16).tobytes()


class _Voice:
    """Yields a fixed amount of silence per sentence, instantly."""

    class config:
        sample_rate = 22050

    def synthesize(self, sentence, syn_config=None):
        yield _Chunk(4096)


class _Player:
    """Records the order of calls INTO the shared event log, so 'drain happened
    before speaking_end' is a single ordered list, not two clocks."""

    def __init__(self, bus):
        self.bus = bus
        self.writes = 0
        self.speaker = None          # set by the fixture once the speaker exists

    def write(self, pcm):
        self.writes += 1

    def drain(self):
        # The moment that matters: the tail of his sentence is still coming out
        # of the speakers. If the flag is already down here, the mic is open.
        busy = bool(self.speaker and self.speaker.speaking)
        self.bus.publish_threadsafe("player.drain", {"speaking": busy})

    def flush(self):
        self.bus.publish_threadsafe("player.flush", {})

    def close(self):
        pass


@pytest.fixture
def rig():
    bus = _Bus()
    player = _Player(bus)
    sp = PiperSpeaker(bus, None, "fake", voice=_Voice(),
                      player_factory=lambda: player)
    player.speaker = sp
    bus.speaker = sp
    yield sp, bus, player
    sp.shutdown()


def _wait_for(pred, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.005)
    return False


def _order(bus):
    with bus.lock:
        return [t for t, _ in bus.events if t in ("voice.speaking_start",
                                                   "voice.speaking_end",
                                                   "player.drain",
                                                   "player.flush")]


# ------------------------------------------------------------------ the bug
def test_speaking_ends_only_after_the_player_has_drained(rig):
    sp, bus, _p = rig
    sp.speak("One moment, sir.", final=True)
    assert _wait_for(lambda: bus.of("voice.speaking_end"))
    order = _order(bus)
    assert order.index("player.drain") < order.index("voice.speaking_end"), order
    # ...and he still counted as speaking WHILE the drain waited. Dropping the
    # flag first and draining second keeps the event order and reopens the bug.
    assert bus.of("player.drain")[0]["speaking"] is True
    assert sp.speaking is False


def test_busy_from_the_moment_something_is_queued(rig):
    """Between "queued" and "dequeued" the worker has not set the flag yet.
    The mic must not see an idle speaker that is about to not be."""
    sp, _bus, _p = rig
    sp.speak("Right away.", final=False)
    assert sp.speaking is True


def test_a_streamed_reply_stays_busy_between_sentences(rig):
    """Sentence two is queued before sentence one finishes — as it is when the
    model streams faster than Piper talks. The flag must not drop in between,
    and the player must not be drained in between either, or the next
    sentence's synthesis cannot overlap this one's playback."""
    sp, bus, _p = rig
    sp.speak("First sentence here.", final=False)
    sp.speak("Second sentence here.", final=False)
    sp.speak("", final=True)
    assert _wait_for(lambda: len(bus.of("voice.speaking_end")) == 3)
    order = _order(bus)
    # exactly one drain, and it comes last of all
    assert order.count("player.drain") == 1
    assert order[-2:] == ["player.drain", "voice.speaking_end"], order
    ends = bus.of("voice.speaking_end")
    assert [e["final"] for e in ends] == [False, False, True]
    # When each fragment's end is announced he must STILL count as speaking if
    # another is queued — the flag only drops with the last one. An
    # unconditional clear passes every ordering check above and fails this.
    assert [e["_speaking"] for e in ends] == [True, True, False], ends
    assert sp.speaking is False


def test_the_empty_final_marker_waits_for_the_previous_tail(rig):
    """The streamed path closes a turn with an empty final utterance. It has
    nothing to play, but it must still wait for what came before it to leave
    the speaker — that is the whole point of it."""
    sp, bus, _p = rig
    sp.speak("Everything is nominal.", final=False)
    sp.speak("", final=True)
    assert _wait_for(lambda: len(bus.of("voice.speaking_end")) == 2)
    order = _order(bus)
    assert "player.drain" in order
    assert order.index("player.drain") < len(order) - 1
    assert bus.of("voice.speaking_end")[-1]["final"] is True


# ---------------------------------------------------------------- barge-in
def test_stop_flushes_the_player_not_just_the_queue(rig):
    """A cut that leaves a second of audio in the buffer is not a cut."""
    sp, bus, _p = rig
    sp.speak("A long line that will be interrupted.", final=True)
    assert _wait_for(lambda: bus.of("voice.speaking_start"))
    sp.stop()
    assert "player.flush" in _order(bus)


# ------------------------------------------------------------------ hooks
def test_every_spoken_line_reaches_the_hook_before_it_is_said(rig):
    sp, _bus, _p = rig
    heard: list[str] = []
    sp.on_speak = heard.append
    sp.speak("Standing by, sir.", final=False)
    sp.speak("", final=True)              # the empty marker is not a line
    assert heard == ["Standing by, sir."]


def test_a_failing_hook_does_not_silence_him(rig):
    sp, bus, _p = rig

    def boom(_text):
        raise RuntimeError("hook fault")

    sp.on_speak = boom
    sp.speak("Still talking.", final=True)
    assert _wait_for(lambda: bus.of("voice.speaking_end"))
