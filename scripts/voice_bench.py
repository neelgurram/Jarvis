"""M2 — closed-loop STT benchmark: Piper speaks known sentences, whisper
transcribes them back. Picks the smallest model with >=95% word match.

Run: python scripts/voice_bench.py          (tests tiny + base)
     python scripts/voice_bench.py --small  (also small)
"""
from __future__ import annotations

import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np

SENTENCES = [
    "Jarvis, show me the arc reactor in three D.",
    "Teach me how a PC works.",
    "Run the study mode scene in my room.",
    "What is the current status of the rover mission?",
    "Explain the graphics card like I'm twelve.",
    "Open the whiteboard and draw a concept map.",
    "How much have I spent on the APIs this month?",
    "Set a reminder to review chemistry tomorrow evening.",
    "What time is it right now?",
    "Write an email to my teacher in my own style.",
]


def words(text: str) -> list[str]:
    return re.findall(r"[a-z']+", text.lower())


def word_match(ref: str, hyp: str) -> float:
    r, h = words(ref), words(hyp)
    if not r:
        return 0.0
    hit = sum(1 for w in r if w in h)
    return hit / len(r)


def main() -> int:
    from server.config import settings
    from server.voice import stt
    from server.voice.speaker import find_voice
    from piper import PiperVoice

    voice_path = find_voice(settings.voices_dir, settings.piper_voice)
    if voice_path is None:
        print("Piper voice missing — run scripts/voice_check.py first")
        return 1
    voice = PiperVoice.load(str(voice_path))
    sr = int(voice.config.sample_rate)

    print(f"Synthesizing {len(SENTENCES)} test sentences with {settings.piper_voice}...")
    clips: list[np.ndarray] = []
    for s in SENTENCES:
        pcm_parts = []
        try:
            for chunk in voice.synthesize(s):
                pcm_parts.append(np.frombuffer(chunk.audio_int16_bytes, dtype=np.int16))
        except AttributeError:
            for raw in voice.synthesize_stream_raw(s):
                pcm_parts.append(np.frombuffer(raw, dtype=np.int16))
        clips.append(np.concatenate(pcm_parts))

    models = ["tiny", "base"] + (["small"] if "--small" in sys.argv else [])
    print(f"\n{'model':<8}{'load s':<8}{'avg ms':<9}{'p95 ms':<9}{'word match':<11}")
    results = {}
    for size in models:
        t0 = time.perf_counter()
        stt.preload(size)
        load_s = time.perf_counter() - t0
        times, scores = [], []
        for ref, clip in zip(SENTENCES, clips):
            for run in range(3):
                text, secs = stt.transcribe_array(clip, samplerate=sr)
                times.append(secs * 1000)
            scores.append(word_match(ref, text))
        avg = sum(times) / len(times)
        p95 = sorted(times)[int(len(times) * 0.95) - 1]
        match = sum(scores) / len(scores)
        results[size] = match
        print(f"{size:<8}{load_s:<8.1f}{avg:<9.0f}{p95:<9.0f}{match:<11.1%}")

    chosen = next((m for m in models if results[m] >= 0.95), models[-1])
    print(f"\nRecommended model: {chosen}"
          f"  (set JARVIS_STT_MODEL={chosen} in .env if not the default 'base')")
    return 0


if __name__ == "__main__":
    sys.exit(main())
