// HOME — Smart-Home Command Center panel (client face of server/smart_home.py).
// Renders entirely from "smarthome.state"; every control publishes
// "smarthome.command". Defensive by design: a missing or partial payload never
// blanks a tile — controls simply hold their last known (or default) values.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-smarthome")) return;
  const st = document.createElement("style");
  st.id = "css-panel-smarthome";
  st.textContent = `
  .sh-wrap { padding: 10px 12px 14px; display: flex; flex-direction: column; gap: 9px; }
  .sh-label { font-family: var(--f-mono); font-size: 9px; letter-spacing: 3px;
    color: var(--text-dim); border-bottom: 1px solid rgba(77,232,255,0.14); padding-bottom: 4px; }
  .sh-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .sh-tile { position: relative; padding: 9px 10px 10px; border-radius: 6px;
    background: rgba(77,232,255,0.04); border: 1px solid rgba(77,232,255,0.14);
    display: flex; flex-direction: column; gap: 7px;
    transition: border-color 0.25s, box-shadow 0.25s, background 0.25s; }
  .sh-tile.on { background: var(--a-fill); border-color: var(--a-border);
    box-shadow: 0 0 14px rgba(77,232,255,0.15), inset 0 0 18px rgba(77,232,255,0.06); }
  .sh-tile-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 18px; }
  .sh-name { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 2px; color: var(--text-dim); }
  .sh-tile.on .sh-name { color: var(--cyan-300); text-shadow: 0 0 8px rgba(77,232,255,0.3); }
  .sh-toggle { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 1.5px; padding: 2px 8px;
    cursor: pointer; color: var(--text-dim); background: transparent;
    border: 1px solid var(--a-border); border-radius: 3px; transition: 0.2s; }
  .sh-toggle:hover { color: var(--cyan-400); border-color: var(--cyan-400); }
  .sh-toggle.on { color: var(--bg-0); background: var(--cyan-400); border-color: var(--cyan-400);
    box-shadow: 0 0 10px rgba(77,232,255,0.4); }
  .sh-slider { -webkit-appearance: none; appearance: none; width: 100%; height: 3px;
    border-radius: 2px; background: rgba(77,232,255,0.18); outline: none; cursor: pointer; }
  .sh-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none;
    width: 11px; height: 11px; border-radius: 50%; background: var(--cyan-400);
    box-shadow: 0 0 8px var(--a-glow); border: none; cursor: pointer; }
  .sh-slider::-moz-range-thumb { width: 11px; height: 11px; border-radius: 50%;
    background: var(--cyan-400); border: none; cursor: pointer; }
  .sh-sub { font-size: 8.5px; letter-spacing: 1.5px; color: var(--text-dim); }
  .sh-temp { font-size: 23px; color: var(--cyan-200); letter-spacing: 1px; line-height: 1;
    text-shadow: 0 0 10px rgba(77,232,255,0.35); }
  .sh-thermo-row { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
  .sh-step { width: 20px; height: 20px; cursor: pointer; border: 1px solid var(--a-border);
    background: var(--a-faint); color: var(--cyan-400); border-radius: 3px;
    font-family: var(--f-mono); font-size: 12px; line-height: 1; transition: 0.2s; }
  .sh-step:hover { border-color: var(--cyan-400); box-shadow: 0 0 8px rgba(77,232,255,0.25); }
  .sh-target { font-size: 9px; letter-spacing: 1px; color: var(--text-dim); }
  .sh-playing { font-family: var(--f-mono); font-size: 9px; letter-spacing: 1px; color: var(--text-dim);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sh-playing.live { color: var(--cyan-300); }
  .sh-louvers { height: 24px; border: 1px solid rgba(77,232,255,0.25); border-radius: 3px;
    padding: 2px 3px; display: flex; flex-direction: column; gap: 2px;
    background: rgba(2,10,20,0.45); overflow: hidden; }
  .sh-louvers span { display: none; height: 2px; border-radius: 1px; background: var(--cyan-500);
    box-shadow: 0 0 4px rgba(77,232,255,0.3); }
  .sh-louvers span.vis { display: block; }
  .sh-lock { font-size: 13px; letter-spacing: 3px; color: var(--green);
    text-shadow: 0 0 8px rgba(88,255,177,0.4); }
  .sh-lock.unlocked { color: var(--red); text-shadow: 0 0 8px rgba(255,93,108,0.45); }
  .sh-lockbtn { align-self: flex-start; padding: 3px 10px; font-size: 9px; }
  .sh-brew { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 2px; color: var(--amber);
    animation: sh-brew 1.1s ease-in-out infinite; }
  @keyframes sh-brew { 50% { opacity: 0.3; } }
  .sh-scenes { display: flex; gap: 7px; flex-wrap: wrap; }
  .sh-scene { cursor: pointer; transition: 0.2s; }
  .sh-scene:hover { color: var(--cyan-200); border-color: var(--cyan-400);
    box-shadow: 0 0 10px rgba(77,232,255,0.2); }
  .sh-auto-head { display: flex; align-items: center; gap: 8px;
    border-bottom: 1px solid rgba(77,232,255,0.14); padding-bottom: 4px; }
  .sh-auto-head .sh-label { border: none; padding-bottom: 0; }
  .sh-pause { margin-left: auto; padding: 3px 9px; font-size: 8.5px; }
  .sh-pause.paused { color: var(--amber); border-color: rgba(255,184,77,0.45);
    background: rgba(255,184,77,0.07); }
  .sh-autos { display: flex; flex-direction: column; gap: 6px; }
  .sh-auto { display: flex; align-items: flex-start; gap: 9px; padding: 7px 9px;
    border: 1px solid rgba(77,232,255,0.12); border-radius: 5px; background: rgba(77,232,255,0.03); }
  .sh-dot { flex-shrink: 0; width: 7px; height: 7px; border-radius: 50%; margin-top: 4px;
    background: rgba(127,180,201,0.35); }
  .sh-dot.en { background: var(--green); box-shadow: 0 0 7px rgba(88,255,177,0.6); }
  .sh-auto-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .sh-auto-name { font-family: var(--f-mono); font-size: 9.5px; letter-spacing: 2px;
    color: var(--cyan-300); display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
  .sh-fired { font-size: 8px; letter-spacing: 1px; color: var(--text-dim); }
  .sh-auto-desc { font-size: 12px; color: var(--text-dim); line-height: 1.35; }
  .sh-explain { padding: 3px 8px; font-size: 8.5px; flex-shrink: 0; }
  .sh-quote { margin-top: 5px; padding: 6px 9px; border-left: 2px solid var(--cyan-400);
    background: var(--a-faint); border-radius: 0 4px 4px 0; color: var(--cyan-200);
    font-size: 12px; line-height: 1.45; font-style: italic;
    animation: materialize 0.24s var(--ease-holo); }
  .sh-await { font-family: var(--f-mono); font-size: 9px; letter-spacing: 2px; color: var(--text-dim); }
  `;
  document.head.appendChild(st);
})();

