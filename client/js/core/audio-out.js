// Audio out — browser speechSynthesis fallback, gated by voice.mode so local
// Piper and the browser never double-speak. Salvaged, battle-tested logic:
// sentence chunking, British-male preference, interruption on new input.
// Remote clients (that can't hear the host's speakers) get the /api/tts +
// AnalyserNode path in the multi-device stage.

import { JBus } from "./bus.js";

let voiceMode = { stt: "browser", tts: "browser", wake: false };
JBus.on("voice.mode", (d) => { voiceMode = { ...voiceMode, ...d }; });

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

export function speak(text) {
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

JBus.on("chat.reply", (d) => {
  if (d?.speak && voiceMode.tts !== "local") speak(d.text);
});
JBus.on("chat.ack", (d) => {
  if (d?.speak && voiceMode.tts !== "local") speak(d.text);
});
// Interruption rule: any new user input silences him immediately.
JBus.on("user.sent", stop);

window.JarvisVoice = { speak, stop };
