// HUD desktop layer (master plan Phase 17) — JARVIS's visible presence on the
// desktop: a telemetry ring cluster, transient command banners, an active-mode
// readout, and the HUD settings panel (overlay toggles + quality tier).
// Defensive throughout: missing DOM or malformed bus data degrades to
// placeholders — the HUD never throws and never blanks another surface.

import { JBus } from "../core/bus.js";
import { Store } from "../core/store.js";
import { Sound } from "../core/sound.js";
import { Quality } from "../core/quality.js";
import { Panels } from "./shell.js";

const layer = document.getElementById("hud-layer");

/* ---------- persisted preferences ---------- */
const prefs = {
  telemetry: Store.get("hud.telemetry", true) !== false,
  banners: Store.get("hud.banners", true) !== false,
  modes: Store.get("hud.modes", true) !== false,
};
let masterVisible = true; // "h" master switch — deliberately session-only

/* ---------- styles ---------- */
const style = document.createElement("style");
style.textContent = `
#hud-telemetry { right: 360px; bottom: 74px; display: flex; gap: 13px;
  padding: 8px 13px 6px; pointer-events: none; }
.hud-gauge { display: flex; flex-direction: column; align-items: center; gap: 3px; }
.hud-gauge svg { display: block; overflow: visible; }
.hud-gauge .g-arc { transition: stroke-dashoffset 0.7s var(--ease-holo), stroke 0.35s; }
.hud-gauge .g-val { fill: var(--text); font-family: var(--f-mono); font-size: 9.5px; letter-spacing: 0.5px; }
.hud-gauge .g-label { font-family: var(--f-mono); font-size: 8px; letter-spacing: 2px; color: var(--text-dim); }
#hud-banner { top: 62px; left: 50%; transform: translateX(-50%); pointer-events: none;
  padding: 6px 18px; font-size: 11px; letter-spacing: 3px; color: var(--cyan-300);
  text-shadow: 0 0 10px rgba(77,232,255,0.35); white-space: nowrap;
  transition: opacity 0.8s; opacity: 0; }
#hud-banner.warn { color: var(--amber); border-color: rgba(255,184,77,0.45);
  text-shadow: 0 0 10px rgba(255,184,77,0.35); }
#hud-modes { left: 12px; bottom: 96px; display: flex; flex-direction: column;
  gap: 4px; padding: 9px 12px; pointer-events: none; }
.hud-mode { font-family: var(--f-mono); font-size: 9px; letter-spacing: 2.5px;
  color: rgba(127,180,201,0.38); display: flex; align-items: center; gap: 7px;
  transition: color 0.6s, text-shadow 0.6s; }
.hud-mode .m-dot { width: 4px; height: 4px; border-radius: 50%;
  background: currentColor; box-shadow: 0 0 6px currentColor; flex-shrink: 0; }
.hud-mode.on { color: var(--cyan-300); text-shadow: 0 0 9px var(--a-glow); }
.hud-set-row { display: flex; justify-content: space-between; align-items: center; }
.hud-set-row .lbl { font-family: var(--f-mono); font-size: 10px; letter-spacing: 2px; color: var(--text-dim); }
`;
document.head.appendChild(style);

/* =============================================================
   1. Telemetry cluster — CPU / RAM / PWR ring gauges
   ============================================================= */
const CIRC = 2 * Math.PI * 18; // r=18 ring circumference

function gaugeMarkup(label) {
  const c = CIRC.toFixed(2);
  return `
    <div class="hud-gauge" data-g="${label}">
      <svg viewBox="0 0 44 44" width="42" height="42" aria-hidden="true">
        <circle cx="22" cy="22" r="18" fill="none" stroke="rgba(77,232,255,0.10)" stroke-width="2.5"/>
        <circle class="g-arc" cx="22" cy="22" r="18" fill="none" stroke="var(--cyan-400)"
          stroke-width="2.5" stroke-linecap="round"
          stroke-dasharray="${c}" stroke-dashoffset="${c}"
          transform="rotate(-90 22 22)"/>
        <text class="g-val" x="22" y="25.5" text-anchor="middle">--</text>
      </svg>
      <div class="g-label">${label}</div>
    </div>`;
}

