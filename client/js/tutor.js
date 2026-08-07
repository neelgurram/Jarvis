// tutor.js — JARVIS Study Tutor panel (Master Plan Phase 20).
//
// Teaches instead of just answering: multi-depth explanations, Socratic
// questioning, quizzes with instant local grading, review of struggled
// topics, and persistent study plans.
//
// Bus contract:
//   send  -> 'tutor.command' {action, topic, depth}
//            actions: explain | socratic | quiz | review | plan
//            plus follow-ups: socratic_answer{topic,answer},
//            quiz_result{topic,correct,total}
//   recv  <- 'tutor.content' {kind, ...}  (server-authored lesson content)
//            kinds: explanation | socratic | quiz | quiz_result | review | plan
//
// Degrades gracefully: with no server, a local content generator fills in
// after a short wait so every action still produces a usable lesson. Real
// 'tutor.content' from the server always overrides the local fallback.

const { JBus, JARVIS } = window;

/* ============================ styling ============================ */
(function injectCSS() {
  if (document.getElementById("tutor-style")) return;
  const s = document.createElement("style");
  s.id = "tutor-style";
  s.textContent = `
  .tu-root{position:absolute;inset:0;display:flex;flex-direction:column;
    font-family:var(--font-ui);color:var(--text);}
  .tu-head{flex:0 0 auto;padding:10px 12px 8px;border-bottom:1px solid rgba(77,232,255,.16);
    background:linear-gradient(90deg,var(--cyan-faint),transparent 70%);}
  .tu-topicrow{display:flex;gap:8px;align-items:center;}
  .tu-input{flex:1;height:34px;padding:0 12px;background:rgba(2,10,20,.7);
    border:1px solid var(--glass-border);border-radius:4px;color:var(--text);
    font-family:var(--font-ui);font-size:15px;outline:none;transition:.2s;}
  .tu-input:focus{border-color:var(--cyan);box-shadow:0 0 12px rgba(77,232,255,.2);}
  .tu-seg{display:flex;border:1px solid var(--glass-border);border-radius:4px;overflow:hidden;}
  .tu-seg button{padding:0 9px;height:34px;cursor:pointer;background:transparent;
    border:none;border-left:1px solid rgba(77,232,255,.16);color:var(--text-dim);
    font-family:var(--font-mono);font-size:9px;letter-spacing:1px;transition:.15s;}
  .tu-seg button:first-child{border-left:none;}
  .tu-seg button.on{background:rgba(77,232,255,.18);color:#eafcff;
    text-shadow:0 0 8px var(--cyan-glow);}
  .tu-actions{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;}
  .tu-act{padding:6px 12px;cursor:pointer;background:var(--cyan-faint);
    border:1px solid var(--glass-border);border-radius:3px;color:var(--cyan);
    font-family:var(--font-mono);font-size:10px;letter-spacing:1.5px;transition:.18s;}
  .tu-act:hover{border-color:var(--cyan);box-shadow:0 0 10px rgba(77,232,255,.22);}
  .tu-body{flex:1 1 auto;overflow:auto;padding:14px 14px 10px;}
  .tu-foot{flex:0 0 auto;padding:6px 12px;border-top:1px solid rgba(77,232,255,.14);
    font-family:var(--font-mono);font-size:9.5px;letter-spacing:1px;color:var(--text-dim);
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:rgba(2,10,20,.35);}
  .tu-foot .k{color:var(--cyan);}
  .tu-h{font-family:var(--font-display);font-size:14px;letter-spacing:2px;color:var(--cyan);
    text-shadow:0 0 10px var(--cyan-glow);margin-bottom:6px;}
  .tu-sub{font-family:var(--font-mono);font-size:9px;letter-spacing:2px;color:var(--text-dim);
    margin-bottom:12px;}
  .tu-p{font-size:15px;line-height:1.55;margin-bottom:11px;color:var(--text);}
  .tu-deeper{margin-top:6px;}
  .tu-card{border:1px solid var(--glass-border);border-radius:6px;padding:12px 13px;
    margin-bottom:12px;background:rgba(4,16,31,.5);}
  .tu-card.hl{border-color:var(--amber);background:rgba(255,184,77,.07);
    box-shadow:0 0 16px rgba(255,184,77,.12);}
  .tu-q{font-size:15px;line-height:1.5;margin-bottom:10px;}
  .tu-qn{font-family:var(--font-mono);font-size:9px;letter-spacing:2px;color:var(--amber);
    display:block;margin-bottom:6px;}
  .tu-ta{width:100%;min-height:74px;resize:vertical;background:rgba(2,10,20,.7);
    border:1px solid var(--glass-border);border-radius:4px;color:var(--text);
    font-family:var(--font-ui);font-size:14px;padding:8px 10px;outline:none;}
  .tu-ta:focus{border-color:var(--cyan);}
  .tu-choice{display:block;width:100%;text-align:left;margin:6px 0;padding:9px 12px;
    cursor:pointer;background:rgba(2,10,20,.5);border:1px solid var(--glass-border);
    border-radius:4px;color:var(--text);font-family:var(--font-ui);font-size:14px;transition:.15s;}
  .tu-choice:hover{border-color:var(--cyan);background:rgba(77,232,255,.08);}
  .tu-choice.correct{border-color:var(--green);background:rgba(88,255,177,.12);color:#d6ffe9;}
  .tu-choice.wrong{border-color:var(--red);background:rgba(255,93,108,.12);color:#ffdde0;}
  .tu-choice:disabled{cursor:default;}
  .tu-why{font-size:13px;line-height:1.5;color:var(--text-dim);margin-top:8px;
    padding-left:10px;border-left:2px solid rgba(77,232,255,.35);}
  .tu-summary{margin-top:4px;padding:10px 12px;border:1px solid var(--glass-border);
    border-radius:6px;background:rgba(77,232,255,.06);font-size:15px;text-align:center;
    letter-spacing:1px;}
  .tu-score{font-family:var(--font-display);font-size:26px;color:var(--cyan);
    text-shadow:0 0 14px var(--cyan-glow);}
  .tu-chips{display:flex;flex-wrap:wrap;gap:8px;}
  .tu-chip{cursor:pointer;padding:5px 11px;border:1px solid var(--glass-border);border-radius:14px;
    background:var(--cyan-faint);color:var(--cyan);font-family:var(--font-mono);font-size:11px;
    letter-spacing:1px;transition:.15s;}
  .tu-chip:hover{border-color:var(--cyan);box-shadow:0 0 10px rgba(77,232,255,.25);}
  .tu-check{display:flex;align-items:flex-start;gap:10px;margin:7px 0;font-size:15px;line-height:1.45;}
  .tu-check input{margin-top:3px;accent-color:var(--cyan);width:16px;height:16px;cursor:pointer;flex:0 0 auto;}
  .tu-check .num{font-family:var(--font-mono);font-size:11px;color:var(--amber);flex:0 0 auto;margin-top:2px;}
  .tu-check.done label{color:var(--text-dim);text-decoration:line-through;}
  .tu-empty{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;
    text-align:center;gap:14px;color:var(--text-dim);}
  .tu-empty .glyph{font-size:34px;color:var(--cyan);opacity:.7;text-shadow:0 0 18px var(--cyan-glow);}
  .tu-empty .msg{font-family:var(--font-mono);font-size:11px;letter-spacing:1px;max-width:300px;line-height:1.6;}
  .tu-egrow{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;}
  .tu-shim{padding:4px;}
  .tu-shim div{height:13px;margin:9px 0;border-radius:4px;
    background:linear-gradient(90deg,rgba(77,232,255,.05) 25%,rgba(77,232,255,.16) 37%,rgba(77,232,255,.05) 63%);
    background-size:400% 100%;animation:tuShim 1.3s ease infinite;}
  .tu-shim div:nth-child(1){width:55%;} .tu-shim div:nth-child(2){width:92%;}
  .tu-shim div:nth-child(3){width:80%;} .tu-shim div:nth-child(4){width:88%;}
  @keyframes tuShim{0%{background-position:100% 0;}100%{background-position:-100% 0;}}
  `;
  document.head.appendChild(s);
})();

