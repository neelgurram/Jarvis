// JARVIS app shell — panel/window manager, dock, confirm modal, toasts, backdrop.
// Panel modules (hologram.js, whiteboard.js, ...) register via:
//   JARVIS.registerPanel({ id, title, icon, order, fullscreen, w, h,
//                          mount(bodyEl), onOpen(ctx), onClose() })
// and are opened by dock click, ui.open bus events, or JARVIS.panels.open(id).

const { JBus } = window;

const registry = new Map();   // id -> def
const openPanels = new Map(); // id -> { el, def }
let zCounter = 100;

const workspace = document.getElementById("workspace");
const dock = document.getElementById("dock");
const modeBar = document.getElementById("mode-indicators");

/* ---------- Panel manager ---------- */
function registerPanel(def) {
  registry.set(def.id, def);
  renderDock();
  renderModeDots();
}

function openPanel(id, ctx) {
  const def = registry.get(id);
  if (!def) return;
  if (openPanels.has(id)) { focusPanel(id); def.onOpen?.(ctx); syncUI(); return; }

  const el = document.createElement("div");
  el.className = "panel" + (def.fullscreen ? " fullscreen" : "");
  const w = def.w || 520, h = def.h || 400;
  if (!def.fullscreen) {
    const offset = (openPanels.size % 5) * 34;
    el.style.width = w + "px";
    el.style.height = h + "px";
    el.style.left = Math.max(80, (innerWidth - w) / 2 + offset - 120) + "px";
    el.style.top = 30 + offset + "px";
  }
  el.innerHTML = `
    <div class="panel-titlebar">
      <span class="p-title">◈ ${def.title}</span>
      <div class="p-actions">
        <button class="p-btn p-max" title="Maximize">▢</button>
        <button class="p-btn p-close" title="Close">✕</button>
      </div>
    </div>
    <div class="panel-body"></div>`;
  workspace.appendChild(el);

  el.querySelector(".p-close").onclick = () => closePanel(id);
  el.querySelector(".p-max").onclick = () => { el.classList.toggle("fullscreen"); def.onResize?.(); };
  el.addEventListener("pointerdown", () => focusPanel(id));
  makeDraggable(el, el.querySelector(".panel-titlebar"));

  openPanels.set(id, { el, def });
  def.mount?.(el.querySelector(".panel-body"));
  def.onOpen?.(ctx);
  focusPanel(id);
  syncUI();
}

function closePanel(id) {
  const p = openPanels.get(id);
  if (!p) return;
  p.def.onClose?.();
  p.el.remove();
  openPanels.delete(id);
  syncUI();
}

function focusPanel(id) {
  for (const [pid, p] of openPanels) p.el.classList.toggle("focused", pid === id);
  const p = openPanels.get(id);
  if (p) p.el.style.zIndex = ++zCounter;
}

function makeDraggable(el, handle) {
  let sx, sy, sl, st, dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".p-btn") || el.classList.contains("fullscreen")) return;
    dragging = true; sx = e.clientX; sy = e.clientY;
    sl = el.offsetLeft; st = el.offsetTop;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    el.style.left = sl + e.clientX - sx + "px";
    el.style.top = Math.max(0, st + e.clientY - sy) + "px";
  });
  handle.addEventListener("pointerup", () => (dragging = false));
}

/* ---------- Dock + mode indicators ---------- */
function renderDock() {
  dock.innerHTML = "";
  [...registry.values()]
    .sort((a, b) => (a.order || 99) - (b.order || 99))
    .forEach((def) => {
      const b = document.createElement("button");
      b.className = "dock-btn";
      b.dataset.panel = def.id;
      b.innerHTML = `<span class="ico">${def.icon || "◈"}</span><span class="lbl">${def.title}</span>`;
      b.onclick = () => (openPanels.has(def.id) ? closePanel(def.id) : openPanel(def.id));
      dock.appendChild(b);
    });
  syncUI();
}

