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

// Only a MANUAL choice is remembered. An automatic demotion used to persist,
// so one bad moment — a heavy model, a background app, a laptop on battery —
// left the stage permanently on LOW with no bloom and a fifth of the particles,
// across every later session, with nothing in the UI to explain why.
let tier = Store.get("quality.manual", false)
  ? Store.get("quality.tier", "HIGH")
  : "HIGH";
let manual = Store.get("quality.manual", false);
let ema = 16;
let overBudgetSince = 0;
let underBudgetSince = 0;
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
      underBudgetSince = 0;
      if (!overBudgetSince) overBudgetSince = now;
      else if (now - overBudgetSince > 3000) {
        const next = ORDER[ORDER.indexOf(tier) + 1];
        if (next) {
          console.info(`[quality] demoting ${tier} -> ${next} (ema ${ema.toFixed(1)}ms)`);
          Quality.set(next, false);
        }
        overBudgetSince = 0;
      }
      return;
    }

    overBudgetSince = 0;
    // AND BACK UP AGAIN. Demote-only is a ratchet: the stage could only ever
    // get worse for the rest of the session. Recovery needs a wider margin
    // (12ms, not 19) and a longer hold than the demotion, or it oscillates
    // across the threshold it just dropped below.
    if (tier === "HIGH") { underBudgetSince = 0; return; }
    if (ema < 12) {
      if (!underBudgetSince) underBudgetSince = now;
      else if (now - underBudgetSince > 8000) {
        const prev = ORDER[ORDER.indexOf(tier) - 1];
        if (prev) {
          console.info(`[quality] restoring ${tier} -> ${prev} (ema ${ema.toFixed(1)}ms)`);
          Quality.set(prev, false);
        }
        underBudgetSince = 0;
      }
    } else {
      underBudgetSince = 0;
    }
  },
  get fps() { return Math.round(1000 / ema); },
};
