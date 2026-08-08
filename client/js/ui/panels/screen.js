// SCREEN — what JARVIS sees. Client face of server/desktop_control.py.
// Shows the latest "screen.frame" as a live <img>. WATCH streams frames
// (~1.5s), STOP halts, REFRESH grabs a single frame. When JARVIS "looks at
// the screen" this panel shows exactly what he captured. Defensive: with no
// frame yet it shows an AWAITING CAPTURE placeholder — never blanks.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-screen")) return;
  const st = document.createElement("style");
  st.id = "css-panel-screen";
  st.textContent = `
  .scr-wrap { display: flex; flex-direction: column; height: 100%; padding: 10px 12px 12px; gap: 8px; }
  .scr-view { position: relative; flex: 1; min-height: 180px; border: 1px solid rgba(77,232,255,0.18);
    border-radius: 6px; overflow: hidden; background: rgba(2,10,20,0.55);
    display: flex; align-items: center; justify-content: center; }
  .scr-view img { max-width: 100%; max-height: 100%; display: block; object-fit: contain;
    image-rendering: auto; }
  .scr-view img.hidden { display: none; }
  .scr-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    font-family: var(--f-mono); font-size: 10px; letter-spacing: 2px; color: var(--text-dim);
    text-align: center; padding: 0 20px; pointer-events: none; }
  .scr-live { position: absolute; top: 8px; right: 10px; display: none; align-items: center; gap: 6px;
    font-family: var(--f-mono); font-size: 8px; letter-spacing: 2px; color: var(--red); }
  .scr-live.on { display: flex; }
  .scr-live .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--red);
    box-shadow: 0 0 6px rgba(255,93,108,0.7); animation: scr-blink 1.2s ease-in-out infinite; }
  @keyframes scr-blink { 50% { opacity: 0.3; } }
  .scr-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .scr-controls .holo-btn { padding: 4px 12px; font-size: 9.5px; }
  .scr-meta { margin-left: auto; font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 1.5px;
    color: var(--text-dim); white-space: nowrap; }
  `;
  document.head.appendChild(st);
})();

/* ---------------- state ---------------- */
let body = null;
let imgEl = null;
let liveEl = null;
let metaEl = null;
let streaming = false;

const q = (sel) => (body ? body.querySelector(sel) : null);

function setStreaming(on) {
  streaming = !!on;
  if (liveEl) liveEl.classList.toggle("on", streaming);
  const watch = q('[data-f="watch"]');
  const stop = q('[data-f="stop"]');
  if (watch) watch.disabled = streaming;
  if (stop) stop.disabled = !streaming;
}

function onFrame(d) {
  if (!body || !body.isConnected || !imgEl) return;
  if (!d || typeof d !== "object" || typeof d.url !== "string") return;
  imgEl.src = d.url;              // cache-busted server-side (?t=...)
  imgEl.classList.remove("hidden");
  const empty = q(".scr-empty");
  if (empty) empty.style.display = "none";
  if (metaEl) {
    const w = Number.isFinite(+d.w) ? Math.round(+d.w) : "?";
    const h = Number.isFinite(+d.h) ? Math.round(+d.h) : "?";
    const t = new Date().toLocaleTimeString("en-US", { hour12: false });
    metaEl.textContent = `${w}×${h}  ·  ${t}`;
  }
}

function onStreamState(d) {
  if (d && typeof d === "object") setStreaming(!!d.active);
}

JBus.on("screen.frame", onFrame);
JBus.on("screen.stream.state", onStreamState);

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "screen",
  title: "SCREEN",
  icon: "▣",
  order: 8,
  size: [640, 480],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="scr-wrap">
      <div class="scr-view">
        <img class="hidden" alt="JARVIS screen view" />
        <div class="scr-empty">AWAITING CAPTURE — press REFRESH or WATCH<br/>JARVIS sees only what you capture here</div>
        <div class="scr-live"><span class="dot"></span>LIVE</div>
      </div>
      <div class="scr-controls">
        <button class="holo-btn" data-f="refresh">REFRESH</button>
        <button class="holo-btn" data-f="watch">WATCH</button>
        <button class="holo-btn danger" data-f="stop" disabled>STOP</button>
        <span class="scr-meta mono">— no frame —</span>
      </div>
    </div>`;

    imgEl = el.querySelector(".scr-view img");
    liveEl = el.querySelector(".scr-live");
    metaEl = el.querySelector(".scr-meta");

    const refresh = q('[data-f="refresh"]');
    if (refresh) refresh.addEventListener("click", () =>
      JBus.send("screen.stream", { action: "once" }));
    const watch = q('[data-f="watch"]');
    if (watch) watch.addEventListener("click", () =>
      JBus.send("screen.stream", { action: "start", interval: 1.5 }));
    const stop = q('[data-f="stop"]');
    if (stop) stop.addEventListener("click", () =>
      JBus.send("screen.stream", { action: "stop" }));

    setStreaming(streaming);
  },
  onOpen() {
    // Grab a fresh frame so the panel isn't empty on open.
    JBus.send("screen.stream", { action: "once" });
  },
  onClose() {
    // Stop the stream when the panel is dismissed — no silent background capture.
    if (streaming) JBus.send("screen.stream", { action: "stop" });
    body = imgEl = liveEl = metaEl = null;
  },
});
