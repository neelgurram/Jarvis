// R&D LAB — the panel where JARVIS shows real calculations, material
// comparisons and simulations (client face of server/research.py).
//
// Flow: a query goes out as "research.request" {query, session}; the engine
// answers with "research.result" {query, plan, results:[...], conclusion}.
// Each result renders as a value card with expandable step "WORK"; comparison
// tables get a clean holo grid with the winning row amber-lit; results carrying
// [x,y] series get a cyan line PLOT on a canvas (lab.js patterns reused).
//
// Defensive throughout: any missing field degrades to a dash or is skipped —
// a malformed payload never blanks the panel and never throws. A COMPUTING
// shimmer bridges RUN and the result; result.error renders as an honest amber
// card. Recent queries persist in localStorage as a clickable history strip.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-research")) return;
  const st = document.createElement("style");
  st.id = "css-panel-research";
  st.textContent = `
  .rsx-wrap { display: flex; flex-direction: column; height: 100%; padding: 10px 12px 12px; gap: 9px; }
  .rsx-bar { display: flex; gap: 8px; align-items: center; flex-shrink: 0; }
  .rsx-input { flex: 1; height: 34px; padding: 0 13px; color: var(--text);
    background: rgba(2,10,20,0.72); border: 1px solid var(--a-border); border-radius: 4px;
    font-family: var(--f-ui); font-size: 14.5px; letter-spacing: 0.4px; outline: none; transition: 0.25s; }
  .rsx-input:focus { border-color: var(--cyan-400); box-shadow: 0 0 14px rgba(77,232,255,0.18); }
  .rsx-run { flex-shrink: 0; }
  .rsx-chips { display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
  .rsx-chip { cursor: pointer; font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 1px;
    padding: 3px 9px; color: var(--text-dim); border: 1px solid rgba(77,232,255,0.16);
    border-radius: 11px; background: var(--a-faint); transition: 0.2s; white-space: nowrap; }
  .rsx-chip:hover { color: var(--cyan-400); border-color: var(--cyan-400); }
  .rsx-hist { display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0; min-height: 0; }
  .rsx-hist .rsx-hk { font-family: var(--f-mono); font-size: 8px; letter-spacing: 2px;
    color: var(--text-dim); align-self: center; opacity: 0.7; }
  .rsx-hchip { cursor: pointer; font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 0.5px;
    padding: 2px 8px; max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: var(--cyan-300); border: 1px solid transparent; border-bottom: 1px solid rgba(77,232,255,0.14);
    border-radius: 2px; transition: 0.2s; }
  .rsx-hchip:hover { color: var(--cyan-400); border-color: var(--a-border); background: var(--a-fill); }
  .rsx-scroll { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 9px;
    padding-right: 3px; }

  .rsx-empty { font-size: 13px; color: var(--text-dim); font-style: italic; padding: 22px 6px; text-align: center; }

  /* computing shimmer */
  .rsx-load { display: flex; flex-direction: column; gap: 8px; padding: 6px 2px; }
  .rsx-load .rsx-lbl { font-family: var(--f-mono); font-size: 10px; letter-spacing: 4px;
    color: var(--cyan-400); animation: rsx-flash 1.1s ease-in-out infinite; }
  .rsx-shimmer { height: 46px; border-radius: 6px; border: 1px solid rgba(77,232,255,0.1);
    background: linear-gradient(100deg, rgba(77,232,255,0.03) 30%, rgba(77,232,255,0.14) 50%, rgba(77,232,255,0.03) 70%);
    background-size: 220% 100%; animation: rsx-sweep 1.25s linear infinite; }
  .rsx-shimmer.tall { height: 78px; }
  @keyframes rsx-sweep { to { background-position: -220% 0; } }
  @keyframes rsx-flash { 50% { opacity: 0.5; } }

  /* conclusion card */
  .rsx-concl { padding: 12px 14px; border: 1px solid var(--cyan-400); border-radius: 7px;
    background: linear-gradient(180deg, rgba(77,232,255,0.09), var(--a-faint));
    box-shadow: 0 0 22px rgba(77,232,255,0.1), inset 0 0 20px rgba(77,232,255,0.04); }
  .rsx-concl .rsx-ck { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 4px;
    color: var(--cyan-300); margin-bottom: 6px; }
  .rsx-concl .rsx-ctxt { font-size: 15px; line-height: 1.5; color: var(--text); }

  /* error card */
  .rsx-err { padding: 11px 13px; border: 1px solid var(--amber); border-left-width: 3px; border-radius: 6px;
    background: rgba(255,184,77,0.06); }
  .rsx-err .rsx-ek { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 3px;
    color: var(--amber); margin-bottom: 5px; }
  .rsx-err .rsx-etxt { font-size: 13.5px; line-height: 1.45; color: var(--text); }

  /* result card */
  .rsx-card { border: 1px solid rgba(77,232,255,0.16); border-radius: 6px; background: var(--a-faint);
    overflow: hidden; }
  .rsx-chead { display: flex; align-items: baseline; gap: 10px; padding: 9px 12px 8px; flex-wrap: wrap; }
  .rsx-fn { font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 2px; color: var(--cyan-300);
    padding: 2px 7px; border: 1px solid rgba(77,232,255,0.18); border-radius: 3px; background: var(--a-faint); }
  .rsx-val { font-family: var(--f-display); font-size: 24px; font-weight: 600; letter-spacing: 1px;
    color: var(--cyan-200); text-shadow: 0 0 14px rgba(77,232,255,0.28); line-height: 1; }
  .rsx-units { font-family: var(--f-mono); font-size: 12px; letter-spacing: 1px; color: var(--text-dim); }
  .rsx-args { margin-left: auto; font-family: var(--f-mono); font-size: 8.5px; letter-spacing: 0.5px;
    color: var(--text-dim); max-width: 46%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rsx-work { border-top: 1px solid rgba(77,232,255,0.1); }
  .rsx-worktog { cursor: pointer; user-select: none; font-family: var(--f-mono); font-size: 8.5px;
    letter-spacing: 3px; color: var(--text-dim); padding: 6px 12px; display: flex; align-items: center; gap: 6px;
    transition: 0.2s; }
  .rsx-worktog:hover { color: var(--cyan-400); }
  .rsx-worktog .rsx-caret { transition: transform 0.2s; display: inline-block; }
  .rsx-work.open .rsx-caret { transform: rotate(90deg); }
  .rsx-steps { display: none; padding: 2px 14px 11px; font-family: var(--f-mono); font-size: 11px;
    line-height: 1.7; color: var(--text-dim); }
  .rsx-work.open .rsx-steps { display: block; }
  .rsx-steps .rsx-step { white-space: pre-wrap; word-break: break-word; }
  .rsx-steps .rsx-step::before { content: "› "; color: var(--cyan-500); }

  /* comparison table */
  .rsx-tbl { width: 100%; border-collapse: collapse; margin: 2px 0 10px; font-size: 12px; }
  .rsx-tbl th { font-family: var(--f-mono); font-size: 8px; letter-spacing: 1.5px; color: var(--text-dim);
    text-align: left; padding: 6px 10px; border-bottom: 1px solid rgba(77,232,255,0.2); text-transform: uppercase; }
  .rsx-tbl td { padding: 6px 10px; border-bottom: 1px solid rgba(77,232,255,0.07);
    color: var(--text); letter-spacing: 0.3px; }
  .rsx-tbl tr.best td { color: var(--amber); background: rgba(255,184,77,0.07); }
  .rsx-tbl tr.best td:first-child { box-shadow: inset 2px 0 0 var(--amber); }
  .rsx-tbl .rsx-verdict { font-family: var(--f-mono); font-size: 10px; }

  /* plot */
  .rsx-plotwrap { position: relative; margin: 4px 12px 12px; height: 190px;
    border: 1px solid rgba(77,232,255,0.14); border-radius: 5px; background: rgba(2,10,20,0.4); overflow: hidden; }
  .rsx-plotwrap canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .rsx-legend { position: absolute; top: 5px; right: 8px; display: flex; flex-direction: column; gap: 2px;
    pointer-events: none; }
  .rsx-legend span { font-family: var(--f-mono); font-size: 8px; letter-spacing: 1px; color: var(--text-dim);
    display: flex; align-items: center; gap: 5px; }
  .rsx-legend i { width: 11px; height: 2px; display: inline-block; }
  `;
  document.head.appendChild(st);
})();

