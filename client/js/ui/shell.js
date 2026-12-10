// Panel shell — glass-plate window manager, instrument rail dock, mode dots
// (Z2/Z3 planes). Panels register with: Panels.register({id, title, icon, order,
//   size:[w,h], fullscreen, mount(bodyEl), onOpen(ctx), onClose(), onResize()})
// The seven contract ids: hologram, whiteboard, tutor, smarthome, lab, budget, style.
//
// Phase 26 look-and-feel: plates hang in perspective space. A plate that sits
// off the centre line angles toward the viewer and rests a little further back;
// the plate you point at (or focus) turns square-on so its content stays crisp
// and hit-testing stays exact — the whiteboard/lab canvases depend on that.

import { JBus } from "../core/bus.js";
import { Store } from "../core/store.js";
import { Sound } from "../core/sound.js";
import { icon, hasIcon } from "./icons.js";

// Panel id -> drawn icon. The registry's `icon` glyph is the fallback for any
// panel the icon set does not know yet (several were colour emoji).
const glyph = (def) => (hasIcon(def.id) ? icon(def.id)
  : def.icon ? `<span class="ico-glyph">${def.icon}</span>` : icon("panel"));

const registry = new Map();
const open = new Map();
let z = 100;
let activeId = null; // the plate the dock indicator tracks

const layer = document.getElementById("panel-layer");
const dock = document.getElementById("dock");
const modeDots = document.getElementById("mode-dots");

function register(def) {
  registry.set(def.id, def);
  renderDock();
}

/* ---------- depth: how far off the centre line does this plate sit? ---------- */
function applyDepth(el) {
  if (!el || !el.isConnected) return;
  const w = el.offsetWidth || 0;
  const cx = el.offsetLeft + w / 2;
  const half = (layer.clientWidth || innerWidth) / 2 || 1;
  const t = Math.max(-1, Math.min(1, (cx - half) / half));
  // left of centre -> positive rotateY brings its near edge toward the viewer.
  // We write --tiltx (not --tilt) so the :hover/.focused stylesheet rules that
  // flatten the plate can still win over this inline value.
  el.style.setProperty("--tiltx", `calc(${(-t).toFixed(3)} * var(--tilt-max))`);
}
function applyDepthAll() {
  for (const { el } of open.values()) applyDepth(el);
}
addEventListener("resize", applyDepthAll);

/* ---------- the light bar that sweeps a plate when it takes focus ---------- */
function scan(el) {
  if (!el) return;
  el.classList.remove("scanning");
  void el.offsetWidth; // restart the sweep
  el.classList.add("scanning");
  setTimeout(() => el.classList.remove("scanning"), 700);
}

function openPanel(id, ctx) {
  const def = registry.get(id);
  if (!def) return;
  if (open.has(id)) { focus(id); def.onOpen?.(ctx); sync(); return; }

  const el = document.createElement("div");
  el.className = "panel materialize";
  const [w, h] = def.size || [520, 400];
  const saved = Store.get(`panel.pos.${id}`);
  el.style.width = w + "px";
  el.style.height = h + "px";
  el.style.left = (saved?.x ?? Math.max(80, (innerWidth - w) * 0.42 + open.size * 30)) + "px";
  el.style.top = (saved?.y ?? 26 + open.size * 30) + "px";
  el.innerHTML = `
    <div class="panel-titlebar">
      <span class="p-title">${glyph(def)}<span class="p-name">${def.title}</span></span>
      <div class="p-actions">
        <button class="p-btn p-max" title="Maximize" aria-label="Maximize">${icon("maximize")}</button>
        <button class="p-btn p-close" title="Close" aria-label="Close">${icon("close")}</button>
      </div>
    </div>
    <div class="panel-body"></div>
    <span class="p-scan" aria-hidden="true"></span>`;
  layer.appendChild(el);

  el.querySelector(".p-close").onclick = () => closePanel(id);
  el.querySelector(".p-max").onclick = () => {
    el.classList.toggle("fullscreen");
    applyDepth(el);
    def.onResize?.();
  };
  el.addEventListener("pointerdown", () => focus(id));
  drag(el, el.querySelector(".panel-titlebar"), id);
  new ResizeObserver(() => def.onResize?.()).observe(el);

  open.set(id, { el, def });
  applyDepth(el);
  def.mount?.(el.querySelector(".panel-body"));
  def.onOpen?.(ctx);
  focus(id);
  setTimeout(() => el.classList.remove("materialize"), 460);
  sync();
  Sound.tick();
}