/* ---------------- helpers / state ---------------- */
const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt1 = (v) => (v == null ? "--.-" : v.toFixed(1));

let state = null;              // last "smarthome.state" payload
let body = null;               // panel body element while mounted/open
let targetC = 21.5;            // last known thermostat setpoint (for steppers)
const dragging = new Set();    // sliders mid-drag: state updates must not stomp them
const explainCards = new Map(); // automation name -> explanation text

function send(cmd) { JBus.send("smarthome.command", cmd); }
const q = (sel) => (body ? body.querySelector(sel) : null);

function setText(scope, key, txt) {
  const el = scope && scope.querySelector(`[data-f="${key}"]`);
  if (el && el.textContent !== txt) el.textContent = txt;
}

function fmtFired(sec) {
  const n = num(sec, null);
  if (n == null) return "NEVER";
  try { return new Date(n * 1000).toLocaleTimeString("en-US", { hour12: false }); }
  catch { return "NEVER"; }
}

/* ---------------- markup ---------------- */
const lampTile = (id, label) => `
  <div class="sh-tile" data-dev="${id}">
    <div class="sh-tile-head"><span class="sh-name">${label}</span>
      <button class="sh-toggle" data-act="toggle">OFF</button></div>
    <input type="range" class="sh-slider" min="0" max="100" step="1" value="0" data-set="brightness">
    <div class="sh-sub mono"><span data-f="brightness">--</span>% BRIGHTNESS</div>
  </div>`;