let telWidget = null;
const gauges = {};
if (layer) {
  telWidget = document.createElement("div");
  telWidget.id = "hud-telemetry";
  telWidget.className = "hud-widget";
  telWidget.innerHTML = ["CPU", "RAM", "PWR"].map(gaugeMarkup).join("");
  layer.appendChild(telWidget);
  for (const el of telWidget.querySelectorAll(".hud-gauge")) {
    gauges[el.dataset.g] = {
      arc: el.querySelector(".g-arc"),
      val: el.querySelector(".g-val"),
    };
  }
}

function num(v) {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function setGauge(name, pct, text, warn) {
  const g = gauges[name];
  if (!g || !g.arc || !g.val) return;
  if (pct == null) {
    g.arc.style.strokeDashoffset = String(CIRC);
    g.arc.style.stroke = "var(--cyan-600)";
    g.val.textContent = text || "--";
    return;
  }
  const p = Math.min(100, Math.max(0, pct));
  g.arc.style.strokeDashoffset = String(CIRC * (1 - p / 100));
  g.arc.style.stroke = warn ? "var(--amber)" : "var(--cyan-400)";
  g.val.textContent = text || String(Math.round(p));
}

JBus.on("telemetry.update", (d) => {
  if (!d || typeof d !== "object") return;
  const cpu = num(d.cpu);
  const ram = num(d.ram);
  const batt = num(d.battery);
  setGauge("CPU", cpu, null, cpu != null && cpu > 80);
  setGauge("RAM", ram, null, ram != null && ram > 80);
  if (batt == null) {
    // No battery sensor — desktop on mains power.
    setGauge("PWR", 100, "AC", false);
  } else {
    setGauge("PWR", batt, null, d.plugged === false && batt <= 20);
  }
});
JBus.send("telemetry.get", {}); // prime once — the bus queues until the link is up

/* =============================================================
   2. Command banner — transient top-center event line
   ============================================================= */
let banner = null;
let bannerTimer = 0;
if (layer) {
  banner = document.createElement("div");
  banner.id = "hud-banner";
  banner.className = "hud-widget";
  layer.appendChild(banner);
}

function showBanner(text, tone) {
  if (!banner || !prefs.banners || !masterVisible || !text) return;
  clearTimeout(bannerTimer);
  banner.textContent = text;
  banner.classList.toggle("warn", tone === "warn");
  banner.classList.remove("materialize");
  void banner.offsetWidth; // restart the materialize animation
  banner.classList.add("materialize");
  banner.style.opacity = "1";
  bannerTimer = setTimeout(() => { banner.style.opacity = "0"; }, 4000);
}

const NICE_NAMES = { pc: "Desktop PC", gpu: "Graphics Card", cpu: "Processor" };
function pretty(id) {
  const s = String(id || "").trim();
  if (!s) return "";
  return NICE_NAMES[s.toLowerCase()] ||
    s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

JBus.on("hologram.load", (d) => {
  if (d && d.object) showBanner(`◈ HOLOGRAM — ${pretty(d.object)}`);
});
JBus.on("ui.open", (d) => {
  const panel = String((d && d.panel) || "").trim().toUpperCase();
  if (!panel || panel === "HOLOGRAM") return; // hologram.load carries the richer line
  showBanner(`✦ ${panel} engaged`);
});
JBus.on("smarthome.command", (d) => {
  if (d && d.action === "scene" && d.scene) showBanner(`⌂ SCENE ${d.scene}`);
});
JBus.on("smarthome.state", (d) => {
  if (d && typeof d.scene === "string" && d.scene) showBanner(`⌂ SCENE ${d.scene}`);
});
JBus.on("confirm.request", () => showBanner("⚠ CONFIRMATION REQUIRED", "warn"));

/* =============================================================
   3. Active-mode readout — left-bottom mono column
   ============================================================= */
const MODES = [
  "CONVERSATION", "HOLOGRAM", "WHITEBOARD", "TUTOR",
  "SMARTHOME", "LAB", "BUDGET", "STYLE",
];
let modesEl = null;
const modeRows = {};
const modeTimers = {};
if (layer) {
  modesEl = document.createElement("div");
  modesEl.id = "hud-modes";
  modesEl.className = "hud-widget";
  for (const m of MODES) {
    const row = document.createElement("div");
    row.className = "hud-mode";
    row.innerHTML = `<span class="m-dot"></span>${m}`;
    modesEl.appendChild(row);
    modeRows[m] = row;
  }
  layer.appendChild(modesEl);
}

function lightMode(name) {
  const row = modeRows[String(name || "").toUpperCase()];
  if (!row) return;
  row.classList.add("on");
  clearTimeout(modeTimers[name]);
  modeTimers[name] = setTimeout(() => row.classList.remove("on"), 10000);
}

JBus.on("chat.thinking", () => lightMode("CONVERSATION"));
JBus.on("chat.reply", () => lightMode("CONVERSATION"));
JBus.on("ui.open", (d) => lightMode((d && d.panel) || ""));

/* =============================================================
   4. Visibility — per-widget prefs + "h" master switch
   ============================================================= */
function applyVisibility() {
  if (telWidget) telWidget.style.display = prefs.telemetry ? "" : "none";
  if (modesEl) modesEl.style.display = prefs.modes ? "" : "none";
  if (banner && !prefs.banners) {
    clearTimeout(bannerTimer);
    banner.style.opacity = "0";
  }
  if (layer) layer.style.visibility = masterVisible ? "" : "hidden";
}
applyVisibility();

addEventListener("keydown", (e) => {
  if (e.key !== "h" && e.key !== "H") return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = document.activeElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
  masterVisible = !masterVisible;
  applyVisibility();
});

/* =============================================================
   5. Settings panel
   ============================================================= */
let settingsBody = null;

function syncSettings() {
  const body = settingsBody;
  if (!body || !body.isConnected) return;
  body.querySelectorAll("[data-hud-toggle]").forEach((btn) => {
    const key = btn.dataset.hudToggle;
    const on = key === "sound" ? Sound.enabled : !!prefs[key];
    btn.textContent = on ? "ON" : "OFF";
    btn.classList.toggle("active", on);
  });
  body.querySelectorAll("[data-tier]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tier === Quality.tier);
  });
}
Quality.onChange(() => syncSettings()); // reflect auto-demotions live

Panels.register({
  id: "hud",
  title: "HUD",
  icon: "▣",
  order: 8,
  size: [360, 300],
  mount(body) {
    settingsBody = body;
    const row = (key, label) => `
      <div class="hud-set-row">
        <span class="lbl">${label}</span>
        <button class="holo-btn" data-hud-toggle="${key}">ON</button>
      </div>`;
    body.innerHTML = `
      <div class="section-label">OVERLAYS</div>
      <div style="padding:10px 14px;display:flex;flex-direction:column;gap:9px;">
        ${row("telemetry", "TELEMETRY RINGS")}
        ${row("banners", "COMMAND BANNERS")}
        ${row("modes", "MODE READOUT")}
        ${row("sound", "UI SOUNDS")}
      </div>
      <div class="section-label">RENDER QUALITY</div>
      <div style="padding:10px 14px;display:flex;gap:8px;">
        <button class="holo-btn" data-tier="HIGH">HIGH</button>
        <button class="holo-btn" data-tier="MED">MED</button>
        <button class="holo-btn" data-tier="LOW">LOW</button>
      </div>
      <div class="mono" style="padding:2px 14px 12px;font-size:9.5px;letter-spacing:2px;color:var(--text-dim);">
        PRESS "H" TO HIDE / REVEAL THE HUD
      </div>`;

    body.querySelectorAll("[data-hud-toggle]").forEach((btn) => {
      btn.onclick = () => {
        const key = btn.dataset.hudToggle;
        if (key === "sound") {
          Sound.toggle();
        } else {
          prefs[key] = !prefs[key];
          Store.set(`hud.${key}`, prefs[key]);
          applyVisibility();
        }
        syncSettings();
      };
    });
    body.querySelectorAll("[data-tier]").forEach((btn) => {
      btn.onclick = () => {
        Quality.set(btn.dataset.tier);
        syncSettings();
      };
    });
    syncSettings();
  },
});
