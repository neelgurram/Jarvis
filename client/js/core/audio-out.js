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
// iOS blocks audio until a user gesture. Two SEPARATE locks have to be opened:
// the AudioContext (for the browser speech-synthesis fallback and anything
// WebAudio) and media-element playback, which is what actually carries JARVIS's
// voice on a remote device. Priming only the context leaves the first real
// utterance rejected with NotAllowedError, and iOS gives you no second chance
// until the next tap.
// ONE element, unlocked once, reused for every utterance.
//
// iOS does not grant a blanket permission when you play audio inside a gesture:
// it unlocks THAT ELEMENT. A fresh `new Audio()` per reply is therefore still
// locked, and every single one is rejected with NotAllowedError — which is
// exactly what the device reported. The element below is created up front,
// primed with a moment of silence on the first tap, and then only ever has its
// `src` swapped.
let mediaUnlocked = false;
let sharedAudio = null;

const SILENCE =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAA" +
  "ZGF0YQAAAAA=";

function audioEl() {
  if (!sharedAudio) {
    sharedAudio = new Audio();
    sharedAudio.preload = "auto";
    sharedAudio.setAttribute("playsinline", "");   // iOS: never go fullscreen
  }
  return sharedAudio;
}

if (REMOTE) {
  const unlock = () => {
    getCtx();
    if (mediaUnlocked) return;
    const el = audioEl();
    try {
      el.src = SILENCE;
      const p = el.play();
      if (p && p.then) {
        p.then(() => { mediaUnlocked = true; })
         .catch(() => { mediaUnlocked = false; });
      } else {
        mediaUnlocked = true;
      }
    } catch { mediaUnlocked = false; }
  };
  ["pointerdown", "touchend", "keydown"].forEach((ev) =>
    window.addEventListener(ev, unlock, { passive: true }));
}

let curSource = null; // AudioBufferSourceNode currently playing
let rafId = 0;
let remotePending = false;
const remoteQueue = [];      // [{ text, url: Promise<string|null> }]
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
    try {
      curSource.onended = null;
      if (typeof curSource.pause === "function") curSource.pause();
      else if (typeof curSource.stop === "function") curSource.stop();
    } catch {}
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
  const pin = sessionStorage.getItem("jarvis.pin") || "";
  const res = await fetch(`/api/tts?text=${encodeURIComponent(text)}`, {
    headers: pin ? { "x-jarvis-pin": pin } : {},
  });
  if (!res.ok) throw new Error("tts " + res.status);
  // A BLOB URL, not an AudioBuffer. Playback goes through an <audio> element
  // because on iOS the hardware silent switch mutes WebAudio and does NOT mute
  // media elements — the failure mode being a device that fetches the audio,
  // reports a running context, and plays absolutely nothing. The blob keeps the
  // PIN header on the fetch, which an <audio src> could not send itself.
  return URL.createObjectURL(await res.blob());
}

function speakRemote(rawText) {
  const text = (rawText || "").trim().slice(0, 1000);
  if (!text) return;
  remoteQueue.push({ text, url: fetchTts(text).catch(() => null) });
  if (!remoteDraining) drainRemote();
}

async function drainRemote() {
  remoteDraining = true;
  speakingStart();
  remotePending = true;
  try {
    while (remoteQueue.length) {
      const item = remoteQueue.shift();
      let url = null;
      try { url = await item.url; } catch { url = null; }
      if (!remoteDraining) return;              // stopped while we waited
      if (!url) { speak(item.text); continue; } // no host voice — device voice
      await playUrl(url, item.text);
    }
  } finally {
    remoteDraining = false;
    finishRemote();
  }
}

function playUrl(url, text) {
  return new Promise((done) => {
    const el = audioEl();          // the element iOS actually unlocked
    curSource = el;
    el.onended = el.onerror = el.onplaying = null;
    el.src = url;
    let settled = false;
    const finish = (why) => {
      if (settled) return;
      settled = true;
      if (curSource === el) curSource = null;
      if (levelTimer) { clearInterval(levelTimer); levelTimer = 0; }
      JBus.emitLocal("voice.level", { level: 0, source: "remote" });
      try { URL.revokeObjectURL(url); } catch {}
      if (why) reportAudio(why, el);
      done();
    };
    el.onended = () => finish(null);
    el.onerror = () => finish("element-error");

    // The orb still needs something to react to. A media element has no
    // analyser without routing it back through WebAudio — which would put it
    // back under the silent switch — so drive a gentle envelope off playback
    // position instead. Less exact, and it actually makes sound.
    let levelTimer = 0;
    el.onplaying = () => {
      levelTimer = setInterval(() => {
        if (el.paused || el.ended) return;
        const wobble = 0.35 + 0.3 * Math.abs(Math.sin(el.currentTime * 9));
        JBus.emitLocal("voice.level", { level: wobble, source: "remote" });
      }, 60);
    };

    el.play().then(() => { canPlayHere = true; reportAudio("playing", el); })
      .catch((err) => {
        // Still refused. Rather than be silent, fall back to the device's own
        // speech synthesis, which is governed by a separate permission.
        reportAudio("play-rejected: " + (err && err.name), el);
        mediaUnlocked = false;
        // HAND THE VOICE BACK, and stop taking it. While this device holds the
        // audio claim the PC stays deliberately quiet, so a device that cannot
        // play leaves the user with silence everywhere — the worst of both.
        canPlayHere = false;
        try { JBus.send("voice.command", { action: "audio_release" }); } catch {}
        try { speak(text); } catch {}
        finish(null);
      });
  });
}

// Tell the host what actually happened. iOS can return 200 for every request,
// decode fine, and still be silent for several unrelated reasons; the device is
// the only thing that can tell them apart.
let lastDiag = "";
function reportAudio(state, el) {
  const ctx = audioCtx;
  const diag = {
    state,
    ctx: ctx ? ctx.state : "none",
    muted: el ? el.muted : null,
    volume: el ? el.volume : null,
    ua: navigator.userAgent.slice(0, 60),
  };
  const key = state + "|" + diag.ctx;
  if (key === lastDiag) return;      // one line per distinct condition
  lastDiag = key;
  try { JBus.send("client.diag", diag); } catch {}
}

function stopAll() { stop(); stopRemote(); }

// Audio follows the device you're actually using. While a remote device is
// foregrounded it plays JARVIS itself and sends a short "audio_claim" heartbeat
// so the PC stays quiet. The moment the iPad sleeps or you switch away, the
// heartbeat stops and the PC automatically speaks again within a few seconds —
// no sticky state, so the PC is never left silent by accident.
// A device only claims the voice if it can ACTUALLY PLAY IT. Claiming while
// playback is refused mutes the PC and produces nothing here — silence in both
// places, which is strictly worse than not claiming at all. Releasing once was
// not enough either: the heartbeat simply re-claimed four seconds later.
let canPlayHere = true;
export function setCanPlayHere(v) { canPlayHere = !!v; }

if (REMOTE) {
  let beat = 0;
  const claim = () => {
    if (!canPlayHere) return;
    JBus.send("voice.command", { action: "audio_claim" });
  };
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

// `speaking()` lets the mic layer know not to open the microphone yet. On iOS
// opening the mic switches the audio session to record and mutes playback, so
// a follow-up window that starts too early silences the reply it is following.
window.JarvisVoice = {
  speak,
  stop: stopAll,
  speaking: () => pending > 0 || remoteDraining || remoteQueue.length > 0,
};