function closePanel(id) {
  const p = open.get(id);
  if (!p) return;
  p.def.onClose?.();
  p.el.classList.add("derez");
  setTimeout(() => p.el.remove(), 210);
  open.delete(id);
  if (activeId === id) activeId = [...open.keys()].pop() || null;
  sync();
}

function focus(id) {
  const already = activeId === id;
  for (const [pid, p] of open) p.el.classList.toggle("focused", pid === id);
  const p = open.get(id);
  if (!p) return;
  p.el.style.zIndex = ++z;
  activeId = id;
  if (!already) scan(p.el);
  applyDepthAll();
  sync();
}

function drag(el, handle, id) {
  let sx, sy, sl, st, active = false;
  handle.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".p-btn") || el.classList.contains("fullscreen")) return;
    active = true; sx = e.clientX; sy = e.clientY; sl = el.offsetLeft; st = el.offsetTop;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!active) return;
    el.style.left = sl + e.clientX - sx + "px";
    el.style.top = Math.max(0, st + e.clientY - sy) + "px";
  });
  handle.addEventListener("pointerup", () => {
    if (!active) return;
    active = false;
    applyDepth(el);
    Store.set(`panel.pos.${id}`, { x: el.offsetLeft, y: el.offsetTop });
  });
}

/* ---------- the dock: a vertical instrument rail ---------- */
const RING = `
  <span class="dock-ring" aria-hidden="true">
    <svg viewBox="0 0 44 44">
      <circle class="dr-track" cx="22" cy="22" r="19.5"/>
      <circle class="dr-arc" cx="22" cy="22" r="19.5"/>
    </svg>
  </span>`;

let indicator = null;

function renderDock() {
  const defs = [...registry.values()].sort((a, b) => (a.order || 99) - (b.order || 99));
  dock.innerHTML = "";
  modeDots.innerHTML = "";

  const list = document.createElement("div");
  list.className = "dock-list";
  indicator = document.createElement("span");
  indicator.className = "dock-indicator";
  list.appendChild(indicator);
  dock.appendChild(list);

  for (const def of defs) {
    const b = document.createElement("button");
    b.className = "dock-btn";
    b.dataset.panel = def.id;
    b.type = "button";
    b.setAttribute("aria-label", def.title);
    b.innerHTML = `${RING}<span class="ico">${glyph(def)}</span><span class="lbl">${def.title}</span>`;
    b.onclick = () => (open.has(def.id) ? closePanel(def.id) : openPanel(def.id));
    list.appendChild(b);

  }
  list.addEventListener("scroll", moveIndicator, { passive: true });
  sync();
}

function moveIndicator() {
  if (!indicator) return;
  const btn = activeId && dock.querySelector(`.dock-btn[data-panel="${CSS.escape(activeId)}"]`);
  if (!btn || !open.has(activeId)) { indicator.classList.remove("on"); return; }
  indicator.classList.add("on");
  indicator.style.height = `${btn.offsetHeight}px`;
  indicator.style.transform = `translateY(${btn.offsetTop}px)`;
}

function sync() {
  // Everything that recedes on an idle screen keys off this one flag.
  document.body.classList.toggle("busy", open.size > 0);
  document.querySelectorAll(".dock-btn").forEach((b) => {
    const isOpen = open.has(b.dataset.panel);
    b.classList.toggle("open", isOpen);
    b.classList.toggle("active", isOpen && b.dataset.panel === activeId);
  });
  // The status bar shows only what is actually OPEN, and only as a name. With
  // nothing open it is empty — the whole point is that an idle screen is the
  // universe and nothing else.
  modeDots.innerHTML = "";
  for (const id of open.keys()) {
    const def = registry.get(id);
    if (!def) continue;
    const d = document.createElement("span");
    d.className = "mode-dot active";
    d.dataset.panel = id;
    d.textContent = def.title;
    d.onclick = () => focus(id);
    modeDots.appendChild(d);
  }
  moveIndicator();
}

JBus.on("ui.open", (d) => openPanel(d.panel, d.context));

export const Panels = {
  register, open: openPanel, close: closePanel, focus,
  isOpen: (id) => open.has(id),
  el: (id) => open.get(id)?.el || null,
};
window.Panels = Panels;