/* ---------------- helpers ---------------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isNum = (v) => typeof v === "number" && isFinite(v);
const asArr = (v) => (Array.isArray(v) ? v : []);

const rootCss = getComputedStyle(document.documentElement);
const tok = (name, fb) => (rootCss.getPropertyValue(name) || "").trim() || fb;
const COL = {
  cyan: tok("--cyan-400", "#4de8ff"),
  cyan3: tok("--cyan-300", "#7cebff"),
  green: tok("--green", "#58ffb1"),
  amber: tok("--amber", "#ffb84d"),
  violet: tok("--violet", "#9d7cff"),
  dim: tok("--text-dim", "#7fb4c9"),
};
// Series palette — first is JARVIS-primary cyan, rest are distinct holo hues.
const SERIES_COLORS = [COL.cyan, COL.green, COL.amber, COL.violet, COL.cyan3];

const EXAMPLES = [
  "web strand for 80 kg",
  "molecular weight of caffeine",
  "2 m pendulum period",
  "compare silk vs kevlar",
];

const HISTORY_KEY = "jarvis.research.history";
const HISTORY_MAX = 8;

/* ---------------- state ---------------- */
let body = null;          // panel body while mounted
let lastResult = null;    // last "research.result" payload (for re-render on resize)
let computing = false;    // between RUN and result
const canvases = [];      // {canvas, series, redraw} live plot handles

