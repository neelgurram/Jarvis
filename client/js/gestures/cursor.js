// Point reticle — a small glowing cursor that follows {name:"point"} gesture
// events across the screen; pulses on point_tap; fades out when pointing stops.

import { JBus } from "../core/bus.js";

const HIDE_AFTER_MS = 380;   // no point events for this long -> fade out
const SMOOTH = 0.45;         // EMA follow factor

let el = null;
let hideTimer = 0;
let cx = 0.5, cy = 0.5;
let visible = false;

function ensure() {
  if (el && el.isConnected) return el;
  el = document.createElement("div");
  el.id = "gesture-cursor";
  el.style.cssText =
    "position:fixed;left:0;top:0;width:30px;height:30px;margin:-15px 0 0 -15px;" +
    "border:1.5px solid var(--cyan-300,#7cebff);border-radius:50%;" +
    "box-shadow:0 0 14px var(--a-glow,rgba(77,232,255,.55))," +
    "inset 0 0 10px var(--a-fill,rgba(77,232,255,.12));" +
    "pointer-events:none;z-index:55;opacity:0;transition:opacity .16s;" +
    "will-change:transform;";
  const dot = document.createElement("div");
  dot.style.cssText =
    "position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;" +
    "border-radius:50%;background:var(--cyan-400,#4de8ff);" +
    "box-shadow:0 0 7px var(--a-glow,rgba(77,232,255,.55));";
  el.appendChild(dot);
  (document.body || document.documentElement).appendChild(el);
  return el;
}

function hide() {
  visible = false;
  if (el) el.style.opacity = "0";
}

function pulse() {
  if (!el || typeof el.animate !== "function") return;
  try {
    el.animate(
      [
        { boxShadow: "0 0 14px rgba(77,232,255,.55)" },
        { boxShadow: "0 0 30px 9px rgba(77,232,255,.9)" },
        { boxShadow: "0 0 14px rgba(77,232,255,.55)" },
      ],
      { duration: 300, easing: "ease-out" }
    );
  } catch { /* cosmetic only */ }
}

JBus.on("gesture.action", (g) => {
  if (!g || typeof g.name !== "string") return;

  if (g.name === "point") {
    const x = Number(g.x), y = Number(g.y);
    if (!isFinite(x) || !isFinite(y)) return;
    const node = ensure();
    if (!visible) { cx = x; cy = y; visible = true; }   // snap on first sight
    else { cx += (x - cx) * SMOOTH; cy += (y - cy) * SMOOTH; }
    node.style.transform =
      `translate(${(cx * innerWidth).toFixed(1)}px, ${(cy * innerHeight).toFixed(1)}px)`;
    node.style.opacity = "1";
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_AFTER_MS);
    return;
  }

  if (g.name === "point_tap" && visible) pulse();
});
