// Speech in — browser SpeechRecognition fallback (active only when the server
// pipeline doesn't own the mic) + a mic analyser that feeds voice.fft locally
// so the orb ripples to YOUR voice while listening.

import { JBus } from "./bus.js";

let voiceMode = { stt: "browser", tts: "browser", wake: false };
JBus.on("voice.mode", (d) => { voiceMode = { ...voiceMode, ...d }; });

// A REMOTE device always uses its OWN microphone.
//
// "The server owns the mic" is right for the machine JARVIS runs on and exactly
// wrong for a device sitting somewhere else: the host reports stt:"local"
// because it has Whisper and a microphone, so an iPad refused to listen at all
// and JARVIS heard only whatever reached the PC's mic in another room. He would
// answer, out loud, on the iPad — and be deaf to the person holding it.
const REMOTE = !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i
  .test(location.hostname);
function serverOwnsMic() {
  return !REMOTE && voiceMode.stt === "local";
}

const input = document.getElementById("cmd-input");
const micBtn = document.getElementById("mic-btn");
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

let rec = null;
let listening = false;
let followupTimer = null;

/* ---------- mic analyser (orb ripple + meter while listening) ---------- */
let audioCtx = null, analyser = null, micStream = null, fftRaf = null;

async function startAnalyser() {
  // Remote devices skip it. SpeechRecognition already holds the microphone;
  // opening a SECOND stream for a decorative ripple is extra audio-session
  // churn on exactly the platform where that churn mutes playback.
  if (REMOTE) return;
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

let wantFollowup = false;

function stillSpeaking() {
  if (window.JarvisVoice?.speaking?.()) return true;      // <audio> or queued
  try { if (speechSynthesis.speaking) return true; } catch { /* no synth */ }
  return false;
}

/* ---------- browser speech recognition ---------- */
function startListening() {
  // Belt and braces: any path into the mic must respect playback, or iOS
  // silences whatever is currently coming out of the speaker.
  if (stillSpeaking()) { wantFollowup = true; return; }
  if (!SR) {
    window.toast?.("warn", REMOTE
      ? "This browser can't do speech recognition — type instead, or use Safari."
      : "Speech recognition not supported in this browser.");
    try { JBus.send("client.diag", { state: "no-speech-recognition",
                                     ua: navigator.userAgent.slice(0, 60) }); } catch {}
    return;
  }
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

/* ---------- follow-up window (browser mode only, Phase 2 step 8) ----------
   The mic must NOT open until he has actually finished speaking. This used to
   poll speechSynthesis.speaking, which is always false on a remote device
   because his voice there plays through an <audio> element — so the mic opened
   the instant chat.reply landed, mid-reply. On iOS that is fatal rather than
   untidy: opening the microphone switches the audio session to record and mutes
   playback, so the reply you were listening to went silent. He could hear you
   and you could not hear him. */
function maybeFollowup() {
  if (!wantFollowup || listening) return;
  if (stillSpeaking()) return;                            // wait — do not cut him off
  wantFollowup = false;
  startListening();
  input.placeholder = "Follow-up window — just speak…";
  clearTimeout(followupTimer);
  followupTimer = setTimeout(() => stopListening(), 8000);
}

JBus.on("chat.reply", (d) => {
  if (serverOwnsMic() || !window.__micWasUsed) return;
  // A streamed reply carries speak:false and spoken:true — requiring speak
  // here meant the follow-up window never opened once streaming landed.
  if (!d?.speak && !d?.spoken) return;
  wantFollowup = true;
  maybeFollowup();
});

// Every way playback can end. The short delay lets the audio session settle
// back out of playback before the mic claims it.
JBus.on("voice.speaking_end", () => setTimeout(maybeFollowup, 400));

// If he starts speaking while the mic is open — a follow-up window still
// counting down, say — close it. Same iOS rule from the other direction: a live
// microphone and audible playback cannot coexist, and being heard is worthless
// if the answer is silent.
JBus.on("voice.speaking_start", () => {
  if (REMOTE && listening) {
    wantFollowup = true;          // reopen once he has finished
    stopListening();
  }
});

JBus.on("mic.toggle", () => {
  if (serverOwnsMic()) return;           // the host is listening for us
  window.__micWasUsed = true;
  listening ? stopListening() : startListening();
});
