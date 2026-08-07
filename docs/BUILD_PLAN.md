# JARVIS Build Plan — Phase Status Map

Source of truth: [MASTER_PLAN.md](MASTER_PLAN.md). Status legend:
✅ built & verified · 🔄 in progress · 🧩 scaffolded/simulated (interface ready, real integration later) · ⏳ not started

| Phase | What | Status | Where / Notes |
|---|---|---|---|
| 0 | Victus baseline & resource thresholds | ✅ | `server/resource_monitor.py` — psutil telemetry @4s, CPU/RAM/battery gates |
| 1 | Idle Core (wake word, VAD, monitor, shell) | ✅ | `server/voice/` — openWakeWord "hey jarvis" (thr 0.38), Silero VAD, watchdog; spoken "shut down" sleeps the ears |
| 2 | Conversation Core (STT→LLM→TTS, follow-up, interrupt) | ✅ | faster-whisper base int8 (~450ms), 12s re-arming conversation window, wake-word barge-in, instant path (0ms trivial queries) |
| 3 | Memory layer | ✅ | `server/memory.py` — SQLite: profile, facts, messages, study log, boards, style vault |
| 4 | Tool-calling & orchestration | ✅ | `server/tools/` — registry + 9 built-ins; Grok native tool specs via catalog() (unused until a key exists) |
| 5 | Budget governor ($5/mo hard caps ×3) | ✅ | `server/budget.py` — pre-call blocking, 80% warning, month reset, log, dashboard; **proven by `/api/budget/simulate`** |
| 6 | Computer control | ⏳ | Planned Stage 8: safe app open/close, file ops w/ confirm, browser tasks |
| 7 | Proactive context engine | ⏳ | Planned Stage 8: reminders, routine awareness, study nudges |
| 8 | Safety & permission layer | ✅ | `server/safety.py` — confirm-gated delete/send/purchase/system; gestures structurally can't be destructive |
| 9 | Core validation & performance | ✅ | `scripts/validate.py` → [VALIDATION.md](VALIDATION.md) **passed 2026-08-07**: 23-command latency suite (instant p95 3 ms, switchboard p95 27 ms, LLM-fast p95 7.0 s — all budgets met), offline-fallback + budget-cap + WS-reconnect drills, RSS +17 MB across the suite. Found & fixed: question-phrasing risk-gate false positive, broadcast set-mutation race. Full-day idle soak still open |
| 10 | Grok routing finalization | ✅ | `server/llm_router.py` — tiered waterfall live; activates with XAI_API_KEY, budget-gated |
| 11 | Holographic layer core | ✅ | `client/js/stage/hologram/` — pedestal on the WebGL stage, materialize, part picking |
| 12 | Hologram manipulation | ✅ | Explode/reassemble (verified), **voice control** ("explode it", "highlight the X", "zoom in"), gestures wired |
| 13 | 3D model acquisition | 🧩 | 14 procedural schematic models (13 via fleet 🔄); free-asset search + gen3D API path documented, budget-gated by design |
| 14 | Hologram+whiteboard teaching mode | 🔄 | Compound intent opens tutor+board+hologram together; shared-context polish pending |
| 15 | Holographic visual design | ✅ | `client/css/tokens.css` — full cyan ramp, glass panels, materialize/derez, quality governor |
| 16 | Gesture language & key | 🔄 | Fleet building: MediaPipe classifier FSM (core 8 + layer 2), pinnable cheat sheet w/ live trainer |
| 17 | HUD desktop layer | 🔄 | Fleet building: telemetry rings, command banners, mode readout; `scripts/hud_window.py` for always-on-top |
| 18 | Smart-home command center | 🧩 | `server/smart_home.py` — simulated devices/scenes/automations + explain-why (plan says virtual first); Home Assistant swap-in documented |
| 19 | Robotics / digital-twin lab | 🧩 | `server/lab.py` — rover sim w/ obstacle avoidance @5Hz; ROS 2/Gazebo path documented in docstring |
| 20 | Study tutor mode | ✅ | `server/tutor.py` — depth levels, Socratic, adaptive quiz, review, plan (panel 🔄 fleet) |
| 21 | Whiteboard teaching | 🔄 | Server draw-ops + board persistence ✅; holographic-ink client = fleet; Excalidraw self-host documented as upgrade |
| 22 | Launcher / mode router | ✅ | `server/intent.py` — compound flows ("teach me how a PC works" → 3 surfaces) |
| 23 | Voice persona (Piper British) | ✅ | en_GB-alan-medium in-process, sentence-streamed, real RMS→orb; persona rules in system prompt |
| 24 | Multi-device access | 🔄 | Server binds 0.0.0.0; PWA manifest ✅; sw.js + `tailscale serve` HTTPS + iPad walkthrough = final stages |
| 25 | Personalization / Neel style clone | 🧩 | Full pipeline built (vault→analysis→prompt→feedback loop). **Needs your writing samples** — paste them in the STYLE panel |
| — | JARVIS orb (voice-reactive 3D presence) | ✅ | Beyond-plan feature: shader core + voice equator, 4 states, sentinel post |
| — | Dedicated projection screen | ✅ | `/hologram` — pure hologram display for a second monitor, same bus |

**Deferred by design** (interfaces ready, no installs): Home Assistant, Node-RED, ROS 2/Gazebo, Tailscale enrollment, custom bare-"Jarvis" wake-word training, style-clone LoRA fine-tuning.
