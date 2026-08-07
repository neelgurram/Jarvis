// hud.js — JARVIS HUD desktop layer (master plan Phase 17).
// Widgets live inside #hud-layer and never block clicks (pointer-events: none):
//   - bottom-right : telemetry cluster (CPU / RAM / PWR ring gauges)
//   - top-center   : transient command banner (latest action, fades after 4s)
//   - bottom-left  : active-mode readout column
// Toggles: "h" key (whole HUD) + "HUD" dock panel with per-widget checkboxes,
// persisted in localStorage. Everything renders immediately with "--" so the
// HUD is never blank even with no server or telemetry.

const { JBus, JARVIS } = window;

const layer = document.getElementById("hud-layer");

/* ---------- persisted preferences ---------- */
const LS_KEY = "jarvis.hud.prefs";
const prefs = { visible: true, telemetry: true, banners: true, modes: true };
try {
  const saved = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
  for (const k of Object.keys(prefs)) if (typeof saved[k] === "boolean") prefs[k] = saved[k];
} catch { /* corrupt storage — keep defaults */ }
function savePrefs() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
}

/* ---------- scoped styles ---------- */
(function injectStyles() {
  const s = document.createElement("style");
  s.textContent = `
  .jhud-root { position: absolute; inset: 0; pointer-events: none; }

  /* telemetry cluster — bottom right, above the command bar */
  .jhud-tele {
    position: absolute; right: 18px; bottom: calc(var(--cmdbar-h) + 14px);
    display: flex; gap: 10px; padding: 8px 10px 6px;
    background: rgba(4, 16, 31, 0.45); border: 1px solid rgba(77, 232, 255, 0.18);
    border-radius: 6px; backdrop-filter: blur(4px);
  }
  .jhud-gauge { width: 54px; text-align: center; }
  .jhud-gauge svg { display: block; margin: 0 auto; }
  .jhud-ring-bg { fill: none; stroke: rgba(77, 232, 255, 0.12); stroke-width: 4; }
  .jhud-ring-fg {
    fill: none; stroke: var(--cyan); stroke-width: 4; stroke-linecap: round;
    transition: stroke-dashoffset 0.6s ease, stroke 0.3s;
    filter: drop-shadow(0 0 4px var(--cyan-glow));
  }
  .jhud-gauge.warn .jhud-ring-fg { stroke: var(--amber); filter: drop-shadow(0 0 4px rgba(255, 184, 77, 0.5)); }
  .jhud-gauge.idle .jhud-ring-fg { stroke: var(--cyan-dim); filter: none; }
  .jhud-ring-val { fill: var(--text); font-family: var(--font-mono); font-size: 12px; text-anchor: middle; }
  .jhud-ring-label { margin-top: 2px; font-family: var(--font-mono); font-size: 9px; letter-spacing: 2px; color: var(--text-dim); }

  /* command banner — top center, below the topbar */
  .jhud-banner {
    position: absolute; top: calc(var(--topbar-h) + 12px); left: 50%;
    transform: translateX(-50%); max-width: 62vw;
    padding: 6px 16px; font-family: var(--font-mono); font-size: 11px; letter-spacing: 2px;
    color: var(--cyan); text-shadow: 0 0 8px var(--cyan-glow);
    background: rgba(4, 16, 31, 0.55); border: 1px solid rgba(77, 232, 255, 0.22);
    border-radius: 4px; backdrop-filter: blur(4px);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    opacity: 0; transition: opacity 0.45s ease;
  }
  .jhud-banner.on { opacity: 1; }

  /* active-mode readout — bottom left, above the command bar */
  .jhud-modes {
    position: absolute; left: 16px; bottom: calc(var(--cmdbar-h) + 14px);
    display: flex; flex-direction: column; gap: 3px;
  }
  .jhud-mode { font-family: var(--font-mono); font-size: 9px; letter-spacing: 2px; color: rgba(127, 180, 201, 0.32); transition: color 0.4s, text-shadow 0.4s; }
  .jhud-mode::before { content: "▹ "; }
  .jhud-mode.on { color: var(--cyan); text-shadow: 0 0 8px var(--cyan-glow); }
  .jhud-mode.on::before { content: "▸ "; }

  /* settings panel body */
  .jhud-panel { padding-bottom: 10px; }
  .jhud-opt {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; cursor: pointer;
    border-bottom: 1px solid rgba(77, 232, 255, 0.08);
    font-family: var(--font-mono); font-size: 11px; letter-spacing: 2px; color: var(--text);
  }
  .jhud-opt:hover { background: var(--cyan-faint); }
  .jhud-opt input { accent-color: var(--cyan); width: 15px; height: 15px; cursor: pointer; }
  .jhud-hint { padding: 12px 14px 0; font-family: var(--font-mono); font-size: 10px; letter-spacing: 1.5px; color: var(--text-dim); line-height: 1.6; }
  `;
  document.head.appendChild(s);
})();

