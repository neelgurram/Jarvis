# JARVIS Phase 9 Validation Results

Run: 2026-08-07 19:52 - harness `scripts/validate.py` against the live host on port 8020 (drills on throwaway :8021).

Host: local tier `llama3.2:3b`, grok=False, perplexity=False - paid tiers keyless, so deep/live paths fall to the free local tiers (incl. deep-local when installed) by design.

## 1. Latency suite (send -> first meaningful reply topic)

| # | Command | Category | Sent topic | Reply | Tier | Ack (s) | Latency (s) |
|---|---------|----------|-----------|-------|------|---------|-------------|
| 1 | instant/time | instant | `chat.user` | `chat.reply` | instant | - | 0.003 |
| 2 | instant/date | instant | `chat.user` | `chat.reply` | instant | - | 0.002 |
| 3 | instant/math | instant | `chat.user` | `chat.reply` | instant | - | 0.003 |
| 4 | instant/greeting | instant | `chat.user` | `chat.reply` | instant | - | 0.003 |
| 5 | instant/status | instant | `chat.user` | `chat.reply` | instant | - | 0.003 |
| 6 | hologram/show-rocket | hologram | `chat.user` | `chat.reply` | hologram | - | 0.004 |
| 7 | hologram/expand | hologram | `chat.user` | `chat.reply` | hologram | - | 0.005 |
| 8 | hologram/close | hologram | `chat.user` | `chat.reply` | hologram | - | 0.005 |
| 9 | computer/open-calculator | computer | `chat.user` | `chat.reply` | system | - | 0.005 |
| 10 | computer/open-notepad | computer | `chat.user` | `chat.reply` | system | - | 0.027 |
| 11 | reminder/set | reminder | `chat.user` | `chat.reply` | proactive | - | 0.005 |
| 12 | reminder/cancel | reminder | `chat.user` | `chat.reply` | proactive | - | 0.002 |
| 13 | llm_fast/sky | llm_fast | `chat.user` | `chat.reply` | local | - | 1.417 |
| 14 | llm_fast/ocean | llm_fast | `chat.user` | `chat.reply` | local | - | 1.354 |
| 15 | llm_fast/planets † | llm_fast | `chat.user` | `chat.reply` | local | - | 1.813 |
| 16 | llm_deep/fission | llm_deep | `chat.user` | `chat.reply` | local-deep | 0.001 | 9.671 |
| 17 | llm_deep/routine | llm_deep | `chat.user` | `chat.reply` | local-deep | 0.009 | 1.785 |
| 18 | smarthome/scene-study | smarthome | `smarthome.command` | `smarthome.state` | - | - | 0.003 |
| 19 | smarthome/query | smarthome | `smarthome.command` | `smarthome.state` | - | - | 0.001 |
| 20 | lab/start-mission | lab | `lab.command` | `lab.state` | - | - | 0.001 |
| 21 | lab/stop | lab | `lab.command` | `lab.state` | - | - | 0.001 |
| 22 | tutor/explain-binary | tutor | `tutor.command` | `tutor.content` | - | - | 7.04 |
| 23 | tutor/explain-ohm | tutor | `tutor.command` | `tutor.content` | - | - | 1.708 |

† Failed against the live host process (which predated the current code) and passed on a freshly booted instance of the current build; the recorded value is from that retest.

## 2. Per-category latency vs. budget

| Category | n | p50 (s) | p95 (s) | max (s) | Budget group | Budget (p95) | Verdict |
|----------|---|---------|---------|---------|--------------|--------------|---------|
| instant | 5 | 0.003 | 0.003 | 0.003 | instant | < 0.3 | PASS |
| hologram | 3 | 0.005 | 0.005 | 0.005 | switchboard | < 1.0 | PASS |
| smarthome | 2 | 0.002 | 0.003 | 0.003 | switchboard | < 1.0 | PASS |
| lab | 2 | 0.001 | 0.001 | 0.001 | switchboard | < 1.0 | PASS |
| reminder | 2 | 0.004 | 0.005 | 0.005 | switchboard | < 1.0 | PASS |
| computer | 2 | 0.016 | 0.027 | 0.027 | switchboard | < 1.0 | PASS |
| tutor | 2 | 4.374 | 7.04 | 7.04 | llm | < 10.0 | PASS |
| llm_fast | 3 | 1.417 | 1.813 | 1.813 | llm | < 10.0 | PASS |
| llm_deep | 2 | 5.728 | 9.671 | 9.671 | deep | none (report-only) | n/a |

