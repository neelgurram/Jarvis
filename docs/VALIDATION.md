# JARVIS Phase 9 Validation Results

Run: 2026-08-07 20:15 - harness `scripts/validate.py` against the live host on port 8020 (drills on throwaway :8021).

Host: local tier `llama3.2:3b`, grok=False, perplexity=False - paid tiers keyless, so deep/live paths fall to the free local tiers (incl. deep-local when installed) by design.

## 1. Latency suite (send -> first meaningful reply topic)

| # | Command | Category | Sent topic | Reply | Tier | Ack (s) | Latency (s) |
|---|---------|----------|-----------|-------|------|---------|-------------|
| 1 | instant/time | instant | `chat.user` | `chat.reply` | instant | - | 2.078 |
| 2 | instant/date | instant | `chat.user` | `chat.reply` | instant | - | 0.008 |
| 3 | instant/math | instant | `chat.user` | `chat.reply` | instant | - | 0.007 |
| 4 | instant/greeting | instant | `chat.user` | `chat.reply` | instant | - | 0.012 |
| 5 | instant/status | instant | `chat.user` | `chat.reply` | instant | - | 0.008 |
| 6 | hologram/show-rocket | hologram | `chat.user` | `chat.reply` | hologram | - | 0.004 |
| 7 | hologram/expand | hologram | `chat.user` | `chat.reply` | hologram | - | 0.006 |
| 8 | hologram/close | hologram | `chat.user` | `chat.reply` | hologram | - | 0.004 |
| 9 | computer/open-calculator | computer | `chat.user` | `chat.reply` | system | - | 0.011 |
| 10 | computer/open-notepad | computer | `chat.user` | `chat.reply` | system | - | 0.033 |
| 11 | reminder/set | reminder | `chat.user` | `chat.reply` | proactive | - | 0.005 |
| 12 | reminder/cancel | reminder | `chat.user` | `chat.reply` | proactive | - | 0.004 |
| 13 | llm_fast/sky | llm_fast | `chat.user` | `chat.reply` | local | - | 5.3 |
| 14 | llm_fast/ocean | llm_fast | `chat.user` | `chat.reply` | local | - | 1.429 |
| 15 | llm_fast/planets | llm_fast | `chat.user` | `chat.reply` | local | - | 1.447 |
| 16 | llm_deep/fission | llm_deep | `chat.user` | `chat.reply` | local-deep | 0.002 | 9.91 |
| 17 | llm_deep/routine | llm_deep | `chat.user` | `chat.reply` | local-deep | 0.002 | 1.946 |
| 18 | smarthome/scene-study | smarthome | `smarthome.command` | `smarthome.state` | - | - | 0.001 |
| 19 | smarthome/query | smarthome | `smarthome.command` | `smarthome.state` | - | - | 0.003 |
| 20 | lab/start-mission | lab | `lab.command` | `lab.state` | - | - | 0.001 |
| 21 | lab/stop | lab | `lab.command` | `lab.state` | - | - | 0.001 |
| 22 | tutor/explain-binary | tutor | `tutor.command` | `tutor.content` | - | - | 6.754 |
| 23 | tutor/explain-ohm | tutor | `tutor.command` | `tutor.content` | - | - | 1.622 |

## 2. Per-category latency vs. budget

| Category | n | p50 (s) | p95 (s) | max (s) | Budget group | Budget (p95) | Verdict |
|----------|---|---------|---------|---------|--------------|--------------|---------|
| instant | 5 | 0.008 | 2.078 | 2.078 | instant | < 0.3 | **FAIL** |
| hologram | 3 | 0.004 | 0.006 | 0.006 | switchboard | < 1.0 | PASS |
| smarthome | 2 | 0.002 | 0.003 | 0.003 | switchboard | < 1.0 | PASS |
| lab | 2 | 0.001 | 0.001 | 0.001 | switchboard | < 1.0 | PASS |
| reminder | 2 | 0.005 | 0.005 | 0.005 | switchboard | < 1.0 | PASS |
| computer | 2 | 0.022 | 0.033 | 0.033 | switchboard | < 1.0 | PASS |
| tutor | 2 | 4.188 | 6.754 | 6.754 | llm | < 10.0 | PASS |
| llm_fast | 3 | 1.447 | 5.3 | 5.3 | llm | < 10.0 | PASS |
| llm_deep | 2 | 5.928 | 9.91 | 9.91 | deep | none (report-only) | n/a |

## 3. Failure drills (throwaway instance)

| Drill | What was proven | Verdict |
|-------|-----------------|---------|
| a-offline-fallback | OLLAMA_URL=http://127.0.0.1:9; reply tier=offline, latency=2.261s | PASS |
| b-budget-cap | booked $5.00 on gen3d -> next_call_allowed=False (The gen3d budget is spent for this month — $5.00 of $5.00, sir.); after reset -> next_call_allowed=True | PASS |
| c-ws-reconnect | pre-drop reply 0.003s; post-reconnect re-auth reply 0.002s | PASS |

## 4. Live host footprint (psutil, by listening port)

| Sample | PID | RSS (MB) | VMS (MB) | Threads | CPU % | Uptime (h) |
|--------|-----|----------|----------|---------|-------|------------|
| before suite | 26940 | 459.9 | 1479.2 | 46 | 0.0 | 0.31 |
| after suite | 26940 | 934.3 | 2176.9 | 58 | 190.6 | 0.33 |

RSS delta across the suite: +474.4 MB.

## 5. Phase 9 criteria — pass/fail

| Master-plan Phase 9 step | Result |
|--------------------------|--------|
| Latency tests across at least 20 varied commands | **PASS** — 23 commands, 23 replied |
| Latency budget: instant p95 < 0.3s | **FAIL** — worst p95 2.078s across ['instant'] |
| Latency budget: switchboard p95 < 1.0s | **PASS** — worst p95 0.033s across ['computer', 'hologram', 'lab', 'reminder', 'smarthome'] |
| Latency budget: llm p95 < 10.0s | **PASS** — worst p95 6.754s across ['llm_fast', 'tutor'] |
| Deep path latency (no budget — reported for the record) | INFO — p50 5.928s / p95 9.91s over 2 runs |
| Failure recovery (LLM down, budget cap, socket drop) with graceful fallback | **PASS** — a-offline-fallback:ok, b-budget-cap:ok, c-ws-reconnect:ok |
| Footprint: idle snapshot + task-spike drift (full-day soak is a separate run) | **FAIL** — RSS 459.9 -> 934.3 MB (+474.4 MB) across the suite; host uptime 0.33 h at snapshot |

## 6. Honest failures and caveats

- closed spawned app processes: calculatorapp.exe, notepad.exe
- Footprint is a point snapshot around this run, not the master plan's full-day idle soak; host uptime at snapshot time is reported as longevity evidence.
- Suite ran against the live host with the ears asleep (voice.command sleep/wake) so ambient audio could not inject commands mid-measurement; replies were spoken briefly and cut off via voice.interrupt; simulated smart-home scene state (study_mode) was left as set.

---
Repeat with: `python scripts/validate.py --port 8020 --pin <pin>` (add `--skip-drills` to leave port 8021 alone).
