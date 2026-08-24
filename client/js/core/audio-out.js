// Audio out — browser speechSynthesis fallback, gated by voice.mode so local
// Piper and the browser never double-speak. Salvaged, battle-tested logic:
// sentence chunking, British-male preference, interruption on new input.
// Remote clients (that can't hear the host's speakers) get the /api/tts +
// AnalyserNode path in the multi-device stage.

import { JBus } from "./bus.js";

let voiceMode = { stt: "browser", tts: "browser", wake: false };
let modeKnown = false; // until the server declares, assume Piper might be live
JBus.on("voice.mode", (d) => { voiceMode = { ...voiceMode, ...d }; modeKnown = true; });

// A device that isn't the host itself can't hear the PC speakers. On those
// (iPad/phone over LAN or Tailscale) JARVIS must speak FROM this device: we pull
// the real Piper voice from /api/tts, play it here, and tell the host to go
// quiet so sound never comes out of the PC headphones.
const REMOTE = !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(location.hostname);

const PREFERRED = ["Google UK English Male", "Ryan", "George", "Daniel", "UK English Male"];
let cachedVoice = null;

function pickVoice() {
  if (cachedVoice) return cachedVoice;
  const voices = speechSynthesis.getVoices();
  for (const name of PREFERRED) {
    const v = voices.find((v) => v.name.includes(name));
    if (v) return (cachedVoice = v);
  }
  return (cachedVoice =
    voices.find((v) => v.lang === "en-GB") || voices.find((v) => v.lang.startsWith("en")) || null);
}
speechSynthesis.onvoiceschanged = () => { cachedVoice = null; pickVoice(); };

function chunkText(text, max = 250) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const chunks = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + " " + s).length > max && cur) { chunks.push(cur.trim()); cur = s; }
    else cur = cur ? cur + " " + s : s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