/* ============================ state ============================ */
const DEPTHS = ["BRIEF", "STANDARD", "DEEP"];
let depth = 2; // 1..3
let topic = "";
let els = {};
let lastContent = null; // re-render on remount
let pending = null; // {token, action, topic, depth}
let pendTimer = 0;
let historyLog = []; // {action, topic, t}
const LS_PLANS = "jarvis.tutor.plans";
const LS_ASKED = "jarvis.tutor.asked";
const LS_HIST = "jarvis.tutor.history";

try { historyLog = JSON.parse(localStorage.getItem(LS_HIST) || "[]"); } catch { historyLog = []; }

/* ============================ helpers ============================ */
function esc(t) { const d = document.createElement("div"); d.textContent = t == null ? "" : String(t); return d.innerHTML; }
function readLS(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } }
function writeLS(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }

function rememberTopic(t) {
  if (!t) return;
  const asked = readLS(LS_ASKED) || [];
  const idx = asked.indexOf(t);
  if (idx >= 0) asked.splice(idx, 1);
  asked.unshift(t);
  writeLS(LS_ASKED, asked.slice(0, 12));
}
function logAction(action, t) {
  historyLog.unshift({ action, topic: t || "—", t: Date.now() });
  historyLog = historyLog.slice(0, 24);
  writeLS(LS_HIST, historyLog);
  renderFoot();
}

