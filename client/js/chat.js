// chat.js — JARVIS conversation surface + voice (master plan Phases 2 & 23).
// Owns: #chat-input, #send-btn, #mic-btn, #log-toggle, #chat-log.
//   Out: JBus.send("chat.user", { text, session: "default" })
//   In : chat.reply { text, tier, speak } / chat.ack { text, tier } / chat.thinking
// Voice out: speechSynthesis with a British-male preference (Phase 23 spirit).
// Voice in : SpeechRecognition with wake-word stripping + 8s follow-up window
//            after JARVIS finishes speaking (Phase 2 step 8).
// Exposes  : window.JarvisVoice = { speak, stop }

const { JBus, JARVIS } = window;

const input = document.getElementById("chat-input");
const sendBtn = document.getElementById("send-btn");
const micBtn = document.getElementById("mic-btn");
const logToggle = document.getElementById("log-toggle");
const logEl = document.getElementById("chat-log");
const tierBadge = document.getElementById("tier-badge");

/* ---------- scoped styles ---------- */
(function injectStyles() {
  const s = document.createElement("style");
  s.textContent = `
  .jchat-text { white-space: pre-wrap; word-break: break-word; }
  .jchat-small { opacity: 0.75; }
  .jchat-small .jchat-text { font-size: 13px; color: var(--text-dim); }

  /* thinking indicator: animated blocks */
  .jchat-thinking .jchat-bars span {
    display: inline-block; color: var(--cyan);
    text-shadow: 0 0 8px var(--cyan-glow);
    animation: jchatBlink 1s ease-in-out infinite;
  }
  .jchat-thinking .jchat-bars span:nth-child(2) { animation-delay: 0.18s; }
  .jchat-thinking .jchat-bars span:nth-child(3) { animation-delay: 0.36s; }
  @keyframes jchatBlink { 0%, 100% { opacity: 0.15; } 50% { opacity: 1; } }

  /* tier badge pulse while thinking */
  .jchat-badge-pulse { animation: jchatBadgePulse 1.1s ease-in-out infinite; }
  @keyframes jchatBadgePulse {
    50% { box-shadow: 0 0 14px var(--cyan-glow); border-color: var(--cyan); }
  }

  /* follow-up window chip, floats just above the mic button */
  .jchat-follow-chip {
    position: fixed; left: 18px; bottom: calc(var(--cmdbar-h) + 10px); z-index: 45;
    font-family: var(--font-mono); font-size: 10px; letter-spacing: 2px;
    color: var(--cyan); background: var(--cyan-faint);
    border: 1px solid var(--glass-border); border-radius: 3px; padding: 3px 9px;
    pointer-events: none; animation: jchatChip 1.2s ease-in-out infinite;
  }
  @keyframes jchatChip { 50% { box-shadow: 0 0 12px var(--cyan-glow); opacity: 0.75; } }

  #mic-btn.jchat-mic-off { opacity: 0.35; cursor: not-allowed; }
  #mic-btn.jchat-mic-off:hover { border-color: var(--glass-border); }
  `;
  document.head.appendChild(s);
})();

/* ---------- conversation log ---------- */
const MAX_MSGS = 200;
let logAutoOpened = false;
let thinkingEl = null;
let thinkingSafety = null;

function autoOpenLog() {
  if (logAutoOpened) return;
  logAutoOpened = true;
  logEl.classList.remove("hidden");
}

function trimLog() {
  const msgs = logEl.querySelectorAll(".chat-msg:not(.jchat-thinking)");
  for (let i = 0; i < msgs.length - MAX_MSGS; i++) msgs[i].remove();
}

function render(role, text, tier, small) {
  const msg = document.createElement("div");
  msg.className = "chat-msg " + (role === "user" ? "user" : "jarvis") + (small ? " jchat-small" : "");
  const who = document.createElement("span");
  who.className = "who";
  who.textContent = role === "user" ? "NEEL" : "JARVIS";
  if (tier) {
    const tag = document.createElement("span");
    tag.className = "tier-tag";
    tag.textContent = String(tier).toUpperCase();
    who.appendChild(tag);
  }
  const body = document.createElement("div");
  body.className = "jchat-text";
  body.textContent = String(text);
  msg.append(who, body);
  logEl.appendChild(msg);
  if (thinkingEl && thinkingEl.parentNode === logEl) logEl.appendChild(thinkingEl); // keep indicator last
  trimLog();
  logEl.scrollTop = logEl.scrollHeight;
  return msg;
}

