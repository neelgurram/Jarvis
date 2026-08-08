// R&D LAB — the client face of R&D MODE (server/rnd_mode.py).
//
// R&D mode is a smart router: a broad research request goes out as
// "rnd.request" {query}; the orchestrator classifies it and dispatches to the
// existing engines (chemistry -> molecule, materials/physics -> research,
// simulation -> simulate, code -> code lab), auto-shows a hologram, then runs
// the REAL accuracy checker and publishes "rnd.accuracy" {score, verdict,
// checks[], summary}. This panel shows:
//
//   * a query box + RUN and example chips,
//   * a MODE indicator driven by "rnd.state" {active, focus},
//   * a live ACTIVITY LOG of what JARVIS is doing (dispatch, building molecule,
//     running test, checking accuracy) — assembled from rnd.dispatch, chat.ack,
//     engine result topics, and code status,
//   * a VERDICT badge (VERIFIED green / PARTIAL amber / FAILED red / UNVERIFIED
//     dim) with the per-check list (name, pass/fail/indeterminate icon, detail),
//   * a CODE result block (code + real stdout/stderr) from "code.result".
//
// Defensive throughout: any missing field degrades to a dash or is skipped; a
// malformed payload never blanks the panel and never throws.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-rnd")) return;
  const st = document.createElement("style");
  st.id = "css-panel-rnd";
  st.textContent = `
  .rnd-wrap { display:flex; flex-direction:column; height:100%; padding:10px 12px 12px; gap:9px; }
  .rnd-bar { display:flex; gap:8px; align-items:center; flex-shrink:0; }
  .rnd-input { flex:1; height:34px; padding:0 13px; color:var(--text);
    background:rgba(2,10,20,0.72); border:1px solid var(--a-border); border-radius:4px;
    font-family:var(--f-ui); font-size:14.5px; letter-spacing:0.4px; outline:none; transition:0.25s; }
  .rnd-input:focus { border-color:var(--cyan-400); box-shadow:0 0 14px rgba(77,232,255,0.18); }

  /* mode indicator */
  .rnd-mode { display:flex; align-items:center; gap:7px; flex-shrink:0;
    font-family:var(--f-mono); font-size:8.5px; letter-spacing:2px; color:var(--text-dim); }
  .rnd-mode .rnd-dot { width:8px; height:8px; border-radius:50%; background:var(--text-dim);
    box-shadow:0 0 0 rgba(88,255,177,0); transition:0.3s; }
  .rnd-mode.on { color:var(--green); }
  .rnd-mode.on .rnd-dot { background:var(--green); box-shadow:0 0 10px rgba(88,255,177,0.7);
    animation:rnd-pulse 1.8s ease-in-out infinite; }
  .rnd-mode .rnd-focus { color:var(--cyan-300); }
  @keyframes rnd-pulse { 50% { opacity:0.45; } }

  .rnd-chips { display:flex; gap:6px; flex-wrap:wrap; flex-shrink:0; }
  .rnd-chip { cursor:pointer; font-family:var(--f-mono); font-size:8.5px; letter-spacing:1px;
    padding:3px 9px; color:var(--text-dim); border:1px solid rgba(77,232,255,0.16);
    border-radius:11px; background:var(--a-faint); transition:0.2s; white-space:nowrap; }
  .rnd-chip:hover { color:var(--cyan-400); border-color:var(--cyan-400); }

  .rnd-scroll { flex:1; min-height:0; overflow-y:auto; display:flex; flex-direction:column; gap:9px;
    padding-right:3px; }
  .rnd-empty { font-size:13px; color:var(--text-dim); font-style:italic; padding:22px 6px; text-align:center; }

  /* activity log */
  .rnd-log { border:1px solid rgba(77,232,255,0.14); border-radius:6px; background:var(--a-faint);
    padding:7px 10px; display:flex; flex-direction:column; gap:3px; }
  .rnd-log .rnd-lk { font-family:var(--f-mono); font-size:8px; letter-spacing:3px; color:var(--cyan-300);
    margin-bottom:2px; }
  .rnd-line { font-family:var(--f-mono); font-size:11px; line-height:1.5; color:var(--text-dim);
    white-space:pre-wrap; word-break:break-word; display:flex; gap:6px; }
  .rnd-line .rnd-t { color:var(--cyan-500); opacity:0.7; flex-shrink:0; }
  .rnd-line.act .rnd-t { color:var(--amber); }
  .rnd-line.busy { color:var(--cyan-200); }
  .rnd-line.busy .rnd-t { animation:rnd-flash 1s ease-in-out infinite; }
  @keyframes rnd-flash { 50% { opacity:0.4; } }

  /* verdict badge */
  .rnd-verdict { border:1px solid var(--a-border); border-radius:7px; overflow:hidden;
    background:var(--a-faint); }
  .rnd-vhead { display:flex; align-items:center; gap:10px; padding:9px 12px; flex-wrap:wrap; }
  .rnd-badge { font-family:var(--f-mono); font-size:11px; letter-spacing:2px; font-weight:700;
    padding:4px 11px; border-radius:4px; border:1px solid currentColor; }
  .rnd-badge.verified { color:var(--green); background:rgba(88,255,177,0.08); }
  .rnd-badge.partial  { color:var(--amber); background:rgba(255,184,77,0.08); }
  .rnd-badge.failed   { color:var(--red);   background:rgba(255,93,108,0.08); }
  .rnd-badge.unverified { color:var(--text-dim); background:var(--a-fill); }
  .rnd-score { font-family:var(--f-display); font-size:18px; font-weight:600; color:var(--cyan-200);
    letter-spacing:1px; }
  .rnd-subject { margin-left:auto; font-family:var(--f-mono); font-size:9px; letter-spacing:0.5px;
    color:var(--text-dim); max-width:46%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .rnd-vsum { padding:0 12px 8px; font-size:12.5px; line-height:1.45; color:var(--text); }
  .rnd-checks { border-top:1px solid rgba(77,232,255,0.1); }
  .rnd-check { display:flex; gap:9px; padding:7px 12px; border-bottom:1px solid rgba(77,232,255,0.06);
    align-items:flex-start; }
  .rnd-check:last-child { border-bottom:none; }
  .rnd-ci { flex-shrink:0; width:15px; text-align:center; font-family:var(--f-mono); font-size:12px;
    line-height:1.5; }
  .rnd-ci.pass { color:var(--green); }
  .rnd-ci.fail { color:var(--red); }
  .rnd-ci.indet { color:var(--amber); }
  .rnd-cbody { display:flex; flex-direction:column; gap:1px; min-width:0; }
  .rnd-cname { font-family:var(--f-mono); font-size:10px; letter-spacing:1px; color:var(--cyan-300); }
  .rnd-cdetail { font-size:11.5px; line-height:1.4; color:var(--text-dim); word-break:break-word; }

  /* code result */
  .rnd-code { border:1px solid rgba(157,124,255,0.3); border-radius:7px; overflow:hidden;
    background:rgba(157,124,255,0.04); }
  .rnd-code .rnd-ck { font-family:var(--f-mono); font-size:8.5px; letter-spacing:3px; color:var(--violet);
    padding:8px 12px 4px; display:flex; gap:8px; align-items:center; }
  .rnd-code .rnd-cstat { margin-left:auto; font-size:9px; }
  .rnd-code .rnd-cstat.ok { color:var(--green); }
  .rnd-code .rnd-cstat.bad { color:var(--red); }
  .rnd-code .rnd-cstat.flag { color:var(--amber); }
  .rnd-code pre { margin:0; padding:8px 12px; font-family:var(--f-mono); font-size:11px; line-height:1.55;
    color:var(--text); overflow-x:auto; white-space:pre; max-height:220px; }
  .rnd-code .rnd-src { border-bottom:1px solid rgba(157,124,255,0.18); background:rgba(2,10,20,0.35); }
  .rnd-code .rnd-out { color:var(--cyan-200); }
  .rnd-code .rnd-out.err { color:var(--red); }
  .rnd-code .rnd-olabel { font-family:var(--f-mono); font-size:8px; letter-spacing:2px; color:var(--text-dim);
    padding:6px 12px 0; }
  `;
  document.head.appendChild(st);
})();

