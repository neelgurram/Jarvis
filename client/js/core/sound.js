// WebAudio-synthesized UI sounds — zero assets, always local (design 2.5).
// Sounds: wake chirp, confirm, tick, error. Master toggle persisted.

import { Store } from "./store.js";

let ctx = null;
let enabled = Store.get("sound.enabled", true);

function ac() {
  if (!ctx) {
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
    catch { return null; }
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

function tone(freqFrom, freqTo, durMs, gainDb = -20, type = "sine") {
  const a = ac();
  if (!a || !enabled) return;
  const osc = a.createOscillator();
  const gain = a.createGain();
  const g = Math.pow(10, gainDb / 20);
  osc.type = type;
  osc.frequency.setValueAtTime(freqFrom, a.currentTime);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqTo), a.currentTime + durMs / 1000);
  gain.gain.setValueAtTime(g, a.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + durMs / 1000);
  osc.connect(gain).connect(a.destination);
  osc.start();
  osc.stop(a.currentTime + durMs / 1000 + 0.02);
}

export const Sound = {
  wake() { tone(880, 1320, 90, -20); },
  confirm() { tone(660, 660, 60, -22); setTimeout(() => tone(990, 990, 80, -22), 70); },
  tick() { tone(1200, 900, 40, -30, "triangle"); },
  error() { tone(220, 160, 160, -20, "square"); },
  get enabled() { return enabled; },
  toggle() {
    enabled = !enabled;
    Store.set("sound.enabled", enabled);
    if (enabled) Sound.confirm();
    return enabled;
  },
};