// Strip markdown so the browser voice doesn't read "asterisk"/"dash" aloud.
function speechNormalize(t) {
  if (!t) return "";
  return t
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/(\*{1,3}|_{1,3})(\S.*?\S)\1/g, "$2")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\s*-+>\s*/g, " to ")
    .replace(/\s[-–—]\s/g, ", ")
    .replace(/&/g, " and ").replace(/%/g, " percent")
    .replace(/[*_`#>|~]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/* ---------- orb feed ----------------------------------------------------
   speechSynthesis audio is NOT routable into WebAudio, so there is no PCM to
   analyse for the browser voice — the orb used to fake the whole envelope.
   The utterance events are the real signal we do get: `start`/`end` bracket the
   speech exactly, and `boundary` fires on every word. Turning each word into a
   pulse gives the orb genuine speech CADENCE instead of a sine wave. */
let pending = 0;
function speakingStart() {
  if (pending++ === 0) JBus.emitLocal("voice.speaking_start", { source: "browser" });
}
function speakingEnd() {
  pending = Math.max(0, pending - 1);
  if (pending === 0) JBus.emitLocal("voice.speaking_end", { source: "browser" });
}

export function speak(rawText) {
  const text = speechNormalize(rawText);
  if (!text || !window.speechSynthesis) return;
  for (const chunk of chunkText(text)) {
    const u = new SpeechSynthesisUtterance(chunk);
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = 1.03;
    u.pitch = 0.9;
    u.onstart = speakingStart;
    u.onend = speakingEnd;
    u.onerror = speakingEnd;
    u.onboundary = (e) => {
      if (e.name && e.name !== "word") return;
      // longer words land harder — a crude but honest syllable proxy
      const len = Number(e.charLength) || 4;
      JBus.emitLocal("voice.pulse", {
        strength: Math.min(1, 0.45 + len * 0.06), source: "browser",
      });
    };
    speechSynthesis.speak(u);
  }
}

export function stop() {
  const wasPending = pending;
  pending = 0;
  speechSynthesis.cancel();
  if (wasPending) JBus.emitLocal("voice.speaking_end", { source: "browser", interrupted: true });
}

/* ---------- remote playback (iPad/phone) --------------------------------
   Fetch the host's Piper WAV and play it HERE through WebAudio, with an
   AnalyserNode so the orb reacts to the real amplitude. Falls back to the
   device's own browser voice if Piper isn't available on the host. */
let audioCtx = null;
function getCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = AC ? new AC() : null;
  }
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}
// iOS blocks audio until a user gesture — unlock the context on first touch.
if (REMOTE) {
  const unlock = () => getCtx();
  ["pointerdown", "touchend", "keydown"].forEach((ev) =>
    window.addEventListener(ev, unlock, { passive: true }));
}

let curSource = null; // AudioBufferSourceNode currently playing
let rafId = 0;
let remotePending = false;
const remoteQueue = [];      // [{ text, buffer: Promise<AudioBuffer|null> }]
let remoteDraining = false;

function finishRemote() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  JBus.emitLocal("voice.level", { level: 0, source: "remote" });
  if (remotePending) { remotePending = false; speakingEnd(); }
}
function stopRemote() {
  // Drop the queue FIRST: silencing only the sentence in flight leaves the
  // rest to arrive a moment later, which is not what "stop" means.
  remoteQueue.length = 0;
  remoteDraining = false;
  if (curSource) {
    try { curSource.onended = null; curSource.stop(); } catch {}
    curSource = null;
  }
  finishRemote();
}

// REMOTE PLAYBACK QUEUE.
//
// A streamed reply arrives one SENTENCE at a time, and the old speakRemote
// called stopRemote() on every call — "never talk over the previous reply".
// That was right when a reply was one message and catastrophic once it is five:
// each sentence killed the one before it, so a remote device played only the
// LAST sentence of everything he said.
//
// So: fetch every fragment IMMEDIATELY (they overlap, which hides the per
// sentence round trip to /api/tts) but play them strictly in order. speaking
// start/end fire once for the whole run rather than once per sentence, or the
// orb would flicker between speaking and idle on every full stop.
async function fetchTts(text) {
  const ctx = getCtx();
  if (!ctx) return null;
  const pin = sessionStorage.getItem("jarvis.pin") || "";
  const res = await fetch(`/api/tts?text=${encodeURIComponent(text)}`, {
    headers: pin ? { "x-jarvis-pin": pin } : {},
  });
  if (!res.ok) throw new Error("tts " + res.status);
  return ctx.decodeAudioData(await res.arrayBuffer());
}

function speakRemote(rawText) {
  const text = (rawText || "").trim().slice(0, 1000);
  if (!text) return;
  if (!getCtx()) { speak(rawText); return; }   // no WebAudio — device voice
  // Kick the request off now, not when its turn comes round.
  remoteQueue.push({ text, buffer: fetchTts(text).catch(() => null) });
  if (!remoteDraining) drainRemote();
}

async function drainRemote() {
  remoteDraining = true;
  speakingStart();
  remotePending = true;
  try {
    while (remoteQueue.length) {
      const item = remoteQueue.shift();
      let buf = null;
      try { buf = await item.buffer; } catch { buf = null; }
      if (!remoteDraining) return;             // stopped while we waited
      if (!buf) { speak(item.text); continue; } // Piper unavailable — device voice
      await playBuffer(buf);
    }
  } finally {
    remoteDraining = false;
    finishRemote();
  }
}

function playBuffer(buf) {
  const ctx = getCtx();
  if (!ctx) return Promise.resolve();
  return new Promise((done) => {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    analyser.connect(ctx.destination);
    curSource = src;
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      if (curSource !== src) return;
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      JBus.emitLocal("voice.level", {
        level: Math.min(1, sum / data.length / 110), source: "remote",
      });
      rafId = requestAnimationFrame(tick);
    };
    src.onended = () => {
      if (curSource === src) curSource = null;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      done();
    };
    src.start();
    rafId = requestAnimationFrame(tick);
  });
}

function stopAll() { stop(); stopRemote(); }

// Audio follows the device you're actually using. While a remote device is
// foregrounded it plays JARVIS itself and sends a short "audio_claim" heartbeat
// so the PC stays quiet. The moment the iPad sleeps or you switch away, the
// heartbeat stops and the PC automatically speaks again within a few seconds —
// no sticky state, so the PC is never left silent by accident.
if (REMOTE) {
  let beat = 0;
  const claim = () => JBus.send("voice.command", { action: "audio_claim" });
  const startBeat = () => {
    claim();
    if (!beat) beat = setInterval(claim, 4000);
  };
  const stopBeat = () => {
    if (beat) { clearInterval(beat); beat = 0; }
    JBus.send("voice.command", { action: "audio_release" });
  };
  document.addEventListener("visibilitychange", () =>
    document.hidden ? stopBeat() : startBeat());
  window.addEventListener("pagehide", stopBeat);
  JBus.on("_link", (d) => { if (d?.up && !document.hidden) startBeat(); });
  if (!document.hidden) startBeat();
}

function maybeSpeak(d) {
  if (!d?.speak) return;
  // Remote device: play the host's Piper voice HERE (the PC is muted for us).
  if (REMOTE) { stopAll(); speakRemote(d.text); return; }
  const go = () => {
    if (voiceMode.tts === "local") return; // Piper owns the voice — stay silent
    stop(); // never talk over a previous reply
    speak(d.text);
  };
  // Startup race guard: a reply can beat voice.mode to the client. If the mode
  // is still unknown, wait briefly — double-voicing is worse than 700ms delay.
  if (modeKnown) go();
  else setTimeout(go, 700);
}
JBus.on("chat.reply", maybeSpeak);
JBus.on("chat.ack", maybeSpeak);

// STREAMED SENTENCES. Each one is spoken as it arrives, and critically WITHOUT
// stop() — maybeSpeak clears the queue first so a new reply never talks over an
// old one, but doing that between fragments of the SAME reply would cancel
// sentence one the moment sentence two showed up, and he would only ever say
// the last line. speechSynthesis queues natively, so appending is enough.
JBus.on("chat.say", (d) => {
  const text = d?.text || "";
  if (!text) return;
  if (REMOTE) { speakRemote(text); return; }
  const go = () => {
    if (voiceMode.tts === "local") return;  // Piper owns the voice
    speak(text);
  };
  if (modeKnown) go();
  else setTimeout(go, 700);
});
// Interruption rule: any new user input silences him immediately.
JBus.on("user.sent", stopAll);

window.JarvisVoice = { speak, stop: stopAll };