/* ============================ command dispatch ============================ */
function sendCommand(action) {
  topic = (els.input && els.input.value.trim()) || topic;
  if (action !== "review" && !topic) {
    if (els.input) els.input.focus();
    JARVIS.toast("info", "Enter a topic first");
    return;
  }
  rememberTopic(topic);
  logAction(action, topic);
  JBus.send("tutor.command", { action, topic, depth });
  showLoading();
  const token = Symbol("pending");
  pending = { token, action, topic, depth };
  clearTimeout(pendTimer);
  // graceful offline fallback: if the server hasn't answered, teach locally.
  pendTimer = setTimeout(() => {
    if (pending && pending.token === token) {
      const content = localContent(action, topic, depth);
      pending = null;
      renderContent(content, true);
    }
  }, 1100);
}

/* ============================ local (offline) content ============================ */
function localContent(action, t, d) {
  const T = t || "this topic";
  if (action === "explanation" || action === "explain") {
    const paras = [
      `${cap(T)} is best understood by starting from what problem it solves. At the ${DEPTHS[d - 1].toLowerCase()} level: it is the mechanism that turns inputs into a predictable, useful result, and everything else is detail hanging off that core idea.`,
    ];
    if (d >= 2) paras.push(`Going a layer deeper, ${T} works in stages. Each stage takes the output of the one before it, transforms it, and hands it on. Trace one example end-to-end and the whole thing stops being abstract — you can point to where each step happens.`);
    if (d >= 3) paras.push(`At depth, the interesting part of ${T} is the trade-offs: what it optimises for, what it gives up, and where it breaks. Experts reason about it by asking "what changes if I push this parameter to its limit?" — the edge cases reveal the underlying rules.`);
    return { kind: "explanation", topic: T, depth: d, paragraphs: paras };
  }
  if (action === "socratic") {
    return { kind: "socratic", topic: T, question: `Before I explain ${T}: in your own words, what do you already believe is true about it — and what single question, if answered, would make it click?` };
  }
  if (action === "quiz") {
    return {
      kind: "quiz", topic: T, questions: [
        { q: `What is the most useful first question to ask when learning ${T}?`, choices: ["What problem does it solve?", "Who invented it?", "What year is it from?", "How is it spelled?"], answer: 0, why: "Starting from the problem it solves gives every other fact something to attach to." },
        { q: `How is ${T} best broken down for understanding?`, choices: ["Memorise it whole", "Into stages that feed each other", "Only the final answer", "Skip the middle"], answer: 1, why: "Sequential stages let you trace one example end-to-end." },
        { q: `Where do experts focus to truly master ${T}?`, choices: ["The easiest case", "Trade-offs and edge cases", "The name", "The color"], answer: 1, why: "Edge cases expose the underlying rules and limits." },
      ],
    };
  }
  if (action === "review") {
    const asked = (readLS(LS_ASKED) || []).filter(Boolean);
    return { kind: "review", topics: asked.length ? asked : ["Start a topic to build your review list"] };
  }
  if (action === "plan") {
    return {
      kind: "plan", goal: T, steps: [
        `Skim ${T} for the big picture (15 min)`,
        `Write the one problem ${T} solves in a sentence`,
        `Work one full example end-to-end by hand`,
        `Take the practice quiz and mark weak spots`,
        `Re-explain ${T} out loud without notes`,
        `Revisit weak spots tomorrow (spaced review)`,
      ],
    };
  }
  return { kind: "explanation", topic: T, depth: d, paragraphs: [`Here is a starting overview of ${T}.`] };
}
function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

