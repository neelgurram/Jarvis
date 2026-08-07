// Command console — text input, EXECUTE, mic state, live voice meter.
// The meter is fed by REAL server RMS (voice.level) when Piper speaks, and by
// the local mic analyser while browser speech recognition listens (Stage 3).
import { JBus } from "../core/bus.js";
import { addUser } from "./transcript.js";

const input = document.getElementById("cmd-input");
const execBtn = document.getElementById("exec-btn");
const micBtn = document.getElementById("mic-btn");
const meterFill = document.getElementById("voice-meter-fill");
const voiceChip = document.getElementById("voice-chip");

let voiceMode = { stt: "browser", tts: "browser", wake: false };

function send() {
  const text = input.value.trim();
  if (!text) return;
  addUser(text);
  JBus.send("chat.user", { text, session: "default" });
  JBus.emitLocal("user.sent", { text }); // audio-out cancels browser TTS (interruption)
  input.value = "";
}

execBtn.onclick = send;
input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });

// "/" anywhere focuses the console (unless typing in another field).
addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement?.tagName !== "INPUT" &&
      document.activeElement?.tagName !== "TEXTAREA") {
    e.preventDefault();
    input.focus();
  }
});

/* ---------- voice mode + states ---------- */
let sleeping = false;
JBus.on("voice.mode", (d) => {
  voiceMode = { ...voiceMode, ...d };
  const local = voiceMode.stt === "local" || voiceMode.tts === "local";
  sleeping = local && !voiceMode.wake && /sleep/i.test(voiceMode.reason || "");
  voiceChip.textContent = sleeping ? "SLEEPING"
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
  meterFill.style.height = `${Math.round((d.level || 0) * 100)}%`;
  clearTimeout(meterDecay);
  meterDecay = setTimeout(() => (meterFill.style.height = "0%"), 300);
});

// Mic button: with local wake live it acts as barge-in; else browser SR toggle
// (browser SR handler attaches in core/speech-in.js at Stage 3).
micBtn.addEventListener("click", () => {
  if (voiceMode.wake) {
    JBus.send("voice.interrupt", {});
    speechSynthesis.cancel?.();
  } else {
    JBus.emitLocal("mic.toggle", {});
  }
});

export function initConsole() {}
