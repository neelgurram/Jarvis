"""Silero VAD + utterance endpointer (master plan Phase 1/2).

pysilero-vad bundles the 2 MB silero ONNX model and needs only onnxruntime —
deliberately avoiding the 2.5 GB torch pull of the upstream package.
Frames are exactly 512 samples @ 16 kHz, matching audio_io.FRAME_SAMPLES.
"""
from __future__ import annotations

import collections
import logging

log = logging.getLogger("jarvis.voice.vad")

try:
    import numpy as np
    from pysilero_vad import SileroVoiceActivityDetector

    AVAILABLE = True
    _import_error = ""
except Exception as e:  # pragma: no cover - import guard
    AVAILABLE = False
    _import_error = str(e)

FRAME_MS = 32  # 512 samples @ 16 kHz


class Endpointer:
    """Turns a frame stream into complete utterances.

    Keeps a pre-roll ring buffer so the first word isn't clipped; speech starts
    after `start_frames` consecutive voiced frames and ends after
    `end_silence_ms` of silence (or the max-utterance cap).
    """

    def __init__(
        self,
        threshold: float = 0.5,
        start_frames: int = 3,
        end_silence_ms: int = 700,
        max_utterance_s: float = 15.0,
        pre_roll_ms: int = 300,
    ) -> None:
        if not AVAILABLE:
            raise RuntimeError(f"pysilero-vad unavailable: {_import_error}")
        self._vad = SileroVoiceActivityDetector()
        self.threshold = threshold
        self.start_frames = start_frames
        self.end_silence_frames = max(1, end_silence_ms // FRAME_MS)
        self.max_frames = int(max_utterance_s * 1000 / FRAME_MS)
        self._pre_roll: collections.deque = collections.deque(
            maxlen=max(1, pre_roll_ms // FRAME_MS)
        )
        self._collecting = False
        self._voiced_run = 0
        self._silence_run = 0
        self._frames: list = []

    def probability(self, frame: "np.ndarray") -> float:
        return float(self._vad(frame.tobytes()))

    def feed(self, frame: "np.ndarray") -> "np.ndarray | None":
        """Feed one 512-sample int16 frame; returns utterance PCM when complete."""
        voiced = self.probability(frame) >= self.threshold

        if not self._collecting:
            self._pre_roll.append(frame)
            self._voiced_run = self._voiced_run + 1 if voiced else 0
            if self._voiced_run >= self.start_frames:
                self._collecting = True
                self._frames = list(self._pre_roll)
                self._silence_run = 0
            return None

        self._frames.append(frame)
        self._silence_run = 0 if voiced else self._silence_run + 1

        if (
            self._silence_run >= self.end_silence_frames
            or len(self._frames) >= self.max_frames
        ):
            utterance = np.concatenate(self._frames)
            self.reset()
            # Require some real speech content (> 400 ms including pre-roll).
            if len(utterance) < 16_000 * 0.4:
                return None
            return utterance
        return None

    @property
    def collecting(self) -> bool:
        return self._collecting

    def reset(self) -> None:
        self._collecting = False
        self._voiced_run = 0
        self._silence_run = 0
        self._frames = []
        self._pre_roll.clear()
        try:
            self._vad.reset()
        except Exception:
            pass