/* ---------------- history (localStorage) ---------------- */
function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((s) => typeof s === "string").slice(0, HISTORY_MAX) : [];
  } catch { return []; }
}
function pushHistory(query) {
  const q = String(query || "").trim();
  if (!q) return;
  let arr = loadHistory().filter((h) => h.toLowerCase() !== q.toLowerCase());
  arr.unshift(q);
  arr = arr.slice(0, HISTORY_MAX);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(arr)); } catch { /* quota / private mode */ }
  renderHistory();
}

/* ---------------- send ---------------- */
function runQuery(query) {
  const q = String(query || "").trim();
  if (!q) return;
  const input = body && body.querySelector('[data-f="input"]');
  if (input) input.value = q;
  pushHistory(q);
  computing = true;
  lastResult = null;
  JBus.send("research.request", { query: q, session: "default" });
  renderBody();
}

/* ---------------- rendering: value formatting ---------------- */
function fmtValue(v) {
  if (typeof v === "string") return esc(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (isNum(v)) {
    const a = Math.abs(v);
    if (a !== 0 && (a < 1e-3 || a >= 1e6)) return esc(v.toExponential(3));
    // Trim to at most 4 significant-ish decimals without trailing zeros.
    return esc(String(Math.round(v * 1e6) / 1e6));
  }
  if (v == null) return "—";
  try { return esc(JSON.stringify(v)); } catch { return "—"; }
}

function fmtArgs(args) {
  if (!args || typeof args !== "object") return "";
  const parts = [];
  for (const [k, val] of Object.entries(args)) {
    let s;
    if (isNum(val)) s = String(Math.round(val * 1e4) / 1e4);
    else if (typeof val === "string") s = val;
    else { try { s = JSON.stringify(val); } catch { s = "?"; } }
    parts.push(`${k}=${s}`);
  }
  return parts.join("  ");
}

function fmtCell(v) {
  if (isNum(v)) return esc(String(Math.round(v * 1e4) / 1e4));
  if (v == null) return "—";
  return esc(String(v));
}

/* ---------------- comparison-table detection ---------------- */
// Accept either an explicit {columns, rows} table or a plain array of row
// objects (e.g. rows of {material, diameter_mm, mass_gm, verdict}). Returns
// {columns:[key...], rows:[obj...], bestIndex} or null.
function extractTable(result) {
  let rows = null;
  let columns = null;
  const t = result && result.table;
  if (t && typeof t === "object" && !Array.isArray(t) && Array.isArray(t.rows)) {
    rows = t.rows;
    if (Array.isArray(t.columns)) columns = t.columns.slice();
  } else if (Array.isArray(result && result.table)) {
    rows = result.table;
  } else if (Array.isArray(result && result.comparison)) {
    rows = result.comparison;
  } else if (Array.isArray(result && result.value) &&
             result.value.length && result.value.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
    rows = result.value;
  }
  rows = asArr(rows).filter((r) => r && typeof r === "object" && !Array.isArray(r));
  if (rows.length < 1) return null;

  if (!columns) {
    // Union of keys preserving first-seen order.
    const seen = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
    // Push a "verdict"-like column to the end if present.
    columns = seen.filter((k) => !/^(verdict|best|winner)$/i.test(k));
    const vcol = seen.find((k) => /^(verdict|best|winner)$/i.test(k));
    if (vcol) columns.push(vcol);
  }
  if (!columns.length) return null;

  // Best row: explicit flags win; else a verdict cell matching best/win/✓.
  let bestIndex = -1;
  rows.forEach((r, i) => {
    if (bestIndex >= 0) return;
    if (r.best === true || r.winner === true || r.is_best === true) bestIndex = i;
    else {
      const v = r.verdict || r.best || r.winner;
      if (typeof v === "string" && /\b(best|winner|optimal|✓|recommend)/i.test(v)) bestIndex = i;
    }
  });
  return { columns, rows, bestIndex };
}

function renderTable(tbl) {
  const head = tbl.columns
    .map((c) => `<th>${esc(String(c).replace(/_/g, " "))}</th>`)
    .join("");
  const rows = tbl.rows.map((r, i) => {
    const cells = tbl.columns.map((c) => {
      const val = r[c];
      const isVerdict = /^(verdict|best|winner)$/i.test(c);
      return `<td${isVerdict ? ' class="rsx-verdict"' : ""}>${fmtCell(val)}</td>`;
    }).join("");
    return `<tr class="${i === tbl.bestIndex ? "best" : ""}">${cells}</tr>`;
  }).join("");
  return `<table class="rsx-tbl"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

/* ---------------- series (plot) detection ---------------- */
// A result may carry trajectory/series data in several shapes:
//   result.series = [[x,y],...]                          (single series)
//   result.series = [{name, points:[[x,y],...]}, ...]    (multi series)
//   result.trajectory / result.plot / result.samples     (aliases of series)
// Returns [{name, points:[[x,y]...]}] or null.
function coercePoints(arr) {
  const pts = [];
  for (const p of asArr(arr)) {
    if (Array.isArray(p) && p.length >= 2 && isNum(+p[0]) && isNum(+p[1])) {
      pts.push([+p[0], +p[1]]);
    } else if (p && typeof p === "object" && isNum(+p.x) && isNum(+p.y)) {
      pts.push([+p.x, +p.y]);
    }
  }
  return pts;
}

function extractSeries(result) {
  const raw = result && (result.series ?? result.trajectory ?? result.plot ?? result.samples);
  if (!raw) return null;
  let out = [];
  if (Array.isArray(raw) && raw.length && Array.isArray(raw[0]) &&
      raw[0].length >= 2 && isNum(+raw[0][0])) {
    // Flat [[x,y],...]
    out = [{ name: result.plot_label || "", points: coercePoints(raw) }];
  } else if (Array.isArray(raw)) {
    // Array of {name, points} objects (skip anything unusable).
    for (const s of raw) {
      if (!s || typeof s !== "object") continue;
      const pts = coercePoints(s.points || s.data || s.samples || s.xy);
      if (pts.length) out.push({ name: typeof s.name === "string" ? s.name : "", points: pts });
    }
  }
  out = out.filter((s) => s.points && s.points.length >= 2);
  return out.length ? out : null;
}

/* ---------------- canvas plot (lab.js patterns) ---------------- */
function drawPlot(canvas, series) {
  if (!canvas || !canvas.isConnected) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth || 2;
  const H = canvas.clientHeight || 2;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  // data bounds across all series
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of series) for (const [x, y] of s.points) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  if (!isFinite(minX) || !isFinite(minY)) return;
  if (maxX - minX < 1e-9) { maxX += 1; minX -= 1; }
  if (maxY - minY < 1e-9) { maxY += 1; minY -= 1; }
  // pad Y a touch so the trace doesn't ride the edge
  const padY = (maxY - minY) * 0.08;
  minY -= padY; maxY += padY;

  const padL = 44, padR = 12, padT = 12, padB = 26;
  const plotW = Math.max(1, W - padL - padR);
  const plotH = Math.max(1, H - padT - padB);
  const sx = (x) => padL + ((x - minX) / (maxX - minX)) * plotW;
  const sy = (y) => padT + (1 - (y - minY) / (maxY - minY)) * plotH;

  // grid + axes
  ctx.strokeStyle = COL.cyan;
  ctx.globalAlpha = 0.08;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    const gy = padT + (plotH * i) / 4;
    ctx.moveTo(padL, gy); ctx.lineTo(padL + plotW, gy);
    const gx = padL + (plotW * i) / 4;
    ctx.moveTo(gx, padT); ctx.lineTo(gx, padT + plotH);
  }
  ctx.stroke();
  ctx.globalAlpha = 0.35;
  ctx.strokeRect(padL, padT, plotW, plotH);

  // tick labels
  ctx.globalAlpha = 0.75;
  ctx.fillStyle = COL.dim;
  ctx.font = '9px "Share Tech Mono", monospace';
  const fmtTick = (v) => {
    const a = Math.abs(v);
    if (a !== 0 && (a < 1e-2 || a >= 1e4)) return v.toExponential(1);
    return String(Math.round(v * 100) / 100);
  };
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) {
    const val = maxY - ((maxY - minY) * i) / 4;
    ctx.fillText(fmtTick(val), padL - 5, padT + (plotH * i) / 4);
  }
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  for (let i = 0; i <= 4; i++) {
    const val = minX + ((maxX - minX) * i) / 4;
    ctx.fillText(fmtTick(val), padL + (plotW * i) / 4, padT + plotH + 6);
  }

  // series lines
  ctx.lineWidth = 1.6;
  series.forEach((s, si) => {
    const color = SERIES_COLORS[si % SERIES_COLORS.length];
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.95;
    ctx.shadowColor = color;
    ctx.shadowBlur = 7;
    ctx.beginPath();
    s.points.forEach(([x, y], i) => {
      const px = sx(x), py = sy(y);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();
  });
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
}

/* ---------------- result card assembly ---------------- */
function renderResultCard(result, idx) {
  if (!result || typeof result !== "object") return "";

  if (result.error) {
    return `<div class="rsx-err">
      <div class="rsx-ek">COMPUTE FAULT</div>
      <div class="rsx-etxt">${esc(String(result.error))}${
        result.fn ? ` <span style="color:var(--text-dim)">(${esc(String(result.fn))})</span>` : ""
      }</div>
    </div>`;
  }

  const fn = result.fn ? `<span class="rsx-fn">${esc(String(result.fn))}</span>` : "";
  const table = extractTable(result);
  const series = extractSeries(result);

  // Header value — hidden when the payload is purely a table/plot with no scalar.
  let valueHtml = "";
  const hasScalar = result.value !== undefined && result.value !== null &&
    !(Array.isArray(result.value)); // arrays are handled by table/series paths
  if (hasScalar) {
    const units = result.units ? `<span class="rsx-units">${esc(String(result.units))}</span>` : "";
    valueHtml = `<span class="rsx-val">${fmtValue(result.value)}</span>${units}`;
  } else if (!table && !series) {
    valueHtml = `<span class="rsx-val" style="font-size:15px;color:var(--text-dim)">—</span>`;
  }
  const argsHtml = result.args ? `<span class="rsx-args mono">${esc(fmtArgs(result.args))}</span>` : "";

  const steps = asArr(result.steps).filter((s) => s != null);
  const workHtml = steps.length ? `
    <div class="rsx-work" data-work="${idx}">
      <div class="rsx-worktog" data-worktog="${idx}"><span class="rsx-caret">▸</span> SHOW WORK (${steps.length})</div>
      <div class="rsx-steps">${steps.map((s) => `<div class="rsx-step">${esc(String(s))}</div>`).join("")}</div>
    </div>` : "";

  const tableHtml = table ? renderTable(table) : "";
  const plotHtml = series ? `
    <div class="rsx-plotwrap" data-plot="${idx}">
      <canvas></canvas>
      ${series.length > 1 || series[0].name ? `<div class="rsx-legend">${
        series.map((s, si) => `<span><i style="background:${SERIES_COLORS[si % SERIES_COLORS.length]}"></i>${
          esc(s.name || `series ${si + 1}`)}</span>`).join("")
      }</div>` : ""}
    </div>` : "";

  return `<div class="rsx-card">
    <div class="rsx-chead">${fn}${valueHtml}${argsHtml}</div>
    ${tableHtml}${plotHtml}${workHtml}
  </div>`;
}

/* ---------------- main body render ---------------- */
function renderBody() {
  if (!body || !body.isConnected) return;
  const scroll = body.querySelector('[data-f="scroll"]');
  if (!scroll) return;

  // Tear down any live canvases before rebuilding the DOM.
  canvases.length = 0;

  if (computing) {
    scroll.innerHTML = `<div class="rsx-load">
      <div class="rsx-lbl">COMPUTING…</div>
      <div class="rsx-shimmer tall"></div>
      <div class="rsx-shimmer"></div>
      <div class="rsx-shimmer"></div>
    </div>`;
    return;
  }

  if (!lastResult) {
    scroll.innerHTML = `<div class="rsx-empty">Ask JARVIS to calculate, compare a material, or simulate something.<br>The math and every step will appear here.</div>`;
    return;
  }

  const r = lastResult;
  const chunks = [];

  // Top-level error (whole request failed).
  if (r.error) {
    chunks.push(`<div class="rsx-err">
      <div class="rsx-ek">RESEARCH FAULT</div>
      <div class="rsx-etxt">${esc(String(r.error))}</div>
    </div>`);
  }

  // Conclusion (the spoken answer), highlighted.
  const concl = typeof r.conclusion === "string" ? r.conclusion.trim()
    : (r.conclusion && typeof r.conclusion === "object" && typeof r.conclusion.text === "string")
      ? r.conclusion.text.trim() : "";
  if (concl) {
    chunks.push(`<div class="rsx-concl">
      <div class="rsx-ck">CONCLUSION</div>
      <div class="rsx-ctxt">${esc(concl)}</div>
    </div>`);
  }

  // Optional plan line (what the engine decided to compute).
  const plan = typeof r.plan === "string" ? r.plan.trim()
    : Array.isArray(r.plan) ? r.plan.filter((s) => typeof s === "string").join(" → ") : "";
  if (plan) {
    chunks.push(`<div class="section-label" style="border:none;padding:2px 2px 0">PLAN — ${esc(plan)}</div>`);
  }

  // Per-result cards.
  const results = asArr(r.results);
  results.forEach((res, i) => chunks.push(renderResultCard(res, i)));

  if (!chunks.length) {
    chunks.push(`<div class="rsx-empty">The engine returned nothing to display.</div>`);
  }

  scroll.innerHTML = chunks.join("");

  // Wire step toggles.
  scroll.querySelectorAll("[data-worktog]").forEach((tog) => {
    tog.addEventListener("click", () => {
      const wrap = tog.closest(".rsx-work");
      if (wrap) wrap.classList.toggle("open");
    });
  });

  // Register + draw plots.
  results.forEach((res, i) => {
    const series = extractSeries(res);
    if (!series) return;
    const wrap = scroll.querySelector(`[data-plot="${i}"]`);
    const canvas = wrap && wrap.querySelector("canvas");
    if (!canvas) return;
    canvases.push({ canvas, series });
    // Defer one frame so clientWidth/Height are laid out.
    requestAnimationFrame(() => { try { drawPlot(canvas, series); } catch (e) { console.error("[research] plot", e); } });
  });
}

/* ---------------- history strip render ---------------- */
function renderHistory() {
  if (!body || !body.isConnected) return;
  const el = body.querySelector('[data-f="hist"]');
  if (!el) return;
  const hist = loadHistory();
  if (!hist.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<span class="rsx-hk">RECENT</span>` +
    hist.map((q) => `<span class="rsx-hchip" title="${esc(q)}">${esc(q)}</span>`).join("");
  el.querySelectorAll(".rsx-hchip").forEach((chip, i) => {
    chip.addEventListener("click", () => runQuery(hist[i]));
  });
}

/* ---------------- bus ---------------- */
JBus.on("research.result", (d) => {
  if (!d || typeof d !== "object") return;
  computing = false;
  lastResult = d;
  renderBody();
});

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "research",
  title: "R&D LAB",
  icon: "⚗",
  order: 6,
  size: [720, 600],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="rsx-wrap">
      <div class="rsx-bar">
        <input class="rsx-input" data-f="input" type="text" spellcheck="false"
          placeholder="Ask JARVIS to calculate, compare, or simulate…" />
        <button class="holo-btn rsx-run" data-f="run">RUN</button>
      </div>
      <div class="rsx-chips" data-f="chips">${
        EXAMPLES.map((q) => `<span class="rsx-chip" title="${esc(q)}">${esc(q)}</span>`).join("")
      }</div>
      <div class="rsx-hist" data-f="hist"></div>
      <div class="rsx-scroll" data-f="scroll"></div>
    </div>`;

    const input = el.querySelector('[data-f="input"]');
    const runBtn = el.querySelector('[data-f="run"]');
    if (runBtn) runBtn.addEventListener("click", () => runQuery(input ? input.value : ""));
    if (input) input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); runQuery(input.value); }
    });
    el.querySelectorAll(".rsx-chip").forEach((chip, i) => {
      chip.addEventListener("click", () => runQuery(EXAMPLES[i]));
    });

    renderHistory();
    renderBody(); // paint the empty/last-result state immediately
  },
  onClose() {
    body = null;
    canvases.length = 0;
  },
  onResize() {
    // Re-fit every live plot to the new panel width.
    for (const { canvas, series } of canvases) {
      try { drawPlot(canvas, series); } catch (e) { console.error("[research] resize", e); }
    }
  },
});
