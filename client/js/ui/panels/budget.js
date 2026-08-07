// BUDGET — spending governor dashboard (client face of server/budget.py).
// On open it asks the governor for a snapshot ("budget.get") and renders every
// "budget.update": three ring gauges against the $5.00 monthly caps, plus the
// month footer and spend log. Defensive: with no data yet it renders zeroed
// gauges and the fully-local line — the panel never blanks.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-budget")) return;
  const st = document.createElement("style");
  st.id = "css-panel-budget";
  st.textContent = `
  .bud-wrap { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 10px; height: 100%; }
  .bud-cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .bud-card { padding: 10px 8px 11px; border: 1px solid rgba(77,232,255,0.16); border-radius: 6px;
    background: var(--a-faint); display: flex; flex-direction: column; align-items: center; gap: 6px;
    transition: border-color 0.3s, box-shadow 0.3s; }
  .bud-card.warn { border-color: rgba(255,184,77,0.4); }
  .bud-card.over { border-color: rgba(255,93,108,0.45); box-shadow: 0 0 14px rgba(255,93,108,0.12); }
  .bud-name { font-family: var(--f-display); font-size: 9.5px; letter-spacing: 3px; color: var(--cyan-400); }
  .bud-card.warn .bud-name { color: var(--amber); }
  .bud-card.over .bud-name { color: var(--red); }
  .bud-ring { width: 102px; height: 102px; }
  .bud-amt { font-family: var(--f-mono); font-size: 15px; fill: var(--text); letter-spacing: 0.5px; }
  .bud-cap { font-family: var(--f-mono); font-size: 6.5px; fill: var(--text-dim); letter-spacing: 1px; }
  .bud-remain { font-size: 8.5px; letter-spacing: 1.5px; color: var(--text-dim); }
  .bud-capchip { font-family: var(--f-mono); font-size: 7.5px; letter-spacing: 1px; text-align: center;
    color: var(--red); border: 1px solid rgba(255,93,108,0.4); background: rgba(255,93,108,0.08);
    border-radius: 3px; padding: 2px 6px; animation: bud-flash 1.4s ease-in-out infinite; }
  @keyframes bud-flash { 50% { opacity: 0.55; } }
  .bud-foot { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 6px; }
  .bud-month { font-size: 9.5px; letter-spacing: 2px; color: var(--text-dim);
    border-bottom: 1px solid rgba(77,232,255,0.14); padding-bottom: 5px;
    display: flex; justify-content: space-between; gap: 10px; }
  .bud-month .m { color: var(--cyan-300); }
  .bud-log { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; }
  .bud-row { display: flex; gap: 8px; align-items: baseline; font-family: var(--f-mono);
    font-size: 9.5px; letter-spacing: 0.5px; color: var(--text-dim); }
  .bud-ts { flex: 0 0 76px; }
  .bud-api { flex: 0 0 76px; color: var(--cyan-300); }
  .bud-note { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bud-note.sim { color: var(--amber); }
  .bud-cost { flex: 0 0 auto; color: var(--text); }
  .bud-empty { font-size: 12.5px; color: var(--text-dim); font-style: italic; padding: 8px 2px; }
  `;
  document.head.appendChild(st);
})();

/* ---------------- helpers / state ---------------- */
const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const ORDER = ["grok", "perplexity", "gen3d"];
const NAMES = { grok: "GROK", perplexity: "PERPLEXITY", gen3d: "3D-GEN" };
const RADIUS = 40;
const CIRC = 2 * Math.PI * RADIUS;

let data = null;   // last "budget.update" payload
let body = null;   // panel body while mounted

