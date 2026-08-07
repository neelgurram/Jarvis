// TUTOR panel — the Study Tutor surface (master plan Phase 20).
// Drives server/tutor.py over the bus: publishes "tutor.command"
// {action, topic, depth, goal} and renders "tutor.content" by kind:
// explanation | socratic | quiz | quiz_result | review | plan.
// Defensive throughout — malformed payloads render a note, never a blank panel.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ------------------------------------------------------------ constants */

const DEPTHS = [
  { v: 1, label: "BRIEF" },
  { v: 2, label: "STANDARD" },
  { v: 3, label: "DEEP" },
];
const ACTIONS = ["EXPLAIN", "SOCRATIC", "QUIZ", "REVIEW", "PLAN"];
const EXAMPLES = ["quantum tunneling", "the Krebs cycle"];
const PLAN_KEY = "jarvis.tutor.plan::";
const LOADING_TIMEOUT = 25000;

/* ------------------------------------------------------------ state */

const state = {
  depth: 2,      // 1 BRIEF | 2 STANDARD | 3 DEEP
  log: [],       // session strip entries, newest first
  last: null,    // last tutor.content payload (survives close/reopen)
  quiz: null,    // { topic, total, answered, correct, done }
};

let refs = null;     // live element refs while mounted, else null
let loadTimer = 0;

