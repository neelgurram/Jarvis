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
_UNAVAILABLE_MSG = (
    "faster-whisper not installed — browser speech recognition is active instead. "
    "Install with: pip install faster-whisper"
)


def _load_model():
    """Lazily construct the int8 WhisperModel the first time it is needed."""
    global _MODEL
    if not AVAILABLE:
        raise RuntimeError(_UNAVAILABLE_MSG)
    if _MODEL is None:
        _MODEL = WhisperModel(_MODEL_SIZE, compute_type="int8")
    return _MODEL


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
