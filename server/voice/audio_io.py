"""Audio capture and playback via sounddevice/PortAudio (master plan Phase 1/23).

WASAPI shared mode on Windows: our capture stream coexists with the browser's
SpeechRecognition, so the local pipeline and the browser fallback never fight
over the mic. All imports are defensive — a machine without audio devices
degrades to browser voice, never crashes the server.
"""
from __future__ import annotations

import logging
import queue
import time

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
        return _fallback_device(kind)
    for i, dev in enumerate(sd.query_devices()):
        if spec.lower() in dev["name"].lower() and dev[f"max_{kind}_channels"] > 0:
            return i
    log.warning("audio %s device %r not found — using default", kind, spec)
    return _fallback_device(kind)


def _fallback_device(kind: str):
    """None if the system default is usable, otherwise ANY working device.

    Windows can end up with no default PLAYBACK device — a driver update, or
    unplugging the display/headphones the default pointed at. PortAudio then
    reports index -1 for the default on MME, DirectSound and WASAPI alike, and
    sounddevice raises "Error querying device -1" the moment anything tries to
    speak. JARVIS went completely silent with a healthy-looking voice pipeline,
    because the failure is three layers down inside the speaker thread.

    Real output hardware is usually still present and perfectly usable — it is
    only the DEFAULT that is missing. So rather than fail, find one.
    """
    idx = 1 if kind == "output" else 0
    try:
        current = sd.default.device[idx]
        if isinstance(current, int) and current >= 0:
            return None                      # the default is fine — use it
    except Exception:
        return None

    want = f"max_{kind}_channels"
    try:
        devices = list(sd.query_devices())
        apis = list(sd.query_hostapis())
    except Exception:
        return None

    # Prefer the host APIs that behave best on Windows for shared playback.
    order = ["wasapi", "directsound", "mme", "wdm-ks"]
    def rank(dev):
        name = apis[dev["hostapi"]]["name"].lower() if dev["hostapi"] < len(apis) else ""
        for n, key in enumerate(order):
            if key in name:
                return n
        return len(order)

    usable = [(i, d) for i, d in enumerate(devices) if d.get(want, 0) > 0]
    if not usable:
        log.error("audio: no %s device available at all", kind)
        return None

    def secondary(dev) -> int:
        """Push obviously-secondary endpoints down the list.

        Realtek exposes both "Speakers (... Primary output)" and "Headphones
        (... 2nd output)"; with no system default to go on, the primary is the
        better guess."""
        name = dev["name"].lower()
        if "2nd" in name or "secondary" in name:
            return 1
        return 0

    usable.sort(key=lambda pair: (rank(pair[1]), secondary(pair[1]), pair[0]))
    i, dev = usable[0]
    log.warning(
        "audio: system has no default %s device — falling back to [%d] %s",
        kind, i, dev["name"],
    )
    return i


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
    """Speaker playback for Piper PCM chunks at the voice's native rate.

    CALLBACK MODE, not blocking writes. sd.OutputStream(...).write() is the
    obvious way to do this and it is unsupported on Windows WDM-KS — it raises
    "Blocking API not supported yet" (PaErrorCode -9999). That matters here
    because when Windows has no default playback device, WDM-KS is the only
    host API that exposes the hardware at all: MME, DirectSound and WASAPI each
    reported zero output devices while two Realtek outputs sat there working.
    So the blocking path meant total silence on a machine whose speakers were
    fine.

    A bounded queue gives back-pressure, so write() still paces roughly in real
    time and the speaker's stop flag can interrupt between chunks.
    """

    def __init__(self, samplerate: int, device: str = "") -> None:
        if not AVAILABLE:
            raise RuntimeError(f"sounddevice unavailable: {_import_error}")
        import numpy as _np

        self._np = _np
        self._q: queue.Queue = queue.Queue(maxsize=24)
        self._residue = _np.zeros(0, dtype=_np.int16)
        self._src_rate = int(samplerate)
        self._tail = _np.zeros(0, dtype=_np.int16)

        def callback(outdata, frames, time_info, status) -> None:
            out = outdata.reshape(-1)
            filled = 0
            while filled < frames:
                if self._residue.size == 0:
                    try:
                        self._residue = self._q.get_nowait()
                    except queue.Empty:
                        out[filled:] = 0          # underrun: silence, not noise
                        return
                take = min(frames - filled, self._residue.size)
                out[filled:filled + take] = self._residue[:take]
                self._residue = self._residue[take:]
                filled += take

        dev = _resolve_device(device, "output")

        # RATE FALLBACK. Piper renders at 22050 Hz and WDM-KS rejects it
        # outright ("Invalid device") — it accepts only the endpoint's native
        # rate, 44100 here. Asking for the voice's rate and giving up is how a
        # machine with working speakers ends up mute, so try the device's own
        # rate too and resample into it.
        rates = [self._src_rate]
        try:
            native = int(sd.query_devices(dev if dev is not None
                                          else sd.default.device[1])["default_samplerate"])
            if native and native not in rates:
                rates.append(native)
        except Exception:
            pass
        for r in (44100, 48000):
            if r not in rates:
                rates.append(r)

        last: Exception | None = None
        self._stream = None
        for rate in rates:
            try:
                self._stream = sd.OutputStream(
                    samplerate=rate, channels=1, dtype="int16",
                    device=dev, callback=callback,
                )
                self._stream.start()
                self._out_rate = rate
                break
            except Exception as exc:
                last = exc
                self._stream = None
        if self._stream is None:
            raise RuntimeError(f"no usable output rate {rates}: {last}")
        if self._out_rate != self._src_rate:
            log.info("audio: resampling %d Hz -> %d Hz for the output device",
                     self._src_rate, self._out_rate)

    def _resample(self, arr):
        """Linear resample to the device rate, carrying one sample across
        chunks so consecutive writes do not click at the seam."""
        np_ = self._np
        ratio = self._out_rate / float(self._src_rate)
        src = np_.concatenate((self._tail, arr)) if self._tail.size else arr
        offset = self._tail.size
        n_out = int((src.size - offset) * ratio)
        if n_out <= 0:
            self._tail = arr[-1:] if arr.size else self._tail
            return np_.zeros(0, dtype=np_.int16)
        idx = offset + np_.arange(n_out, dtype=np_.float64) / ratio
        out = np_.interp(idx, np_.arange(src.size, dtype=np_.float64), src)
        self._tail = arr[-1:] if arr.size else self._tail
        return out.astype(np_.int16)

    def write(self, pcm_int16) -> None:
        arr = self._np.asarray(pcm_int16, dtype=self._np.int16).reshape(-1)
        if not arr.size:
            return
        if self._out_rate != self._src_rate:
            arr = self._resample(arr)
            if not arr.size:
                return
        self._q.put(arr)              # blocks when full — that is the pacing

    def pending(self) -> bool:
        """Is there audio written but not yet handed to the hardware?"""
        return not self._q.empty() or self._residue.size > 0

    def drain(self, timeout: float = 4.0) -> None:
        """Block until everything written has actually come out of the speaker.

        write() returns when a chunk is QUEUED, and the queue holds ~1.1 s of
        audio, then the device adds its own latency on top. So "I have written
        the last chunk" and "the room is quiet" are more than a second apart —
        and the microphone opened in that second, heard the end of his own
        sentence, and sent it back as a command. Every "moment. Sir." and
        "working on it." in the transcript log came from this gap.
        """
        end = time.monotonic() + timeout
        while self.pending() and time.monotonic() < end:
            time.sleep(0.01)
        try:
            latency = float(getattr(self._stream, "latency", 0.0) or 0.0)
        except Exception:
            latency = 0.0
        time.sleep(min(0.6, latency + 0.05))

    def flush(self) -> None:
        """Barge-in: throw away everything queued so the cut is immediate,
        not a second later when the buffer happens to run dry."""
        try:
            while True:
                self._q.get_nowait()
        except queue.Empty:
            pass
        self._residue = self._np.zeros(0, dtype=self._np.int16)

    def close(self) -> None:
        try:
            if self._stream is not None:
                self._stream.stop()
                self._stream.close()
        except Exception:
            pass
        self._stream = None


def can_play(samplerate: int = 22050) -> tuple[bool, str]:
    """Can we actually OPEN an output stream? Returns (ok, reason).

    Querying is not enough. This machine listed two Realtek outputs and then
    failed to open either of them ("Unanticipated host error", PaErrorCode
    -9999) because they are exposed only through WDM-KS, while MME, DirectSound
    and WASAPI all reported no output device at all. Piper loaded fine, the
    pipeline reported tts:local, and JARVIS was silently mute — the failure was
    three layers down in the speaker thread where nobody was looking.

    So the check is: open one, close it, believe the result.
    """
    if not AVAILABLE:
        return False, f"sounddevice unavailable: {_import_error}"
    try:
        # Opened exactly the way Player does — a blocking-mode probe would
        # pass on host APIs where the real playback path then fails.
        probe = Player(samplerate)
        probe.close()
        return True, ""
    except Exception as exc:
        return False, f"no usable audio output device ({exc})"
