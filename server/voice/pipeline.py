"""The Idle Core — always-on wake word → VAD → STT → conversation (Phases 1-2).

State machine on a dedicated worker thread fed by the PortAudio capture queue:

    IDLE ──wake──▶ LISTENING ──VAD end──▶ TRANSCRIBING ──▶ chat.user ──▶ IDLE
      ▲                                                      (reply spoken by
      └── FOLLOWUP window (8 s after a spoken reply, no wake word needed) ◀──┘

Policies (designed, not incidental):
- During SPEAKING, VAD is ignored — only the wake word barges in (the mic hears
  Piper; openWakeWord is robust to self-speech, VAD is not).
- 250 ms grace after speech ends before the follow-up window opens (speaker tail).
- Voice can never prevent boot: every failure degrades to browser voice with a
  published `voice.mode` and a toast, and the watchdog restarts the mic loop.
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

log = logging.getLogger("jarvis.voice.pipeline")

# Whisper hallucinations on borderline audio — never forward these.
_GARBAGE = {
    "thank you.", "thanks for watching!", "thank you for watching!", "you", ".",
    "bye.", "thanks.",
    # The wake phrase itself often rides into the capture — it isn't a question.
    "hey jarvis.", "hey jarvis", "jarvis.", "jarvis", "hey jarvis?",
    # The last word of his own sentence, when the mic catches only that. A
    # one-word transcript is exempt from the echo guard on purpose, so this
    # one is named here instead.
    "sir", "sir.", "sir?",
}

# Lecture capture chunk: ~20 s at 16 kHz. Whisper is markedly more accurate with
# this much context than with one-second slices, and class notes do not need to
# be live to the second.
_LECTURE_CHUNK_SAMPLES = 16_000 * 20

# Spoken sleep commands — honored INSIDE the pipeline, before the conversation.
# "Jarvis, shut down" must actually silence him, immediately.
import re

_SLEEP_RE = re.compile(
    r"\b(shut\s*down|go to sleep|power down|stop listening|be quiet|"
    r"silence|mute yourself)\b",
    re.I,
)

# Ends the rolling conversation window without putting the ears to sleep.
_END_CONVO_RE = re.compile(r"\bthat('?s| is| will be) all\b|\bwe'?re done\b", re.I)


class VoicePipeline:
    # How long a remote device's audio claim stays valid without a refresh. The
    # device re-sends "audio_claim" well within this while foregrounded (~4s), so
    # when it sleeps or backgrounds the host resumes speaking within a few seconds.
    _REMOTE_CLAIM_TTL = 8.0

    def __init__(self, bus, settings, resource_monitor=None) -> None:
        self._bus = bus
        self._settings = settings
        self._gate = resource_monitor
        self._capture = None
        self._speaker = None
        self._wake = None
        self._endpointer = None
        self._stt_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voice-stt")
        self._worker: threading.Thread | None = None
        self._running = threading.Event()
        self._followup_from = 0.0   # window opens (after grace)
        self._followup_until = 0.0  # window closes
        self._restarts = 0
        self._state = "off"
        self._sleeping = False
        # Standby (master plan 4.1 Idle Core): models unloaded, ears warm.
        self._standby = False
        self._tts_ok = False
        # Audio ownership: while a remote device (iPad/phone) is actively in use
        # it plays JARVIS's voice itself (via /api/tts) and sends a short-lived
        # "audio_claim" heartbeat. The host speaker stays quiet only while that
        # claim is fresh, then automatically speaks again — self-healing, so a
        # backgrounded iPad never leaves the PC permanently muted.
        self._remote_claim_until = 0.0
        # LECTURE CAPTURE (class assistant). When on, every mic frame is ALSO
        # buffered and transcribed in chunks — continuously, with no wake word.
        # It taps the same frame loop rather than opening a second mic, so the
        # wake word keeps working during a lecture and you can still interrupt
        # to ask a question mid-class.
        self._lecture_on = False
        self._lecture_frames: list = []
        self._lecture_samples = 0
        self._last_activity = time.monotonic()
        self._last_lock_prompt = 0.0
        self._speaker_lock = threading.Lock()
        # Everything he says, for the last half minute, so a transcript that
        # turns out to be his own line is recognised and dropped rather than
        # dispatched as a command. See echo.py for the night that made this
        # necessary.
        from .echo import EchoGuard

        self._echo = EchoGuard()
        self.mode = {"stt": "browser", "tts": "browser", "wake": False, "reason": ""}

    # ------------------------------------------------------------------ start
    def start(self) -> None:
        """Called from wiring inside the running event loop."""
        from . import audio_io, speaker as speaker_mod, stt, vad, wake

        s = self._settings
        reasons: list[str] = []

        # Piper output path: probe availability WITHOUT loading the model —
        # standby boots light and the speaker is constructed on first use.
        try:
            if not speaker_mod.AVAILABLE:
                raise RuntimeError("piper not importable")
            if speaker_mod.find_voice(s.voices_dir, s.piper_voice) is None:
                raise RuntimeError(f"voice {s.piper_voice} not downloaded")
            # Piper being installed is NOT enough — something has to play the
            # audio. Without this check a machine with no usable output device
            # reports tts:local, the client stays quiet because it believes the
            # host is speaking, and the host cannot. Total silence, everything
            # green.
            from . import audio_io as _aio
            playable, why = _aio.can_play()
            if not playable:
                raise RuntimeError(why)
            self._tts_ok = True
            self.mode["tts"] = "local"
        except Exception as e:
            reasons.append(f"tts: {e}")
            log.warning("local TTS unavailable: %s", e)

        # Mic input path: wake + VAD + STT.
        try:
            if not wake.AVAILABLE or not wake.models_present():
                raise RuntimeError(
                    "openWakeWord models missing — run: python scripts/voice_check.py"
                )
            if not vad.AVAILABLE:
                raise RuntimeError("pysilero-vad not installed")
            if not stt.AVAILABLE:
                raise RuntimeError("faster-whisper not installed")
            self._wake = wake.WakeDetector(s.wake_model, s.wake_threshold)
            self._endpointer = vad.Endpointer(
                threshold=s.vad_threshold,
                end_silence_ms=s.endpoint_silence_ms,
                max_utterance_s=s.max_utterance_s,
            )
            self._capture = audio_io.Capture(s.audio_input_device)
            self._capture.start()
            self.mode["stt"] = "local"
            self.mode["wake"] = True
        except Exception as e:
            reasons.append(f"stt: {e}")
            log.warning("local STT/wake unavailable: %s", e)

        self.mode["reason"] = "; ".join(reasons)
        self._state = "idle" if self.mode["stt"] == "local" else "off"

        # Bus wiring (async side).
        self._bus.subscribe("chat.ack", self._on_ack)
        self._bus.subscribe("chat.reply", self._on_reply)
        self._bus.subscribe("chat.say", self._on_say)
        self._bus.subscribe("voice.interrupt", self._on_interrupt)
        self._bus.subscribe("voice.command", self._on_command)
        self._bus.subscribe("voice.speaking_end", self._on_speaking_end)
        self._bus.subscribe("client.hello", self._on_hello)

        if self.mode["stt"] == "local":
            self._running.set()
            self._worker = threading.Thread(
                target=self._run_watchdog, name="voice-worker", daemon=True
            )
            self._worker.start()

        standby_enabled = self._settings.standby_after_s > 0
        if standby_enabled:
            # Boot straight into standby: ears on, everything else cold.
            self._standby = True
            import asyncio

            asyncio.get_running_loop().create_task(self._standby_janitor())
        elif self.mode["stt"] == "local" or self.mode["tts"] == "local":
            threading.Thread(
                target=self._warm_models, name="voice-preload", daemon=True
            ).start()
        self._publish_mode()
        log.info("voice pipeline: %s (standby=%s)", self.mode, self._standby)

    def _publish_mode(self) -> None:
        self._bus.publish_threadsafe(
            "voice.mode", dict(self.mode, standby=self._standby)
        )

    # ----------------------------------------------------- standby management
    def _touch(self) -> None:
        self._last_activity = time.monotonic()

    def _voice_locked(self) -> bool:
        """True when a pin is set, voice-lock is on, and no display is unlocked."""
        s = self._settings
        if not s.pin or not s.voice_lock:
            return False
        try:
            from ..main import hub

            return len(hub.clients) == 0
        except Exception:
            return False

    async def _standby_janitor(self) -> None:
        """Drop back to standby after idle: no clients, no voice activity."""
        import asyncio

        while self._running.is_set() or self.mode["tts"] == "local":
            await asyncio.sleep(20)
            if self._standby:
                continue
            idle = time.monotonic() - self._last_activity
            try:
                from ..main import hub

                clients = len(hub.clients)
            except Exception:
                clients = 0
            if idle >= self._settings.standby_after_s and clients == 0:
                self._enter_standby()

    def _enter_standby(self) -> None:
        if self._standby:
            return
        self._standby = True
        with self._speaker_lock:
            sp, self._speaker = self._speaker, None
        if sp:
            sp.shutdown()
        from . import stt, tts

        stt.unload()
        tts.unload()
        try:
            import psutil

            rss = psutil.Process().memory_info().rss / 1e6
            log.info("standby: models unloaded, RSS now %.0f MB", rss)
        except Exception:
            log.info("standby: models unloaded")
        self._publish_mode()

    def _exit_standby(self, source: str) -> None:
        if not self._standby:
            return
        self._standby = False
        self._touch()
        log.info("standby exit (%s) — warming models", source)
        self._publish_mode()
        threading.Thread(
            target=self._warm_models, name="voice-warm", daemon=True
        ).start()

    def _warm_models(self) -> None:
        try:
            # Whisper FIRST — the user's question needs STT immediately; the
            # voice is only needed after the LLM answers, seconds later.
            from . import stt

            if stt.AVAILABLE and self.mode["stt"] == "local":
                stt.preload(self._settings.stt_model)
            self._ensure_speaker()
        except Exception:
            log.exception("model warm-up failed")

    def _ensure_speaker(self):
        """Lazily construct the Piper speaker (thread-safe)."""
        if not self._tts_ok:
            return None
        with self._speaker_lock:
            if self._speaker is None:
                from . import speaker as speaker_mod

                s = self._settings
                try:
                    self._speaker = speaker_mod.PiperSpeaker(
                        self._bus, s.voices_dir, s.piper_voice, s.audio_output_device
                    )
                    # Every line he says is noted before it is spoken, whoever
                    # asked for it — replies, fillers, the lock prompt, all of
                    # them — so the echo guard never has a blind spot.
                    self._speaker.on_speak = self._echo.note
                except Exception:
                    log.exception("speaker construction failed")
                    self._tts_ok = False
            return self._speaker

    # -------------------------------------------------------- async bus hooks
    async def _speak(self, text: str, final: bool) -> None:
        import asyncio

        if self._standby:
            self._exit_standby("reply")
        self._touch()
        sp = await asyncio.to_thread(self._ensure_speaker)
        if sp:
            sp.speak(text, final=final)

    def _host_speaks(self) -> bool:
        # The host speaker plays unless a remote device holds a fresh audio claim.
        return self._tts_ok and time.monotonic() >= self._remote_claim_until

    async def _on_ack(self, topic, data) -> None:
        if self._host_speaks() and (data or {}).get("speak"):
            await self._speak(data.get("text", ""), final=False)

    async def _on_say(self, topic, data) -> None:
        """One sentence of a streamed reply. Queued final=False so the
        follow-up window is not re-armed while he is still mid-answer."""
        if self._host_speaks():
            await self._speak((data or {}).get("text", ""), final=False)

    def _why_silent(self) -> str:
        """Why the host is not going to speak. Silence with no explanation is
        the worst failure this system has: everything reports healthy and
        nothing comes out, and the reason sits three layers down in a thread."""
        if not self._tts_ok:
            return "local TTS unavailable (see voice.mode reason)"
        left = self._remote_claim_until - time.monotonic()
        if left > 0:
            return f"a remote device holds the audio claim for another {left:.1f}s"
        return "unknown"

    async def _on_reply(self, topic, data) -> None:
        d = data or {}
        if not self._host_speaks():
            if d.get("speak") or d.get("spoken"):
                log.warning("host silent — %s", self._why_silent())
            return
        if d.get("speak"):
            await self._speak(d.get("text", ""), final=True)
        elif d.get("spoken"):
            # Already said, sentence by sentence, via chat.say. Close the turn
            # with an empty final utterance so speaking_end fires with
            # final=True and the follow-up window opens exactly once.
            await self._speak("", final=True)

    async def _on_interrupt(self, topic, data) -> None:
        if self._speaker:
            self._speaker.stop()

    async def _on_command(self, topic, data) -> None:
        action = (data or {}).get("action", "")
        if action == "sleep":
            self._enter_sleep()
        elif action == "wake":
            self._exit_sleep()
        elif action == "audio_claim":
            # A remote device is actively in use — it plays the voice itself.
            # Hold for a few seconds; the device re-sends this while foregrounded.
            was_clear = time.monotonic() >= self._remote_claim_until
            self._remote_claim_until = time.monotonic() + self._REMOTE_CLAIM_TTL
            if was_clear and self._speaker:
                self._speaker.stop()  # cut any reply already mid-playback on the PC
        elif action == "audio_release":
            self._remote_claim_until = 0.0
        elif action == "lecture_start":
            self.set_lecture(True)
        elif action == "lecture_stop":
            self.set_lecture(False)
        elif action in ("mute_speaker", "unmute_speaker"):
            # Back-compat aliases (older clients): treat as a claim/release.
            if action == "mute_speaker":
                self._remote_claim_until = time.monotonic() + self._REMOTE_CLAIM_TTL
                if self._speaker:
                    self._speaker.stop()
            else:
                self._remote_claim_until = 0.0

    def _enter_sleep(self) -> None:
        if self._sleeping:
            return
        self._sleeping = True
        self._followup_until = 0.0
        if self._speaker:
            self._speaker.stop()
            self._speaker.speak("Going quiet, sir.", final=False)
        self.mode["wake"] = False
        self.mode["reason"] = 'sleeping — say "Hey Jarvis" or tap VOICE to wake'
        self._publish_mode()
        self._bus.publish_threadsafe("voice.listening", {"on": False})
        log.info("voice pipeline sleeping (user command)")

    def _exit_sleep(self, speak_ack: bool = True) -> None:
        if not self._sleeping:
            return
        self._sleeping = False
        if self.mode["stt"] == "local":
            self.mode["wake"] = True
        self.mode["reason"] = ""
        self._wake.reset()
        self._endpointer.reset()
        self._touch()
        self._publish_mode()
        # Woken by the wake word itself: stay quiet and just listen for the
        # command — speaking "Online, sir." would talk over the user.
        if speak_ack:
            sp = self._ensure_speaker()
            if sp:
                sp.speak("Online, sir.", final=False)
        log.info("voice pipeline awake")

    async def _on_speaking_end(self, topic, data) -> None:
        d = data or {}
        if d.get("final") and not d.get("interrupted") and self.mode["stt"] == "local":
            now = time.monotonic()
            self._followup_from = now + 0.25  # speaker-tail grace
            self._followup_until = now + self._settings.followup_window_s
            self._bus.publish_soon(
                "voice.listening", {"on": True, "follow_up": True}
            )

    async def _on_hello(self, topic, data) -> None:
        # A display connected — the user is active; leave standby.
        if self._standby:
            self._exit_standby("client")
        self._touch()
        self._publish_mode()

    # -------------------------------------------------------- worker (thread)
    def _run_watchdog(self) -> None:
        while self._running.is_set():
            try:
                self._run_state_machine()
                return  # clean exit
            except Exception:
                log.exception("voice worker crashed")
                self._restarts += 1
                if self._restarts > 5:
                    self.mode.update({"stt": "browser", "wake": False,
                                      "reason": "worker crashed repeatedly"})
                    self._bus.publish_threadsafe("voice.mode", dict(self.mode))
                    self._bus.publish_threadsafe(
                        "voice.error",
                        {"stage": "worker", "message": "voice input disabled after repeated faults"},
                    )
                    return
                time.sleep(min(2 ** self._restarts, 30))
                try:
                    self._capture.stop()
                    self._capture.start()
                except Exception:
                    pass

    def _run_state_machine(self) -> None:
        import queue as q

        s = self._settings
        listening = False
        t_wake = t_speech_end = 0.0

        while self._running.is_set():
            try:
                frame = self._capture.frames.get(timeout=0.5)
            except q.Empty:
                # Follow-up window expiry housekeeping while silent.
                if listening is False and self._followup_until and \
                        time.monotonic() > self._followup_until:
                    self._followup_until = 0.0
                    self._bus.publish_threadsafe("voice.listening", {"on": False})
                continue

            # Lecture tap: buffer EVERY frame while recording a class, then
            # transcribe in chunks off this thread. Runs before the sleep/wake
            # logic so a lecture is captured whether or not JARVIS is listening
            # for you — the lecturer never says "Hey JARVIS".
            if self._lecture_on:
                self._lecture_frames.append(frame)
                self._lecture_samples += len(frame)
                if self._lecture_samples >= _LECTURE_CHUNK_SAMPLES:
                    self._flush_lecture_chunk()

            if self._sleeping:
                # Asleep = deaf to everything EXCEPT the wake word.
                listening = False
                if self._wake.triggered(self._wake.process(frame)):
                    log.info("wake word during sleep — waking up")
                    self._exit_sleep(speak_ack=False)
                    if self._standby:
                        self._exit_standby("wake")
                    self._endpointer.reset()
                    listening = True
                    t_wake = time.monotonic()
                    self._publish_wake(1.0)
                continue

            now = time.monotonic()
            speaking = bool(self._speaker and self._speaker.speaking)

            if speaking:
                # Policy: only the wake word can barge in while he talks.
                if self._wake.triggered(self._wake.process(frame)):
                    log.info("barge-in: wake during speech")
                    self._speaker.stop()
                    self._followup_until = 0.0
                    listening = True
                    self._endpointer.reset()
                    t_wake = now
                    self._publish_wake(1.0)
                continue

            if not listening:
                in_followup = self._followup_from <= now <= self._followup_until
                if in_followup:
                    # No wake word needed — VAD alone opens capture.
                    utterance = self._endpointer.feed(frame)
                    if self._endpointer.collecting:
                        listening = True
                        t_wake = now
                    elif utterance is not None:
                        listening = False
                        self._handle_utterance(utterance, t_wake or now)
                    if now > self._followup_until and not self._endpointer.collecting:
                        self._followup_until = 0.0
                        self._bus.publish_threadsafe("voice.listening", {"on": False})
                    continue
                score = self._wake.process(frame)
                if self._wake.triggered(score):
                    if self._standby:
                        # Full activation: warm models while the user speaks —
                        # by end-of-utterance Whisper is usually ready.
                        self._exit_standby("wake")
                    listening = True
                    self._endpointer.reset()
                    t_wake = now
                    self._publish_wake(score)
                continue

            # LISTENING: endpoint the utterance.
            utterance = self._endpointer.feed(frame)
            if utterance is not None:
                listening = False
                t_speech_end = now
                self._bus.publish_threadsafe("voice.listening", {"on": False})
                self._handle_utterance(utterance, t_wake, t_speech_end)
            elif now - t_wake > s.max_utterance_s + 5:
                listening = False  # armed but nobody spoke
                self._endpointer.reset()
                self._bus.publish_threadsafe("voice.listening", {"on": False})

    # ------------------------------------------------------ lecture capture
    def _flush_lecture_chunk(self, final: bool = False) -> None:
        """Transcribe the buffered lecture audio and publish it. Non-blocking.

        Chunked rather than streamed: Whisper is far more accurate with ~20s of
        context than with 1s slices, and a lecture does not need to be live to
        the second — the notes are what matter.
        """
        if not self._lecture_frames:
            return
        frames, self._lecture_frames = self._lecture_frames, []
        self._lecture_samples = 0
        if not final and len(frames) < 8:      # too short to be speech
            return

        def _work() -> None:
            try:
                import numpy as np

                from . import stt

                pcm = np.concatenate(frames)
                text, _secs = stt.transcribe_array(pcm)
                text = (text or "").strip()
                if len(text) < 2 or text.lower() in _GARBAGE:
                    return
                self._bus.publish_threadsafe(
                    "lecture.audio", {"text": text, "ts": time.time()}
                )
            except Exception:
                log.exception("lecture chunk transcription failed")

        try:
            self._stt_pool.submit(_work)
        except Exception:
            log.exception("could not queue lecture chunk")

    def set_lecture(self, on: bool) -> None:
        """Start/stop continuous lecture capture."""
        on = bool(on)
        if on == self._lecture_on:
            return
        if on:
            self._lecture_frames = []
            self._lecture_samples = 0
            if self._standby:
                self._exit_standby("lecture")
        else:
            self._flush_lecture_chunk(final=True)   # don't lose the last words
        self._lecture_on = on
        log.info("lecture capture %s", "ON" if on else "OFF")
        self._bus.publish_threadsafe("lecture.capture", {"on": on})

    def _publish_wake(self, score: float) -> None:
        self._state = "listening"
        self._bus.publish_threadsafe("voice.wake", {"score": round(score, 3), "ts": time.time()})
        self._bus.publish_threadsafe("voice.listening", {"on": True, "follow_up": False})

    def _handle_utterance(self, pcm, t_wake: float, t_end: float = 0.0) -> None:
        """Blocking STT on the worker (sub-second); then into the conversation."""
        from . import stt

        self._state = "transcribing"
        self._followup_until = 0.0
        try:
            future = self._stt_pool.submit(stt.transcribe_array, pcm)
            text, stt_s = future.result(timeout=30)
        except Exception:
            log.exception("transcription failed")
            self._bus.publish_threadsafe(
                "voice.error", {"stage": "stt", "message": "transcription failed"}
            )
            self._state = "idle"
            return
        self._state = "idle"

        cleaned = text.strip()

        # HIS OWN VOICE, first. Whatever the timing policy let through, a
        # transcript that opens with words he just said has those words
        # removed, and one that is nothing else is not a command — it is the
        # microphone hearing the speakers. Dispatching it cost a model call
        # per echo and, eleven echoes later, the day's free quota.
        heard = self._echo.strip(cleaned)
        if heard != cleaned:
            if not heard.strip():
                log.info("dropped echo of his own line: %r", cleaned)
                return
            log.info("echo removed: %r -> %r", cleaned, heard)
            cleaned = heard.strip()

        if len(cleaned) < 2 or cleaned.lower() in _GARBAGE:
            log.info("dropped garbage transcript: %r", cleaned)
            # Pause-style usage: "Hey Jarvis" [pause] "question..." — the wake
            # phrase endpoints alone. Open a grace window so the question that
            # follows is captured without repeating the wake word.
            if "jarvis" in cleaned.lower():
                now = time.monotonic()
                self._followup_from = now
                self._followup_until = now + 6.0
                self._bus.publish_threadsafe(
                    "voice.listening", {"on": True, "follow_up": True}
                )
            return
        if _SLEEP_RE.search(cleaned):
            log.info("spoken sleep command: %r", cleaned)
            self._enter_sleep()
            return
        if _END_CONVO_RE.search(cleaned):
            self._followup_until = 0.0
            self._bus.publish_threadsafe("voice.listening", {"on": False})
            sp = self._ensure_speaker()
            if sp:
                sp.speak("Very good, sir.", final=False)
            return
        if self._voice_locked():
            # Access ritual: no answers until a display is unlocked.
            log.info("voice locked — held transcript: %r", cleaned)
            now = time.monotonic()
            if now - self._last_lock_prompt > 15:
                self._last_lock_prompt = now
                sp = self._ensure_speaker()
                if sp:
                    sp.speak("Please enter your access code, sir.", final=False)
            return
        self._touch()
        audio_s = len(pcm) / 16_000
        log.info(
            "voice timings: audio=%.1fs stt=%dms text=%r",
            audio_s, int(stt_s * 1000), cleaned,
        )
        self._bus.publish_threadsafe(
            "voice.transcript",
            {"text": cleaned, "audio_s": round(audio_s, 2),
             "stt_ms": int(stt_s * 1000), "model": self._settings.stt_model},
        )
        self._bus.publish_threadsafe(
            "chat.user", {"text": cleaned, "session": "default", "source": "voice"}
        )

    # ------------------------------------------------------------------ misc
    def status(self) -> dict:
        return {
            "mode": dict(self.mode, standby=self._standby),
            "state": "sleeping" if self._sleeping
                     else "standby" if self._standby else self._state,
            "stt_model": self._settings.stt_model,
            "wake_model": self._settings.wake_model,
            "restarts": self._restarts,
        }

    def stop(self) -> None:
        self._running.clear()
        if self._capture:
            self._capture.stop()
        if self._speaker:
            self._speaker.shutdown()
        self._stt_pool.shutdown(wait=False)
