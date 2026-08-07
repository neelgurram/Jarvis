// smarthome.js — Smart-Home Command Center panel (master plan Phase 18).
// The server is the source of truth: this panel renders only what arrives on
// 'smarthome.state' and publishes every control action to 'smarthome.command'.
// Degrades gracefully — no server / no state shows an awaiting card, never a blank panel.

const { JBus, JARVIS } = window;

/* ---------- scoped styles ---------- */
(() => {
  if (document.getElementById("shx-style")) return;
  const st = document.createElement("style");
  st.id = "shx-style";
  st.textContent = `
.shx-root { padding: 10px 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.shx-secthead { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid rgba(77,232,255,0.15); padding: 4px 2px 6px; }
.shx-slabel { font-family: var(--font-mono); font-size: 10px; letter-spacing: 3px; color: var(--text-dim); flex: 1; }
.shx-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(178px, 1fr)); gap: 10px; }
.shx-card { border: 1px solid rgba(77,232,255,0.18); border-radius: 6px; padding: 10px; background: rgba(4,16,31,0.45); transition: border-color .25s, box-shadow .25s; display: flex; flex-direction: column; gap: 8px; min-height: 88px; }
.shx-card.on { border-color: var(--cyan); box-shadow: 0 0 14px rgba(77,232,255,0.18), inset 0 0 16px rgba(77,232,255,0.05); }
.shx-cardhead { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.shx-name { font-family: var(--font-mono); font-size: 10px; letter-spacing: 2px; color: var(--text-dim); }
.shx-card.on .shx-name { color: var(--cyan); }
.shx-toggle { min-width: 44px; padding: 3px 8px; cursor: pointer; font-family: var(--font-mono); font-size: 10px; letter-spacing: 2px; border-radius: 3px; background: transparent; border: 1px solid var(--glass-border); color: var(--text-dim); transition: .2s; }
.shx-toggle:hover { border-color: var(--cyan); color: var(--cyan); }
.shx-toggle.act { color: var(--cyan); border-color: var(--cyan); background: var(--cyan-faint); box-shadow: 0 0 10px rgba(77,232,255,0.25); }
.shx-row { display: flex; align-items: center; gap: 8px; }
.shx-mini { font-family: var(--font-mono); font-size: 9px; letter-spacing: 1.5px; color: var(--text-dim); width: 46px; flex-shrink: 0; }
.shx-val { font-family: var(--font-mono); font-size: 11px; color: var(--text); width: 40px; text-align: right; flex-shrink: 0; }
.shx-root input[type=range] { flex: 1; min-width: 0; accent-color: var(--cyan); height: 14px; cursor: pointer; background: transparent; }
.shx-big { font-family: var(--font-mono); font-size: 26px; color: var(--text); text-shadow: 0 0 10px rgba(77,232,255,0.3); line-height: 1; }
.shx-big small { font-size: 13px; color: var(--text-dim); }
.shx-step { width: 24px; height: 24px; cursor: pointer; border: 1px solid var(--glass-border); background: var(--cyan-faint); color: var(--cyan); border-radius: 3px; font-family: var(--font-mono); font-size: 13px; line-height: 1; }
.shx-step:hover { border-color: var(--cyan); box-shadow: 0 0 10px rgba(77,232,255,0.25); }
.shx-playing { font-size: 11px; color: var(--text-dim); font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shx-louvers { display: flex; flex-direction: column; gap: 3px; padding: 3px 0 1px; }
.shx-louvers span { display: block; background: rgba(77,232,255,0.35); border-radius: 1px; box-shadow: 0 0 5px rgba(77,232,255,0.18); transition: height .3s; }
.shx-lockstate { font-family: var(--font-mono); font-size: 15px; letter-spacing: 3px; }
.shx-lockstate.locked { color: var(--green); text-shadow: 0 0 8px rgba(88,255,177,0.4); }
.shx-lockstate.unlocked { color: var(--red); text-shadow: 0 0 8px rgba(255,93,108,0.4); }
.shx-brewing { align-self: flex-start; animation: shxPulse 1.1s ease-in-out infinite; color: var(--amber); border-color: rgba(255,184,77,0.4); background: rgba(255,184,77,0.08); }
@keyframes shxPulse { 50% { opacity: .35; } }
.shx-scenes { display: flex; flex-wrap: wrap; gap: 8px; padding: 2px 2px 0; }
.shx-autorow { display: flex; align-items: center; gap: 8px; padding: 7px 4px; border-bottom: 1px solid rgba(77,232,255,0.08); }
.shx-autorow > div { min-width: 0; }
.shx-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: rgba(127,180,201,0.35); }
.shx-dot.en { background: var(--green); box-shadow: 0 0 6px rgba(88,255,177,0.6); }
.shx-autoname { font-size: 13px; color: var(--text); font-weight: 600; letter-spacing: .5px; }
.shx-autodesc { font-size: 11px; color: var(--text-dim); }
.shx-autotime { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); margin-left: auto; flex-shrink: 0; }
.shx-quote { border-left: 2px solid var(--cyan); background: var(--cyan-faint); border-radius: 0 4px 4px 0; padding: 8px 26px 8px 10px; margin: 6px 2px; font-size: 12.5px; color: var(--text); position: relative; line-height: 1.45; }
.shx-quote .shx-qwho { font-family: var(--font-mono); font-size: 9px; letter-spacing: 2px; color: var(--cyan); display: block; margin-bottom: 3px; }
.shx-qclose { position: absolute; top: 4px; right: 6px; background: none; border: none; color: var(--text-dim); cursor: pointer; font-family: var(--font-mono); font-size: 11px; }
.shx-qclose:hover { color: var(--cyan); }
.shx-await { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 70px 20px; text-align: center; }
.shx-await .shx-awicon { font-size: 32px; color: var(--cyan); opacity: .75; text-shadow: 0 0 14px var(--cyan-glow); animation: shxPulse 2.4s ease-in-out infinite; }
.shx-await p { font-size: 13px; color: var(--text-dim); max-width: 340px; line-height: 1.5; }
.shx-off { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); letter-spacing: 2px; opacity: .75; }
`;
  document.head.appendChild(st);
})();

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, d = 0) => { const n = typeof v === "number" ? v : parseFloat(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pretty = (s) => String(s ?? "").replace(/[_-]+/g, " ").toUpperCase();
const send = (data) => JBus.send("smarthome.command", data);

function fmtWhen(v) {
  if (v === null || v === undefined || v === "") return "—";
  let d = null;
  if (typeof v === "number" && Number.isFinite(v)) d = new Date(v > 1e12 ? v : v * 1000);
  else { const p = new Date(v); if (!Number.isNaN(p.getTime())) d = p; }
  if (!d) return esc(String(v));
  return d.toLocaleTimeString("en-US", { hour12: false });
}

const isOn = (dev) => dev.on === true || dev.state === "on" || dev.power === "on" || dev.state === true;

/* ---------- state ---------- */
let body = null;      // current .panel-body content root
let root = null;
let state = null;     // last normalized smarthome state
let explain = null;   // { automation, text }
let uiLock = false;   // slider being dragged — hold off full re-renders
let pendingRender = false;

function normState(d) {
  if (!d || typeof d !== "object") return null;
  const devices = {};
  const src = d.devices || d.device_states || {};
  if (Array.isArray(src)) src.forEach((dev) => { if (dev && (dev.id || dev.name)) devices[dev.id || dev.name] = dev; });
  else for (const [k, v] of Object.entries(src)) devices[k] = v && typeof v === "object" ? v : { state: v };
  const scenes = (Array.isArray(d.scenes) ? d.scenes : [])
    .map((s) => (typeof s === "string" ? s : s && (s.name || s.id))).filter(Boolean);
  const automations = (Array.isArray(d.automations) ? d.automations : []).map((a) => ({
    name: a.name || a.id || "automation",
    description: a.description || a.desc || "",
    enabled: a.enabled !== false,
    last_fired: a.last_fired ?? a.lastFired ?? a.last ?? null,
  }));
  const paused = !!(d.paused || d.automations_paused || d.automation_paused);
  return { devices, scenes, automations, paused };
}

/* ---------- device cards ---------- */
const DEVICES = [
  { id: "desk_lamp", label: "DESK LAMP", kind: "light" },
  { id: "ceiling_light", label: "CEILING LIGHT", kind: "light" },
  { id: "thermostat", label: "THERMOSTAT", kind: "thermostat" },
  { id: "speaker", label: "SPEAKER", kind: "speaker" },
  { id: "blinds", label: "BLINDS", kind: "blinds" },
  { id: "door_lock", label: "DOOR LOCK", kind: "lock" },
  { id: "coffee_maker", label: "COFFEE MAKER", kind: "coffee" },
];

function cardHTML(def, dev) {
  if (!dev) {
    return `<div class="shx-card"><div class="shx-cardhead"><span class="shx-name">${def.label}</span></div>
      <span class="shx-off">NOT REPORTED</span></div>`;
  }
  switch (def.kind) {
    case "light": {
      const on = isOn(dev);
      const b = Math.round(clamp(num(dev.brightness, 100), 0, 100));
      return `<div class="shx-card ${on ? "on" : ""}">
        <div class="shx-cardhead"><span class="shx-name">${def.label}</span>
          <button class="shx-toggle ${on ? "act" : ""}" data-cmd="toggle" data-dev="${def.id}">${on ? "ON" : "OFF"}</button></div>
        <div class="shx-row"><span class="shx-mini">BRIGHT</span>
          <input type="range" min="0" max="100" value="${b}" data-dev="${def.id}" data-prop="brightness" data-unit="%">
          <span class="shx-val">${b}%</span></div>
      </div>`;
    }
    case "thermostat": {
      const cur = num(dev.current ?? dev.current_c ?? dev.temp ?? dev.temperature, NaN);
      const tgt = num(dev.target ?? dev.target_c ?? dev.setpoint, NaN);
      return `<div class="shx-card">
        <div class="shx-cardhead"><span class="shx-name">${def.label}</span></div>
        <div class="shx-big">${Number.isNaN(cur) ? "--.-" : cur.toFixed(1)}<small>°C</small></div>
        <div class="shx-row"><span class="shx-mini">TARGET</span>
          <button class="shx-step" data-cmd="target" data-step="-0.5">−</button>
          <span class="shx-val" style="width:auto">${Number.isNaN(tgt) ? "--.-" : tgt.toFixed(1)}°</span>
          <button class="shx-step" data-cmd="target" data-step="0.5">+</button></div>
      </div>`;
    }
    case "speaker": {
      const on = isOn(dev);
      const vol = Math.round(clamp(num(dev.volume, 50), 0, 100));
      const playing = dev.playing || dev.track || dev.now_playing || "";
      return `<div class="shx-card ${on ? "on" : ""}">
        <div class="shx-cardhead"><span class="shx-name">${def.label}</span>
          <button class="shx-toggle ${on ? "act" : ""}" data-cmd="toggle" data-dev="${def.id}">${on ? "ON" : "OFF"}</button></div>
        <div class="shx-row"><span class="shx-mini">VOLUME</span>
          <input type="range" min="0" max="100" value="${vol}" data-dev="${def.id}" data-prop="volume" data-unit="%">
          <span class="shx-val">${vol}%</span></div>
        <div class="shx-playing">${on && playing ? "▶ " + esc(playing) : esc(playing || "— silent —")}</div>
      </div>`;
    }
    case "blinds": {
      const pos = Math.round(clamp(num(dev.position ?? dev.pos, 0), 0, 100));
      const closed = 1 - pos / 100;
      let bars = "";
      for (let i = 0; i < 6; i++) bars += `<span style="height:${(1.5 + 5.5 * closed).toFixed(1)}px"></span>`;
      return `<div class="shx-card ${pos > 0 ? "on" : ""}">
        <div class="shx-cardhead"><span class="shx-name">${def.label}</span><span class="shx-off">${pos}% OPEN</span></div>
        <div class="shx-louvers">${bars}</div>
        <div class="shx-row"><span class="shx-mini">OPEN</span>
          <input type="range" min="0" max="100" value="${pos}" data-dev="${def.id}" data-prop="position" data-unit="%">
          <span class="shx-val">${pos}%</span></div>
      </div>`;
    }
    case "lock": {
      const locked = dev.locked === true || dev.state === "locked";
      return `<div class="shx-card ${locked ? "" : "on"}">
        <div class="shx-cardhead"><span class="shx-name">${def.label}</span></div>
        <div class="shx-lockstate ${locked ? "locked" : "unlocked"}">${locked ? "LOCKED" : "UNLOCKED"}</div>
        <button class="holo-btn ${locked ? "danger" : ""}" style="align-self:flex-start"
          data-cmd="toggle" data-dev="${def.id}">${locked ? "UNLOCK" : "LOCK"}</button>
      </div>`;
    }
    case "coffee": {
      const brewing = dev.brewing === true || dev.state === "brewing";
      const on = brewing || isOn(dev);
      return `<div class="shx-card ${on ? "on" : ""}">
        <div class="shx-cardhead"><span class="shx-name">${def.label}</span>
          <button class="shx-toggle ${on ? "act" : ""}" data-cmd="toggle" data-dev="${def.id}">${on ? "ON" : "OFF"}</button></div>
        ${brewing ? `<span class="chip shx-brewing">BREWING</span>` : `<span class="shx-off">${on ? "READY" : "STANDBY"}</span>`}
      </div>`;
    }
  }
  return "";
}

/* ---------- render ---------- */
function render() {
  if (!root || !root.isConnected) return;
  if (uiLock) { pendingRender = true; return; }

  if (!state) {
    root.innerHTML = `<div class="shx-await">
      <div class="shx-awicon">⌂</div>
      <p>AWAITING HOME LINK<br>Waiting for smart-home state from the server — device controls will appear the moment it responds.</p>
      <button class="holo-btn" data-cmd="query">QUERY STATE</button>
    </div>`;
    return;
  }

  const cards = DEVICES.map((d) => cardHTML(d, state.devices[d.id])).join("");

  const sceneBtns = state.scenes.length
    ? state.scenes.map((s) => `<button class="holo-btn" data-cmd="scene" data-scene="${esc(s)}">${esc(pretty(s))}</button>`).join("")
    : `<span class="shx-off">NO SCENES DEFINED</span>`;

  const quote = explain
    ? `<div class="shx-quote">
        <button class="shx-qclose" data-cmd="qclose" title="Dismiss">✕</button>
        <span class="shx-qwho">JARVIS · ${esc(pretty(explain.automation || "AUTOMATION"))}</span>
        ${esc(explain.text)}
      </div>`
    : "";

  const autoRows = state.automations.length
    ? state.automations.map((a) => `<div class="shx-autorow">
        <span class="shx-dot ${a.enabled ? "en" : ""}" title="${a.enabled ? "enabled" : "disabled"}"></span>
        <div>
          <div class="shx-autoname">${esc(pretty(a.name))}</div>
          <div class="shx-autodesc">${esc(a.description)}</div>
        </div>
        <span class="shx-autotime">${fmtWhen(a.last_fired)}</span>
        <button class="holo-btn" data-cmd="explain" data-auto="${esc(a.name)}">EXPLAIN</button>
      </div>`).join("")
    : `<div class="shx-off" style="padding:8px 4px">NO AUTOMATIONS REPORTED</div>`;

  root.innerHTML = `
    <div class="shx-secthead"><span class="shx-slabel">DEVICES</span></div>
    <div class="shx-grid">${cards}</div>
    <div class="shx-secthead"><span class="shx-slabel">SCENES</span></div>
    <div class="shx-scenes">${sceneBtns}</div>
    <div class="shx-secthead">
      <span class="shx-slabel">AUTOMATIONS</span>
      ${state.paused ? `<span class="chip warn">PAUSED</span>` : ""}
      <button class="holo-btn" data-cmd="pause">${state.paused ? "RESUME" : "PAUSE ALL"}</button>
    </div>
    ${quote}
    <div>${autoRows}</div>`;
}

/* ---------- events ---------- */
function wire(el) {
  el.addEventListener("click", (e) => {
    const t = e.target.closest("[data-cmd]");
    if (!t) return;
    switch (t.dataset.cmd) {
      case "toggle": send({ action: "toggle", device: t.dataset.dev }); break;
      case "target": {
        const th = (state && state.devices.thermostat) || {};
        const base = num(th.target ?? th.target_c ?? th.setpoint, 21);
        send({ action: "set", device: "thermostat", target: Math.round((base + num(t.dataset.step)) * 10) / 10 });
        break;
      }
      case "scene": send({ action: "scene", scene: t.dataset.scene }); break;
      case "explain": send({ action: "explain", automation: t.dataset.auto }); break;
      case "pause": send({ action: state && state.paused ? "resume_automations" : "pause_automations" }); break;
      case "query": send({ action: "query" }); break;
      case "qclose": explain = null; render(); break;
    }
  });
  el.addEventListener("input", (e) => {
    const r = e.target;
    if (!r.matches("input[type=range]")) return;
    const v = r.closest(".shx-row")?.querySelector(".shx-val");
    if (v) v.textContent = r.value + (r.dataset.unit || "");
  });
  el.addEventListener("change", (e) => {
    const r = e.target;
    if (!r.matches("input[type=range]")) return;
    send({ action: "set", device: r.dataset.dev, [r.dataset.prop]: +r.value });
  });
  el.addEventListener("pointerdown", (e) => {
    if (e.target.matches("input[type=range]")) uiLock = true;
  });
}

window.addEventListener("pointerup", () => {
  if (!uiLock) return;
  uiLock = false;
  if (pendingRender) { pendingRender = false; render(); }
});

JBus.on("smarthome.state", (d) => {
  const s = normState(d);
  if (s) { state = s; render(); }
});

JBus.on("smarthome.explain", (d) => {
  const text = typeof d === "string" ? d : d && (d.text || d.explanation || d.message);
  if (!text) return;
  explain = { automation: (d && typeof d === "object" && (d.automation || d.name)) || "", text };
  render();
});

/* ---------- panel registration ---------- */
JARVIS.registerPanel({
  id: "smarthome",
  title: "HOME",
  icon: "⌂",
  order: 4,
  w: 620,
  h: 540,
  mount(bodyEl) {
    body = bodyEl;
    body.innerHTML = `<div class="shx-root"></div>`;
    root = body.firstElementChild;
    wire(root);
    render();
  },
  onOpen() { send({ action: "query" }); },
  onClose() { body = null; root = null; },
  onResize() {},
});
