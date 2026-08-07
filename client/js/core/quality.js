// Quality governor — keeps the stage at 60fps on the Victus, 40+ on iPad.
// Frame-time EMA; auto-demote HIGH -> MED -> LOW when EMA > 19ms for 3s.
// Consumers subscribe via onChange and read Quality.tier / Quality.params.

import { Store } from "./store.js";

const TIERS = {
  HIGH: { dpr: 1.75, bloom: true, particles: 2500, orbParticles: 900, gestureHz: 30 },
  MED:  { dpr: 1.25, bloom: false, particles: 1200, orbParticles: 600, gestureHz: 20 },
  LOW:  { dpr: 1.0,  bloom: false, particles: 500,  orbParticles: 350, gestureHz: 15 },
};
const ORDER = ["HIGH", "MED", "LOW"];

let tier = Store.get("quality.tier", "HIGH");
let manual = Store.get("quality.manual", false);
let ema = 16;
let overBudgetSince = 0;
const listeners = [];

export const Quality = {
  get tier() { return tier; },
  get params() { return TIERS[tier]; },
  onChange(fn) { listeners.push(fn); },
  set(newTier, isManual = true) {
    if (!TIERS[newTier] || newTier === tier) return;
    tier = newTier;
    manual = isManual;
    Store.set("quality.tier", tier);
    Store.set("quality.manual", manual);
    listeners.forEach((fn) => fn(tier, TIERS[tier]));
  },
  // Call once per rendered frame with the frame delta in ms.
  frame(dtMs) {
    ema = ema * 0.98 + dtMs * 0.02;
    if (manual) return;
    const now = performance.now();
    if (ema > 19) {
      if (!overBudgetSince) overBudgetSince = now;
      else if (now - overBudgetSince > 3000) {
        const next = ORDER[ORDER.indexOf(tier) + 1];
        if (next) {
          console.info(`[quality] demoting ${tier} -> ${next} (ema ${ema.toFixed(1)}ms)`);
          Quality.set(next, false);
        }
        overBudgetSince = 0;
      }
    } else {
      overBudgetSince = 0;
    }
  },
  get fps() { return Math.round(1000 / ema); },
};