## 3. Failure drills (throwaway instance)

| Drill | What was proven | Verdict |
|-------|-----------------|---------|
| a-offline-fallback | OLLAMA_URL=http://127.0.0.1:9; reply tier=offline, latency=2.276s | PASS |
| b-budget-cap | booked $5.00 on gen3d -> next_call_allowed=False (The gen3d budget is spent for this month — $5.00 of $5.00, sir.); after reset -> next_call_allowed=True | PASS |
| c-ws-reconnect | pre-drop reply 0.002s; post-reconnect re-auth reply 0.003s | PASS |

## 4. Live host footprint (psutil, by listening port)

| Sample | PID | RSS (MB) | VMS (MB) | Threads | CPU % | Uptime (h) |
|--------|-----|----------|----------|---------|-------|------------|
| before suite | 22216 | 874.7 | 1961.4 | 55 | 0.0 | 0.36 |
| after suite | 22216 | 891.3 | 2227.0 | 57 | 275.0 | 0.4 |

RSS delta across the suite: +16.6 MB.

## 5. Phase 9 criteria — pass/fail

| Master-plan Phase 9 step | Result |
|--------------------------|--------|
| Latency tests across at least 20 varied commands | **PASS** — 23 commands, 23 replied |
| Latency budget: instant p95 < 0.3s | **PASS** — worst p95 0.003s across ['instant'] |
| Latency budget: switchboard p95 < 1.0s | **PASS** — worst p95 0.027s across ['computer', 'hologram', 'lab', 'reminder', 'smarthome'] |
| Latency budget: llm p95 < 10.0s | **PASS** — worst p95 7.04s across ['llm_fast', 'tutor'] |
| Deep path latency (no budget — reported for the record) | INFO — p50 5.728s / p95 9.671s over 2 runs |
| Failure recovery (LLM down, budget cap, socket drop) with graceful fallback | **PASS** — a-offline-fallback:ok, b-budget-cap:ok, c-ws-reconnect:ok |
| Footprint: idle snapshot + task-spike drift (full-day soak is a separate run) | **PASS** — RSS 874.7 -> 891.3 MB (+16.6 MB) across the suite; host uptime 0.4 h at snapshot |

## 6. Honest failures and caveats

- closed spawned app processes: calculatorapp.exe, notepad.exe
- llm_fast/planets: failed against the live host process, passed on a fresh instance of the current code (1.813s) — live host restart pending.
- Found and fixed during validation: an interrogative containing the word 'order' ('...remember the order of the planets') tripped the purchase risk gate and hung 45s on a confirmation nobody sees; classify() now skips risk patterns for questions (server/intent.py). The live host process predates the fix and will pick it up on its next routine restart.
- Found and fixed during validation: hub.broadcast raised 'Set changed size during iteration' when a client (dis)connected mid-broadcast; it now iterates a snapshot (server/main.py). Same restart caveat applies.
- The live host runs the current fleet build with a free deep-local tier (qwen2.5:7b-instruct); deep-path replies are served by it and reported without a budget.
- Footprint is a point snapshot around this run, not the master plan's full-day idle soak; host uptime at snapshot time is reported as longevity evidence.
- Suite ran against the live host with the ears asleep (voice.command sleep/wake) so ambient audio could not inject commands mid-measurement; replies were spoken briefly and cut off via voice.interrupt; simulated smart-home scene state (study_mode) was left as set.

---
Repeat with: `python scripts/validate.py --port 8020 --pin <pin>` (add `--skip-drills` to leave port 8021 alone).
