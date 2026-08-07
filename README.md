# J.A.R.V.I.S.

A unified, **local-first AI assistant** that behaves like one coherent intelligence across
voice, a holographic 3D environment, a teaching whiteboard, a desktop HUD, a smart-home
command center, and a digital-twin lab — built to the
[Final Master Build Plan](docs/MASTER_PLAN.md).

Host: HP Victus (the canonical server). Clients: any browser on the LAN or over
Tailscale — MacBook, iPad (installable PWA), other laptops.

## Quick start

```bash
pip install -r requirements.txt
python run.py
# open http://localhost:8020
```

That's it. With zero API keys and zero extra installs you get the full holographic hub,
the offline brain, and every simulated subsystem. If **Ollama** is running, JARVIS
automatically uses your local model as Tier 1. Copy `.env.example` → `.env` to add
Grok / Perplexity keys later — every paid call passes through the budget governor
($5.00/month hard cap per API, separate caps, automatic local fallback).

### The real voice (recommended)

```bash
pip install -r requirements-voice.txt
python scripts/voice_check.py     # verifies deps + downloads models (~1.5 GB total)
python run.py
```

Then just say **"Hey Jarvis…"** — always-on local wake word (openWakeWord),
Silero VAD, faster-whisper transcription, and the British `en_GB-alan-medium`
Piper voice speaking through your speakers. Follow-up window (no wake word for
8 s after a reply), barge-in interruption (say "Hey Jarvis" while he talks),
and trivial queries (time, math, greetings) answer instantly without the LLM.
Everything degrades to browser voice automatically if anything is missing.

## Try saying (or typing)

- *"Jarvis, teach me how a PC works"* — tutor + whiteboard + hologram open together
- *"Show me a graphics card"* — hologram loads the GPU model; explode it with an open palm
- *"Run study mode scene"* — smart-home scene fires (simulated devices)
- *"What have I spent on APIs?"* — budget dashboard
- *"Write like Neel: an email asking for an extension"* — style-clone pipeline

## Architecture

```
client (holographic PWA)  ⇄  WebSocket event bus  ⇄  FastAPI host (Victus)
  hologram · whiteboard          {"topic","data"}       conversation core
  tutor · HUD · smart home                              tiered model router
  lab · budget · gestures                               memory · safety · budget
                                                        simulated home + lab
```

- **Event bus** (`server/event_bus.py`) — every module publishes/subscribes; the
  WebSocket extends the same bus to every connected client.
- **Tiered router** (`server/llm_router.py`) — Tier 1 Ollama → Tier 2 Grok (xAI) →
  Tier 3 Perplexity (live info) → offline brain. Local-first always; paid tiers only
  when keys exist *and* the budget governor approves.
- **Budget governor** (`server/budget.py`) — $5.00/calendar-month hard cap per API,
  80% warning, day-1 reset, running log, silent local fallback at the cap.
- **Safety layer** (`server/safety.py`) — delete/send/purchase/system actions require
  explicit confirmation; gestures alone can never trigger anything destructive.
- **Memory** (`server/memory.py`) — SQLite: profile, preferences, conversation,
  study continuity, boards, writing-style corpus.
- **Hologram** (`client/js/hologram.js`) — Three.js holographic viewer with a
  procedural model library (PC, GPU, engine, DNA, arc reactor, …), explode/reassemble,
  part Q&A, head-tracked parallax.
- **Gestures** (`client/js/gestures.js`) — MediaPipe webcam hand tracking implementing
  the master plan's gesture language (open palm, fist, pinch, spread, point, air-tap,
  swipes, freeze). Cheat sheet lives in the GESTURES panel.
- **Voice** — browser speech in/out today (British male preference), with
  `server/voice/` scaffolding for the full local Piper + faster-whisper pipeline
  (Phase 23 upgrade path).

## Multi-device (Phase 24)

1. Install [Tailscale](https://tailscale.com) on the Victus and your other devices
   (same account).
2. Open `http://<victus-tailscale-name>:8020` from the MacBook/iPad.
3. iPad: Safari → Share → **Add to Home Screen** → full-screen JARVIS.

## Repo map

| Path | What |
|---|---|
| `server/` | FastAPI host: bus, router, memory, budget, safety, sims |
| `client/` | Holographic PWA: shell + panel modules |
| `docs/MASTER_PLAN.md` | The canonical build specification |
| `scripts/hud_window.py` | Optional always-on-top HUD window (pywebview) |

Budget rule honored throughout: **no hardware purchases, local-first, $15/month
absolute worst-case API ceiling — $0 by default.**