/* ============================ render: content ============================ */
function showLoading() {
  if (!els.body) return;
  els.body.innerHTML = `<div class="tu-shim"><div></div><div></div><div></div><div></div></div>`;
}
function renderContent(c, isLocal) {
  lastContent = c;
  if (!els.body) return;
  els.body.innerHTML = "";
  const kind = c.kind;
  if (kind === "explanation") renderExplanation(c);
  else if (kind === "socratic") renderSocratic(c);
  else if (kind === "quiz") renderQuiz(c);
  else if (kind === "quiz_result") renderQuizResult(c);
  else if (kind === "review") renderReview(c);
  else if (kind === "plan") renderPlan(c);
  else renderEmpty();
  if (isLocal && els.body.firstChild) {
    const tag = document.createElement("div");
    tag.className = "tu-sub";
    tag.style.marginTop = "10px";
    tag.textContent = "◇ LOCAL TUTOR — offline lesson (server reply will replace this)";
    els.body.appendChild(tag);
  }
}
function renderExplanation(c) {
  const b = els.body;
  const h = document.createElement("div"); h.className = "tu-h"; h.textContent = (c.topic || topic || "TOPIC").toUpperCase();
  const sub = document.createElement("div"); sub.className = "tu-sub"; sub.textContent = `EXPLANATION · DEPTH ${c.depth || depth}/3 · ${DEPTHS[(c.depth || depth) - 1]}`;
  b.appendChild(h); b.appendChild(sub);
  const paras = Array.isArray(c.paragraphs) ? c.paragraphs : String(c.text || "").split(/\n\n+/);
  paras.forEach((p) => { const el = document.createElement("p"); el.className = "tu-p"; el.textContent = p; b.appendChild(el); });
  const cur = c.depth || depth;
  if (cur < 3) {
    const btn = document.createElement("button");
    btn.className = "tu-act tu-deeper";
    btn.textContent = "GO DEEPER ▾";
    btn.onclick = () => { depth = Math.min(3, cur + 1); syncDepth(); sendCommand("explain"); };
    b.appendChild(btn);
  }
}
function renderSocratic(c) {
  const b = els.body;
  const h = document.createElement("div"); h.className = "tu-h"; h.textContent = "SOCRATIC";
  b.appendChild(h);
  const card = document.createElement("div"); card.className = "tu-card hl";
  card.innerHTML = `<span class="tu-qn">CONSIDER</span><div class="tu-q">${esc(c.question)}</div>`;
  b.appendChild(card);
  const ta = document.createElement("textarea"); ta.className = "tu-ta"; ta.placeholder = "Think it through here…";
  b.appendChild(ta);
  const btn = document.createElement("button"); btn.className = "tu-act"; btn.style.marginTop = "8px"; btn.textContent = "SUBMIT";
  btn.onclick = () => {
    const answer = ta.value.trim();
    if (!answer) { ta.focus(); return; }
    JBus.send("tutor.command", { action: "socratic_answer", topic: c.topic || topic, answer });
    logAction("socratic_answer", c.topic || topic);
    btn.textContent = "SUBMITTED ✓"; btn.disabled = true; ta.disabled = true;
    const note = document.createElement("div"); note.className = "tu-why"; note.style.marginTop = "10px";
    note.textContent = "Good — reasoning it out yourself is the point. Ask me to EXPLAIN when you want to check your model.";
    b.appendChild(note);
  };
  b.appendChild(btn);
}
function renderQuiz(c) {
  const b = els.body;
  const h = document.createElement("div"); h.className = "tu-h"; h.textContent = "QUIZ";
  const sub = document.createElement("div"); sub.className = "tu-sub"; sub.textContent = `${(c.topic || topic || "").toUpperCase()} · ${(c.questions || []).length} QUESTIONS`;
  b.appendChild(h); b.appendChild(sub);
  const qs = c.questions || [];
  let answered = 0, correct = 0;
  const summary = document.createElement("div");
  qs.forEach((q, qi) => {
    const card = document.createElement("div"); card.className = "tu-card";
    card.innerHTML = `<span class="tu-qn">Q${qi + 1}</span><div class="tu-q">${esc(q.q)}</div>`;
    const why = document.createElement("div"); why.className = "tu-why"; why.style.display = "none"; why.textContent = q.why || "";
    (q.choices || []).forEach((ch, ci) => {
      const btn = document.createElement("button"); btn.className = "tu-choice"; btn.textContent = ch;
      btn.onclick = () => {
        if (card.dataset.done) return;
        card.dataset.done = "1";
        const ans = q.answer;
        card.querySelectorAll(".tu-choice").forEach((x, xi) => {
          x.disabled = true;
          if (xi === ans) x.classList.add("correct");
        });
        if (ci !== ans) btn.classList.add("wrong"); else correct++;
        answered++;
        why.style.display = "block";
        if (answered === qs.length) finish();
      };
      card.appendChild(btn);
    });
    card.appendChild(why);
    b.appendChild(card);
  });
  b.appendChild(summary);
  function finish() {
    JBus.send("tutor.command", { action: "quiz_result", topic: c.topic || topic, correct, total: qs.length });
    logAction("quiz_result", c.topic || topic);
    summary.className = "tu-summary";
    summary.innerHTML = `<div class="tu-score">${correct}/${qs.length}</div>${correct === qs.length ? "Perfect — mastered." : correct >= qs.length / 2 ? "Solid. Review the misses." : "Worth another pass — try EXPLAIN."}`;
  }
}
function renderQuizResult(c) {
  const b = els.body;
  const h = document.createElement("div"); h.className = "tu-h"; h.textContent = "RESULT";
  b.appendChild(h);
  const box = document.createElement("div"); box.className = "tu-summary";
  const total = c.total || 0, correct = c.correct || 0;
  box.innerHTML = `<div class="tu-score">${correct}/${total}</div>${esc(c.topic || topic || "")}`;
  b.appendChild(box);
}
function renderReview(c) {
  const b = els.body;
  const h = document.createElement("div"); h.className = "tu-h"; h.textContent = "REVIEW";
  const sub = document.createElement("div"); sub.className = "tu-sub"; sub.textContent = "TOPICS TO RESURFACE — TAP TO REOPEN";
  b.appendChild(h); b.appendChild(sub);
  const wrap = document.createElement("div"); wrap.className = "tu-chips";
  (c.topics || []).forEach((t) => {
    const chip = document.createElement("div"); chip.className = "tu-chip"; chip.textContent = t;
    chip.onclick = () => { if (els.input) els.input.value = t; topic = t; sendCommand("explain"); };
    wrap.appendChild(chip);
  });
  if (!(c.topics || []).length) { const e = document.createElement("div"); e.className = "tu-sub"; e.textContent = "Nothing logged yet."; wrap.appendChild(e); }
  b.appendChild(wrap);
}
function renderPlan(c) {
  const b = els.body;
  const goal = c.goal || topic || "STUDY PLAN";
  const h = document.createElement("div"); h.className = "tu-h"; h.textContent = "STUDY PLAN";
  const sub = document.createElement("div"); sub.className = "tu-sub"; sub.textContent = goal.toUpperCase();
  b.appendChild(h); b.appendChild(sub);
  const store = readLS(LS_PLANS) || {};
  const saved = store[goal] || null;
  const steps = (c.steps || []).map((txt, i) => ({ text: typeof txt === "string" ? txt : txt.text, done: saved && saved[i] ? !!saved[i].done : false }));
  const persist = () => { const s = readLS(LS_PLANS) || {}; s[goal] = steps.map((x) => ({ done: x.done })); writeLS(LS_PLANS, s); };
  steps.forEach((st, i) => {
    const row = document.createElement("div"); row.className = "tu-check" + (st.done ? " done" : "");
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = st.done;
    const num = document.createElement("span"); num.className = "num"; num.textContent = (i + 1).toString().padStart(2, "0");
    const lab = document.createElement("label"); lab.textContent = st.text;
    cb.onchange = () => { st.done = cb.checked; row.classList.toggle("done", cb.checked); persist(); };
    row.appendChild(cb); row.appendChild(num); row.appendChild(lab);
    b.appendChild(row);
  });
}
function renderEmpty() {
  if (!els.body) return;
  els.body.innerHTML = "";
  const wrap = document.createElement("div"); wrap.className = "tu-empty";
  wrap.innerHTML = `<div class="glyph">✦</div>
    <div class="msg">Enter a topic and pick an action.<br>JARVIS will teach it — not just answer.<br>Try one of these:</div>`;
  const row = document.createElement("div"); row.className = "tu-egrow";
  ["How a CPU works", "The Krebs cycle"].forEach((t) => {
    const chip = document.createElement("div"); chip.className = "tu-chip"; chip.textContent = t;
    chip.onclick = () => { if (els.input) els.input.value = t; topic = t; sendCommand("explain"); };
    row.appendChild(chip);
  });
  wrap.appendChild(row);
  els.body.appendChild(wrap);
}

