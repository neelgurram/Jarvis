"""Piper playback engine — JARVIS's actual voice (master plan Phase 23).

Holds a loaded PiperVoice in-process (the CLI path reloads the 60 MB model per
call — too slow for conversation). Synthesizes sentence-by-sentence so audio
starts while later sentences are still rendering, streams PCM to the speakers,
and publishes a real RMS envelope as `voice.level` at ~20 Hz so the client orb
deforms to the genuine amplitude of his voice.

Interruption: `stop()` sets a flag checked per ~46 ms chunk — barge-in halts
audio in under 50 ms and flushes anything queued.

WHEN "SPEAKING" ENDS. The mic policy is "only the wake word can interrupt him
while he speaks", so `speaking` has to mean the room is actually not quiet yet —
not that the last chunk has been handed to a buffer. The player holds about a
second of audio after write() returns; clearing the flag at that point opened
the microphone into the tail of his own sentence, which Whisper transcribed and
the conversation dispatched as a command. "moment. Sir.", "working on it.",
"the next step." — every one of those was him answering himself, and every one
cost a model call. So: the flag stays up while anything is queued, and drops
only once the player reports it has drained.
"""
from __future__ import annotations

import logging
import queue
import re
import threading
import time
from pathlib import Path

import numpy as np

log = logging.getLogger("jarvis.voice.speaker")

try:
    from piper import PiperVoice

    AVAILABLE = True
    _import_error = ""
except Exception as e:  # pragma: no cover - import guard
    AVAILABLE = False
    _import_error = str(e)

from . import audio_io

_SENTENCE_RE = re.compile(r"(?<=[.!?])\s+")
CHUNK = 1024               # samples per playback write (~46 ms @ 22.05 kHz)
LEVEL_INTERVAL = 0.05      # 20 Hz orb feed
RMS_FULL_SCALE = 6000.0    # int16 RMS that maps to level 1.0 (tuned for Piper)


def find_voice(voices_dir: Path, name: str) -> Path | None:
    for candidate in (voices_dir / f"{name}.onnx", *voices_dir.glob(f"**/{name}.onnx")):
        if candidate.exists():
            return candidate
    return None