function build(el) {
  body = el;
  el.innerHTML = `
  <div class="sh-wrap">
    <div class="sh-label">DEVICES</div>
    <div class="sh-grid">
      ${lampTile("desk_lamp", "DESK LAMP")}
      ${lampTile("ceiling_light", "CEILING LIGHT")}
      <div class="sh-tile" data-dev="thermostat">
        <div class="sh-tile-head"><span class="sh-name">THERMOSTAT</span></div>
        <div class="sh-temp mono" data-f="current">--.-&deg;C</div>
        <div class="sh-thermo-row">
          <button class="sh-step" data-step="-0.5" title="Lower target">&minus;</button>
          <span class="sh-target mono" data-f="target">TARGET --.-&deg;</span>
          <button class="sh-step" data-step="0.5" title="Raise target">+</button>
        </div>
      </div>
      <div class="sh-tile" data-dev="speaker">
        <div class="sh-tile-head"><span class="sh-name">SPEAKER</span>
          <button class="sh-toggle" data-act="toggle">OFF</button></div>
        <input type="range" class="sh-slider" min="0" max="100" step="1" value="0" data-set="volume">
        <div class="sh-sub mono"><span data-f="volume">--</span>% VOLUME</div>
        <div class="sh-playing" data-f="playing">SILENT</div>
      </div>
      <div class="sh-tile" data-dev="blinds">
        <div class="sh-tile-head"><span class="sh-name">BLINDS</span>
          <span class="sh-sub mono" data-f="posLabel">--% OPEN</span></div>
        <div class="sh-louvers" data-f="louvers" aria-hidden="true">${"<span></span>".repeat(7)}</div>
        <input type="range" class="sh-slider" min="0" max="100" step="1" value="100" data-set="position">
      </div>
      <div class="sh-tile" data-dev="door_lock">
        <div class="sh-tile-head"><span class="sh-name">DOOR LOCK</span></div>
        <div class="sh-lock mono" data-f="lockState">LOCKED</div>
        <button class="holo-btn danger sh-lockbtn" data-f="lockBtn">UNLOCK</button>
      </div>
      <div class="sh-tile" data-dev="coffee_maker">
        <div class="sh-tile-head"><span class="sh-name">COFFEE MAKER</span>
          <button class="sh-toggle" data-act="toggle">OFF</button></div>
        <div class="sh-sub mono" data-f="coffeeState">STANDBY</div>
        <div class="sh-brew hidden" data-f="brew">&#9679; BREWING</div>
      </div>
    </div>
    <div class="sh-label">SCENES</div>
    <div class="sh-scenes" data-f="scenes"><span class="sh-await">AWAITING HOME LINK&hellip;</span></div>
    <div class="sh-auto-head">
      <span class="sh-label">AUTOMATIONS</span>
      <span class="chip warn hidden" data-f="pausedChip">PAUSED</span>
      <button class="holo-btn sh-pause" data-f="pauseBtn">PAUSE ALL</button>
    </div>
    <div class="sh-autos" data-f="autos">
      <div class="sh-await">NO AUTOMATION DATA YET</div>
    </div>
  </div>`;

  // -- toggles (lamps, speaker, coffee) --
  for (const btn of el.querySelectorAll('[data-act="toggle"]')) {
    const tile = btn.closest("[data-dev]");
    btn.addEventListener("click", () => {
      if (tile) send({ action: "toggle", device: tile.dataset.dev });
    });
  }

  // -- sliders (brightness / volume / position) --
  for (const sl of el.querySelectorAll("[data-set]")) {
    const tile = sl.closest("[data-dev]");
    sl.addEventListener("pointerdown", () => dragging.add(sl));
    sl.addEventListener("pointerup", () => dragging.delete(sl));
    sl.addEventListener("pointercancel", () => dragging.delete(sl));
    sl.addEventListener("input", () => {
      // live local feedback only; the command goes out on release ("change")
      if (!tile) return;
      const v = String(Math.round(+sl.value) || 0);
      if (sl.dataset.set === "position") setText(tile, "posLabel", `${v}% OPEN`);
      else setText(tile, sl.dataset.set, v);
      if (sl.dataset.set === "position") renderLouvers(tile, +v);
    });
    sl.addEventListener("change", () => {
      dragging.delete(sl);
      if (!tile) return;
      send({
        action: "set",
        device: tile.dataset.dev,
        key: sl.dataset.set,
        value: Math.round(+sl.value) || 0,
      });
    });
  }

  // -- thermostat steppers --
  for (const btn of el.querySelectorAll("[data-step]")) {
    btn.addEventListener("click", () => {
      const step = parseFloat(btn.dataset.step) || 0;
      targetC = Math.min(30, Math.max(10, Math.round((targetC + step) * 2) / 2));
      setText(q('[data-dev="thermostat"]'), "target", `TARGET ${targetC.toFixed(1)}°`);
      send({ action: "set", device: "thermostat", key: "target_c", value: targetC });
    });
  }

  // -- door lock (server raises the confirm modal for unlocking) --
  const lockBtn = q('[data-f="lockBtn"]');
  if (lockBtn) lockBtn.addEventListener("click", () => send({ action: "toggle", device: "door_lock" }));

  // -- scenes + automations use event delegation (rows are rebuilt on state) --
  const scenesEl = q('[data-f="scenes"]');
  if (scenesEl) scenesEl.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-scene]");
    if (chip) send({ action: "scene", scene: chip.dataset.scene });
  });
  const autosEl = q('[data-f="autos"]');
  if (autosEl) autosEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-explain]");
    if (btn) send({ action: "explain", automation: btn.dataset.explain });
  });
  const pauseBtn = q('[data-f="pauseBtn"]');
  if (pauseBtn) pauseBtn.addEventListener("click", () => {
    send({ action: state && state.paused ? "resume_automations" : "pause_automations" });
  });

  update(); // paint from the last known state immediately (if any)
}