/* ============================ render: chrome ============================ */
function renderFoot() {
  if (!els.foot) return;
  if (!historyLog.length) { els.foot.innerHTML = `<span class="k">SESSION</span> — no actions yet`; return; }
  const parts = historyLog.slice(0, 6).map((h) => {
    const time = new Date(h.t).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit" });
    return `${time} ${h.action.toUpperCase()}·${(h.topic || "").slice(0, 14)}`;
  });
  els.foot.innerHTML = `<span class="k">SESSION</span> ` + parts.join("  ·  ");
}
function syncDepth() {
  if (!els.seg) return;
  [...els.seg.children].forEach((btn, i) => btn.classList.toggle("on", i + 1 === depth));
}

/* ============================ panel ============================ */
JARVIS.registerPanel({
  id: "tutor", title: "TUTOR", icon: "✦", order: 3, w: 540, h: 560,
  mount(body) {
    els = {};
    const root = document.createElement("div"); root.className = "tu-root";
    const head = document.createElement("div"); head.className = "tu-head";
    const topicRow = document.createElement("div"); topicRow.className = "tu-topicrow";
    const input = document.createElement("input"); input.className = "tu-input"; input.placeholder = "Topic — e.g. neural networks"; input.value = topic;
    const seg = document.createElement("div"); seg.className = "tu-seg";
    DEPTHS.forEach((d, i) => {
      const btn = document.createElement("button"); btn.textContent = d;
      btn.onclick = () => { depth = i + 1; syncDepth(); };
      seg.appendChild(btn);
    });
    topicRow.appendChild(input); topicRow.appendChild(seg);
    const actions = document.createElement("div"); actions.className = "tu-actions";
    [["EXPLAIN", "explain"], ["SOCRATIC", "socratic"], ["QUIZ", "quiz"], ["REVIEW", "review"], ["PLAN", "plan"]].forEach(([lbl, act]) => {
      const b = document.createElement("button"); b.className = "tu-act"; b.textContent = lbl;
      b.onclick = () => sendCommand(act);
      actions.appendChild(b);
    });
    head.appendChild(topicRow); head.appendChild(actions);

    const bodyEl = document.createElement("div"); bodyEl.className = "tu-body";
    const foot = document.createElement("div"); foot.className = "tu-foot";

    root.appendChild(head); root.appendChild(bodyEl); root.appendChild(foot);
    body.appendChild(root);

    els = { input, seg, body: bodyEl, foot };
    input.addEventListener("input", () => { topic = input.value.trim(); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") sendCommand("explain"); });

    syncDepth();
    renderFoot();
    if (lastContent) renderContent(lastContent, false);
    else renderEmpty();
  },
  onOpen(ctx) {
    if (ctx && ctx.topic && els.input) { els.input.value = ctx.topic; topic = ctx.topic; }
  },
  onClose() { /* state persists at module scope */ },
});

/* ============================ bus wiring ============================ */
JBus.on("tutor.content", (d) => {
  if (!d || typeof d !== "object") return;
  clearTimeout(pendTimer);
  pending = null;
  JARVIS.panels.open("tutor");
  renderContent(d, false);
});