function showThinking() {
  if (!thinkingEl) {
    thinkingEl = document.createElement("div");
    thinkingEl.className = "chat-msg jarvis jchat-thinking";
    thinkingEl.innerHTML =
      '<span class="who">JARVIS</span><span class="jchat-bars"><span>▮</span><span>▮</span><span>▮</span></span>';
  }
  logEl.appendChild(thinkingEl);
  logEl.scrollTop = logEl.scrollHeight;
  tierBadge && tierBadge.classList.add("jchat-badge-pulse");
  clearTimeout(thinkingSafety);
  thinkingSafety = setTimeout(clearThinking, 45000); // never pulse forever if a reply is lost
}

function clearThinking() {
  clearTimeout(thinkingSafety);
  thinkingSafety = null;
  if (thinkingEl) thinkingEl.remove();
  tierBadge && tierBadge.classList.remove("jchat-badge-pulse");
}

/* ---------- speech synthesis (Phase 23 spirit: refined British male) ---------- */
const synthOK = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
const VOICE_PREF = ["Google UK English Male", "Ryan", "George", "Daniel", "UK English Male"];
let voices = [];
let speakGen = 0; // bump to invalidate any in-flight chunk chain

function refreshVoices() {
  try { voices = speechSynthesis.getVoices() || []; } catch { voices = []; }
}
if (synthOK) {
  refreshVoices();
  try { speechSynthesis.onvoiceschanged = refreshVoices; } catch { /* older engines */ }
}

function pickVoice() {
  if (!voices.length) refreshVoices();
  for (const pref of VOICE_PREF) {
    const v = voices.find((v) => v.name && v.name.includes(pref));
    if (v) return v;
  }
  return (
    voices.find((v) => (v.lang || "").toLowerCase().startsWith("en-gb")) ||
    voices.find((v) => (v.lang || "").toLowerCase().startsWith("en")) ||
    null
  );
}

// Chunk long text at sentence boundaries (~250 chars) for reliable playback.
function chunkText(text, max = 250) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [clean];
  const chunks = [];
  let cur = "";
  for (let s of sentences) {
    if (s.length > max) {
      if (cur.trim()) { chunks.push(cur.trim()); cur = ""; }
      while (s.length > max) {
        let cut = s.lastIndexOf(" ", max);
        if (cut < 40) cut = max; // no usable space — hard cut
        chunks.push(s.slice(0, cut).trim());
        s = s.slice(cut);
      }
      cur = s;
    } else if ((cur + s).length > max) {
      chunks.push(cur.trim());
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

// speak(text, {final}) — final speech triggers the follow-up window when done.
function speak(text, opts = {}) {
  const final = opts.final !== false;
  if (!synthOK || !text) { if (final) afterSpeech(); return; }
  const gen = ++speakGen;
  try { speechSynthesis.cancel(); } catch { /* ignore */ }
  const chunks = chunkText(text);
  if (!chunks.length) { if (final) afterSpeech(); return; }
  const voice = pickVoice();
  let i = 0;
  const next = () => {
    if (gen !== speakGen) return; // interrupted
    if (i >= chunks.length) { if (final) afterSpeech(); return; }
    const u = new SpeechSynthesisUtterance(chunks[i++]);
    if (voice) u.voice = voice;
    u.lang = (voice && voice.lang) || "en-GB";
    u.rate = 1.03;
    u.pitch = 0.9;
    u.onend = next;
    u.onerror = next;
    try { speechSynthesis.speak(u); } catch { next(); }
  };
  setTimeout(next, 30); // let cancel() settle on picky engines
}

function stopSpeaking() {
  speakGen++;
  if (synthOK) { try { speechSynthesis.cancel(); } catch { /* ignore */ } }
}

window.JarvisVoice = { speak, stop: stopSpeaking };

/* ---------- speech recognition + follow-up window (Phase 2 step 8) ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;
const WAKE_RE = /^(hey |ok )?jarvis[,.]?\s*/i;
const defaultPlaceholder = input.placeholder;

let rec = null;
let listening = false;
let followUpArmed = false; // last send came from voice → open follow-up after reply speech
let followTimer = null;
let followChip = null;

function showFollowChip(on) {
  if (on) {
    if (!followChip) {
      followChip = document.createElement("div");
      followChip.className = "jchat-follow-chip";
      followChip.textContent = "FOLLOW-UP";
    }
    document.body.appendChild(followChip);
  } else if (followChip) {
    followChip.remove();
  }
}

function cancelFollowUp() {
  if (followTimer) { clearTimeout(followTimer); followTimer = null; }
  showFollowChip(false);
}

function afterSpeech() {
  // JARVIS finished speaking — if the exchange was voice-driven, listen once more.
  if (!followUpArmed || !SR || listening) return;
  followUpArmed = false;
  showFollowChip(true);
  startRecognition();
  followTimer = setTimeout(() => {
    cancelFollowUp();
    stopRecognition();
  }, 8000);
}

function startRecognition() {
  if (!SR || listening) return;
  rec = new SR();
  rec.lang = "en-US";
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;

  rec.onresult = (e) => {
    let interim = "";
    let final = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) final += t;
      else interim += t;
    }
    if (interim.trim()) input.placeholder = interim.trim(); // live ghost text
    if (final.trim()) {
      input.placeholder = defaultPlaceholder;
      const clean = final.trim().replace(WAKE_RE, "");
      if (clean) sendText(clean, true);
    }
  };
  rec.onend = () => {
    listening = false;
    micBtn.classList.remove("listening");
    input.placeholder = defaultPlaceholder;
    cancelFollowUp(); // window is over once recognition stops
  };
  rec.onerror = () => { /* onend always follows and cleans up */ };

  try {
    rec.start();
    listening = true;
    micBtn.classList.add("listening");
  } catch { /* start() can throw if called too fast — stay idle */ }
}

