"""Local text-to-speech via Piper (master plan Phase 23).

Piper is JARVIS's baseline voice: free, fully local, CPU-only, and no API key.
Browser speech synthesis is the default in the web client; this module is the
optional server-side path that shells out to the Piper CLI and returns WAV bytes.
When Piper is not installed, AVAILABLE is False and synthesize() raises a clear
RuntimeError; importing this module never fails.

Phase 23 install (exact commands):
    pip install piper-tts
    python -m piper.download_voices en_GB-alan-medium

en_GB-alan-medium is the recommended default — a clean, refined British male
voice, the nearest legally clean match to the character's calm, formal tone.
Documented swappable backups: en_GB-northern_english_male-medium, and speaker
indexes within en_GB-vctk-medium.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

_PIPER_BIN = shutil.which("piper")

if _PIPER_BIN:
    AVAILABLE = True
else:  # no CLI on PATH — a module install still lets us invoke `python -m piper`
    try:
        import piper  # type: ignore  # noqa: F401

        AVAILABLE = True
    except Exception:
        AVAILABLE = False

_DEFAULT_VOICE = "en_GB-alan-medium"
_UNAVAILABLE_MSG = (
    "Piper not installed — browser speech synthesis is active instead. Install "
    "with: pip install piper-tts && python -m piper.download_voices en_GB-alan-medium"
)


def _piper_command(voice: str, out_path: str) -> list[str]:
    """Build the Piper invocation, preferring the CLI, else the Python module."""
    from ..config import settings

    data_dir = ["--data-dir", str(settings.voices_dir)]
    if _PIPER_BIN:
        return [_PIPER_BIN, "-m", voice, "-f", out_path, *data_dir]
    return [sys.executable, "-m", "piper", "-m", voice, "-f", out_path, *data_dir]


_VOICE_CACHE: dict = {}


def unload() -> None:
    """Standby: drop cached voices; /api/tts lazily reloads on next call."""
    _VOICE_CACHE.clear()
    import gc

    gc.collect()


def _synthesize_python_api(text: str, voice: str) -> bytes | None:
    """Fast path: cached in-process PiperVoice -> WAV bytes. None if unavailable.

    Avoids the CLI's per-call model reload (1-2 s) — matters for remote clients
    fetching /api/tts per reply.
    """
    try:
        import io
        import wave as wave_mod

        import numpy as np
        from piper import PiperVoice

        from ..config import settings
        from .speaker import find_voice

        if voice not in _VOICE_CACHE:
            path = find_voice(settings.voices_dir, voice)
            if path is None:
                return None
            _VOICE_CACHE[voice] = PiperVoice.load(str(path))
        pv = _VOICE_CACHE[voice]

        parts: list[bytes] = []
        try:
            for chunk in pv.synthesize(text):
                parts.append(chunk.audio_int16_bytes)
        except AttributeError:  # piper 1.2 API
            parts = list(pv.synthesize_stream_raw(text))
        pcm = b"".join(parts)
        if not pcm:
            return None

        buf = io.BytesIO()
        with wave_mod.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(int(pv.config.sample_rate))
            w.writeframes(pcm)
        return buf.getvalue()
    except Exception:
        return None


def synthesize(text: str, voice: str = _DEFAULT_VOICE) -> bytes:
    """Synthesize spoken text to WAV bytes using the Piper CLI.

    Raises RuntimeError when Piper is unavailable so the caller can fall back to
    browser speech synthesis; raises ValueError on empty input.
    """
    if not AVAILABLE:
        raise RuntimeError(_UNAVAILABLE_MSG)
    text = (text or "").strip()
    if not text:
        raise ValueError("nothing to synthesize: empty text")

    wav = _synthesize_python_api(text, voice)
    if wav is not None:
        return wav

    out_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            out_path = tmp.name
        cmd = _piper_command(voice, out_path)
        try:
            proc = subprocess.run(
                cmd,
                input=text.encode("utf-8"),
                capture_output=True,
                timeout=60,
            )
        except FileNotFoundError as exc:
            raise RuntimeError(_UNAVAILABLE_MSG) from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Piper synthesis timed out") from exc
        if proc.returncode != 0:
            detail = proc.stderr.decode("utf-8", "ignore").strip()
            raise RuntimeError(f"Piper failed (exit {proc.returncode}): {detail}")
        data = Path(out_path).read_bytes()
        if not data:
            raise RuntimeError("Piper produced no audio output")
        return data
    finally:
        if out_path:
            try:
                Path(out_path).unlink()
            except OSError:
                pass
