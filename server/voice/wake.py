"""openWakeWord "hey jarvis" detection (master plan Phase 1, Idle Core).

Windows note: there is no tflite-runtime wheel, so the ONNX inference framework
is mandatory here. The pretrained phrase is "hey jarvis" — bare "Jarvis" scores
lower; tune settings.wake_threshold (0.5 -> 0.35) rather than retraining.
Training a custom bare-"jarvis" model is a future sub-project.
"""
from __future__ import annotations

import logging
import time

log = logging.getLogger("jarvis.voice.wake")

try:
    import numpy as np
    from openwakeword.model import Model as _OWWModel

    AVAILABLE = True
    _import_error = ""
except Exception as e:  # pragma: no cover - import guard
    AVAILABLE = False
    _import_error = str(e)

WAKE_CHUNK = 1280  # 80 ms @ 16 kHz — openWakeWord's native frame size


def models_present() -> bool:
    """True when the melspectrogram/embedding/wake models are downloaded."""
    if not AVAILABLE:
        return False
    try:
        import openwakeword

        from pathlib import Path

        model_dir = Path(openwakeword.__file__).parent / "resources" / "models"
        needed = ["melspectrogram.onnx", "embedding_model.onnx"]
        return all((model_dir / n).exists() for n in needed) and any(
            p.name.startswith("hey_jarvis") and p.suffix == ".onnx"
            for p in model_dir.glob("*.onnx")
        )
    except Exception:
        return False


def download_models() -> None:
    """Fetch the shared feature models + the hey_jarvis wake model (~15 MB)."""
    import openwakeword.utils

    openwakeword.utils.download_models(["hey_jarvis_v0.1"])


class WakeDetector:
    def __init__(self, model: str = "hey_jarvis_v0.1", threshold: float = 0.5) -> None:
        if not AVAILABLE:
            raise RuntimeError(f"openwakeword unavailable: {_import_error}")
        self.threshold = threshold
        self._model_name = model
        self._model = _OWWModel(
            wakeword_models=[model], inference_framework="onnx"
        )
        self._buffer = np.zeros(0, dtype=np.int16)
        self._refractory_until = 0.0

    def process(self, frame: "np.ndarray") -> float:
        """Feed a 512-sample frame; returns the latest wake score (0..1).

        Internally accumulates to openWakeWord's 1280-sample chunks.
        """
        self._buffer = np.concatenate([self._buffer, frame])
        score = 0.0
        while len(self._buffer) >= WAKE_CHUNK:
            chunk, self._buffer = self._buffer[:WAKE_CHUNK], self._buffer[WAKE_CHUNK:]
            prediction = self._model.predict(chunk)
            for key, value in prediction.items():
                if self._model_name.startswith(key) or key.startswith("hey_jarvis"):
                    score = max(score, float(value))
        return score

    def triggered(self, score: float) -> bool:
        """Threshold + 1 s refractory so one wake doesn't fire twice."""
        now = time.monotonic()
        if score >= self.threshold and now >= self._refractory_until:
            self._refractory_until = now + 1.0
            self._model.reset()
            self._buffer = np.zeros(0, dtype=np.int16)
            return True
        return False

    def reset(self) -> None:
        self._model.reset()
        self._buffer = np.zeros(0, dtype=np.int16)