/* ---------------- render from state ---------------- */
function renderLouvers(tile, position) {
  const box = tile && tile.querySelector('[data-f="louvers"]');
  if (!box) return;
  const slats = box.children;
  const pos = Math.min(100, Math.max(0, num(position, 100)));
  const shown = Math.max(1, Math.round(((100 - pos) / 100) * slats.length));
  for (let i = 0; i < slats.length; i++) slats[i].classList.toggle("vis", i < shown);
}

function setToggle(tile, on) {
  const btn = tile && tile.querySelector('[data-act="toggle"]');
  if (btn) { btn.textContent = on ? "ON" : "OFF"; btn.classList.toggle("on", on); }
}

function update() {
  if (!body || !body.isConnected || !state) return;
  const dv = state.devices && typeof state.devices === "object" ? state.devices : {};

  // lamps
  for (const id of ["desk_lamp", "ceiling_light"]) {
    const tile = q(`[data-dev="${id}"]`);
    if (!tile) continue;
    const d = dv[id] || {};
    const on = !!d.on;
    tile.classList.toggle("on", on);
    setToggle(tile, on);
    const bright = Math.round(num(d.brightness, 0));
    const sl = tile.querySelector('[data-set="brightness"]');
    if (sl && !dragging.has(sl)) sl.value = bright;
    setText(tile, "brightness", String(bright));
  }

  // thermostat
  const tTile = q('[data-dev="thermostat"]');
  if (tTile) {
    const th = dv.thermostat || {};
    const cur = num(th.current_c, null);
    targetC = num(th.target_c, targetC);
    setText(tTile, "current", `${fmt1(cur)}°C`);
    setText(tTile, "target", `TARGET ${targetC.toFixed(1)}°`);
    tTile.classList.toggle("on", cur != null && Math.abs(targetC - cur) > 0.3);
  }

  // speaker
  const spTile = q('[data-dev="speaker"]');
  if (spTile) {
    const sp = dv.speaker || {};
    const on = !!sp.on;
    spTile.classList.toggle("on", on);
    setToggle(spTile, on);
    const vol = Math.round(num(sp.volume, 0));
    const sl = spTile.querySelector('[data-set="volume"]');
    if (sl && !dragging.has(sl)) sl.value = vol;
    setText(spTile, "volume", String(vol));
    const playing = on && sp.playing ? `♪ ${String(sp.playing)}` : "SILENT";
    setText(spTile, "playing", playing);
    const pEl = spTile.querySelector('[data-f="playing"]');
    if (pEl) pEl.classList.toggle("live", on && !!sp.playing);
  }

  // blinds
  const blTile = q('[data-dev="blinds"]');
  if (blTile) {
    const pos = Math.round(Math.min(100, Math.max(0, num((dv.blinds || {}).position, 100))));
    const sl = blTile.querySelector('[data-set="position"]');
    if (sl && !dragging.has(sl)) sl.value = pos;
    setText(blTile, "posLabel", `${pos}% OPEN`);
    renderLouvers(blTile, pos);
    blTile.classList.toggle("on", pos > 0);
  }

  // door lock
  const dlTile = q('[data-dev="door_lock"]');
  if (dlTile) {
    const locked = dv.door_lock ? !!dv.door_lock.locked : true;
    const stateEl = dlTile.querySelector('[data-f="lockState"]');
    if (stateEl) {
      stateEl.textContent = locked ? "LOCKED" : "UNLOCKED";
      stateEl.classList.toggle("unlocked", !locked);
    }
    const btn = dlTile.querySelector('[data-f="lockBtn"]');
    if (btn) {
      btn.textContent = locked ? "UNLOCK" : "LOCK";
      btn.classList.toggle("danger", locked); // unlocking is the risky direction
    }
    dlTile.classList.toggle("on", !locked);
  }

  // coffee maker
  const cfTile = q('[data-dev="coffee_maker"]');
  if (cfTile) {
    const cf = dv.coffee_maker || {};
    const on = !!cf.on;
    cfTile.classList.toggle("on", on);
    setToggle(cfTile, on);
    setText(cfTile, "coffeeState", on ? "HEATING ELEMENT LIVE" : "STANDBY");
    const brew = cfTile.querySelector('[data-f="brew"]');
    if (brew) brew.classList.toggle("hidden", !cf.brewing);
  }

  // scenes (rebuild only when the list itself changes)
  const scenes = Array.isArray(state.scenes)
    ? state.scenes.filter((s) => typeof s === "string" && s)
    : [];
  const scenesEl = q('[data-f="scenes"]');
  if (scenesEl) {
    const key = scenes.join("|");
    if (scenesEl.dataset.key !== key) {
      scenesEl.dataset.key = key;
      scenesEl.innerHTML = scenes.length
        ? scenes.map((s) =>
            `<button class="chip sh-scene" data-scene="${esc(s)}">${esc(s.replace(/_/g, " ").toUpperCase())}</button>`
          ).join("")
        : '<span class="sh-await">AWAITING HOME LINK&hellip;</span>';
    }
  }

  // automations header
  const paused = !!state.paused;
  const chip = q('[data-f="pausedChip"]');
  if (chip) chip.classList.toggle("hidden", !paused);
  const pauseBtn = q('[data-f="pauseBtn"]');
  if (pauseBtn) {
    pauseBtn.textContent = paused ? "RESUME" : "PAUSE ALL";
    pauseBtn.classList.toggle("paused", paused);
  }

  renderAutos();
}