/* ---------- widget root ---------- */
const root = document.createElement("div");
root.className = "jhud-root";
layer.appendChild(root);

/* ---------- telemetry ring gauges ---------- */
const SVG_NS = "http://www.w3.org/2000/svg";
const RING_R = 22;
const RING_C = 2 * Math.PI * RING_R;

function makeGauge(label) {
  const box = document.createElement("div");
  box.className = "jhud-gauge idle";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 56 56");
  svg.setAttribute("width", "52");
  svg.setAttribute("height", "52");
  const bg = document.createElementNS(SVG_NS, "circle");
  bg.setAttribute("cx", "28"); bg.setAttribute("cy", "28"); bg.setAttribute("r", String(RING_R));
  bg.setAttribute("class", "jhud-ring-bg");
  const fg = document.createElementNS(SVG_NS, "circle");
  fg.setAttribute("cx", "28"); fg.setAttribute("cy", "28"); fg.setAttribute("r", String(RING_R));
  fg.setAttribute("class", "jhud-ring-fg");
  fg.setAttribute("transform", "rotate(-90 28 28)");
  fg.setAttribute("stroke-dasharray", String(RING_C));
  fg.setAttribute("stroke-dashoffset", String(RING_C));
  const txt = document.createElementNS(SVG_NS, "text");
  txt.setAttribute("x", "28"); txt.setAttribute("y", "32");
  txt.setAttribute("class", "jhud-ring-val mono");
  txt.textContent = "--";
  svg.append(bg, fg, txt);
  const lab = document.createElement("div");
  lab.className = "jhud-ring-label";
  lab.textContent = label;
  box.append(svg, lab);

  return {
    el: box,
    set(value) {
      if (value === "AC") { // no battery — on wall power
        txt.textContent = "AC";
        fg.setAttribute("stroke-dashoffset", String(RING_C * 0.25));
        box.classList.add("idle");
        box.classList.remove("warn");
        return;
      }
      const n = Number(value);
      if (!isFinite(n)) {
        txt.textContent = "--";
        fg.setAttribute("stroke-dashoffset", String(RING_C));
        box.classList.add("idle");
        box.classList.remove("warn");
        return;
      }
      const p = Math.max(0, Math.min(100, n));
      txt.textContent = Math.round(p) + "%";
      fg.setAttribute("stroke-dashoffset", String(RING_C * (1 - p / 100)));
      box.classList.remove("idle");
      box.classList.toggle("warn", p > 80);
    },
  };
}

const teleEl = document.createElement("div");
teleEl.className = "jhud-tele";
const gCpu = makeGauge("CPU");
const gRam = makeGauge("RAM");
const gPwr = makeGauge("PWR");
teleEl.append(gCpu.el, gRam.el, gPwr.el);
root.appendChild(teleEl);

function firstNum(...vals) {
  for (const v of vals) {
    if (v === undefined || v === null) continue;
    const n = Number(v);
    if (isFinite(n)) return n;
  }
  return undefined;
}

/* ---------- command banner ---------- */
const bannerEl = document.createElement("div");
bannerEl.className = "jhud-banner";
root.appendChild(bannerEl);
let bannerTimer = null;

function flashBanner(text) {
  if (!text || !prefs.banners || !prefs.visible) return;
  bannerEl.textContent = text;
  bannerEl.classList.add("on");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => bannerEl.classList.remove("on"), 4000);
}

/* ---------- active-mode readout ---------- */
const MODES = ["IDLE", "CONVERSATION", "HOLOGRAM", "WHITEBOARD", "TUTOR", "SMART HOME", "LAB"];
const modesEl = document.createElement("div");
modesEl.className = "jhud-modes";
const modeRows = new Map();
for (const name of MODES) {
  const row = document.createElement("div");
  row.className = "jhud-mode" + (name === "IDLE" ? " on" : "");
  row.textContent = name;
  modesEl.appendChild(row);
  modeRows.set(name, row);
}
root.appendChild(modesEl);

const modeExpiry = new Map();
function modeHit(name, ttl = 120000) {
  if (!name || !modeRows.has(name)) return;
  modeExpiry.set(name, Date.now() + ttl);
  renderModes();
}
function renderModes() {
  const now = Date.now();
  let anyActive = false;
  for (const [name, row] of modeRows) {
    if (name === "IDLE") continue;
    const on = (modeExpiry.get(name) || 0) > now;
    row.classList.toggle("on", on);
    anyActive = anyActive || on;
  }
  modeRows.get("IDLE").classList.toggle("on", !anyActive);
}
setInterval(renderModes, 1000);

