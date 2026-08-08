// Audio out — browser speechSynthesis fallback, gated by voice.mode so local
// Piper and the browser never double-speak. Salvaged, battle-tested logic:
// sentence chunking, British-male preference, interruption on new input.
// Remote clients (that can't hear the host's speakers) get the /api/tts +
// AnalyserNode path in the multi-device stage.

import { JBus } from "./bus.js";

let voiceMode = { stt: "browser", tts: "browser", wake: false };
let modeKnown = false; // until the server declares, assume Piper might be live
JBus.on("voice.mode", (d) => { voiceMode = { ...voiceMode, ...d }; modeKnown = true; });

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

export function speak(rawText) {
  const text = speechNormalize(rawText);
  if (!text || !window.speechSynthesis) return;
  for (const chunk of chunkText(text)) {
    const u = new SpeechSynthesisUtterance(chunk);
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = 1.03;
    u.pitch = 0.9;
    speechSynthesis.speak(u);
  }
}

export function stop() { speechSynthesis.cancel(); }

function maybeSpeak(d) {
  if (!d?.speak) return;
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
// Interruption rule: any new user input silences him immediately.
JBus.on("user.sent", stop);

window.JarvisVoice = { speak, stop };
