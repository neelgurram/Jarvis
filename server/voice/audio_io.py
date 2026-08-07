"""Audio capture and playback via sounddevice/PortAudio (master plan Phase 1/23).

WASAPI shared mode on Windows: our capture stream coexists with the browser's
SpeechRecognition, so the local pipeline and the browser fallback never fight
over the mic. All imports are defensive — a machine without audio devices
degrades to browser voice, never crashes the server.
"""
from __future__ import annotations

import logging
import queue

log = logging.getLogger("jarvis.voice.audio")

try:
    import numpy as np
    import sounddevice as sd

    AVAILABLE = True
    _import_error = ""
except Exception as e:  # pragma: no cover - import guard
    AVAILABLE = False
    _import_error = str(e)

CAPTURE_RATE = 16_000       # what wake word, VAD, and whisper expect
FRAME_SAMPLES = 512         # 32 ms @ 16 kHz — Silero VAD's required chunk size


def _resolve_device(spec: str, kind: str):
    """Map a device name substring to an index; '' = system default."""
    if not spec:
        return None
    for i, dev in enumerate(sd.query_devices()):
        if spec.lower() in dev["name"].lower() and dev[f"max_{kind}_channels"] > 0:
            return i
    log.warning("audio %s device %r not found — using default", kind, spec)
    return None


class Capture:
    """Mic capture pushing 512-sample int16 mono frames into a queue."""

    def __init__(self, device: str = "") -> None:
        if not AVAILABLE:
            raise RuntimeError(f"sounddevice unavailable: {_import_error}")
        # ~13 s buffer: must absorb the CPU burst of standby-exit model loads
        # while the user is mid-question, or their words get dropped.
        self.frames: queue.Queue = queue.Queue(maxsize=400)
        self._device = _resolve_device(device, "input")
        self._stream: sd.InputStream | None = None

    def start(self) -> None:
        def callback(indata, n_frames, time_info, status) -> None:
            if status:
                log.debug("capture status: %s", status)
            frame = (indata[:, 0] * 32767).astype(np.int16)
            try:
                self.frames.put_nowait(frame)
            except queue.Full:  # drop oldest — live audio must not lag
                try:
                    self.frames.get_nowait()
                    self.frames.put_nowait(frame)
                except queue.Empty:
                    pass

        self._stream = sd.InputStream(
            samplerate=CAPTURE_RATE,
            blocksize=FRAME_SAMPLES,
            channels=1,
            dtype="float32",
            device=self._device,
            callback=callback,
        )
        self._stream.start()
        log.info("mic capture started (device=%s)", self._device or "default")

    def stop(self) -> None:
        if self._stream:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None


class Player:
    """Speaker playback for Piper PCM chunks at the voice's native rate."""

    def __init__(self, samplerate: int, device: str = "") -> None:
        if not AVAILABLE:
            raise RuntimeError(f"sounddevice unavailable: {_import_error}")
        self._stream = sd.OutputStream(
            samplerate=samplerate,
            channels=1,
            dtype="int16",
            device=_resolve_device(device, "output"),
        )
        self._stream.start()

    def write(self, pcm_int16) -> None:
        self._stream.write(pcm_int16)

    def close(self) -> None:
        try:
            self._stream.stop()
            self._stream.close()
        except Exception:
            pass


def list_devices() -> list[dict]:
    if not AVAILABLE:
        return []
    return [
        {"index": i, "name": d["name"], "in": d["max_input_channels"],
         "out": d["max_output_channels"]}
        for i, d in enumerate(sd.query_devices())
    ]
