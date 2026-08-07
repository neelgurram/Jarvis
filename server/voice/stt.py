"""Local speech-to-text via faster-whisper (master plan Phase 2 / Phase 23).

Browser speech recognition is JARVIS's default transcription path; this module is
the optional, fully-local upgrade. When faster-whisper is installed it lazily
loads a WhisperModel("base", compute_type="int8") — int8 keeps CPU cost low on
the Victus per Phase 2 — and transcribes a WAV path or raw WAV bytes. When it is
not installed every entry point raises a clear RuntimeError that points back at
the browser path, and importing this module never fails.

Phase 23 install (optional local pipeline):
    pip install faster-whisper
"""
from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Union

try:  # optional dependency — absence must never crash import
    from faster_whisper import WhisperModel  # type: ignore

    AVAILABLE = True
except Exception:  # ImportError or platform/runtime fault — degrade cleanly
    WhisperModel = None  # type: ignore
    AVAILABLE = False

_MODEL = None
_MODEL_SIZE = "base"
_LOAD_LOCK = None  # created lazily to keep import light


def _lock():
    global _LOAD_LOCK
    if _LOAD_LOCK is None:
        import threading

        _LOAD_LOCK = threading.Lock()
    return _LOAD_LOCK
_UNAVAILABLE_MSG = (
    "faster-whisper not installed — browser speech recognition is active instead. "
    "Install with: pip install faster-whisper"
)


def _load_model(size: str | None = None):
    """Lazily construct the int8 WhisperModel (thread-safe — the standby
    warm-up thread and the STT worker can race here)."""
    global _MODEL, _MODEL_SIZE
    if not AVAILABLE:
        raise RuntimeError(_UNAVAILABLE_MSG)
    with _lock():
        if size and size != _MODEL_SIZE:
            _MODEL, _MODEL_SIZE = None, size
        if _MODEL is None:
            from ..config import settings

            _MODEL = WhisperModel(
                _MODEL_SIZE,
                compute_type="int8",
                cpu_threads=settings.stt_cpu_threads,
            )
        return _MODEL


def preload(size: str | None = None) -> None:
    """Warm the model so the first utterance isn't slow (Phase 2 latency)."""
    _load_model(size)


def unload() -> None:
    """Standby: release the model's RAM. Next transcription lazily reloads."""
    global _MODEL
    _MODEL = None
    import gc

    gc.collect()


def transcribe_array(pcm_int16, samplerate: int = 16_000) -> tuple[str, float]:
    """Transcribe raw PCM (int16 numpy array) directly — no temp files.

    Returns (text, seconds_spent). Endpointing already happened upstream, so
    whisper's internal VAD is off and beam search is minimal for latency.
    """
    import time

    import numpy as np

    model = _load_model()
    audio = pcm_int16.astype(np.float32) / 32768.0
    if samplerate != 16_000:  # linear resample — good enough for speech
        n_out = int(len(audio) * 16_000 / samplerate)
        audio = np.interp(
            np.linspace(0, len(audio) - 1, n_out),
            np.arange(len(audio)),
            audio,
        ).astype(np.float32)
    t0 = time.perf_counter()
    segments, _info = model.transcribe(
        audio,
        language="en",
        beam_size=1,
        condition_on_previous_text=False,
        vad_filter=False,
    )
    text = "".join(segment.text for segment in segments).strip()
    return text, time.perf_counter() - t0


def transcribe(wav_path_or_bytes: Union[str, Path, bytes, bytearray]) -> str:
    """Transcribe a WAV file path or raw WAV bytes to plain text.

    Raises RuntimeError when faster-whisper is unavailable so the caller can fall
    back to browser speech recognition.
    """
    if not AVAILABLE:
        raise RuntimeError(_UNAVAILABLE_MSG)

    tmp_path = None
    try:
        if isinstance(wav_path_or_bytes, (bytes, bytearray)):
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                tmp.write(bytes(wav_path_or_bytes))
                tmp_path = tmp.name
            source = tmp_path
        else:
            source = str(wav_path_or_bytes)
            if not Path(source).exists():
                raise RuntimeError(f"audio file not found: {source}")

        model = _load_model()
        segments, _info = model.transcribe(source)
        return "".join(segment.text for segment in segments).strip()
    finally:
        if tmp_path:
            try:
                Path(tmp_path).unlink()
            except OSError:
                pass
