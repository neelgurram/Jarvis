"""M1 — voice stack preflight: deps, devices, models. Run: python scripts/voice_check.py

Downloads missing models where possible; exits non-zero with the exact fix
command when something can't be resolved automatically.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

FAILED: list[str] = []


def check(name: str, fn, fix: str) -> bool:
    try:
        detail = fn() or "OK"
        print(f"  [PASS] {name}: {detail}")
        return True
    except Exception as e:
        print(f"  [FAIL] {name}: {e}\n         fix: {fix}")
        FAILED.append(name)
        return False


def main() -> int:
    print("JARVIS voice preflight\n----------------------")

    def deps():
        import faster_whisper, numpy, onnxruntime, openwakeword, piper, pysilero_vad, sounddevice  # noqa
        return "all voice packages import"
    check("packages", deps, "pip install -r requirements-voice.txt")

    def devices():
        import sounddevice as sd
        devs = sd.query_devices()
        din = sd.default.device[0] if sd.default.device else None
        n_in = sum(1 for d in devs if d["max_input_channels"] > 0)
        n_out = sum(1 for d in devs if d["max_output_channels"] > 0)
        if n_in == 0:
            raise RuntimeError("no input devices")
        if n_out == 0:
            raise RuntimeError("no output devices")
        return f"{n_in} inputs / {n_out} outputs (default in: {din})"
    check("audio devices", devices, "connect a microphone / check Windows privacy settings")

    def oww():
        from server.voice import wake
        if not wake.models_present():
            print("         downloading openWakeWord models (~15 MB)...")
            wake.download_models()
        if not wake.models_present():
            raise RuntimeError("models still missing after download")
        d = wake.WakeDetector()
        return "hey_jarvis model loads"
    check("openWakeWord", oww, "python -c \"import openwakeword.utils; openwakeword.utils.download_models(['hey_jarvis_v0.1'])\"")

    def vad():
        import numpy as np
        from server.voice.vad import Endpointer
        ep = Endpointer()
        ep.feed(np.zeros(512, dtype=np.int16))
        return "silero VAD runs"
    check("Silero VAD", vad, "pip install pysilero-vad")

    def piper_voice():
        from server.config import settings
        from server.voice.speaker import AVAILABLE, find_voice
        if not AVAILABLE:
            raise RuntimeError("piper python API not importable")
        p = find_voice(settings.voices_dir, settings.piper_voice)
        if p is None:
            raise RuntimeError(f"{settings.piper_voice} not in {settings.voices_dir}")
        from piper import PiperVoice
        v = PiperVoice.load(str(p))
        return f"{settings.piper_voice} loads ({v.config.sample_rate} Hz)"
    check("Piper voice", piper_voice,
          "cd data\\voices && python -m piper.download_voices en_GB-alan-medium")

    def whisper():
        from faster_whisper import WhisperModel
        WhisperModel("base", compute_type="int8")
        return "whisper base int8 loads"
    check("faster-whisper", whisper, "first run downloads to ~/.cache/huggingface — needs internet once")

    print("----------------------")
    if FAILED:
        print(f"FAILED: {', '.join(FAILED)}")
        return 1
    print("All checks passed. The local voice stack is ready.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