/* ------------------------------------------------------------ helpers */

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function str(v) {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}
function clampInt(v, lo, hi, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}
function trunc(s, n) {
  s = str(s);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
function loadPlanState(goal) {
  try {
    const raw = localStorage.getItem(PLAN_KEY + goal.toLowerCase());
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function savePlanState(goal, map) {
  try {
    localStorage.setItem(PLAN_KEY + goal.toLowerCase(), JSON.stringify(map));
  } catch {
    /* storage full or blocked — checklist still works for this session */
  }
}

/* ------------------------------------------------------------ styles */

const CSS = `
.tut-root{display:flex;flex-direction:column;height:100%;min-height:0;}
.tut-head{flex-shrink:0;display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid rgba(77,232,255,0.14);}
.tut-row{display:flex;gap:8px;}
.tut-topic-input{flex:1;min-width:0;height:32px;padding:0 10px;background:rgba(2,10,20,0.72);border:1px solid var(--a-border);border-radius:4px;color:var(--text);font-family:var(--f-ui);font-size:14.5px;outline:none;transition:0.2s;}
.tut-topic-input:focus{border-color:var(--cyan-400);box-shadow:0 0 12px rgba(77,232,255,0.16);}
.tut-topic-input.err{border-color:var(--red);box-shadow:0 0 10px rgba(255,93,108,0.3);}
.tut-seg{display:flex;flex-shrink:0;border:1px solid var(--a-border);border-radius:4px;overflow:hidden;}
.tut-seg button{padding:0 9px;background:transparent;border:none;border-right:1px solid var(--a-border);color:var(--text-dim);font-family:var(--f-mono);font-size:8.5px;letter-spacing:1.5px;cursor:pointer;transition:0.2s;}
.tut-seg button:last-child{border-right:none;}
.tut-seg button.on{background:var(--a-fill);color:var(--cyan-400);text-shadow:0 0 8px var(--a-glow);}
.tut-actions{display:flex;gap:6px;}
.tut-actions .holo-btn{flex:1;padding:5px 2px;font-size:9.5px;letter-spacing:1.5px;text-align:center;}
.tut-content{flex:1;min-height:0;overflow-y:auto;padding:12px;}
.tut-strip{flex-shrink:0;padding:6px 12px;border-top:1px solid rgba(77,232,255,0.14);font-size:8.5px;letter-spacing:1px;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.tut-view{display:flex;flex-direction:column;gap:10px;}
.tut-topic-head{display:flex;align-items:center;gap:9px;flex-wrap:wrap;}
.tut-topic-name{font-family:var(--f-display);font-size:12.5px;letter-spacing:2.5px;color:var(--cyan-300);text-shadow:0 0 10px rgba(77,232,255,0.3);}
.tut-para{font-size:14.5px;line-height:1.55;color:var(--text);user-select:text;}
.tut-para.dim{color:var(--text-dim);}
.tut-deeper{align-self:flex-start;}
.tut-q-card{padding:12px 14px;border:1px solid var(--a-border);border-left:2px solid var(--cyan-400);border-radius:5px;background:var(--a-faint);font-size:15px;line-height:1.5;user-select:text;}
.tut-answer{width:100%;padding:9px 11px;background:rgba(2,10,20,0.72);border:1px solid var(--a-border);border-radius:4px;color:var(--text);font-family:var(--f-ui);font-size:14.5px;line-height:1.5;outline:none;resize:vertical;}
.tut-answer:focus{border-color:var(--cyan-400);}
.tut-answer.err{border-color:var(--red);}
.tut-card{border:1px solid rgba(77,232,255,0.18);border-radius:6px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;background:rgba(4,16,31,0.4);}
.tut-card-q{font-size:14.5px;line-height:1.45;user-select:text;}
.tut-choice{text-align:left;padding:6px 10px;background:transparent;border:1px solid var(--a-border);border-radius:4px;color:var(--text);font-family:var(--f-ui);font-size:13.5px;cursor:pointer;transition:0.15s;}
.tut-choice:hover{border-color:var(--cyan-400);}
.tut-card.locked .tut-choice{cursor:default;opacity:0.7;}
.tut-card.locked .tut-choice:hover{border-color:var(--a-border);}
.tut-choice.correct{border-color:var(--green) !important;color:var(--green);background:rgba(88,255,177,0.08);opacity:1 !important;}
.tut-choice.wrong{border-color:var(--red) !important;color:var(--red);background:rgba(255,93,108,0.08);opacity:1 !important;}
.tut-why{display:none;font-size:10px;letter-spacing:0.5px;line-height:1.5;user-select:text;}
.tut-why.show{display:block;}
.tut-why.good{color:var(--green);}
.tut-why.bad{color:var(--red);}
.tut-score{padding:7px 11px;border:1px solid var(--a-border);border-radius:4px;font-size:10.5px;letter-spacing:2px;color:var(--cyan-400);background:var(--a-faint);}
.tut-score.good{color:var(--green);border-color:rgba(88,255,177,0.4);}
.tut-score.bad{color:var(--amber);border-color:rgba(255,184,77,0.4);}
.tut-chip-row{display:flex;flex-wrap:wrap;gap:7px;}
.tut-chip{padding:4px 11px;background:var(--a-fill);border:1px solid var(--a-border);border-radius:12px;color:var(--cyan-300);font-family:var(--f-mono);font-size:10px;letter-spacing:1px;cursor:pointer;transition:0.2s;}
.tut-chip:hover{border-color:var(--cyan-400);box-shadow:0 0 10px rgba(77,232,255,0.2);}
.tut-plan{display:flex;flex-direction:column;gap:7px;}
.tut-plan-item{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border:1px solid rgba(77,232,255,0.16);border-radius:5px;cursor:pointer;background:rgba(4,16,31,0.35);}
.tut-plan-item input{accent-color:var(--cyan-400);margin-top:2px;}
.tut-plan-num{color:var(--cyan-500);font-size:10px;margin-top:2px;}
.tut-plan-text{flex:1;font-size:14px;line-height:1.45;user-select:text;}
.tut-plan-item.done .tut-plan-text{color:var(--text-dim);text-decoration:line-through;}
.tut-note{padding:10px 12px;border:1px solid var(--a-border);border-left:2px solid var(--cyan-400);border-radius:5px;font-size:10.5px;letter-spacing:1px;line-height:1.6;color:var(--text-dim);}
.tut-note.warn{border-left-color:var(--amber);color:var(--amber);}
.tut-empty{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;padding:34px 22px;}
.tut-empty-glyph{font-size:26px;color:var(--cyan-400);text-shadow:0 0 16px var(--a-glow);animation:pulse-glow 2.6s ease-in-out infinite;}
.tut-empty-title{font-family:var(--f-display);font-size:11px;letter-spacing:4px;color:var(--cyan-400);}
.tut-empty .tut-chip-row{justify-content:center;}
.tut-shimmer{display:flex;flex-direction:column;gap:11px;padding:6px 2px;}
.tut-shim-label{font-size:9px;letter-spacing:2px;color:var(--cyan-500);}
.tut-shim-bar{height:11px;border-radius:3px;background:linear-gradient(90deg,var(--a-faint) 25%,var(--a-fill) 50%,var(--a-faint) 75%);background-size:200% 100%;animation:tut-shim 1.1s linear infinite;}
@keyframes tut-shim{to{background-position:-200% 0;}}
`;

function injectCss() {
  if (document.getElementById("tutor-panel-css")) return;
  const el = document.createElement("style");
  el.id = "tutor-panel-css";
  el.textContent = CSS;
  document.head.appendChild(el);
}

/* ------------------------------------------------------------ commands */

function flashEl(el) {
  if (!el) return;
  el.classList.add("err");
  setTimeout(() => el.classList.remove("err"), 700);
}

function sendAction(action) {
  if (!refs) return;
  const topic = refs.topic.value.trim();
  if (!topic && action !== "REVIEW") {
    flashEl(refs.topic);
    refs.topic.focus();
    return;
  }
  JBus.send("tutor.command", {
    action: action.toLowerCase(),
    topic,
    depth: state.depth,
    goal: topic,
  });
  pushLog(action, topic);
  setLoading(action);
}

function pushLog(action, topic) {
  const t = new Date();
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  state.log.unshift(`${hh}:${mm} ${action}${topic ? " " + trunc(topic, 16) : ""}`);
  state.log = state.log.slice(0, 8);
  renderStrip();
}

function renderStrip() {
  if (!refs) return;
  refs.strip.textContent = state.log.length
    ? "LAST — " + state.log.join("  ·  ")
    : "SESSION — NO ACTIONS YET";
}

function setLoading(action) {
  if (!refs) return;
  clearTimeout(loadTimer);
  refs.content.innerHTML = `
    <div class="tut-shimmer">
      <div class="tut-shim-label mono">AWAITING ${esc(action)} RESPONSE ▮</div>
      <div class="tut-shim-bar" style="width:88%"></div>
      <div class="tut-shim-bar" style="width:64%"></div>
      <div class="tut-shim-bar" style="width:76%"></div>
    </div>`;
  loadTimer = setTimeout(() => {
    renderNote("No response from the tutor core yet, sir. Check the link and try again.", "warn");
  }, LOADING_TIMEOUT);
}

/* ------------------------------------------------------------ renderers */

function renderNote(msg, tone = "") {
  if (!refs) return;
  refs.content.innerHTML =
    `<div class="tut-note mono${tone === "warn" ? " warn" : ""}">${esc(msg)}</div>`;
}

function renderEmpty() {
  if (!refs) return;
  const wrap = document.createElement("div");
  wrap.className = "tut-empty";
  wrap.innerHTML = `
    <div class="tut-empty-glyph">✦</div>
    <div class="tut-empty-title">STUDY TUTOR STANDING BY</div>
    <p class="tut-para dim">Enter a topic, set the depth, and choose an action.
    Explain teaches, Socratic questions, Quiz tests, Review resurfaces weak
    spots, and Plan builds a checklist toward a goal.</p>
    <div class="tut-chip-row"></div>`;
  const row = wrap.querySelector(".tut-chip-row");
  EXAMPLES.forEach((t) => {
    const c = document.createElement("button");
    c.className = "tut-chip";
    c.textContent = t;
    c.onclick = () => {
      if (refs) { refs.topic.value = t; refs.topic.focus(); }
    };
    row.appendChild(c);
  });
  refs.content.replaceChildren(wrap);
}

function renderExplanation(d) {
  const topic = str(d.topic).trim() || "UNTITLED TOPIC";
  const depth = clampInt(d.depth, 1, 3, 1);
  const text = str(d.text).trim();
  const paras = text ? text.split(/\n+/).map((p) => p.trim()).filter(Boolean) : [];
  const label = (DEPTHS.find((x) => x.v === depth) || DEPTHS[0]).label;

  const wrap = document.createElement("div");
  wrap.className = "tut-view";
  wrap.innerHTML = `
    <div class="tut-topic-head">
      <span class="tut-topic-name">${esc(topic)}</span>
      <span class="chip">${label}</span>
    </div>
    ${paras.map((p) => `<p class="tut-para">${esc(p)}</p>`).join("")
      || `<p class="tut-para dim">No explanation text arrived, sir.</p>`}`;

  if (depth < 3) {
    const btn = document.createElement("button");
    btn.className = "holo-btn tut-deeper";
    btn.textContent = "GO DEEPER ▾";
    btn.onclick = () => {
      state.depth = Math.min(3, depth + 1);
      syncSeg();
      if (refs) refs.topic.value = topic;
      JBus.send("tutor.command", {
        action: "explain", topic, depth: state.depth, goal: topic,
      });
      pushLog("DEEPER", topic);
      setLoading("EXPLAIN");
    };
    wrap.appendChild(btn);
  }
  refs.content.replaceChildren(wrap);
}

function renderSocratic(d) {
  const topic = str(d.topic).trim();
  const question = str(d.question).trim()
    || "What do you already understand about this, sir?";

  const wrap = document.createElement("div");
  wrap.className = "tut-view";
  wrap.innerHTML = `
    <div class="tut-topic-head">
      <span class="tut-topic-name">${esc(topic || "SOCRATIC")}</span>
      <span class="chip">SOCRATIC</span>
    </div>
    <div class="tut-q-card">${esc(question)}</div>
    <textarea class="tut-answer" rows="4" spellcheck="false"
      placeholder="Reason it out here…"></textarea>`;

  const submit = document.createElement("button");
  submit.className = "holo-btn tut-deeper";
  submit.textContent = "SUBMIT ANSWER";
  submit.onclick = () => {
    const ta = wrap.querySelector(".tut-answer");
    const answer = ta ? ta.value.trim() : "";
    if (!answer) { flashEl(ta); return; }
    JBus.send("tutor.command", { action: "socratic_answer", topic, answer });
    pushLog("ANSWER", topic);
    setLoading("SOCRATIC");
  };
  wrap.appendChild(submit);
  refs.content.replaceChildren(wrap);
}

function renderQuiz(d) {
  const topic = str(d.topic).trim();
  const questions = [];
  (Array.isArray(d.questions) ? d.questions : []).forEach((item) => {
    if (!item || typeof item !== "object") return;
    const q = str(item.q).trim();
    const choices = (Array.isArray(item.choices) ? item.choices : [])
      .slice(0, 4).map((c) => str(c));
    if (!q || choices.length < 2) return;
    questions.push({
      q,
      choices,
      answer: clampInt(item.answer, 0, choices.length - 1, 0),
      why: str(item.why).trim(),
    });
  });
  if (!questions.length) {
    renderNote("The quiz arrived empty, sir. Try issuing it again.", "warn");
    return;
  }
  state.quiz = { topic, total: questions.length, answered: 0, correct: 0, done: false };

  const wrap = document.createElement("div");
  wrap.className = "tut-view";
  wrap.innerHTML = `
    <div class="tut-topic-head">
      <span class="tut-topic-name">${esc(topic || "QUIZ")}</span>
      <span class="chip">QUIZ · ${questions.length}Q</span>
    </div>`;

  const score = document.createElement("div");
  score.className = "tut-score mono";
  score.textContent = `ANSWERED 0/${questions.length}`;

  questions.forEach((qq, qi) => {
    const card = document.createElement("div");
    card.className = "tut-card";
    const head = document.createElement("div");
    head.className = "tut-card-q";
    head.textContent = `${qi + 1}. ${qq.q}`;
    card.appendChild(head);
    const why = document.createElement("div");
    why.className = "tut-why mono";
    let locked = false;

    qq.choices.forEach((choice, ci) => {
      const b = document.createElement("button");
      b.className = "tut-choice";
      b.textContent = `${"ABCD"[ci] || String(ci + 1)} · ${choice}`;
      b.onclick = () => {
        if (locked || !state.quiz) return;
        locked = true;
        card.classList.add("locked");
        const right = ci === qq.answer;
        b.classList.add(right ? "correct" : "wrong");
        if (!right) {
          const btns = card.querySelectorAll(".tut-choice");
          if (btns[qq.answer]) btns[qq.answer].classList.add("correct");
        }
        why.textContent = (right ? "CORRECT — " : "INCORRECT — ") + (qq.why || "noted.");
        why.classList.add("show", right ? "good" : "bad");
        state.quiz.answered += 1;
        if (right) state.quiz.correct += 1;
        score.textContent = `ANSWERED ${state.quiz.answered}/${state.quiz.total}`;
        if (state.quiz.answered >= state.quiz.total) {
          state.quiz.done = true;
          const ratio = state.quiz.correct / state.quiz.total;
          score.textContent = `SCORE ${state.quiz.correct}/${state.quiz.total}`;
          score.classList.add(ratio >= 0.7 ? "good" : "bad");
          JBus.send("tutor.command", {
            action: "quiz_result",
            topic,
            correct: state.quiz.correct,
            total: state.quiz.total,
          });
          pushLog("SCORE", `${state.quiz.correct}/${state.quiz.total}`);
        }
      };
      card.appendChild(b);
    });
    card.appendChild(why);
    wrap.appendChild(card);
  });

  wrap.appendChild(score);
  refs.content.replaceChildren(wrap);
}

function renderQuizResult(d) {
  const topic = str(d.topic).trim();
  const correct = clampInt(d.correct, 0, 9999, 0);
  const total = clampInt(d.total, 0, 9999, 0);
  const struggled = str(d.status).toLowerCase() === "struggled";
  const line = `SCORE ${correct}/${total}`
    + (total ? ` — ${struggled ? "MARKED FOR REVIEW" : "LOGGED TO STUDY MEMORY"}` : "");

  // If the just-completed quiz is still on screen, update its strip in place
  // instead of wiping the graded answers.
  const strip = refs.content.querySelector(".tut-score");
  if (strip && state.quiz && state.quiz.done && state.quiz.topic === topic) {
    strip.textContent = line;
    strip.classList.remove("good", "bad");
    strip.classList.add(struggled ? "bad" : "good");
    return;
  }
  refs.content.innerHTML = `
    <div class="tut-view">
      <div class="tut-topic-head">
        <span class="tut-topic-name">${esc(topic || "QUIZ RESULT")}</span>
        <span class="chip">RESULT</span>
      </div>
      <div class="tut-score mono ${struggled ? "bad" : "good"}">${esc(line)}</div>
    </div>`;
}

function renderReview(d) {
  const topics = (Array.isArray(d.topics) ? d.topics : [])
    .map((t) => str(t).trim()).filter(Boolean).slice(0, 20);

  const wrap = document.createElement("div");
  wrap.className = "tut-view";
  wrap.innerHTML = `
    <div class="tut-topic-head">
      <span class="tut-topic-name">REVIEW QUEUE</span>
      <span class="chip">${topics.length} FLAGGED</span>
    </div>`;
  if (!topics.length) {
    wrap.insertAdjacentHTML("beforeend",
      `<p class="tut-para dim">Nothing outstanding, sir. No struggled topics on record.</p>`);
  } else {
    wrap.insertAdjacentHTML("beforeend",
      `<p class="tut-para dim">Topics you previously struggled with. Tap one to load it, then explain or quiz.</p>`);
    const row = document.createElement("div");
    row.className = "tut-chip-row";
    topics.forEach((t) => {
      const c = document.createElement("button");
      c.className = "tut-chip";
      c.textContent = t;
      c.onclick = () => {
        if (refs) { refs.topic.value = t.slice(0, 140); refs.topic.focus(); }
      };
      row.appendChild(c);
    });
    wrap.appendChild(row);
  }
  refs.content.replaceChildren(wrap);
}

function renderPlan(d) {
  const goal = str(d.goal).trim() || "general study progress";
  const steps = (Array.isArray(d.steps) ? d.steps : [])
    .map((s) => str(s).trim()).filter(Boolean).slice(0, 10);

  const wrap = document.createElement("div");
  wrap.className = "tut-view";
  wrap.innerHTML = `
    <div class="tut-topic-head">
      <span class="tut-topic-name">${esc(goal)}</span>
      <span class="chip">PLAN</span>
    </div>`;
  if (!steps.length) {
    wrap.insertAdjacentHTML("beforeend",
      `<p class="tut-para dim">The plan arrived empty, sir. Try again.</p>`);
    refs.content.replaceChildren(wrap);
    return;
  }
  const saved = loadPlanState(goal);
  const list = document.createElement("div");
  list.className = "tut-plan";
  steps.forEach((text, i) => {
    const row = document.createElement("label");
    row.className = "tut-plan-item";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!saved[i];
    const num = document.createElement("span");
    num.className = "tut-plan-num mono";
    num.textContent = String(i + 1).padStart(2, "0");
    const txt = document.createElement("span");
    txt.className = "tut-plan-text";
    txt.textContent = text;
    if (cb.checked) row.classList.add("done");
    cb.onchange = () => {
      row.classList.toggle("done", cb.checked);
      const cur = loadPlanState(goal);
      cur[i] = cb.checked;
      savePlanState(goal, cur);
    };
    row.append(cb, num, txt);
    list.appendChild(row);
  });
  wrap.appendChild(list);
  refs.content.replaceChildren(wrap);
}

function renderContent(d) {
  const kind = str(d.kind).toLowerCase();
  if (kind === "explanation") renderExplanation(d);
  else if (kind === "socratic") renderSocratic(d);
  else if (kind === "quiz") renderQuiz(d);
  else if (kind === "quiz_result") renderQuizResult(d);
  else if (kind === "review") renderReview(d);
  else if (kind === "plan") renderPlan(d);
  else renderNote(`Unrecognized tutor transmission${kind ? ` — kind "${kind}"` : ""}.`, "warn");
}

/* ------------------------------------------------------------ bus */

JBus.on("tutor.content", (d) => {
  clearTimeout(loadTimer);
  state.last = d && typeof d === "object" ? d : {};
  if (!refs) return; // panel closed — payload kept for next open
  try {
    renderContent(state.last);
  } catch (e) {
    console.error("[tutor] render failed", e);
    renderNote("That transmission arrived garbled, sir. Try the action again.", "warn");
  }
});

/* ------------------------------------------------------------ mount */

function syncSeg() {
  if (!refs) return;
  refs.seg.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", Number(b.dataset.v) === state.depth);
  });
}

function mount(bodyEl) {
  injectCss();
  bodyEl.innerHTML = `
    <div class="tut-root">
      <div class="tut-head">
        <div class="tut-row">
          <input class="tut-topic-input" type="text" maxlength="140" spellcheck="false"
                 placeholder="Topic or goal — e.g. ${esc(EXAMPLES[0])}">
          <div class="tut-seg"></div>
        </div>
        <div class="tut-actions"></div>
      </div>
      <div class="tut-content"></div>
      <div class="tut-strip mono"></div>
    </div>`;
  refs = {
    topic: bodyEl.querySelector(".tut-topic-input"),
    seg: bodyEl.querySelector(".tut-seg"),
    actions: bodyEl.querySelector(".tut-actions"),
    content: bodyEl.querySelector(".tut-content"),
    strip: bodyEl.querySelector(".tut-strip"),
  };
  DEPTHS.forEach((dep) => {
    const b = document.createElement("button");
    b.textContent = dep.label;
    b.dataset.v = String(dep.v);
    b.onclick = () => { state.depth = dep.v; syncSeg(); };
    refs.seg.appendChild(b);
  });
  syncSeg();
  ACTIONS.forEach((a) => {
    const b = document.createElement("button");
    b.className = "holo-btn";
    b.textContent = a;
    b.onclick = () => sendAction(a);
    refs.actions.appendChild(b);
  });
  refs.topic.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendAction("EXPLAIN");
  });
  renderStrip();
  if (state.last) {
    try { renderContent(state.last); } catch { renderEmpty(); }
  } else {
    renderEmpty();
  }
}

Panels.register({
  id: "tutor",
  title: "TUTOR",
  icon: "✦",
  order: 3,
  size: [540, 560],
  mount,
  onOpen(ctx) {
    if (refs && ctx && typeof ctx.topic === "string" && ctx.topic.trim()) {
      refs.topic.value = ctx.topic.trim().slice(0, 140);
    }
  },
  onClose() {
    clearTimeout(loadTimer);
    refs = null;
  },
});