/* ---------------- helpers ---------------- */
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nowClock = () => new Date().toLocaleTimeString("en-US", { hour12: false });

const EXAMPLES = [
  "build caffeine and check it",
  "test if kevlar holds 90 kg",
  "write code to sort a list",
  "simulate making nylon and verify",
];

const KIND_LABEL = {
  chemistry: "CHEMISTRY", materials: "MATERIALS", simulation: "SIMULATION",
  code: "CODE", structure: "STRUCTURE", physics: "PHYSICS", analysis: "ANALYSIS",
};

/* ---------------- state ---------------- */
let body = null;               // panel body while mounted
const activity = [];           // {t, text, cls} live log entries
const ACT_MAX = 40;
let lastAccuracy = null;        // last "rnd.accuracy" payload
let lastCode = null;            // last "code.result" payload
let modeState = { active: false, focus: "" };
let busyLineIdx = -1;           // index of the current "…" busy line, if any

/* ---------------- activity log ---------------- */
function logLine(text, cls = "") {
  // Clear any prior busy marker's animation.
  if (busyLineIdx >= 0 && activity[busyLineIdx]) activity[busyLineIdx].cls =
    activity[busyLineIdx].cls.replace(" busy", "");
  busyLineIdx = -1;
  activity.push({ t: nowClock(), text: String(text || ""), cls });
  while (activity.length > ACT_MAX) activity.shift();
  renderLog();
}
function busyLine(text) {
  logLine(text, "busy");
  busyLineIdx = activity.length - 1;
}

