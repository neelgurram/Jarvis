// Gesture cheat sheet (master plan Phase 16, steps 4-5) — the pinnable gesture
// key from Section 7, doubling as the live gesture verification harness: rows
// flash when "gesture.status" reports a recognized gesture. Pinning drops a
// compact top-8 mini key into the HUD layer; state persists via Store.
// Safety rule (Phase 8): destructive actions can never fire from gesture alone.

import { JBus } from "../core/bus.js";
import { Store } from "../core/store.js";
import { Panels } from "./shell.js";

const layer = document.getElementById("hud-layer");

/* ---------- Section 7 gesture table ---------- */
const GESTURES = [
  { glyph: "✋", name: "OPEN PALM", holo: "Expand preview", board: "Open tools",
    keys: ["open_palm", "palm", "palm_open", "explode"] },
  { glyph: "✊", name: "CLOSED FIST", holo: "Reassemble", board: "Dismiss",
    keys: ["closed_fist", "fist", "reassemble"] },
  { glyph: "◉", name: "PINCH + HOLD", holo: "Grab", board: "Grab",
    keys: ["pinch_hold", "pinch", "pinch_start", "grab"] },
  { glyph: "✥", name: "PINCH + DRAG", holo: "Move / Rotate", board: "Move",
    keys: ["pinch_drag", "pinch_move", "drag", "move"] },
  { glyph: "◀▶", name: "TWO-HAND SPREAD", holo: "Scale up", board: "Zoom in",
    keys: ["two_hand_spread", "spread", "expand", "zoom_in"] },
  { glyph: "▶◀", name: "TWO-HAND CONTRACT", holo: "Scale down", board: "Zoom out",
    keys: ["two_hand_contract", "contract", "compress", "zoom_out"] },
  { glyph: "↻", name: "WRIST TWIST", holo: "Rotate", board: "Rotate",
    keys: ["wrist_twist", "twist", "rotate"] },
  { glyph: "☝", name: "INDEX POINT", holo: "Highlight part", board: "Point",
    keys: ["index_point", "point", "target"] },
  { glyph: "⊙", name: "AIR TAP", holo: "Part info", board: "Confirm",
    keys: ["air_tap", "tap", "point_tap"] },
  { glyph: "⇆", name: "SWIPE LEFT / RIGHT", holo: "Prev / Next", board: "Prev / Next step",
    keys: ["swipe_left", "swipe_right", "swipe", "swipe_up", "swipe_down"] },
  { glyph: "❚❚", name: "TWO PALMS STEADY", holo: "Freeze", board: "Freeze",
    keys: ["two_palms_steady", "two_palms", "palms_steady", "freeze", "pause"] },
];
// Runtime slots per row: panelEl / miniEl / timer (assigned as DOM is built).
for (const g of GESTURES) { g.panelEl = null; g.miniEl = null; g.timer = 0; }

/* ---------- styles ---------- */
const style = document.createElement("style");
style.textContent = `
.gk-wrap { height: 100%; display: flex; flex-direction: column; }
.gk-row { display: grid; grid-template-columns: 34px 138px 1fr 1fr; align-items: center;
  gap: 8px; padding: 7px 12px; border-left: 2px solid transparent;
  border-bottom: 1px solid rgba(77,232,255,0.07);
  transition: background 0.45s, border-color 0.45s; }
/* Several glyphs (hand shapes) are emoji code points; force the monochrome
   text presentation so they read as line icons, not colour stickers. */
.gk-glyph { font-size: 15px; color: var(--text-2); text-align: center; line-height: 1;
  font-family: "Segoe UI Symbol", "Noto Sans Symbols 2", "Apple Symbols", sans-serif;
  font-variant-emoji: text; }
.gk-name { font-family: var(--f-ui); font-weight: 600; font-size: 11px; letter-spacing: 0.08em; color: var(--text-1); }
.gk-use { font-size: 13px; color: var(--text-2); }
.gk-head { padding: 8px 12px 5px; border-bottom: 1px solid rgba(77,232,255,0.14); flex-shrink: 0; }
.gk-head span { font-family: var(--f-ui); font-weight: 600; font-size: 10.5px; letter-spacing: var(--track-label); color: var(--text-3); }
.gk-rows { flex: 1; overflow-y: auto; }
.gk-row.gk-live { background: var(--accent-soft); border-left-color: var(--accent); }
.gk-row.gk-live .gk-glyph, .gk-row.gk-live .gk-name {
  color: var(--cyan-100); text-shadow: 0 0 10px var(--a-glow); }
.gk-row.gk-live .gk-use { color: var(--cyan-200); }
.gk-foot { flex-shrink: 0; padding: 10px 12px 12px; border-top: 1px solid rgba(77,232,255,0.14);
  display: flex; flex-direction: column; gap: 10px; }
.gk-safety { font-size: 12.5px; color: var(--text-2); line-height: 1.5; padding-left: 12px;
  border-left: 2px solid var(--amber); }
.gk-actions { display: flex; gap: 8px; flex-wrap: wrap; }
#gk-mini { top: 64px; right: 24px; width: 250px; padding: 10px 12px 11px;
  background: var(--surface-tool); border: 1px solid var(--hairline-c);
  border-radius: var(--r-panel); box-shadow: var(--shadow-float); }
.gk-mini-head { display: flex; justify-content: space-between; align-items: center;
  margin-bottom: 6px; font-family: var(--f-ui); font-weight: 600; font-size: 11px;
  letter-spacing: var(--track-label); color: var(--text-2); }
.gk-mini-head .gk-unpin { background: none; border: none; cursor: pointer;
  color: var(--text-dim); font-family: var(--f-mono); font-size: 10px; padding: 0 2px; }
.gk-mini-head .gk-unpin:hover { color: var(--cyan-400); }
.gk-mini-row { grid-template-columns: 20px 110px 1fr; padding: 2.5px 4px; border-bottom: none; }
.gk-mini-row .gk-glyph { font-size: 10.5px; }
.gk-mini-row .gk-name { font-size: 8.5px; letter-spacing: 1px; }
.gk-mini-row .gk-use { font-size: 9.5px; color: var(--text-dim); }
`;
document.head.appendChild(style);