class PiperSpeaker:
    def __init__(self, bus, voices_dir: Path, voice_name: str, output_device: str = "",
                 *, voice=None, player_factory=None) -> None:
        """`voice` and `player_factory` exist so the queue/timing logic can be
        tested without a 60 MB model and a sound card. Production passes neither."""
        if voice is None:
            if not AVAILABLE:
                raise RuntimeError(f"piper unavailable: {_import_error}")
            voice_path = find_voice(voices_dir, voice_name)
            if voice_path is None:
                raise RuntimeError(
                    f"Piper voice {voice_name!r} not found in {voices_dir}. "
                    f"Download with: cd {voices_dir} && python -m piper.download_voices {voice_name}"
                )
            voice = PiperVoice.load(str(voice_path))
        self._bus = bus
        self._voice = voice
        self._samplerate = int(self._voice.config.sample_rate)
        # Speaking pace (Phase 23 naturalness): length_scale = 1/speed.
        self._syn_config = None
        try:
            from piper import SynthesisConfig

            from ..config import settings

            self._syn_config = SynthesisConfig(
                length_scale=1.0 / max(0.5, settings.voice_speed)
            )
        except Exception:
            log.info("SynthesisConfig unavailable — default Piper pacing")
        self._output_device = output_device
        self._player_factory = player_factory or (
            lambda: audio_io.Player(self._samplerate, self._output_device))
        self._player = None
        self._queue: queue.Queue = queue.Queue()
        self._stop_flag = threading.Event()
        self._speaking = threading.Event()
        # Told every line as it is queued. The pipeline hangs its echo guard
        # here so nothing he says can come back through the microphone as a
        # command — whichever of the several speak() callers said it.
        self.on_speak = None
        self._thread = threading.Thread(
            target=self._worker, name="voice-speaker", daemon=True
        )
        self._thread.start()
        log.info("Piper voice %s loaded (%d Hz)", voice_name, self._samplerate)

    # ------------------------------------------------------------- public API
    @property
    def speaking(self) -> bool:
        return self._speaking.is_set()

    def speak(self, text: str, final: bool = True) -> None:
        from ..persona import speech_normalize  # avoid import cycle at module load

        text = speech_normalize(text)
        if text and self.on_speak is not None:
            try:
                self.on_speak(text)
            except Exception:
                log.exception("on_speak hook failed")
        # An EMPTY final utterance is allowed and meaningful: it closes a turn
        # that was streamed sentence by sentence. Every streamed fragment is
        # queued final=False so it does not re-arm the follow-up window
        # mid-reply, which leaves nothing to signal the end — this is that
        # signal. It renders no audio and simply publishes speaking_end.
        if text or final:
            # Mark busy the moment there is something to say, not when the
            # worker gets round to it: between "queued" and "dequeued" the mic
            # would otherwise see a speaker that is idle and about to not be.
            self._speaking.set()
            self._queue.put((text, final))

    def stop(self) -> None:
        """Barge-in: halt current audio and flush everything queued."""
        self._stop_flag.set()
        try:
            while True:
                self._queue.get_nowait()
        except queue.Empty:
            pass
        player = self._player
        if player is not None:
            try:
                player.flush()
            except Exception:
                log.exception("player flush failed")

    def shutdown(self) -> None:
        self.stop()
        self._queue.put(None)

    # ---------------------------------------------------------------- worker
    def _worker(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                break
            text, final = item
            self._stop_flag.clear()
            self._speaking.set()
            self._bus.publish_threadsafe("voice.speaking_start", {"final": final})
            interrupted = False
            try:
                if self._player is None:
                    self._player = self._player_factory()
                interrupted = self._render_and_play(text, self._player)
            except Exception:
                log.exception("speaker fault — dropping utterance")
                try:
                    if self._player:
                        self._player.close()
                except Exception:
                    pass
                self._player = None
            finally:
                # Still busy if another line is already waiting: synthesis of
                # the next sentence overlaps playback of this one, and the mic
                # must not see a gap between them. Only when nothing else is
                # queued do we wait for the room to actually go quiet.
                more = not self._queue.empty()
                if not more and not interrupted and self._player is not None:
                    try:
                        self._player.drain()
                    except Exception:
                        log.exception("player drain failed")
                if not more:
                    self._speaking.clear()
                self._bus.publish_threadsafe(
                    "voice.speaking_end", {"interrupted": interrupted, "final": final}
                )
                self._bus.publish_threadsafe("voice.level", {"level": 0.0})
        if self._player:
            self._player.close()

    def _render_and_play(self, text: str, player) -> bool:
        """Sentence-streamed synthesis + playback. Returns True if interrupted."""
        last_level = 0.0
        for sentence in _SENTENCE_RE.split(text):
            if not sentence.strip():
                continue
            if self._stop_flag.is_set():
                return True
            for pcm in self._synthesize(sentence.strip()):
                for i in range(0, len(pcm), CHUNK):
                    if self._stop_flag.is_set():
                        return True
                    chunk = pcm[i : i + CHUNK]
                    player.write(chunk)
                    now = time.monotonic()
                    if now - last_level >= LEVEL_INTERVAL:
                        rms = float(np.sqrt(np.mean(chunk.astype(np.float64) ** 2)))
                        self._bus.publish_threadsafe(
                            "voice.level",
                            {
                                "level": min(1.0, rms / RMS_FULL_SCALE),
                                "bands": self._bands(chunk),
                            },
                        )
                        last_level = now
        return False

    def _bands(self, chunk) -> list:
        """Bass / mid / treble energy 0..1 for the orb.

        The client only ever had a single RMS scalar, so every band of the orb
        moved together — one blob pulsing. A 1024-point rFFT per 50 ms chunk is
        free at this rate and gives his actual voice spectrum: fundamentals
        swell the core, formants drive the filaments, sibilance sparkles.
        """
        try:
            n = len(chunk)
            if n < 64:
                return [0.0, 0.0, 0.0]
            spec = np.abs(np.fft.rfft(chunk.astype(np.float32) * np.hanning(n)))
            hz = self._samplerate / n  # width of one bin
            def energy(lo: float, hi: float) -> float:
                a, b = int(lo / hz), min(int(hi / hz), len(spec) - 1)
                if b <= a:
                    return 0.0
                return float(spec[a:b].mean())
            scale = RMS_FULL_SCALE * 0.20
            return [
                min(1.0, energy(60, 320) / scale),
                min(1.0, energy(320, 2200) / (scale * 0.6)),
                min(1.0, energy(2200, 8000) / (scale * 0.25)),
            ]
        except Exception:
            return [0.0, 0.0, 0.0]

    def _synthesize(self, sentence: str):
        """Yield int16 numpy arrays; supports piper 1.3 and 1.2 APIs."""
        try:  # piper >= 1.3: synthesize() yields AudioChunk objects
            gen = (
                self._voice.synthesize(sentence, syn_config=self._syn_config)
                if self._syn_config is not None
                else self._voice.synthesize(sentence)
            )
            for chunk in gen:
                yield np.frombuffer(chunk.audio_int16_bytes, dtype=np.int16)
            return
        except AttributeError:
            pass
        except TypeError:  # older synthesize() without syn_config kwarg
            for chunk in self._voice.synthesize(sentence):
                yield np.frombuffer(chunk.audio_int16_bytes, dtype=np.int16)
            return
        for raw in self._voice.synthesize_stream_raw(sentence):  # piper 1.2
            yield np.frombuffer(raw, dtype=np.int16)