const PANEL_MODE = {
  hologram: "HOLOGRAM",
  whiteboard: "WHITEBOARD",
  tutor: "TUTOR",
  smarthome: "SMART HOME",
  home: "SMART HOME",
  lab: "LAB",
  chat: "CONVERSATION",
};

/* ---------- visibility ---------- */
function applyPrefs() {
  root.style.display = prefs.visible ? "" : "none";
  teleEl.style.display = prefs.telemetry ? "" : "none";
  bannerEl.style.display = prefs.banners ? "" : "none";
  modesEl.style.display = prefs.modes ? "" : "none";
}
applyPrefs();

/* ---------- settings panel (registered before any telemetry arrives) ---------- */
function optRow(label, key) {
  const row = document.createElement("label");
  row.className = "jhud-opt";
  const span = document.createElement("span");
  span.textContent = label;
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = !!prefs[key];
  cb.addEventListener("change", () => {
    prefs[key] = cb.checked;
    savePrefs();
    applyPrefs();
  });
  row.append(span, cb);
  return row;
}

JARVIS.registerPanel({
  id: "hud",
  title: "HUD",
  icon: "▣",
  order: 8,
  w: 360,
  h: 260,
  mount(body) {
    const wrap = document.createElement("div");
    wrap.className = "jhud-panel";
    const label = document.createElement("div");
    label.className = "section-label";
    label.textContent = "HUD LAYER";
    wrap.appendChild(label);
    wrap.appendChild(optRow("TELEMETRY", "telemetry"));
    wrap.appendChild(optRow("BANNERS", "banners"));
    wrap.appendChild(optRow("MODE READOUT", "modes"));
    const hint = document.createElement("div");
    hint.className = "jhud-hint";
    hint.textContent = "PRESS  H  TO TOGGLE THE FULL HUD LAYER";
    wrap.appendChild(hint);
    body.appendChild(wrap);
  },
});

/* ---------- keyboard toggle ---------- */
addEventListener("keydown", (e) => {
  if (!e.key || e.key.toLowerCase() !== "h") return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  prefs.visible = !prefs.visible;
  savePrefs();
  applyPrefs();
  JARVIS && JARVIS.toast && JARVIS.toast("info", prefs.visible ? "HUD layer online" : "HUD layer hidden");
});

/* ---------- bus wiring ---------- */
JBus.on("telemetry.update", (d) => {
  if (!d || typeof d !== "object") return;
  const cpu = firstNum(d.cpu, d.cpu_percent, d.cpu_pct);
  const ram = firstNum(d.ram, d.ram_percent, d.mem, d.memory, d.mem_percent);
  if (cpu !== undefined) gCpu.set(cpu);
  if (ram !== undefined) gRam.set(ram);
  const battKeys = ["battery", "batt", "power", "battery_percent"];
  if (battKeys.some((k) => k in d)) {
    const b = d.battery !== undefined ? d.battery : d.batt !== undefined ? d.batt : d.power !== undefined ? d.power : d.battery_percent;
    gPwr.set(b === null || b === undefined ? "AC" : b); // battery null → on AC power
  }
});

JBus.on("ui.open", (d) => {
  const panel = d && d.panel ? String(d.panel) : "";
  if (!panel) return;
  flashBanner(`◈ ${panel.toUpperCase()} — ONLINE`);
  modeHit(PANEL_MODE[panel.toLowerCase()]);
});

JBus.on("hologram.load", (d) => {
  const name = d ? d.model || d.name || d.object || d.id || "" : "";
  flashBanner(`◈ HOLOGRAM ONLINE${name ? " — " + name : ""}`);
  modeHit("HOLOGRAM");
});

JBus.on("smarthome.state", (d) => {
  // diff-lite: only surface an explicit scene/action, ignore raw state dumps
  if (d && d.scene) flashBanner(`⌂ Scene: ${d.scene}`);
  else if (d && d.action) flashBanner(`⌂ ${d.action}`);
  modeHit("SMART HOME");
});

JBus.on("chat.ack", (d) => {
  if (d && d.text) flashBanner(`… ${d.text}`);
  modeHit("CONVERSATION", 30000);
});

JBus.on("chat.thinking", () => modeHit("CONVERSATION", 30000));
JBus.on("chat.reply", () => modeHit("CONVERSATION", 8000));