/* ---------- live trainer ---------- */
function normalizeKey(v) {
  return String(v == null ? "" : v).toLowerCase().trim().replace(/[\s.\-]+/g, "_");
}

function findRow(key) {
  const k = normalizeKey(key);
  if (!k) return null;
  for (const g of GESTURES) if (g.keys.includes(k)) return g;
  for (const g of GESTURES) {
    if (g.keys.some((a) => k.includes(a) || a.includes(k))) return g;
  }
  return null;
}

function flash(g) {
  const els = [g.panelEl, g.miniEl].filter((el) => el && el.isConnected);
  if (!els.length) return;
  for (const el of els) {
    el.classList.remove("gk-live");
    void el.offsetWidth; // restart the flash even on rapid repeats
    el.classList.add("gk-live");
  }
  clearTimeout(g.timer);
  g.timer = setTimeout(() => {
    for (const el of els) el.classList.remove("gk-live");
  }, 900);
}

JBus.on("gesture.status", (d) => {
  const g = findRow(d && typeof d === "object" ? (d.gesture ?? d.name) : d);
  if (g) flash(g);
  if (!camActive) { camActive = true; syncButtons(); } // events prove the camera is live
});

/* ---------- pinned mini key (top 8 rows, HOLOGRAM column) ---------- */
let mini = null;
let pinned = Store.get("gestures.pinned", false) === true;

function buildMini() {
  if (mini || !layer) return;
  mini = document.createElement("div");
  mini.id = "gk-mini";
  mini.className = "hud-widget";
  mini.innerHTML = `
    <div class="gk-mini-head">
      <span>GESTURE KEY</span>
      <button class="gk-unpin" title="Unpin">✕</button>
    </div>`;
  for (const g of GESTURES.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = "gk-row gk-mini-row";
    row.innerHTML = `
      <span class="gk-glyph">${g.glyph}</span>
      <span class="gk-name">${g.name}</span>
      <span class="gk-use">${g.holo}</span>`;
    mini.appendChild(row);
    g.miniEl = row;
  }
  mini.querySelector(".gk-unpin").onclick = () => setPinned(false);
  layer.appendChild(mini);
}

function removeMini() {
  if (mini) mini.remove();
  mini = null;
  for (const g of GESTURES) g.miniEl = null;
}

function setPinned(on) {
  pinned = !!on;
  Store.set("gestures.pinned", pinned);
  if (pinned) buildMini();
  else removeMini();
  syncButtons();
}

if (pinned) buildMini(); // restore across sessions without opening the panel

/* ---------- camera control ---------- */
let camActive = false;
try {
  camActive = !!(window.Gestures && (window.Gestures.enabled || window.Gestures.active));
} catch { camActive = false; }

/* ---------- panel ---------- */
let pinBtn = null;
let camBtn = null;

function syncButtons() {
  if (pinBtn && pinBtn.isConnected) {
    pinBtn.textContent = pinned ? "UNPIN" : "PIN TO HUD";
    pinBtn.classList.toggle("active", pinned);
  }
  if (camBtn && camBtn.isConnected) {
    camBtn.textContent = camActive ? "CAMERA LIVE" : "ENABLE CAMERA";
    camBtn.classList.toggle("active", camActive);
  }
}

Panels.register({
  id: "gestures",
  title: "GESTURES",
  icon: "✋",
  order: 9,
  size: [500, 600],
  mount(body) {
    body.innerHTML = `
      <div class="gk-wrap">
        <div class="gk-row gk-head">
          <span></span><span>GESTURE</span><span>HOLOGRAM</span><span>BOARD</span>
        </div>
        <div class="gk-rows"></div>
        <div class="gk-foot">
          <div class="gk-safety">No destructive action can ever be triggered by gesture alone.</div>
          <div class="gk-actions">
            <button class="holo-btn" id="gk-pin"></button>
            <button class="holo-btn" id="gk-cam"></button>
          </div>
        </div>
      </div>`;

    const rowsEl = body.querySelector(".gk-rows");
    for (const g of GESTURES) {
      const row = document.createElement("div");
      row.className = "gk-row";
      row.innerHTML = `
        <span class="gk-glyph">${g.glyph}</span>
        <span class="gk-name">${g.name}</span>
        <span class="gk-use">${g.holo}</span>
        <span class="gk-use">${g.board}</span>`;
      rowsEl.appendChild(row);
      g.panelEl = row;
    }

    pinBtn = body.querySelector("#gk-pin");
    camBtn = body.querySelector("#gk-cam");
    pinBtn.onclick = () => setPinned(!pinned);
    camBtn.onclick = () => {
      const G = window.Gestures;
      if (!G || typeof G.toggle !== "function") {
        window.toast?.("warn", "Gesture camera module is not loaded yet.");
        return;
      }
      let on;
      try { on = G.toggle(); } catch { on = undefined; }
      camActive = typeof on === "boolean" ? on : !camActive;
      syncButtons();
    };
    syncButtons();
  },
  onClose() {
    for (const g of GESTURES) g.panelEl = null; // don't hold removed nodes
  },
});
