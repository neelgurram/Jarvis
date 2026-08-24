// Command console — the centrepiece. Text input, EXECUTE, mic state, a live
// audio waveform and suggestion chips.
//
// The waveform is fed by REAL audio: server RMS (voice.level, 20Hz) while Piper
// speaks, and the local mic analyser's FFT bins (voice.fft, per-frame) while
// browser speech recognition listens. With no audio it rests as a flat hairline
// — it never fakes activity.
import { JBus } from "../core/bus.js";
import { addUser } from "./transcript.js";

const input = document.getElementById("cmd-input");
const execBtn = document.getElementById("exec-btn");
const micBtn = document.getElementById("mic-btn");
// This device is not the machine JARVIS runs on.
const REMOTE = !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i
  .test(location.hostname);
const meterFill = document.getElementById("voice-meter-fill");
const voiceChip = document.getElementById("voice-chip");
const bar = document.getElementById("console-bar");
const wave = document.getElementById("voice-wave");
const suggest = document.getElementById("cmd-suggest");

let voiceMode = { stt: "browser", tts: "browser", wake: false };

function send() {
  const text = input.value.trim();
  if (!text) return;
  addUser(text);
  JBus.send("chat.user", { text, session: "default" });
  JBus.emitLocal("user.sent", { text }); // audio-out cancels browser TTS (interruption)
  input.value = "";
  hideSuggestions();
  arm();
}

execBtn.onclick = send;
input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });

/* ---------- the send button arms itself the moment there is something to send ---------- */
function arm() { execBtn.classList.toggle("armed", input.value.trim().length > 0); }
input.addEventListener("input", () => { arm(); if (input.value) hideSuggestions(); });

/* ---------- focus ring ---------- */
input.addEventListener("focus", () => { bar?.classList.add("focused"); startWave(); });
input.addEventListener("blur", () => bar?.classList.remove("focused"));

// "/" anywhere focuses the console (unless typing in another field).
addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement?.tagName !== "INPUT" &&
      document.activeElement?.tagName !== "TEXTAREA") {
    e.preventDefault();
    input.focus();
  }
});

/* =========================================================================
   Suggestion chips — a few openers so a cold start is never a blank prompt.
   They vanish the first time anything is typed or spoken and stay gone.
   ========================================================================= */
const OPENERS = [
  "Show me the arc reactor",
  "Simulate a carbon nanotube strand",
  "What's my system load?",
  "Open the whiteboard",
];
let suggestionsUsed = false;

function hideSuggestions() {
  suggestionsUsed = true;
  suggest?.classList.add("hidden");
}
function showSuggestions() {
  if (!suggest || suggestionsUsed) return;
  suggest.innerHTML = "";
  OPENERS.forEach((text, i) => {
    const c = document.createElement("button");
    c.className = "cmd-chip";
    c.type = "button";
    c.textContent = text;
    c.style.animationDelay = `${i * 70}ms`;
    c.onclick = () => { input.value = text; input.focus(); arm(); hideSuggestions(); };
    suggest.appendChild(c);
  });
  suggest.classList.remove("hidden");
}
setTimeout(showSuggestions, 3200); // after the boot flare clears
JBus.on("chat.user", hideSuggestions);
JBus.on("voice.transcript", hideSuggestions);

/* =========================================================================
   Live waveform — real amplitude only.
   ========================================================================= */
const ctx2d = wave?.getContext?.("2d") || null;
const BARS = 56;
const levels = new Float32Array(BARS); // smoothed display values
let bins = null;        // latest FFT frame from the mic
let rms = 0;            // latest RMS from the server / mic
let lastAudio = 0;      // when we last saw real audio
let raf = 0;

function resizeWave() {
  if (!wave) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const r = wave.getBoundingClientRect();
  if (!r.width || !r.height) return;
  wave.width = Math.round(r.width * dpr);
  wave.height = Math.round(r.height * dpr);
}
addEventListener("resize", resizeWave);