/* ---------------- send ---------------- */
function runQuery(query) {
  const q = String(query || "").trim();
  if (!q) return;
  const input = body && body.querySelector('[data-f="input"]');
  if (input) input.value = q;
  lastAccuracy = null;
  lastCode = null;
  logLine(`REQUEST · ${q}`, "act");
  busyLine("classifying and routing…");
  JBus.send("rnd.request", { query: q, session: "default" });
  renderBody();
}

/* ---------------- rendering ---------------- */
function verdictClass(v) {
  const s = String(v || "").toLowerCase();
  if (s === "verified") return "verified";
  if (s === "partial") return "partial";
  if (s === "failed") return "failed";
  return "unverified";
}

function checkIcon(passed) {
  if (passed === true) return { ch: "✓", cls: "pass" };
  if (passed === false) return { ch: "✕", cls: "fail" };
  return { ch: "?", cls: "indet" };
}

function renderMode() {
  if (!body) return;
  const el = body.querySelector('[data-f="mode"]');
  if (!el) return;
  const on = !!modeState.active;
  el.className = "rnd-mode" + (on ? " on" : "");
  const focus = modeState.focus ? KIND_LABEL[modeState.focus] || String(modeState.focus).toUpperCase() : "";
  el.innerHTML = `<span class="rnd-dot"></span>R&amp;D MODE ${on ? "ACTIVE" : "IDLE"}` +
    (on && focus ? ` <span class="rnd-focus">· ${esc(focus)}</span>` : "");
}

function renderLog() {
  if (!body) return;
  const host = body.querySelector('[data-f="log"]');
  if (!host) return;
  if (!activity.length) { host.innerHTML = ""; host.style.display = "none"; return; }
  host.style.display = "";
  host.innerHTML =
    `<div class="rnd-lk">ACTIVITY</div>` +
    activity.map((a) =>
      `<div class="rnd-line ${esc(a.cls)}"><span class="rnd-t">${esc(a.t)}</span><span>${esc(a.text)}</span></div>`
    ).join("");
  host.scrollTop = host.scrollHeight;
}

function renderVerdict() {
  if (!lastAccuracy || typeof lastAccuracy !== "object") return "";
  const v = verdictClass(lastAccuracy.verdict);
  const label = String(lastAccuracy.verdict || "unverified").toUpperCase();
  const score = typeof lastAccuracy.score === "number" ? lastAccuracy.score : null;
  const checks = Array.isArray(lastAccuracy.checks) ? lastAccuracy.checks : [];
  const subject = lastAccuracy.subject ? esc(lastAccuracy.subject) : "";
  const summary = lastAccuracy.summary ? esc(lastAccuracy.summary) : "";

  const rows = checks.map((c) => {
    if (!c || typeof c !== "object") return "";
    const ic = checkIcon(c.passed);
    return `<div class="rnd-check">
      <div class="rnd-ci ${ic.cls}">${ic.ch}</div>
      <div class="rnd-cbody">
        <div class="rnd-cname">${esc(c.name || "check")}</div>
        <div class="rnd-cdetail">${esc(c.detail || "")}</div>
      </div></div>`;
  }).join("");

  return `<div class="rnd-verdict">
    <div class="rnd-vhead">
      <span class="rnd-badge ${v}">${esc(label)}</span>
      ${score != null ? `<span class="rnd-score">${Math.round(score * 100)}%</span>` : ""}
      ${subject ? `<span class="rnd-subject">${subject}</span>` : ""}
    </div>
    ${summary ? `<div class="rnd-vsum">${summary}</div>` : ""}
    ${rows ? `<div class="rnd-checks">${rows}</div>` : ""}
  </div>`;
}