function stopRecognition() {
  if (rec) { try { rec.stop(); } catch { /* ignore */ } }
  listening = false;
  micBtn.classList.remove("listening");
  input.placeholder = defaultPlaceholder;
}

if (!SR) {
  micBtn.disabled = true;
  micBtn.classList.add("jchat-mic-off");
  micBtn.title = "Voice input not supported in this browser";
  JARVIS && JARVIS.toast && JARVIS.toast("warn", "Voice input unavailable — SpeechRecognition not supported here.");
} else {
  micBtn.addEventListener("click", () => {
    cancelFollowUp();
    if (listening) {
      stopRecognition();
    } else {
      stopSpeaking(); // interruption rule: opening the mic cuts JARVIS off
      startRecognition();
    }
  });
}

/* ---------- sending ---------- */
function sendText(raw, fromVoice) {
  const text = String(raw == null ? input.value : raw).trim();
  if (!text) return;
  stopSpeaking(); // Phase 2 step 9: any new user send interrupts speech
  cancelFollowUp();
  followUpArmed = !!fromVoice;
  JBus.send("chat.user", { text, session: "default" });
  render("user", text);
  input.value = "";
}

sendBtn.addEventListener("click", () => sendText());
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendText();
  }
});

logToggle.addEventListener("click", () => {
  logAutoOpened = true; // user has taken over log visibility
  logEl.classList.toggle("hidden");
  if (!logEl.classList.contains("hidden")) logEl.scrollTop = logEl.scrollHeight;
});

/* ---------- bus wiring ---------- */
JBus.on("chat.reply", (d) => {
  clearThinking();
  autoOpenLog();
  const text = d && d.text != null ? String(d.text) : "";
  render("jarvis", text || "…", d && d.tier);
  if (d && d.speak && text) speak(text, { final: true });
  else afterSpeech(); // no audio — open the follow-up window immediately
});

JBus.on("chat.ack", (d) => {
  // Quick acknowledgment while the deep path runs (Phase 2 step 7).
  autoOpenLog();
  const text = d && d.text != null && String(d.text).trim() ? String(d.text) : "On it.";
  render("jarvis", text, d && d.tier, true);
  speak(text, { final: false }); // don't consume the follow-up window on the ack
});

JBus.on("chat.thinking", () => showThinking());