function renderModeDots() {
  modeBar.innerHTML = "";
  [...registry.values()]
    .sort((a, b) => (a.order || 99) - (b.order || 99))
    .forEach((def) => {
      const d = document.createElement("span");
      d.className = "mode-dot";
      d.dataset.panel = def.id;
      d.textContent = def.title;
      modeBar.appendChild(d);
    });
}

function syncUI() {
  document.querySelectorAll(".dock-btn").forEach((b) =>
    b.classList.toggle("open", openPanels.has(b.dataset.panel)));
  document.querySelectorAll(".mode-dot").forEach((d) =>
    d.classList.toggle("active", openPanels.has(d.dataset.panel)));
}

/* ---------- Bus wiring ---------- */
JBus.on("ui.open", (d) => openPanel(d.panel, d.context));
JBus.on("_link", (d) => {
  const chip = document.getElementById("conn-status");
  chip.classList.toggle("offline", !d.up);
  chip.textContent = d.up ? "ONLINE" : "LINK LOST";
});
JBus.on("chat.reply", (d) => {
  if (d.tier) {
    const badge = document.getElementById("tier-badge");
    badge.textContent = d.tier.toUpperCase();
    badge.classList.toggle("warn", d.tier === "offline");
  }
});

/* ---------- Confirmation modal (safety layer UI) ---------- */
JBus.on("confirm.request", (d) => {
  const root = document.getElementById("confirm-root");
  const ov = document.createElement("div");
  ov.className = "confirm-overlay";
  ov.innerHTML = `
    <div class="confirm-box">
      <h3>⚠ CONFIRMATION REQUIRED</h3>
      <p>${d.description}</p>
      <div class="detail">${d.detail || ""}</div>
      <div class="confirm-actions">
        <button class="btn-approve">CONFIRM</button>
        <button class="btn-deny">CANCEL</button>
      </div>
    </div>`;
  const answer = (approved) => {
    JBus.send("confirm.response", { id: d.id, approved });
    ov.remove();
  };
  ov.querySelector(".btn-approve").onclick = () => answer(true);
  ov.querySelector(".btn-deny").onclick = () => answer(false);
  root.appendChild(ov);
});

/* ---------- Toasts ---------- */
function toast(level, text, ms = 5000) {
  const root = document.getElementById("toast-root");
  const t = document.createElement("div");
  t.className = `toast ${level || "info"}`;
  t.textContent = text;
  root.appendChild(t);
  setTimeout(() => t.remove(), ms);
}
JBus.on("toast", (d) => toast(d.level, d.text));

/* ---------- Clock ---------- */
setInterval(() => {
  const now = new Date();
  document.getElementById("clock").textContent =
    now.toLocaleTimeString("en-US", { hour12: false });
}, 1000);

/* ---------- Ambient background: particle grid ---------- */
(function backdrop() {
  const cv = document.getElementById("bg-canvas");
  const ctx = cv.getContext("2d");
  let W, H, pts;
  function resize() {
    W = cv.width = innerWidth; H = cv.height = innerHeight;
    pts = Array.from({ length: Math.min(90, W / 16) }, () => ({
      x: Math.random() * W, y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.25, vy: (Math.random() - 0.5) * 0.25,
    }));
  }
  addEventListener("resize", resize);
  resize();
  (function frame() {
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(77,232,255,0.06)";
    ctx.lineWidth = 1;
    const grid = 90;
    for (let x = 0; x < W; x += grid) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += grid) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    for (const p of pts) {
      p.x = (p.x + p.vx + W) % W; p.y = (p.y + p.vy + H) % H;
      ctx.fillStyle = "rgba(77,232,255,0.5)";
      ctx.fillRect(p.x, p.y, 1.6, 1.6);
    }
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 130 * 130) {
          ctx.strokeStyle = `rgba(77,232,255,${0.09 * (1 - d2 / 16900)})`;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
    requestAnimationFrame(frame);
  })();
})();

window.JARVIS = { registerPanel, panels: { open: openPanel, close: closePanel, focus: focusPanel }, toast };
