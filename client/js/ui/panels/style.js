// STYLE panel — the Neel writing-style clone manager (master plan Phase 25).
// Drives server/style_clone.py over the bus: publishes "style.command"
// {action: list|add_sample|delete_sample|analyze|feedback} and renders
// "style.state" {profile, samples, feedback_count, error?}.
// Defensive throughout — malformed payloads render a note, never a blank panel.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ------------------------------------------------------------ constants */

const KINDS = ["essay", "email", "message", "notes", "technical"];
const BAR_ROWS = [
  ["em_dash", "EM-DASH"],
  ["semicolon", "SEMICOLON"],
  ["parenthetical", "PARENTHETICAL"],
  ["exclamation", "EXCLAMATION"],
  ["contractions", "CONTRACTIONS"],
];
const SIGNALS = [
  ["MORE LIKE ME", "more like me"],
  ["LESS FORMAL", "less formal"],
  ["TOO ROBOTIC", "too robotic"],
];

/* ------------------------------------------------------------ state */

const state = { last: null }; // last style.state payload
let refs = null;              // live element refs while mounted, else null
let flashTimer = 0;

/* ------------------------------------------------------------ helpers */

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function str(v) {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
function trunc(s, n) {
  s = str(s);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/* ------------------------------------------------------------ styles */

const CSS = `
.sty-root{display:flex;flex-direction:column;height:100%;min-height:0;}
.sty-scroll{flex:1;min-height:0;overflow-y:auto;padding-bottom:6px;}
.sty-pad{padding:10px 12px;}
.sty-foot{flex-shrink:0;padding:7px 12px;border-top:1px solid rgba(77,232,255,0.14);font-size:9px;letter-spacing:1.5px;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.sty-note{padding:9px 11px;border:1px solid var(--a-border);border-left:2px solid var(--cyan-400);border-radius:5px;font-size:9.5px;letter-spacing:1px;line-height:1.7;color:var(--text-dim);}
.sty-note.warn{border-left-color:var(--amber);color:var(--amber);}
.sty-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:10px;}
.sty-stat{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border:1px solid rgba(77,232,255,0.16);border-radius:4px;background:var(--a-faint);}
.sty-stat-k{font-size:7.5px;letter-spacing:1.5px;color:var(--text-dim);}
.sty-stat-v{font-size:12px;letter-spacing:1px;color:var(--cyan-300);}
.sty-bars-title{font-size:8.5px;letter-spacing:2px;color:var(--text-dim);margin:10px 0 6px;}
.sty-bar-row{display:flex;align-items:center;gap:8px;margin-bottom:5px;}
.sty-bar-label{width:96px;flex-shrink:0;font-size:8.5px;letter-spacing:1px;color:var(--text-dim);text-align:right;}
.sty-bar{flex:1;height:7px;border-radius:3px;background:rgba(77,232,255,0.07);overflow:hidden;}
.sty-bar-fill{height:100%;border-radius:3px;background:linear-gradient(90deg,var(--cyan-600),var(--cyan-400));box-shadow:0 0 8px var(--a-glow);transition:width 0.5s var(--ease-holo);}
.sty-bar-val{width:36px;flex-shrink:0;font-size:9px;color:var(--cyan-300);}
.sty-chip-row{display:flex;flex-wrap:wrap;gap:5px;}
.sty-chip{padding:2px 9px;border:1px solid var(--a-border);border-radius:10px;background:var(--a-fill);color:var(--cyan-300);font-family:var(--f-mono);font-size:9.5px;letter-spacing:1px;}
.sty-chip.alt{border-color:rgba(127,180,201,0.3);background:transparent;color:var(--text);}
.sty-sample{display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid rgba(77,232,255,0.14);border-radius:4px;margin-bottom:6px;background:rgba(4,16,31,0.35);}
.sty-kind-badge{flex-shrink:0;padding:2px 7px;border:1px solid var(--a-border);border-radius:3px;font-size:7.5px;letter-spacing:1.5px;color:var(--cyan-400);background:var(--a-faint);}
.sty-preview{flex:1;min-width:0;font-size:12.5px;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:text;}
.sty-del{flex-shrink:0;width:20px;height:20px;border:1px solid rgba(255,93,108,0.35);border-radius:3px;background:transparent;color:var(--red);font-family:var(--f-mono);font-size:10px;line-height:1;cursor:pointer;transition:0.2s;}
.sty-del:hover{background:rgba(255,93,108,0.12);box-shadow:0 0 8px rgba(255,93,108,0.25);}
.sty-fbcount{font-size:9px;letter-spacing:2px;color:var(--text-dim);padding-top:0;}
.sty-add{display:flex;flex-direction:column;gap:8px;}
.sty-add-row{display:flex;gap:8px;align-items:center;}
.sty-kind{flex:1;height:30px;padding:0 8px;background:rgba(2,10,20,0.72);border:1px solid var(--a-border);border-radius:4px;color:var(--cyan-300);font-family:var(--f-mono);font-size:10px;letter-spacing:1.5px;outline:none;cursor:pointer;}
.sty-kind option{background:#04101f;color:#d8f4ff;}
.sty-text{width:100%;padding:9px 11px;background:rgba(2,10,20,0.72);border:1px solid var(--a-border);border-radius:4px;color:var(--text);font-family:var(--f-ui);font-size:14px;line-height:1.5;outline:none;resize:vertical;min-height:86px;}
.sty-text:focus{border-color:var(--cyan-400);box-shadow:0 0 12px rgba(77,232,255,0.14);}
.sty-text.err{border-color:var(--red);box-shadow:0 0 10px rgba(255,93,108,0.3);}
.sty-flash{flex:1;min-width:0;font-size:8.5px;letter-spacing:1.5px;color:var(--green);opacity:0;transition:opacity 0.3s;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.sty-flash.show{opacity:1;}
.sty-feedback{display:flex;gap:7px;flex-wrap:wrap;}
.sty-feedback .holo-btn{flex:1;font-size:9px;letter-spacing:1.5px;padding:6px 4px;white-space:nowrap;text-align:center;}
.sty-shim{height:11px;border-radius:3px;margin-bottom:8px;background:linear-gradient(90deg,var(--a-faint) 25%,var(--a-fill) 50%,var(--a-faint) 75%);background-size:200% 100%;animation:sty-shim 1.1s linear infinite;}
@keyframes sty-shim{to{background-position:-200% 0;}}
`;

function injectCss() {
  if (document.getElementById("style-panel-css")) return;
  const el = document.createElement("style");
  el.id = "style-panel-css";
  el.textContent = CSS;
  document.head.appendChild(el);
}

/* ------------------------------------------------------------ feedback UI */

function flash(msg) {
  if (!refs) return;
  clearTimeout(flashTimer);
  refs.flash.textContent = msg;
  refs.flash.classList.add("show");
  flashTimer = setTimeout(() => {
    if (refs) refs.flash.classList.remove("show");
  }, 2600);
}

/* ------------------------------------------------------------ renderers */

function renderLinking() {
  if (!refs) return;
  refs.profile.innerHTML = `
    <div class="sty-note mono">LINKING STYLE CORE…</div>
    <div style="margin-top:9px">
      <div class="sty-shim" style="width:82%"></div>
      <div class="sty-shim" style="width:60%"></div>
      <div class="sty-shim" style="width:71%"></div>
    </div>`;
  refs.samples.innerHTML = `
    <div class="sty-shim" style="width:100%"></div>
    <div class="sty-shim" style="width:88%"></div>`;
  refs.fbcount.textContent = "";
}

function renderProfile(profile, error) {
  const el = refs.profile;
  if (error) {
    el.innerHTML = `<div class="sty-note warn mono">STYLE CORE UNAVAILABLE — ${esc(str(error).toUpperCase())}</div>`;
    return;
  }
  const p = profile && typeof profile === "object" ? profile : null;
  if (!p || !Object.keys(p).length) {
    el.innerHTML = `
      <div class="sty-note mono">NO PROFILE YET — feed the vault below with
      real writing, then RE-ANALYZE. The clone learns sentence rhythm,
      punctuation habits, and vocabulary from every sample.</div>`;
    return;
  }
  const p1000 = p.per_1000_words && typeof p.per_1000_words === "object"
    ? p.per_1000_words : {};
  const vals = BAR_ROWS.map(([k]) => num(p1000[k]));
  const max = Math.max(1, ...vals);
  const stats = [
    ["AVG SENTENCE", `${num(p.avg_sentence_words)} W`],
    ["VARIANCE", `${num(p.sentence_length_variance)}`],
    ["PARAGRAPH", `${num(p.avg_paragraph_sentences)} S`],
    ["QUESTION RATE", `${Math.round(num(p.question_rate) * 100)}%`],
    ["CORPUS", `${num(p.total_words)} W`],
    ["SAMPLES", `${num(p.samples)}`],
  ];
  const bars = BAR_ROWS.map(([, label], i) => {
    const pct = vals[i] > 0
      ? Math.max(3, Math.round((vals[i] / max) * 100))
      : 0;
    return `
      <div class="sty-bar-row">
        <span class="sty-bar-label mono">${label}</span>
        <div class="sty-bar"><div class="sty-bar-fill" style="width:${pct}%"></div></div>
        <span class="sty-bar-val mono">${vals[i]}</span>
      </div>`;
  }).join("");
  const chips = (list, cls) => (Array.isArray(list) ? list : [])
    .slice(0, 12)
    .map((w) => `<span class="sty-chip${cls ? " " + cls : ""}">${esc(str(w))}</span>`)
    .join("");
  const transitions = chips(p.transitions, "");
  const distinct = chips(p.distinctive_words, "alt");

  el.innerHTML = `
    <div class="sty-stats">
      ${stats.map(([k, v]) => `
        <div class="sty-stat">
          <span class="sty-stat-k mono">${k}</span>
          <span class="sty-stat-v mono">${esc(v)}</span>
        </div>`).join("")}
    </div>
    <div class="sty-bars-title mono">PUNCTUATION · PER 1000 WORDS</div>
    ${bars}
    ${transitions ? `<div class="sty-bars-title mono">TRANSITIONS</div><div class="sty-chip-row">${transitions}</div>` : ""}
    ${distinct ? `<div class="sty-bars-title mono">DISTINCTIVE VOCABULARY</div><div class="sty-chip-row">${distinct}</div>` : ""}`;
}

function renderSamples(samples) {
  const el = refs.samples;
  const list = Array.isArray(samples) ? samples : [];
  refs.samplesLabel.textContent = `SAMPLE VAULT · ${list.length}`;
  if (!list.length) {
    el.innerHTML = `<div class="sty-note mono">VAULT EMPTY — add the first sample below.</div>`;
    return;
  }
  el.replaceChildren();
  list.forEach((s) => {
    if (!s || typeof s !== "object") return;
    const row = document.createElement("div");
    row.className = "sty-sample";
    const kind = str(s.kind).toLowerCase();
    const badge = document.createElement("span");
    badge.className = "sty-kind-badge mono";
    badge.textContent = (KINDS.includes(kind) ? kind : "notes").toUpperCase();
    const prev = document.createElement("span");
    prev.className = "sty-preview";
    prev.textContent = trunc(str(s.preview), 90) || "(empty sample)";
    prev.title = str(s.preview);
    const del = document.createElement("button");
    del.className = "sty-del";
    del.textContent = "✕";
    del.title = "Delete sample";
    del.onclick = () => {
      JBus.send("style.command", { action: "delete_sample", id: s.id });
      flash("SAMPLE DELETED — RE-PROFILING");
    };
    row.append(badge, prev, del);
    el.appendChild(row);
  });
}

function renderState(d) {
  if (!refs) return;
  d = d && typeof d === "object" ? d : {};
  renderProfile(d.profile, d.error);
  renderSamples(d.samples);
  refs.fbcount.textContent = `FEEDBACK SIGNALS BANKED · ${num(d.feedback_count)}`;
}

/* ------------------------------------------------------------ bus */

JBus.on("style.state", (d) => {
  state.last = d && typeof d === "object" ? d : {};
  if (!refs) return; // panel closed — payload kept for next open
  try {
    renderState(state.last);
  } catch (e) {
    console.error("[style] render failed", e);
    refs.profile.innerHTML =
      `<div class="sty-note warn mono">STATE ARRIVED GARBLED — RE-ANALYZE TO REFRESH.</div>`;
  }
});

/* ------------------------------------------------------------ mount */

function mount(bodyEl) {
  injectCss();
  bodyEl.innerHTML = `
    <div class="sty-root">
      <div class="sty-scroll">
        <div class="section-label">STYLE PROFILE</div>
        <div class="sty-profile sty-pad"></div>
        <div class="section-label sty-samples-label">SAMPLE VAULT</div>
        <div class="sty-samples sty-pad"></div>
        <div class="sty-fbcount mono sty-pad"></div>
        <div class="section-label">ADD SAMPLE</div>
        <div class="sty-add sty-pad">
          <div class="sty-add-row">
            <select class="sty-kind">
              ${KINDS.map((k) => `<option value="${k}">${k.toUpperCase()}</option>`).join("")}
            </select>
            <button class="holo-btn sty-analyze">RE-ANALYZE</button>
          </div>
          <textarea class="sty-text" rows="5" spellcheck="false"
            placeholder="Paste a real piece of Neel's writing — the more, the truer the clone."></textarea>
          <div class="sty-add-row">
            <button class="holo-btn sty-addbtn">ADD TO VAULT</button>
            <span class="sty-flash mono"></span>
          </div>
        </div>
        <div class="section-label">TUNE THE CLONE</div>
        <div class="sty-feedback sty-pad"></div>
      </div>
      <div class="sty-foot mono">ASK JARVIS — “Write like Neel: &lt;anything&gt;”</div>
    </div>`;
  refs = {
    profile: bodyEl.querySelector(".sty-profile"),
    samples: bodyEl.querySelector(".sty-samples"),
    samplesLabel: bodyEl.querySelector(".sty-samples-label"),
    fbcount: bodyEl.querySelector(".sty-fbcount"),
    kind: bodyEl.querySelector(".sty-kind"),
    text: bodyEl.querySelector(".sty-text"),
    flash: bodyEl.querySelector(".sty-flash"),
    feedback: bodyEl.querySelector(".sty-feedback"),
  };

  bodyEl.querySelector(".sty-addbtn").onclick = () => {
    const text = refs.text.value.trim();
    if (!text) {
      refs.text.classList.add("err");
      setTimeout(() => { if (refs) refs.text.classList.remove("err"); }, 700);
      refs.text.focus();
      return;
    }
    const kind = KINDS.includes(refs.kind.value) ? refs.kind.value : "notes";
    JBus.send("style.command", { action: "add_sample", kind, text });
    refs.text.value = "";
    flash("SAMPLE ADDED — PROFILE UPDATING");
  };

  bodyEl.querySelector(".sty-analyze").onclick = () => {
    JBus.send("style.command", { action: "analyze" });
    flash("RE-PROFILING THE VAULT");
  };

  SIGNALS.forEach(([label, signal]) => {
    const b = document.createElement("button");
    b.className = "holo-btn";
    b.textContent = label;
    b.onclick = () => {
      JBus.send("style.command", { action: "feedback", signal });
      flash(`SIGNAL SENT — ${signal.toUpperCase()}`);
    };
    refs.feedback.appendChild(b);
  });

  if (state.last) {
    try { renderState(state.last); } catch { renderLinking(); }
  } else {
    renderLinking();
  }
}

Panels.register({
  id: "style",
  title: "STYLE",
  icon: "✍",
  order: 7,
  size: [520, 540],
  mount,
  onOpen() {
    // Refresh the vault + profile every time the panel is surfaced.
    JBus.send("style.command", { action: "list" });
  },
  onClose() {
    clearTimeout(flashTimer);
    refs = null;
  },
});
