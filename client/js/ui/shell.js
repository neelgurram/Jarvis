// Panel shell — glass-window manager, dock, mode dots (Z2/Z3 planes).
// Panels register with: Panels.register({id, title, icon, order, size:[w,h],
//   fullscreen, mount(bodyEl), onOpen(ctx), onClose(), onResize()})
// The seven contract ids: hologram, whiteboard, tutor, smarthome, lab, budget, style.

import { JBus } from "../core/bus.js";
import { Store } from "../core/store.js";
import { Sound } from "../core/sound.js";

const registry = new Map();
const open = new Map();
let z = 100;

const layer = document.getElementById("panel-layer");
const dock = document.getElementById("dock");
const modeDots = document.getElementById("mode-dots");

function register(def) {
  registry.set(def.id, def);
  renderDock();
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
      <span class="p-title">◈ ${def.title}</span>
      <div class="p-actions">
        <button class="p-btn p-max" title="Maximize">▢</button>
        <button class="p-btn p-close" title="Close">✕</button>
      </div>
    </div>
    <div class="panel-body"></div>`;
  layer.appendChild(el);

  el.querySelector(".p-close").onclick = () => closePanel(id);
  el.querySelector(".p-max").onclick = () => {
    el.classList.toggle("fullscreen");
    def.onResize?.();
  };
  el.addEventListener("pointerdown", () => focus(id));
  drag(el, el.querySelector(".panel-titlebar"), id);
  new ResizeObserver(() => def.onResize?.()).observe(el);

  open.set(id, { el, def });
  def.mount?.(el.querySelector(".panel-body"));
  def.onOpen?.(ctx);
  focus(id);
  sync();
  Sound.tick();
}

function closePanel(id) {
  const p = open.get(id);
  if (!p) return;
  p.def.onClose?.();
  p.el.classList.add("derez");
  setTimeout(() => p.el.remove(), 170);
  open.delete(id);
  sync();
}

function focus(id) {
  for (const [pid, p] of open) p.el.classList.toggle("focused", pid === id);
  const p = open.get(id);
  if (p) p.el.style.zIndex = ++z;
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
    active = false;
    Store.set(`panel.pos.${id}`, { x: el.offsetLeft, y: el.offsetTop });
  });
}

function renderDock() {
  const defs = [...registry.values()].sort((a, b) => (a.order || 99) - (b.order || 99));
  dock.innerHTML = "";
  modeDots.innerHTML = "";
  for (const def of defs) {
    const b = document.createElement("button");
    b.className = "dock-btn";
    b.dataset.panel = def.id;
    b.innerHTML = `<span class="ico">${def.icon || "◈"}</span><span class="lbl">${def.title}</span>`;
    b.onclick = () => (open.has(def.id) ? closePanel(def.id) : openPanel(def.id));
    dock.appendChild(b);

    const d = document.createElement("span");
    d.className = "mode-dot";
    d.dataset.panel = def.id;
    d.textContent = def.title;
    d.onclick = () => openPanel(def.id);
    modeDots.appendChild(d);
  }
  sync();
}

function sync() {
  document.querySelectorAll(".dock-btn").forEach((b) =>
    b.classList.toggle("open", open.has(b.dataset.panel)));
  document.querySelectorAll(".mode-dot").forEach((d) =>
    d.classList.toggle("active", open.has(d.dataset.panel)));
}

JBus.on("ui.open", (d) => openPanel(d.panel, d.context));

export const Panels = {
  register, open: openPanel, close: closePanel, focus,
  isOpen: (id) => open.has(id),
  el: (id) => open.get(id)?.el || null,
};
window.Panels = Panels;
