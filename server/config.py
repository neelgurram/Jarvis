"""JARVIS configuration — single source of truth for caps, thresholds, and identity.

Budget caps are hard-coded per the master plan (Phase 5): $5.00/month per API,
separate caps, never pooled, reset on day 1 of each calendar month.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CLIENT_DIR = ROOT / "client"

load_dotenv(ROOT / ".env")


@dataclass
class Settings:
    host: str = os.getenv("JARVIS_HOST", "0.0.0.0")
    port: int = int(os.getenv("JARVIS_PORT", "8020"))

    user_name: str = os.getenv("USER_NAME", "Neel")

    # Access code for every client (empty = no lock). Enforced server-side on
    # the WebSocket and sensitive endpoints.
    pin: str = os.getenv("JARVIS_PIN", "")
    # When a pin is set: voice answers are ALSO held until a display is
    # unlocked — "Hey Jarvis" prompts for the code and summons the app.
    voice_lock: bool = os.getenv("JARVIS_VOICE_LOCK", "1") == "1"

    # Tier 1 — local model
    ollama_url: str = os.getenv("OLLAMA_URL", "http://localhost:11434")
    ollama_model: str = os.getenv("OLLAMA_MODEL", "")  # blank = auto-detect
    # Tier 1.5 — deep local model (free deep reasoning). Used on the deep path
    # only when installed in Ollama; the 3B fast model stays for everyday speed.
    ollama_deep_model: str = os.getenv("OLLAMA_DEEP_MODEL", "qwen2.5:7b-instruct")

    # Tier 2/3/4 — paid APIs (blank = disabled, local fallback)
    xai_api_key: str = os.getenv("XAI_API_KEY", "")
    xai_model: str = os.getenv("XAI_MODEL", "grok-3-mini")
    perplexity_api_key: str = os.getenv("PERPLEXITY_API_KEY", "")
    gen3d_api_key: str = os.getenv("GEN3D_API_KEY", "")
    # Vision — Gemini free tier lets JARVIS actually read the screen.
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-flash-latest")

    # Budget governor — HARD caps, exactly per master plan Phase 5.
    grok_monthly_cap_usd: float = 5.00
    perplexity_monthly_cap_usd: float = 5.00
    gen3d_monthly_cap_usd: float = 5.00
    budget_warn_fraction: float = 0.80  # warn at $4.00 of $5.00

    # Resource gate thresholds (Phase 0 step 6)
    cpu_gate_pct: float = 85.0
    ram_gate_pct: float = 88.0
    battery_gate_pct: float = 20.0

    # Local voice pipeline (Phases 1, 2, 23)
    voice_enabled: bool = os.getenv("JARVIS_VOICE", "1") == "1"
    # Idle Core standby (master plan 4.1): unload STT/TTS models when idle —
    # only the mic + wake word stay warm. 0 disables.
    standby_after_s: float = float(os.getenv("JARVIS_STANDBY_S", "300"))
    wake_model: str = os.getenv("JARVIS_WAKE_MODEL", "hey_jarvis_v0.1")
    wake_threshold: float = float(os.getenv("JARVIS_WAKE_THRESHOLD", "0.38"))
    stt_model: str = os.getenv("JARVIS_STT_MODEL", "base")
    stt_cpu_threads: int = 4
    vad_threshold: float = 0.5
    endpoint_silence_ms: int = 700
    max_utterance_s: float = 15.0
    followup_window_s: float = float(os.getenv("JARVIS_FOLLOWUP_S", "12.0"))
    piper_voice: str = os.getenv("JARVIS_PIPER_VOICE", "en_GB-alan-medium")
    # >1.0 = faster speech. Piper's length_scale is the inverse of this.
    voice_speed: float = float(os.getenv("JARVIS_VOICE_SPEED", "1.15"))
    voices_dir: Path = field(default_factory=lambda: DATA_DIR / "voices")
    audio_input_device: str = os.getenv("JARVIS_AUDIO_IN", "")
    audio_output_device: str = os.getenv("JARVIS_AUDIO_OUT", "")

    db_path: Path = field(default_factory=lambda: DATA_DIR / "jarvis.db")


settings = Settings()
DATA_DIR.mkdir(exist_ok=True)

BUDGET_CAPS = {
    "grok": settings.grok_monthly_cap_usd,
    "perplexity": settings.perplexity_monthly_cap_usd,
    "gen3d": settings.gen3d_monthly_cap_usd,
}
