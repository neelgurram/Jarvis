# JARVIS Setup

## 0. Run as a desktop app (no browser, no localhost typing)

Double-click **JARVIS** on your desktop. It silently boots the host if it isn't
running, then opens JARVIS in its own chromeless window with its own taskbar
entry — no address bar, no tabs. (The launcher is `JARVIS.bat`; the shortcut
wraps it via `scripts/launch_silent.vbs` so no console ever flashes.)

- Closing the window leaves the host (and his ears) running in the background —
  he still answers "Hey Jarvis" with no window open. To fully stop him:
  say *"Jarvis, shut down"* (sleeps the mic) or end `python.exe` in Task Manager.
- Start JARVIS automatically at login: press `Win+R`, type `shell:startup`,
  and copy the desktop shortcut in there.
- Alternative: in Edge/Chrome at `http://localhost:8020` use **⋯ → Apps →
  Install JARVIS** for a PWA install that behaves the same way.

## 1. Base (required, ~1 minute)

```powershell
cd C:\Users\gurra\Jarvis
pip install -r requirements.txt
python run.py          # → http://localhost:8020
```

Works immediately with zero keys: offline brain + all simulated systems.

## 2. Local models (Tier 1 — recommended)

Install [Ollama](https://ollama.com), then any chat model:

```powershell
ollama pull llama3.2:3b            # small & fast on CPU — everyday JARVIS fit
ollama pull qwen2.5:7b-instruct    # optional: FREE deep-reasoning tier
```

JARVIS auto-detects the first installed model on boot (override with
`OLLAMA_MODEL=` in `.env`). A ~3B model answers much faster on the Victus CPU
than large ones, so it stays the everyday brain.

**Deep local tier (free):** hard questions ("analyze…", "explain in depth…")
route to a stronger local model — default `qwen2.5:7b-instruct`, override with
`OLLAMA_DEEP_MODEL=` in `.env`. It only fires when that model is actually
installed; otherwise the deep path falls back to the fast model. JARVIS speaks
an acknowledgment ("On it, sir") immediately, then the 7B answers — expect
30–90 s on CPU for long analyses. Replies show the `local-deep` tier chip.
Deep-path order: Grok (if key + budget) → deep local → fast local → offline.

## 3. The real voice (wake word + British TTS)

```powershell
pip install -r requirements-voice.txt
python scripts/voice_check.py     # verifies + downloads models (~1.5 GB total)
python run.py
```

Say **"Hey Jarvis…"**. Tuning knobs in `.env`:

| Env | Default | Meaning |
|---|---|---|
| `JARVIS_WAKE_THRESHOLD` | 0.38 | Lower = more sensitive wake (more false positives) |
| `JARVIS_STT_MODEL` | base | `tiny` = 2× faster, slightly less accurate |
| `JARVIS_FOLLOWUP_S` | 12 | Conversation window after each reply (no wake word needed) |
| `JARVIS_VOICE` | 1 | `0` disables the whole local pipeline |

Diagnostics: `python scripts/voice_bench.py` (STT accuracy/latency table).
Voice commands: *"Jarvis, shut down"* → sleeps the ears (VOICE chip wakes him) ·
*"that's all"* → ends the conversation window.

## 4. Paid tiers (optional, $5/month hard-capped each)

Copy `.env.example` → `.env` and add any of `XAI_API_KEY` (Grok — deep
reasoning), `PERPLEXITY_API_KEY` (live web). The budget governor blocks any
call that would cross $5.00/calendar month per API and falls back to local.
Prove it without spending: `POST /api/budget/simulate {"api":"grok","amount":4}`.

## 5. Second-screen projection

Open `http://localhost:8020/hologram` on another monitor (or click **DISPLAY ⧉**
in the hologram panel). It joins the same bus — voice commands render there.

## 6. Other devices (MacBook / iPad)

1. Install [Tailscale](https://tailscale.com) on the Victus + the device (same account).
2. Visit `http://<victus-name>:8020` from the device.
3. iPad: Safari → Share → **Add to Home Screen**.
For installable-PWA + service worker: front the port with HTTPS once:
`tailscale serve --bg 8020`.

## 7. Teach it to write like you

Open the **STYLE** panel → paste 5–10 real samples of your writing (essays,
emails, messages), tagged by kind → RE-ANALYZE. Then ask:
*"Write like Neel: an email to my teacher asking for an extension."*
Correct it with the feedback buttons — corrections fold into future drafts.

## 8. Later upgrades (documented, not installed)

- **Home Assistant + Node-RED**: replace `server/smart_home.py`'s simulator with
  a bridge to HA's WebSocket API — the bus topics stay identical.
- **ROS 2 + Gazebo**: replace `server/lab.py`'s rover sim with a rosbridge
  subscriber publishing the same `lab.telemetry` shape.
- **Custom wake word**: train a bare-"jarvis" openWakeWord model (Colab
  pipeline) and set `JARVIS_WAKE_MODEL`.
- **Piper voice alternatives**: `en_GB-northern_english_male-medium`, or audition
  speakers inside `en_GB-vctk-medium` (`python -m piper.download_voices <name>`
  from `data/voices`, then `JARVIS_PIPER_VOICE=`).