function renderCode() {
  if (!lastCode || typeof lastCode !== "object") return "";
  const code = String(lastCode.code || "");
  const stdout = String(lastCode.stdout || "");
  const stderr = String(lastCode.stderr || "");
  const flagged = !!lastCode.flagged;
  const ok = !!lastCode.ok;
  let stat = flagged ? { cls: "flag", txt: "FLAGGED · NOT RUN" }
    : ok ? { cls: "ok", txt: "RAN · EXIT 0" }
    : { cls: "bad", txt: "ERROR" };
  const lang = esc((lastCode.language || "python").toUpperCase());

  let out = "";
  if (flagged) {
    const reasons = Array.isArray(lastCode.reasons) ? lastCode.reasons.join("; ") : "";
    out = `<div class="rnd-olabel">WHY NOT RUN</div><pre class="rnd-out err">${esc(reasons || "flagged as unsafe to execute")}</pre>`;
  } else if (stdout) {
    out = `<div class="rnd-olabel">STDOUT</div><pre class="rnd-out">${esc(stdout)}</pre>`;
  } else if (stderr) {
    out = `<div class="rnd-olabel">STDERR</div><pre class="rnd-out err">${esc(stderr)}</pre>`;
  } else if (ok) {
    out = `<div class="rnd-olabel">STDOUT</div><pre class="rnd-out">(no output)</pre>`;
  }

  return `<div class="rnd-code">
    <div class="rnd-ck">CODE · ${lang}<span class="rnd-cstat ${stat.cls}">${esc(stat.txt)}</span></div>
    ${code ? `<pre class="rnd-src">${esc(code)}</pre>` : ""}
    ${out}
  </div>`;
}

function renderBody() {
  if (!body) return;
  renderMode();
  renderLog();
  const scroll = body.querySelector('[data-f="scroll"]');
  if (!scroll) return;
  const parts = [renderVerdict(), renderCode()].filter(Boolean);
  if (!parts.length && !activity.length) {
    scroll.innerHTML = `<div class="rnd-empty">Ask JARVIS to build, test, simulate, or code — R&amp;D mode routes it, shows a hologram, and verifies the result.</div>`;
    return;
  }
  scroll.innerHTML = parts.join("");
}

/* ---------------- bus wiring ---------------- */
JBus.on("rnd.state", (d) => {
  if (!d || typeof d !== "object") return;
  modeState = { active: !!d.active, focus: String(d.focus || "") };
  renderMode();
});

JBus.on("rnd.dispatch", (d) => {
  if (!d || typeof d !== "object") return;
  const kind = KIND_LABEL[d.kind] || String(d.kind || "analysis").toUpperCase();
  logLine(`ROUTED → ${kind}`, "act");
  if (d.kind === "chemistry" || d.kind === "structure") busyLine("building molecular structure…");
  else if (d.kind === "materials" || d.kind === "physics" || d.kind === "analysis") busyLine("running the calculators…");
  else if (d.kind === "simulation") busyLine("running the making-simulation…");
  else if (d.kind === "code") busyLine("writing and running code…");
});

JBus.on("molsim.show", (d) => {
  const n = d && Array.isArray(d.atoms) ? d.atoms.length : 0;
  logLine(`HOLOGRAM · projected structure${n ? ` (${n} atoms)` : ""}`);
});

JBus.on("research.result", () => { busyLine("checking accuracy…"); });
JBus.on("simulation.result", () => { busyLine("checking accuracy…"); });

JBus.on("code.result", (d) => {
  if (!d || typeof d !== "object") return;
  lastCode = d;
  const state = d.flagged ? "flagged (not run)" : d.ok ? "ran cleanly" : "errored";
  logLine(`CODE · ${state}`);
  busyLine("checking accuracy…");
  renderBody();
});

JBus.on("rnd.accuracy", (d) => {
  if (!d || typeof d !== "object") return;
  lastAccuracy = d;
  const verdict = String(d.verdict || "unverified").toUpperCase();
  logLine(`ACCURACY · ${verdict}${typeof d.score === "number" ? ` (${Math.round(d.score * 100)}%)` : ""}`, "act");
  renderBody();
});

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "rnd",
  title: "R&D",
  icon: "⚛",
  order: 5,
  size: [760, 640],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="rnd-wrap">
      <div class="rnd-bar">
        <input class="rnd-input" data-f="input" type="text" spellcheck="false"
          placeholder="Build, test, simulate, or code — R&D mode handles it…" />
        <button class="holo-btn" data-f="run">RUN</button>
      </div>
      <div class="rnd-mode" data-f="mode"><span class="rnd-dot"></span>R&amp;D MODE IDLE</div>
      <div class="rnd-chips" data-f="chips">${
        EXAMPLES.map((q) => `<span class="rnd-chip" title="${esc(q)}">${esc(q)}</span>`).join("")
      }</div>
      <div class="rnd-log" data-f="log" style="display:none;"></div>
      <div class="rnd-scroll" data-f="scroll"></div>
    </div>`;

    const input = el.querySelector('[data-f="input"]');
    const runBtn = el.querySelector('[data-f="run"]');
    if (runBtn) runBtn.addEventListener("click", () => runQuery(input ? input.value : ""));
    if (input) input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); runQuery(input.value); }
    });
    el.querySelectorAll(".rnd-chip").forEach((chip, i) => {
      chip.addEventListener("click", () => runQuery(EXAMPLES[i]));
    });

    renderMode();
    renderBody();
  },
  onClose() {
    body = null;
  },
});
