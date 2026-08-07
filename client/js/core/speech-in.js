// Speech in — browser SpeechRecognition fallback (active only when the server
// pipeline doesn't own the mic) + a mic analyser that feeds voice.fft locally
// so the orb ripples to YOUR voice while listening.

import { JBus } from "./bus.js";

let voiceMode = { stt: "browser", tts: "browser", wake: false };
JBus.on("voice.mode", (d) => { voiceMode = { ...voiceMode, ...d }; });

const input = document.getElementById("cmd-input");
const micBtn = document.getElementById("mic-btn");
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

let rec = null;
let listening = false;
let followupTimer = null;

/* ---------- mic analyser (orb ripple + meter while listening) ---------- */
let audioCtx = null, analyser = null, micStream = null, fftRaf = null;

async function startAnalyser() {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const src = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 128;
    src.connect(analyser);
    const bins = new Uint8Array(analyser.frequencyBinCount);
    (function tick() {
      if (!analyser) return;
      analyser.getByteFrequencyData(bins);
      JBus.emitLocal("voice.fft", { bins });
      let sum = 0;
      for (const b of bins) sum += b;
      JBus.emitLocal("voice.level", { level: Math.min(1, (sum / bins.length / 255) * 2) });
      fftRaf = requestAnimationFrame(tick);
    })();
  } catch { /* no mic permission — orb just won't ripple */ }
}

function stopAnalyser() {
  cancelAnimationFrame(fftRaf);
  analyser = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
}

/* ---------- browser speech recognition ---------- */
function startListening() {
  if (!SR) { window.toast?.("warn", "Speech recognition not supported in this browser."); return; }
  if (listening) return;
  listening = true;
  micBtn.classList.add("listening");
  JBus.emitLocal("voice.listening.local", { on: true });
  window.JarvisOrb?.setState("listening");
  startAnalyser();

  rec = new SR();
  rec.lang = "en-US";
  rec.interimResults = true;
  rec.onresult = (e) => {
    let final = "", interim = "";
    for (const r of e.results) (r.isFinal ? (final += r[0].transcript) : (interim += r[0].transcript));
    if (interim) input.placeholder = interim.trim() + "…";
    if (final) {
      const text = final.trim().replace(/^(hey |ok |okay )?jarvis[,.]?\s*/i, "");
      if (text) {
        JBus.emitLocal("user.sent", { text });
        JBus.send("chat.user", { text, session: "default" });
      }
    }
  };
  rec.onend = () => stopListening(true);
  rec.onerror = () => stopListening();
  try { rec.start(); } catch { stopListening(); }
}

function stopListening(fromEnd = false) {
  listening = false;
  micBtn.classList.remove("listening");
  input.placeholder = 'Speak — "Hey Jarvis…" — or type a command';
  stopAnalyser();
  window.JarvisOrb?.setState("idle");
  if (!fromEnd) { try { rec?.abort(); } catch { } }
  rec = null;
}

/* ---------- follow-up window (browser mode only, Phase 2 step 8) ---------- */
JBus.on("chat.reply", (d) => {
  if (voiceMode.stt === "local" || !d?.speak || !window.__micWasUsed) return;
  clearTimeout(followupTimer);
  const wait = setInterval(() => {
    if (!speechSynthesis.speaking) {
      clearInterval(wait);
      startListening();
      input.placeholder = "Follow-up window — just speak…";
      followupTimer = setTimeout(() => stopListening(), 8000);
    }
  }, 200);
});

JBus.on("mic.toggle", () => {
  if (voiceMode.stt === "local") return; // server owns the mic
  window.__micWasUsed = true;
  listening ? stopListening() : startListening();
});
