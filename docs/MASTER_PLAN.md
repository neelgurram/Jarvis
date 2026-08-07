Jarvis — Final Master Build Plan
Complete unified specification: Jarvis core, hologram environment, whiteboard tutor, HUD OS, smart home, digital-twin lab, voice persona, multi-device access, and personalization/training
Target host hardware: HP Victus (Ryzen 7, AMD)
Base cloud AI: Grok (xAI API)
Local AI: Ollama-hosted local model
Budget rule: no hardware purchases; local-first by default; paid APIs only within capped budgets
Personalization target: writing style cloned to match Neel
Status: FINAL consolidated build plan for Claude Code implementation
0. How to use this document
This is the single canonical build specification for the entire project. It replaces all prior partial plans. Every module, tool choice, phase, and step needed to build Jarvis and the hologram environment from zero is defined here. Claude Code should treat this file as the source of truth and build phases in the order listed in Section 20 (Master Build Order).
1. Project vision
Jarvis is a unified, local-first AI assistant system that behaves like one coherent intelligence across multiple interaction surfaces:
conversational voice assistant,
computer-control agent,
study tutor,
visual whiteboard teacher,
holographic 3D interaction environment,
HUD-style desktop overlay,
smart-home command center,
robotics/digital-twin simulation lab,
and a personal writing-style clone of Neel.
Jarvis must run primarily on the HP Victus without noticeably degrading everyday performance, must be usable from other devices (MacBook, iPad, other laptops) as secure clients, and must default to local compute with cloud calls (Grok via xAI API, Perplexity API) reserved for cases that clearly need them.
2. Non-negotiable constraints
No new hardware purchases. Built-in webcam, microphone, and existing peripherals only.
Local-first behavior for all steady-state operation.
Low idle footprint — heavy modules activate only on demand and pass through a resource gate.
One unified assistant experience — all modes are opened through Jarvis, not separate disconnected apps.
Multi-device capable — HP Victus is the host/server; other devices are secure clients.
Budget-capped paid API usage, with local fallback always preferred.
Personalization system must be able to write in Neel's voice on request.
No irreversible action (delete, send, purchase, system-critical change) may be triggered by gesture or ambiguous voice command alone — confirmation is mandatory.
3. Canonical technology stack
3.1 Base AI models
Premium/base cloud reasoning model: Grok, accessed via the xAI API. Used for hard reasoning, difficult coding, long-context synthesis, and advanced agentic tool-use tasks.[web:548][web:549][web:556]
Local everyday model: Ollama-hosted 7B-class open model, used for default conversation, quick tasks, and anything that does not require premium reasoning.
Secondary cloud API: Perplexity API, used specifically for live/current web information retrieval.
Optional 3D-generation APIs: text-to-3D / image-to-3D services, used only when a free/open 3D asset cannot be found for the hologram system.
3.2 Voice pipeline
Wake word detection: openWakeWord.
Voice activity detection: Silero VAD.
Speech-to-text: faster-whisper (tiny/base/small, int8 on CPU depending on load).
Text-to-speech baseline: Piper (fast, local, low-latency).[web:514][web:518]
Text-to-speech naturalness upgrade path (optional later phase): Kokoro-class local TTS or a fine-tuned/cloned voice model, evaluated for quality vs. resource cost on the Victus.[web:505][web:506][web:513]
3.3 Orchestration and reasoning
Tool-calling / function-calling framework compatible with both the local model and the Grok API.[web:556]
Fast-path / deep-path router (simple intents handled locally and instantly; complex intents routed to Grok or a heavier local pipeline).
Local event bus connecting all modules (voice core, hologram, whiteboard, HUD, smart home, lab).
Persistent memory layer (user profile, preferences, task history, writing style profile).
Budget governor (tracks and caps all paid API usage).
Permissions/safety layer (confirmation gating for risky actions).
3.4 Visual / interaction layer
3D rendering engine: Three.js, used for the holographic viewer.
Hand tracking: MediaPipe Hands, webcam-based, no additional hardware required.[web:360][web:405][web:498]
Head/face tracking for parallax depth illusion: MediaPipe Face Landmarker.
Whiteboard system: Excalidraw (MIT-licensed, open source, local-first, self-hostable).[web:493][web:499][web:501]
HUD overlay framework: lightweight always-on-top overlay layer built on web technologies (HTML/CSS/JS) rendered through a local lightweight shell.
3.5 Smart home and lab layer
Smart-home backbone: Home Assistant, chosen for explicit local-first, privacy-first control.[web:459][web:494]
Automation engine: Node-RED.
Robotics/digital-twin baseline: ROS 2 + Gazebo.
Optional richer simulation branch (later phase): O3DE.
3.6 Multi-device access layer
Private network layer for remote/off-network access: Tailscale (macOS, iOS/iPadOS, Windows clients).[web:534][web:535][web:536][web:538][web:541][web:545]
Client interface format: installable web app / PWA.
iPad: Safari → Share → Add to Home Screen.[web:519][web:522][web:524]
MacBook: Safari → Add to Dock, or installable PWA via Chrome/Edge/Brave.[web:539][web:540][web:542][web:544][web:547]
Other Windows laptop: same web client, or lightweight desktop wrapper if needed later.
4. System architecture
4.1 Three-core runtime model
Idle Core (always on, minimal footprint):
wake word detection,
voice activity detection,
system resource monitor,
event/listener shell.
Conversation Core (activated on interaction):
speech-to-text,
local LLM reasoning or Grok routing,
text-to-speech,
intent classification,
fast/deep router,
follow-up window and interruption handling.
Task Core (activated only when needed):
hologram environment,
whiteboard rendering/control,
computer control,
smart-home orchestration,
digital-twin simulation,
multi-agent workflows,
vision fallback,
3D model acquisition pipeline.
4.2 Resource gate
Every Task Core module must check current CPU, RAM, battery, and thermal state before launching. If resources are constrained, Jarvis should reduce quality, defer the task, or explicitly ask before proceeding.
4.3 Unified event bus
All modules (voice core, hologram, whiteboard, HUD, smart home, lab, memory) communicate through one internal event bus so state and context are shared consistently across the whole system.
4.4 Model router
A tiered router decides which brain handles each request:
Tier 1 — Local model: default for everyday conversation and simple tasks.
Tier 2 — Grok (xAI API): premium tier for hard reasoning, difficult coding, agentic multi-step tasks, and long-context work.[web:548][web:556]
Tier 3 — Perplexity API: used specifically when live/current information is required.
Tier 4 — 3D generation APIs: used only inside the hologram model-acquisition pipeline when free assets are unavailable.
4.5 Client/server model
The HP Victus is the canonical host running all heavy compute and holding the canonical memory/profile. MacBook, iPad, and any additional laptop connect as clients over a secure private network and access Jarvis through a web client/PWA rather than running a full independent copy of the stack.
5. Detailed build phases
Each phase below lists purpose, dependencies, and concrete steps.
PHASE 0 — HP Victus performance baseline and optimization
Purpose: Ensure the host machine has headroom before any Jarvis component is installed.
Steps:
Audit and disable unnecessary startup applications.
Audit background processes and disable non-essential ones.
Set a dedicated balanced/performance-aware power profile for Jarvis usage sessions.
Record baseline CPU, RAM, and battery metrics while idle (no Jarvis running) for later comparison.
Record baseline CPU, RAM, and battery metrics under typical daily workload (browser, IDE, apps you normally run).
Define resource thresholds (CPU%, RAM%, battery%, thermal state) that will later gate Task Core modules.
Set up a lightweight persistent resource-monitoring script that Jarvis's Idle Core will later reuse.
PHASE 1 — Idle Core
Purpose: Build the always-on, minimal-footprint listening layer.
Steps:
Install and configure openWakeWord with a wake phrase for "Jarvis."
Install and configure Silero VAD to detect speech start/stop around the wake event.
Build the resource monitor service using thresholds from Phase 0.
Build the event/listener shell that will later dispatch events to Conversation Core and Task Core.
Verify idle CPU/RAM footprint stays within the target range defined in Phase 0.
Test wake-word reliability across different volumes, distances, and background noise levels.
PHASE 2 — Conversation Core
Purpose: Enable Jarvis to actually converse.
Steps:
Install faster-whisper and benchmark tiny/base/small model sizes for latency vs. accuracy on the Victus CPU.
Select the default STT model size based on benchmark results (favor lower latency unless accuracy is unacceptable).
Install Ollama and pull a 7B-class local model suitable for CPU inference.
Build the local reasoning wrapper that sends transcribed text to the local model and returns a response.
Install and configure Piper for baseline TTS output.
Build the audio playback pipeline connecting STT → reasoning → TTS.
Implement immediate acknowledgment responses for longer-running requests ("On it," "Give me a second").
Implement a follow-up window so consecutive commands don't require repeating the wake word every time.
Implement interruption handling so you can cut off Jarvis mid-response.
Build the fast-path/deep-path router:
Fast path: simple intents answered instantly by the local model.
Deep path: complex intents routed toward Grok or heavier local processing.
Test round-trip latency from end-of-speech to start-of-response and tune model sizes accordingly.
PHASE 3 — Memory layer
Purpose: Give Jarvis persistent understanding of you and ongoing tasks.
Steps:
Design the memory schema: user profile, preferences, task history, project context, writing-style profile placeholder.
Build a local persistent storage layer (lightweight local database) for memory.
Implement session memory for short-term context within a conversation.
Implement long-term memory writes for durable facts, preferences, and recurring project context.
Implement memory retrieval so relevant past context is pulled into new conversations automatically.
Add study-continuity memory specifically for tutor mode (tracks what topics have been covered and where you struggled).
PHASE 4 — Tool-calling and orchestration framework
Purpose: Let Jarvis actually take actions, not just talk.
Steps:
Define a local command schema (tool name, parameters, expected output format).
Build the internal event bus that all modules will publish to and subscribe from.
Build a unified tool-registration system so new modules (hologram, whiteboard, smart home, lab) can register their available actions.
Implement Grok tool/function-calling integration using the xAI API's tool-use support.[web:556]
Implement local-model tool-calling support for simple actions that don't need Grok.
Test end-to-end: voice command → intent classification → correct tool selected → tool executed → response delivered.
PHASE 5 — Budget governor
Purpose: Prevent runaway API costs. This is a hard, non-negotiable spending limit.
Exact budget rule (must be implemented exactly as follows):
Grok API (xAI): hard cap of $5.00 per calendar month.
Perplexity API: hard cap of $5.00 per calendar month.
Any 3D-generation API (text-to-3D / image-to-3D): hard cap of $5.00 per calendar month.
Each API has its own separate $5/month cap — caps do not share or pool across APIs.
Caps reset at the start of each calendar month (day 1, 00:00 local time).
No API may ever be called if doing so would push that API's running monthly total above its $5.00 cap.
Steps:
Hard-code the three budget caps into a single config file: grok_monthly_cap_usd = 5.00, perplexity_monthly_cap_usd = 5.00, gen3d_monthly_cap_usd = 5.00.
Build a usage logger that records every paid API call, its exact cost (from the API's returned usage/token data), a timestamp, and a running monthly total per API.
Before every paid API call, check: would this call's estimated cost push the running total over that API's $5.00 cap? If yes, block the call.
Build automatic local-fallback behavior: when a cap is reached, Jarvis silently routes the request to the local model instead of failing outright, and tells you the cap was hit.
Build a confirmation prompt for any action that would trigger a paid 3D-generation call, showing estimated cost and remaining monthly budget before proceeding.
Build a monthly reset job that zeroes each API's running total at the start of each new calendar month.
Build a simple usage dashboard/report showing, for each API: amount spent this month, amount remaining out of $5.00, and days left until reset.
Add a warning notification at 80% of any cap (i.e., $4.00 spent) so you get advance notice before a hard cutoff.
Test the cap by simulating usage up to $5.00 on each API individually and confirming the system blocks further paid calls and falls back to local processing.
PHASE 6 — Computer control
Purpose: Let Jarvis operate parts of your computer safely.
Steps:
Implement safe app open/close actions.
Implement safe file operations (create, move, rename) with confirmation for destructive ones (delete/overwrite).
Implement safe browser task automation (open URL, search, navigate) with clear scope limits.
Implement a permission whitelist defining exactly which actions can run without confirmation and which always require confirmation.
Test computer-control actions under real usage and adjust confirmation thresholds.
PHASE 7 — Proactive context engine
Purpose: Let Jarvis anticipate needs instead of only reacting.
Steps:
Implement reminders tied to memory and schedule context.
Implement routine awareness (e.g., recognizing recurring study sessions or work patterns).
Implement study-continuity nudges ("You were working on X yesterday, want to continue?").
Implement context-sensitive suggestions based on active app/task without being intrusive.
PHASE 8 — Safety and permission layer
Purpose: Make sure nothing destructive happens accidentally.
Steps:
Define a master list of risky action categories (delete, send, purchase, system change, automation triggers with real-world effects).
Require explicit verbal or secondary confirmation for every risky action category.
Implement a whitelist/blacklist system per module (computer control, smart home, lab).
Implement gesture-specific safety rules so no gesture alone can trigger a risky action (see Section 9).
Test safety gating deliberately by attempting risky commands and verifying confirmation is always required.
PHASE 9 — Core validation and performance tuning
Purpose: Confirm the base assistant meets the "slight impact only" performance rule.
Steps:
Measure idle footprint with Idle Core running continuously for a full day.
Measure task-spike footprint when Conversation Core and one Task Core module are active simultaneously.
Run latency tests across at least 20 varied voice commands.
Test failure recovery (e.g., STT fails, model times out, tool call errors) and confirm graceful fallback messaging.
Run a long-session stability test (several hours) to check for memory leaks or performance drift.
PHASE 10 — Base AI routing finalization
Purpose: Lock in the Grok-based premium routing layer.
Steps:
Configure the xAI API client with authentication and endpoint access.[web:548][web:549]
Implement routing logic that sends deep-path requests to Grok and fast-path requests to the local model.
Implement Grok tool-calling for agentic multi-step tasks (coding, research synthesis, complex reasoning).[web:556]
Implement graceful fallback to the local model if the Grok API is unavailable or the budget cap is reached.
Test a range of task types to confirm correct tier routing (simple → local, complex → Grok).
6. Holographic interaction system
PHASE 11 — Holographic Interaction Layer core
Purpose: Build the pseudo-holographic 3D environment.
Steps:
Set up a local Three.js scene as the rendering foundation.
Integrate MediaPipe Hands for webcam-based hand tracking.[web:360][web:405][web:498]
Integrate MediaPipe Face Landmarker for head-tracked parallax depth illusion.
Build the local bridge connecting Jarvis's tool-calling layer to the Three.js scene (so voice commands can control the scene).
Implement voice-triggered launch: "Jarvis, open hologram mode" opens the scene automatically.
Implement basic object loading into the scene from a local asset folder.
PHASE 12 — Hologram manipulation capabilities
Steps:
Implement grab-and-move behavior tied to pinch-and-hold + pinch-and-drag gestures.
Implement scale-up/scale-down behavior tied to two-hand spread/contract gestures.
Implement rotate behavior tied to wrist-twist-while-grabbing gesture.
Implement explode-view behavior tied to open-palm gesture.
Implement reassemble behavior tied to closed-fist gesture.
Implement part-selection and Q&amp;A: pointing at a part plus air-tap opens contextual info, which Jarvis can explain verbally.
Test each gesture-to-action mapping individually before combining them.
PHASE 13 — 3D model acquisition pipeline
Steps:
Build a search step that checks free/open 3D model sources first for a requested object.
Build a loader that imports free assets directly into the Three.js scene.
Build a fallback step that calls a text-to-3D or image-to-3D API only when no free asset is found, gated by budget governor confirmation.
Cache acquired models locally so repeat requests don't require repeated searches or paid calls.
PHASE 14 — Hologram + whiteboard combined teaching mode
Steps:
Build a shared session context so hologram mode and whiteboard mode can be open simultaneously and reference the same topic.
Implement Jarvis logic to decide when a teaching request should open hologram mode, whiteboard mode, or both.
Test a full teaching flow: request → both modules open → object loads → whiteboard shows supporting diagram → verbal explanation ties both together.
PHASE 15 — Hologram and control hub visual design implementation
Purpose: Implement the holographic light-blue/cyan look and feel.
Steps:
Define the visual design tokens: dark/neutral base surfaces, light-blue/cyan accent color, thin luminous borders, translucent glass-like panels.
Implement translucent panel styling with layered depth cues and subtle scan/grid detailing in the hologram viewer.
Apply the same visual language to the Jarvis control hub so both feel like one connected environment.
Verify readability and information density are preserved (avoid neon clutter).
Test the visual design at both desktop resolution and reduced-quality client rendering (for MacBook/iPad access).
7. Gesture language system
PHASE 16 — Gesture language specification and gesture key
Purpose: Build one consistent, memorable gesture vocabulary across all visual modules.
Core gesture table:
<w:tblPr><w:tblStyle w:val="TableGrid"/><w:jc w:val="center"/><w:tblCellSpacing w:w="0" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="2" w:space="0" w:color="000000"/><w:left w:val="single" w:sz="2" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="2" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="2" w:space="0" w:color="000000"/></w:tblBorders><w:tblCellMar><w:top w:type="dxa" w:w="80"/><w:left w:type="dxa" w:w="160"/><w:bottom w:type="dxa" w:w="80"/><w:right w:type="dxa" w:w="160"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2378"/><w:gridCol w:w="2378"/><w:gridCol w:w="2378"/><w:gridCol w:w="2378"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Gesture
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Default meaning
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Hologram use
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Whiteboard / hub use
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Open palm
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Show / open
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Summon controls, explode preview
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Open tools, quick actions
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Closed fist
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Stop / close
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Reassemble, end manipulation
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">End edit, dismiss panel
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Pinch and hold
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Grab
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Grab object/part
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Grab selected item
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Pinch and drag
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Move
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Move object/part
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Move selection/panel
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Two-hand spread
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Expand
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Scale model up
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Zoom in
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Two-hand contract
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Compress
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Scale model down
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Zoom out
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Wrist twist while grabbing
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Rotate
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Rotate object/part
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Rotate selected element
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Index finger point
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Target
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Highlight part
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Point at item/region
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Air tap
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Confirm
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Open contextual info
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Confirm tool/placement
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Swipe left
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Previous
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Previous part/view
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Previous step/tab
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Swipe right
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Next
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Next part/view
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Next step/tab
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Swipe up
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">More
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Show extra detail
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Reveal more / expand
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Swipe down
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Less
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Hide detail
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Collapse / simplify
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Two open palms held steady
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Pause / freeze
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Freeze model
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Freeze board/UI
Steps:
Implement the core 8 gestures first: open palm, closed fist, pinch hold, pinch drag, two-hand spread/contract, point, swipe left/right.
Validate reliability of the core 8 gestures across varied lighting and webcam angles before adding more.
Add second-layer gestures: wrist twist, air tap, swipe up/down, two open palms steady.
Build a visible in-app gesture key/cheat sheet accessible from both the hologram UI and the Jarvis control hub.
Make the gesture key pinnable/dismissible so it can be referenced during learning and hidden once memorized.
Implement the safety rule: no destructive or irreversible action may be triggered by gesture alone; require voice or secondary confirmation for anything risky.
8. HUD desktop layer
PHASE 17 — HUD Desktop Layer
Purpose: Give Jarvis a visible presence on the computer like a suit operating system.
Steps:
Build a lightweight always-on-top overlay shell using web technologies.
Implement status overlays (active mode, listening state, system telemetry).
Implement command banners for recent actions and confirmations.
Implement active-mode indicators (idle, conversation, hologram, whiteboard, smart home, lab).
Implement quick controls (mute, pause, mode switch, gesture key toggle).
Apply the holographic light-blue/cyan visual design from Phase 15.
Benchmark HUD overhead and optimize until it stays within the "slight impact only" performance target.
9. Smart-home command center
PHASE 18 — Smart-Home Command Center
Purpose: Let Jarvis control and explain home/room automations.
Steps:
Install and configure Home Assistant as the local-first smart-home backbone.[web:459][web:494]
Install and configure Node-RED for automation logic.
Build the Jarvis-to-Home-Assistant bridge using the tool-calling framework from Phase 4.
Implement state queries ("Is the desk lamp on?").
Implement scene execution ("Run study mode scene").
Implement automation pause/resume commands.
Implement "explain why" logic so Jarvis can describe why an automation fired.
Set up virtual/simulated devices for testing before any real smart-home hardware is added later.
10. Robotics / digital-twin lab
PHASE 19 — Robotics / Digital-Twin Lab
Purpose: Give Jarvis a simulated engineering environment.
Steps:
Install ROS 2 and a baseline Gazebo simulation environment.
Build the Jarvis-to-ROS 2 bridge for reading topics/streams.
Implement goal-sending commands from Jarvis to the simulated robot.
Implement mission launch/stop commands.
Implement HUD telemetry overlay for lab status (Phase 17 integration).
Document the path for later connecting real hardware once available.
Evaluate O3DE as an optional richer simulation branch after the ROS 2/Gazebo baseline is stable.
11. Study tutor mode
PHASE 20 — Study Tutor Mode
Purpose: Make Jarvis teach, not just answer.
Steps:
Build multi-depth explanation logic (short answer → medium explanation → deep dive, selectable).
Implement Socratic questioning mode for guided discovery instead of direct answers.
Implement guided step-by-step walkthroughs for problem-solving.
Implement quiz mode with adaptive difficulty based on memory of past performance.
Implement review mode that resurfaces previously struggled topics.
Implement study-plan generation tied to memory/context (Phase 3, Phase 7).
Test tutor mode against real study material you're currently using.
12. Whiteboard teaching system
PHASE 21 — Whiteboard Teaching Interface
Purpose: Give Jarvis a visual teaching surface.
Steps:
Deploy Excalidraw locally/self-hosted as the whiteboard baseline.[web:493][web:499][web:501]
Build the Jarvis-to-Excalidraw bridge so voice commands can draw, label, and annotate.
Implement diagram templates for common needs: concept maps, timelines, architecture sketches, equation layouts.
Implement save/resume functionality for boards tied to memory (Phase 3).
Implement progressive reveal (Jarvis adds to the board step by step rather than dumping everything at once).
Implement export of finished boards as study summaries.
Integrate with hologram mode per Phase 14 for combined teaching sessions.
13. Unified launcher / mode router
PHASE 22 — Interface Launcher / Mode Router
Purpose: Make Jarvis open the correct module automatically.
Steps:
Build an intent classifier that maps requests to one or more modules (hologram, whiteboard, tutor, smart home, lab, none).
Implement session focus logic so requesting an already-open module focuses it instead of duplicating it.
Implement context passing so opening a new module carries over relevant conversation context.
Test compound flows: "Teach me how a PC works" → tutor + whiteboard + hologram all open together with shared context.
Test narrow flows: "Open hologram mode and show me a graphics card" → only hologram opens.
14. Voice persona system
PHASE 23 — Jarvis Voice Persona System (how Jarvis actually talks back to you)
Purpose: Give Jarvis a real, audible voice so it speaks its responses out loud instead of only displaying text, and make that voice sound like a refined AI assistant.
How this actually works, end to end: Jarvis's spoken voice is produced entirely by a local text-to-speech (TTS) engine called Piper. The pipeline is: your speech → faster-whisper turns it into text → the local model or Grok generates a text reply → Piper converts that reply text into an audio waveform → the audio plays through your laptop speakers. Piper runs completely offline on the CPU, requires no API key, and is fast enough for real-time conversation.[web:295][web:575][web:579][web:582]
Exact installation and setup steps:
Create a Python virtual environment for Jarvis's voice components:
python3 -m venv jarvis-voice-envsource jarvis-voice-env/bin/activate
Install Piper via pip (this installs the engine, the CLI, and the Python module in one step):
pip install piper-tts
[web:295][web:576][web:580]
Download a starter English voice model (this pulls both required files — the .onnx model and its matching .onnx.json config):
python3 -m piper.download_voices en_US-lessac-medium
[web:576][web:295]
Verify the voice works by synthesizing a test line to a file and playing it back:
echo 'Hello, I am Jarvis, running entirely on your own machine.' | piper -m en_US-lessac-medium -f test.wav
then play test.wav to confirm audio output.[web:576][web:577]
For real-time spoken responses (not just saved files), stream raw audio directly to the speakers instead of writing a file first:
echo 'This will play immediately on your speakers.' | piper -m en_US-lessac-medium --output-raw | aplay -r 22050 -f S16_LE -t raw -
(On Windows/macOS, replace aplay with the equivalent local audio-playback step in the Python integration below.)[web:576][web:577]
Install the remaining Python audio dependencies needed to pipe Piper's output directly into Jarvis's own process rather than the command line:
pip install sounddevice numpy
[web:575][web:582]
Build the speak() function inside Jarvis's Conversation Core that: (a) takes the text reply from the local model or Grok, (b) opens Piper as a subprocess with --output-raw, (c) reads the raw PCM audio bytes back from Piper, (d) converts them to a NumPy array, and (e) plays them through the speakers using sounddevice. This is the exact mechanism that makes Jarvis "talk back" instead of only showing text.[web:575][web:582]
Wire this speak() function into the end of the Conversation Core's response pipeline (built in Phase 2) so every spoken-mode reply is automatically sent to Piper and played out loud.
Confirm low-latency streaming by testing that audio playback begins while Piper is still synthesizing later parts of a longer sentence, rather than waiting for the entire response to finish generating first.[web:582]
Voice selection and quality:10. Browse the full Piper voice library (Hugging Face rhasspy/piper-voices) and test 2–3 candidate English voices for tone and clarity before locking in a default.[web:577][web:295]11. Write the Jarvis speaking-style guide into the system prompt: concise by default, calm, precise, low emotional volatility, light wit only when appropriate, never overly casual.12. Test baseline voice output against the style guide for tone consistency.
Optional future upgrade path:13. Evaluate Kokoro-class or other higher-naturalness local TTS engines for a future voice-quality upgrade, benchmarking resource cost on the Victus.[web:505][web:506][web:513]14. If pursuing a more distinctive/cloned voice later, treat it as a separate optional voice-training sub-project with its own licensing review (e.g., XTTS-class tools and their license terms, since XTTS-based cloning has usage restrictions that differ from Piper's more permissive terms).[web:505][web:512][web:513][web:581]15. Keep the persona primarily carried by the system prompt and response-style rules, not by the voice model alone.
Why Piper specifically: It is free, fully local (no API key or cost), officially used as the default TTS engine in Home Assistant's voice pipeline (reinforcing consistency with Phase 18's smart-home stack), and fast enough to run in real time on CPU-only hardware like the Victus.[web:295][web:579]
Closest available voice to movie JARVIS (chosen default):
Because cloning the actual film actor's voice from movie audio raises voice-likeness/right-of-publicity concerns separate from any tool's license terms, the build plan uses the closest legally clean, freely licensed alternative instead: a refined British-accented male Piper voice, which is the nearest practical match to the calm, formal, articulate British-butler tone of the character.[web:583][web:589]
Replace the default American voice with a British Piper voice. Download it the same way as the base voice:
python3 -m piper.download_voices en_GB-alan-medium
en_GB-alan-medium is rated among the cleanest, least robotic free British male voices in the Piper catalog and is the primary recommended default.[web:583][web:589]17. Test two backup candidates for comparison before finalizing: en_GB-northern_english_male-medium (a polished second British male option) and speaker indexes within en_GB-vctk-medium (a 109-speaker British corpus from the University of Edinburgh, useful for auditioning multiple British tones to find the closest match).[web:591][web:592][web:583]18. Set en_GB-alan-medium as the default speak() voice in the Conversation Core once confirmed, with the two backups documented as swappable alternatives.
JARVIS speaking-style system prompt (required, layered on top of the voice):
Write the following behavioral rules directly into Jarvis's system prompt, since the character's "feel" comes more from speech patterns than raw voice timbre:
Address the user by name periodically, and use formal address ("sir," or the user's name) rather than casual filler.
Default to extremely concise responses; expand only when explicitly asked for detail.
Maintain a calm, unflappable tone even when reporting urgent or bad news.
Use dry, understated wit sparingly — never forced humor, never rambling jokes.
Avoid filler words, hedging phrases, and overly casual language ("um," "like," "totally").
Never use exclamation points or theatrical enthusiasm; deliver information plainly and confidently.
Test the combined voice (Phase 23, steps 1–18) plus style prompt (step 19) together on a range of sample requests, and adjust wording of the style rules until responses consistently read like the character rather than a generic assistant.
Legal boundary (explicit build rule): Do not source movie audio clips of the actor's actual performance for voice cloning. The British Piper voice above is an original, freely licensed voice model, not a clone of any actor — this avoids voice-likeness and right-of-publicity risk entirely while still delivering the closest practical match to the on-screen character's tone.[web:590]
15. Multi-device access system
PHASE 24 — Multi-Device Access Layer
Purpose: Let Jarvis be used from a MacBook, iPad, or other laptop while the Victus remains the host.
Steps:
Confirm the HP Victus as host: all heavy compute, memory, and orchestration stay here.
Build a local web client / dashboard exposing chat, control hub, whiteboard access, and lightweight hologram controls.
Install Tailscale (or equivalent private mesh network tool) on the HP Victus.[web:534][web:537][web:541]
Install Tailscale on the MacBook and sign in under the same identity so it joins the same private network.[web:534][web:538][web:541]
Install Tailscale on the iPad and sign in under the same identity.[web:535][web:536][web:541]
Use the private network address or MagicDNS name to reach the Victus-hosted Jarvis client securely from either device.[web:541][web:545]
On iPad: open the Jarvis web client in Safari, tap Share, select Add to Home Screen to install it as an app-like PWA.[web:519][web:522][web:524]
On MacBook: open the Jarvis web client in Safari and use Add to Dock, or install via Chrome/Edge/Brave's PWA install option.[web:539][web:540][web:542][web:544][web:547]
Implement a "school mode" simplified UI variant for lower-friction portable use.
Implement session resumption so a conversation started on one device can continue on another.
Test full round-trip: start a task on the Victus, continue it from the iPad at school, confirm memory and context persist correctly.
16. Training and personalization system
PHASE 25 — Personalization, task training, and Neel writing-style clone
Purpose: Make Jarvis excellent at your specific tasks and able to write like Neel on request.
Steps:
A. Writing sample vault
Collect a corpus of Neel's real writing: essays, emails, messages, research summaries, technical explanations, documentation, notes.
Store the corpus securely in the local memory layer, tagged by writing type/context.
B. Style extraction3. Build a style-analysis pipeline that derives sentence length patterns, paragraph density, preferred transitions, punctuation habits, tone markers, and rhetorical structure from the corpus.4. Store the derived style profile as a structured "Neel style profile" in memory.
C. Style prompt builder5. Build a dynamic prompt-assembly step that injects the Neel style profile whenever a "write like Neel" request is made.
D. Retrieval over real examples6. Build a retrieval step that pulls the most relevant real Neel writing samples for a given request and uses them as style anchors alongside the style profile.
E. Human review mode7. Implement output labeling: "draft in Neel's style," "close imitation," or "final reviewed version," so you always know how far to trust an output before using it.
F. Correction-loop learning8. Implement a feedback capture system: whenever you edit or say "more like me," "less formal," "too robotic," etc., store the before/after delta as a preference signal.9. Feed accumulated correction signals back into the style profile periodically.
G. Task playbooks10. Build task-specific playbooks for recurring work: study document structure, code organization preferences, research output formatting, file naming conventions, and multi-step task follow-through expectations.
H. Mode-specific style switches11. Implement selectable output modes: "Write like Neel," formal academic Neel, technical/product Neel, concise school mode, research mode, application-essay mode, text-message mode.
I. Evaluation harness12. Build a style-evaluation test set comparing Jarvis outputs against real Neel writing samples for closeness and usefulness, and use it to validate improvements over time.
J. Optional later adaptation13. Only after the corpus and feedback signals are substantial, evaluate whether local fine-tuning or LoRA-style adaptation of a writing-focused model would meaningfully improve results beyond the retrieval/prompting system.
Build rule: personalization and retrieval come first; fine-tuning is a later optimization only if needed.
17. API strategy summary
<w:tblPr><w:tblStyle w:val="TableGrid"/><w:jc w:val="center"/><w:tblCellSpacing w:w="0" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="2" w:space="0" w:color="000000"/><w:left w:val="single" w:sz="2" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="2" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="2" w:space="0" w:color="000000"/></w:tblBorders><w:tblCellMar><w:top w:type="dxa" w:w="80"/><w:left w:type="dxa" w:w="160"/><w:bottom w:type="dxa" w:w="80"/><w:right w:type="dxa" w:w="160"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3170"/><w:gridCol w:w="3170"/><w:gridCol w:w="3170"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">API
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Purpose
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Exact monthly budget cap
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Grok (xAI API)
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">premium reasoning, hard coding, agentic tasks[web:548][web:556]
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source serif 4" w:cs="source serif 4" w:ascii="source serif 4" w:hAnsi="source serif 4"/><w:b/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">$5.00/month hard cap, local fallback when reached
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Perplexity API
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">live/current web information
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source serif 4" w:cs="source serif 4" w:ascii="source serif 4" w:hAnsi="source serif 4"/><w:b/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">$5.00/month hard cap, local fallback when reached
<w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">Text-to-3D / Image-to-3D
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source sans 3" w:cs="source sans 3" w:ascii="source sans 3" w:hAnsi="source sans 3"/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">hologram asset generation when free models unavailable
<w:tcPr><w:tcBorders><w:top w:val="single" w:sz="1" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="1" w:space="0" w:color="000000"/></w:tcBorders></w:tcPr><w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="source serif 4" w:cs="source serif 4" w:ascii="source serif 4" w:hAnsi="source serif 4"/><w:b/><w:color w:val="000000"/><w:sz w:val="17"/></w:rPr><w:t xml:space="preserve">$5.00/month hard cap, per-action confirmation required before any spend
Each cap is separate and independent — a total maximum possible spend across all three APIs is $15.00 per month if every cap were fully used, though normal usage should stay well below that since local-first routing is the default.
Routing priority: local-first always → free-source acquisition before paid generation → paid calls only when local/free path is inadequate, and never beyond the $5.00/month cap per API.
18. Safety and confirmation rules (cross-cutting)
No delete, send, purchase, or system-critical action may execute from a single ambiguous voice command or gesture.
Any risky action requires explicit verbal confirmation or a secondary confirmation gesture plus voice.
Low-confidence gesture or intent recognition must trigger a clarifying question instead of guessing.
Gesture input auto-disables when typing, gaming, or otherwise clearly not in gesture-interaction mode.
All paid API actions above budget-governor thresholds require explicit confirmation.
19. Best-version verification
This plan represents the strongest achievable version of the project under the current constraints:
MediaPipe Hands remains the best no-hardware webcam-based hand-tracking option for real-time interaction on consumer laptops.[web:360][web:405][web:498]
Excalidraw remains the best local-first, open-source whiteboard fit.[web:493][web:499][web:501]
Home Assistant remains the strongest local-first smart-home backbone.[web:459][web:494]
Grok via the xAI API is explicitly the named premium cloud reasoning layer, with documented tool-calling support suitable for this agentic architecture.[web:548][web:549][web:556]
Tailscale plus installable PWAs is the most practical no-extra-hardware path to secure multi-device access on MacBook and iPad.[web:534][web:541][web:519][web:524]
Excluded by design, not oversight: dedicated depth-sensing cameras, AR/VR headsets, dedicated holographic display hardware, always-on heavy vision stacks, and cloud-first architectures — all of which conflict with the no-hardware-purchase and local-first rules.
20. Master build order
Recommended end-to-end build sequence for Claude Code:
Stage 1 — Foundation
Phase 0 — HP Victus optimization
Phase 1 — Idle Core
Phase 2 — Conversation Core
Phase 3 — Memory layer
Phase 4 — Tool-calling framework
Phase 5 — Budget governor
Phase 8 — Safety and permission layer
Phase 9 — Core validation and performance tuning
Phase 10 — Base AI routing finalization (Grok integration)
Stage 2 — Experience layer10. Phase 22 — Interface Launcher / Mode Router11. Phase 11 — Holographic Interaction Layer core12. Phase 12 — Hologram manipulation capabilities13. Phase 16 — Gesture language specification and gesture key14. Phase 13 — 3D model acquisition pipeline15. Phase 15 — Hologram and control hub visual design implementation16. Phase 20 — Study Tutor Mode17. Phase 21 — Whiteboard Teaching Interface18. Phase 14 — Hologram + whiteboard combined teaching mode19. Phase 17 — HUD Desktop Layer20. Phase 23 — Jarvis Voice Persona System
Stage 3 — Ecosystem layer21. Phase 6 — Computer control22. Phase 7 — Proactive context engine23. Phase 18 — Smart-Home Command Center24. Phase 19 — Robotics / Digital-Twin Lab
Stage 4 — Personalization and portability25. Phase 25 — Personalization, task training, and Neel writing-style clone26. Phase 24 — Multi-Device Access Layer
This order builds the core intelligence first, then the signature hologram/tutor/whiteboard experience, then the ecosystem integrations, then the personalization and portability layer — giving the most usable and convincing Jarvis experience as early as possible.
21. Final target experience
You say: "Jarvis, teach me how a PC works."
Jarvis wakes, opens Study Tutor Mode, launches the Whiteboard, launches Hologram Mode, and loads a PC model.
The hologram view renders the machine in 3D with the light-blue holographic interface.
The whiteboard shows architecture, bus structure, airflow, and labeled concepts.
You use the pinch-and-drag gesture to explode the model.
You point at a component and air-tap to ask what it does.
Jarvis explains verbally, visually, and contextually, using Grok for the harder synthesis and local model for the simple back-and-forth.
The HUD shows the active lesson, system status, and a pinned gesture key.
Later, at school, you open the same session from your iPad through the secure Tailscale connection and continue exactly where you left off.
When you ask Jarvis to draft your notes, it writes them in Neel's own style, pulled from your writing-style profile and real examples.
That is the complete, fully specified, best-achievable version of this project under the current constraints.