/* ---------------- rendering ---------------- */
function card(key, a) {
  const cap = Math.max(0, num(a && a.cap, 5)) || 5;
  const spent = Math.max(0, num(a && a.spent, 0));
  const remaining = Math.max(0, num(a && a.remaining, cap - spent));
  const frac = Math.min(1, spent / cap);
  const over = spent >= cap - 1e-9;
  const warn = !over && frac >= 0.8;
  const color = over ? "var(--red)" : warn ? "var(--amber)" : "var(--cyan-400)";
  const dash = (CIRC * frac).toFixed(2);
  const cls = over ? " over" : warn ? " warn" : "";
  return `
  <div class="bud-card${cls}">
    <div class="bud-name">${esc(NAMES[key] || String(key).toUpperCase())}</div>
    <svg class="bud-ring" viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="${RADIUS}" fill="none"
        stroke="rgba(77,232,255,0.12)" stroke-width="6"/>
      <circle cx="50" cy="50" r="${RADIUS}" fill="none" stroke="${color}" stroke-width="6"
        stroke-linecap="round" stroke-dasharray="${dash} ${CIRC.toFixed(2)}"
        transform="rotate(-90 50 50)" style="filter: drop-shadow(0 0 3px ${color});"/>
      <text x="50" y="52" text-anchor="middle" class="bud-amt">$${spent.toFixed(2)}</text>
      <text x="50" y="64" text-anchor="middle" class="bud-cap">OF $${cap.toFixed(2)}</text>
    </svg>
    <div class="bud-remain mono">REMAINING $${remaining.toFixed(2)}</div>
    ${over ? '<div class="bud-capchip">CAP REACHED — LOCAL FALLBACK ACTIVE</div>' : ""}
  </div>`;
}

function render() {
  if (!body || !body.isConnected) return;
  const apis = data && data.apis && typeof data.apis === "object" ? data.apis : {};

  const cards = body.querySelector('[data-f="cards"]');
  if (cards) cards.innerHTML = ORDER.map((k) => card(k, apis[k])).join("");

  const monthEl = body.querySelector('[data-f="month"]');
  if (monthEl) {
    const month = data && typeof data.month === "string" && data.month ? data.month : "—";
    const days = num(data && data.days_until_reset, null);
    monthEl.innerHTML =
      `<span class="m">${esc(month)}</span>` +
      `<span>RESETS IN ${days == null ? "—" : esc(String(days))} DAYS</span>`;
  }

  const logEl = body.querySelector('[data-f="log"]');
  if (logEl) {
    const entries = data && Array.isArray(data.log)
      ? data.log.filter((e) => e && typeof e === "object").slice(-15).reverse()
      : [];
    if (!entries.length) {
      logEl.innerHTML = '<div class="bud-empty">No paid API calls this month. Fully local, sir.</div>';
    } else {
      logEl.innerHTML = entries.map((e) => {
        const ts = String(e.ts || "").slice(5, 16).replace("T", " ") || "--";
        const api = NAMES[e.api] || String(e.api || "?").toUpperCase();
        const note = String(e.note || "");
        const sim = /SIMULATED/i.test(note);
        const cost = Math.max(0, num(e.cost, 0));
        return `<div class="bud-row">` +
          `<span class="bud-ts">${esc(ts)}</span>` +
          `<span class="bud-api">${esc(api)}</span>` +
          `<span class="bud-note${sim ? " sim" : ""}" title="${esc(note)}">${esc(note) || "—"}</span>` +
          `<span class="bud-cost">$${cost.toFixed(2)}</span>` +
          `</div>`;
      }).join("");
    }
  }
}

/* ---------------- bus ---------------- */
JBus.on("budget.update", (d) => {
  if (!d || typeof d !== "object") return;
  data = d;
  render();
});

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "budget",
  title: "BUDGET",
  icon: "◎",
  order: 6,
  size: [560, 460],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="bud-wrap">
      <div class="bud-cards" data-f="cards"></div>
      <div class="bud-foot">
        <div class="bud-month mono" data-f="month"></div>
        <div class="bud-log" data-f="log"></div>
      </div>
    </div>`;
    render(); // paint immediately — zeroed gauges until the governor answers
  },
  onOpen() { JBus.send("budget.get", {}); },
  onClose() { body = null; },
});
