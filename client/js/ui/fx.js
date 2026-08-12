// Shell micro-interactions + material governor.
//
// 1. Press ripple — one delegated listener paints a light bloom at the press
//    point on any holographic control. Purely decorative, never blocks input.
// 2. Material tier — mirrors the quality governor onto <body> so the CSS can
//    thin out blur / 3D depth on weaker frames without any layout moving.
//
// Nothing here is load-bearing: if the DOM shape changes it simply does less.

import { Quality } from "../core/quality.js";

/* ---------- 1. press ripple ---------- */
// .dock-btn is deliberately absent — its tooltip lives outside the button box,
// so it cannot be overflow-clipped, and it already has its own ring + press scale.
const RIPPLE = ".holo-btn, .p-btn, #exec-btn, #log-btn, .cmd-chip, .confirm-actions button";

addEventListener("pointerdown", (e) => {
  const el = e.target?.closest?.(RIPPLE);
  if (!el || el.disabled) return;
  const r = el.getBoundingClientRect();
  if (!r.width) return;
  const dot = document.createElement("span");
  dot.className = "fx-ripple";
  dot.style.setProperty("--fx-x", `${e.clientX - r.left}px`);
  dot.style.setProperty("--fx-y", `${e.clientY - r.top}px`);
  el.appendChild(dot);
  setTimeout(() => dot.remove(), 560);
}, { passive: true, capture: true });

/* ---------- 2. material tier ---------- */
function applyTier(tier) {
  document.body.classList.toggle("q-med", tier === "MED");
  document.body.classList.toggle("q-low", tier === "LOW");
}
applyTier(Quality.tier);
Quality.onChange(applyTier);