function drawWave() {
  if (!ctx2d || !wave) return;
  const W = wave.width, H = wave.height;
  if (!W || !H) { resizeWave(); return; }
  ctx2d.clearRect(0, 0, W, H);

  const live = performance.now() - lastAudio < 400;
  const mid = H / 2;
  const slot = W / BARS;
  const bw = Math.max(1, slot * 0.42);
  const listening = micBtn.classList.contains("listening");
  const accent = listening ? "88,255,177" : "77,232,255";

  for (let i = 0; i < BARS; i++) {
    // target amplitude for this bar
    let target = 0;
    if (live) {
      if (bins && bins.length) {
        const b = bins[Math.floor((i / BARS) * bins.length)] || 0;
        target = b / 255;
      } else {
        // RMS only: a smooth spindle centred on the bar, tallest in the middle
        const d = 1 - Math.abs(i / (BARS - 1) - 0.5) * 2;
        target = rms * (0.35 + d * 0.65);
      }
    }
    levels[i] += (target - levels[i]) * (target > levels[i] ? 0.45 : 0.14);

    const h = Math.max(1, levels[i] * (H * 0.72));
    const x = i * slot + (slot - bw) / 2;
    const a = 0.12 + levels[i] * 0.68;
    ctx2d.fillStyle = `rgba(${accent},${a.toFixed(3)})`;
    ctx2d.fillRect(x, mid - h / 2, bw, h);
  }

  // the resting hairline, so the field never looks dead
  ctx2d.fillStyle = `rgba(${accent},0.14)`;
  ctx2d.fillRect(0, mid - 0.5, W, 1);

  const idle = !live && levels.every((v) => v < 0.004);
  if (idle && document.activeElement !== input) { raf = 0; return; }
  raf = requestAnimationFrame(drawWave);
}
function startWave() {
  if (!ctx2d) return;
  if (!wave.width) resizeWave();
  if (!raf) raf = requestAnimationFrame(drawWave);
}

// The mic analyser (core/speech-in.js) publishes per-frame bins while listening.
JBus.on("voice.fft", (d) => {
  if (!d || !d.bins) return;
  bins = d.bins;
  lastAudio = performance.now();
  startWave();
});

/* ---------- voice mode + states ---------- */
let sleeping = false;
JBus.on("voice.mode", (d) => {
  voiceMode = { ...voiceMode, ...d };
  const local = voiceMode.stt === "local" || voiceMode.tts === "local";
  sleeping = local && !voiceMode.wake && /sleep/i.test(voiceMode.reason || "");
  // On a remote device the host's wake word is irrelevant — it cannot hear
  // you. Say what actually works here instead of reporting the PC's state.
  voiceChip.textContent = REMOTE ? "TAP TO TALK"
    : sleeping ? "SLEEPING"
    : voiceMode.standby && voiceMode.wake ? "STANDBY"
    : voiceMode.wake ? "WAKE ON"
    : local ? "VOICE LOCAL" : "VOICE WEB";
  voiceChip.classList.toggle("ok", voiceMode.wake);
  voiceChip.classList.toggle("warn", sleeping);
  voiceChip.classList.toggle("dim", !voiceMode.wake && !local && !sleeping);
  voiceChip.style.cursor = local ? "pointer" : "default";
  voiceChip.title = sleeping ? "Click to wake JARVIS's ears"
    : voiceMode.wake ? 'Say "Jarvis, shut down" or click to silence the mic' : "";
  micBtn.classList.toggle("wake", voiceMode.wake);
  micBtn.title = voiceMode.wake
    ? 'Always listening — say "Hey Jarvis" (click to interrupt speech)'
    : "Voice input";
});

// The VOICE chip is the sleep/wake switch for the local pipeline.
voiceChip.addEventListener("click", () => {
  if (voiceMode.stt !== "local" && voiceMode.tts !== "local") return;
  JBus.send("voice.command", { action: sleeping ? "wake" : "sleep" });
});

JBus.on("voice.listening", (d) => {
  micBtn.classList.toggle("listening", !!d.on);
  bar?.classList.toggle("listening", !!d.on);
  if (d.on) { startWave(); hideSuggestions(); }
  else bins = null;
  if (d.on && d.follow_up) {
    input.placeholder = "Follow-up window open — just speak…";
  } else if (d.on) {
    input.placeholder = "Listening, sir…";
  } else {
    input.placeholder = 'Speak — "Hey Jarvis…" — or type a command';
  }
});

// Real amplitude while JARVIS speaks (server RMS @20Hz), decays to zero.
let meterDecay = null;
JBus.on("voice.level", (d) => {
  rms = Math.max(0, Math.min(1, d.level || 0));
  lastAudio = performance.now();
  startWave();
  meterFill.style.height = `${Math.round(rms * 100)}%`;
  clearTimeout(meterDecay);
  meterDecay = setTimeout(() => { meterFill.style.height = "0%"; rms = 0; }, 300);
});

// Mic button: with local wake live it acts as barge-in; else browser SR toggle
// (browser SR handler attaches in core/speech-in.js at Stage 3).
//
// NOT on a remote device. voiceMode.wake describes the HOST's wake word, which
// is listening through a microphone attached to the PC — it cannot hear the
// person holding an iPad in another room. Treating the tap as barge-in there
// meant the only control for talking to him was wired to "stop talking", so he
// spoke on the iPad and was permanently deaf to it. Remote taps open the mic.
micBtn.addEventListener("click", () => {
  if (voiceMode.wake && !REMOTE) {
    JBus.send("voice.interrupt", {});
    speechSynthesis.cancel?.();
  } else {
    JBus.emitLocal("mic.toggle", {});
  }
});

resizeWave();
startWave();

export function initConsole() {}