function renderAutos() {
  const holder = q('[data-f="autos"]');
  if (!holder) return;
  const autos = state && Array.isArray(state.automations) ? state.automations : [];
  if (!autos.length) {
    holder.innerHTML = '<div class="sh-await">NO AUTOMATIONS REPORTED</div>';
    return;
  }
  holder.innerHTML = autos.map((a) => {
    const name = String((a && a.name) || "");
    const pretty = esc(name.replace(/_/g, " ").toUpperCase() || "UNNAMED");
    const desc = esc(String((a && a.description) || ""));
    const enabled = !!(a && a.enabled);
    const fired = fmtFired(a && a.last_fired);
    const quote = explainCards.has(name)
      ? `<div class="sh-quote">${esc(explainCards.get(name))}</div>`
      : "";
    return `
    <div class="sh-auto">
      <span class="sh-dot${enabled ? " en" : ""}" title="${enabled ? "Enabled" : "Disabled"}"></span>
      <div class="sh-auto-main">
        <div class="sh-auto-name">${pretty}<span class="sh-fired">LAST ${esc(fired)}</span></div>
        <div class="sh-auto-desc">${desc}</div>
        ${quote}
      </div>
      <button class="holo-btn sh-explain" data-explain="${esc(name)}">EXPLAIN</button>
    </div>`;
  }).join("");
}

/* ---------------- bus ---------------- */
JBus.on("smarthome.state", (d) => {
  if (!d || typeof d !== "object") return;
  state = d;
  update();
});

JBus.on("smarthome.explain", (d) => {
  if (!d || typeof d !== "object" || !d.automation) return;
  explainCards.set(String(d.automation), String(d.text || "No explanation available, sir."));
  renderAutos();
});

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "smarthome",
  title: "HOME",
  icon: "⌂",
  order: 4,
  size: [620, 540],
  mount(el) { build(el); },
  onOpen() { send({ action: "query" }); },
  onClose() { body = null; dragging.clear(); },
});
