// MEMORY — see and delete everything JARVIS remembers about you.
//
// This panel exists because of a real incident: observe() froze ONE-TIME
// requests into PERMANENT instructions ("speak only about CVS, glue, web,
// fluid", a note demanding a password, a wrong name) and injected them into
// every single reply. The extraction rule is tighter now, but anything that
// writes to long-term memory unsupervised needs a visible undo.
//
// Facts are grouped by kind. Instructions are called out first and in amber,
// because those are the ones that change how he speaks to you.

import { Panels } from "../shell.js";
import { JBus } from "../../core/bus.js";

/* ---------------- scoped styles ---------------- */
(function injectCss() {
  if (document.getElementById("css-panel-memory")) return;
  const st = document.createElement("style");
  st.id = "css-panel-memory";
  st.textContent = `
  .mem-wrap { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 9px; height: 100%; }
  .mem-head { display: flex; justify-content: space-between; align-items: baseline; gap: 10px;
    border-bottom: 1px solid rgba(77,232,255,0.14); padding-bottom: 6px; }
  .mem-count { font-family: var(--f-mono); font-size: 9.5px; letter-spacing: 1.5px; color: var(--text-dim); }
  .mem-clear { font-family: var(--f-display); font-size: 8.5px; letter-spacing: 2px;
    color: var(--red); background: rgba(255,93,108,0.07); border: 1px solid rgba(255,93,108,0.34);
    border-radius: 3px; padding: 3px 9px; cursor: pointer; transition: background 0.2s; }
  .mem-clear:hover { background: rgba(255,93,108,0.16); }
  .mem-clear.armed { background: rgba(255,93,108,0.26); color: #fff; }
  .mem-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 9px; }
  .mem-group { display: flex; flex-direction: column; gap: 4px; }
  .mem-kind { font-family: var(--f-display); font-size: 8.5px; letter-spacing: 3px;
    color: var(--cyan-400); }
  .mem-group.instruction .mem-kind { color: var(--amber); }
  .mem-row { display: flex; gap: 8px; align-items: baseline; padding: 4px 6px; border-radius: 4px;
    background: var(--a-faint); border: 1px solid rgba(77,232,255,0.10); }
  .mem-group.instruction .mem-row { border-color: rgba(255,184,77,0.22); }
  .mem-key { flex: 0 0 116px; font-family: var(--f-mono); font-size: 9.5px; color: var(--cyan-300);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mem-val { flex: 1; min-width: 0; font-size: 10.5px; color: var(--text); line-height: 1.4;
    word-break: break-word; }
  .mem-x { flex: 0 0 auto; font-family: var(--f-mono); font-size: 11px; color: var(--text-dim);
    background: none; border: none; cursor: pointer; padding: 0 3px; line-height: 1; }
  .mem-x:hover { color: var(--red); }
  .mem-empty { font-size: 10.5px; color: var(--text-dim); letter-spacing: 0.5px; padding: 14px 2px; }
  `;
  document.head.appendChild(st);
})();

let body = null;
let facts = [];
let armed = false; // "forget everything" needs a second click

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Instructions change how he SPEAKS — surface them first and loudest.
const KIND_ORDER = ["instruction", "user", "preference", "project"];
const rank = (k) => {
  const i = KIND_ORDER.indexOf(k);
  return i === -1 ? KIND_ORDER.length : i;
};

function render() {
  if (!body) return;
  const list = body.querySelector('[data-f="list"]');
  const count = body.querySelector('[data-f="count"]');
  if (!list) return;

  count.textContent = facts.length
    ? `${facts.length} STORED FACT${facts.length === 1 ? "" : "S"}`
    : "NOTHING STORED";

  if (!facts.length) {
    list.innerHTML = `<div class="mem-empty">JARVIS has not stored anything about you yet.
      Facts he learns — your name, standing instructions, ongoing projects — appear here,
      and anything here can be deleted.</div>`;
    return;
  }

  const groups = new Map();
  for (const f of facts) {
    const kind = f.kind || "other";
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind).push(f);
  }

  list.innerHTML = [...groups.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([kind, rows]) => `
      <div class="mem-group ${esc(kind)}">
        <div class="mem-kind">${esc(kind).toUpperCase()}</div>
        ${rows.map((f) => `
          <div class="mem-row">
            <div class="mem-key" title="${esc(f.key)}">${esc(f.key)}</div>
            <div class="mem-val">${esc(f.value)}</div>
            <button class="mem-x" title="Forget this"
              data-kind="${esc(f.kind)}" data-key="${esc(f.key)}">✕</button>
          </div>`).join("")}
      </div>`).join("");

  list.querySelectorAll(".mem-x").forEach((btn) => {
    btn.onclick = () => {
      JBus.send("memory.command", {
        action: "forget", kind: btn.dataset.kind, key: btn.dataset.key,
      });
      window.toast?.("info", "Forgotten, sir.");
    };
  });
}

/* ---------------- bus ---------------- */
JBus.on("memory.state", (d) => {
  if (!d || !Array.isArray(d.facts)) return; // reminders share this topic
  facts = d.facts;
  render();
});

/* ---------------- panel registration ---------------- */
Panels.register({
  id: "memory",
  title: "MEMORY",
  icon: "◈",
  order: 8,
  size: [620, 460],
  mount(el) {
    body = el;
    el.innerHTML = `
    <div class="mem-wrap">
      <div class="mem-head">
        <div class="mem-count mono" data-f="count">NOTHING STORED</div>
        <button class="mem-clear" data-f="clear">FORGET EVERYTHING</button>
      </div>
      <div class="mem-list" data-f="list"></div>
    </div>`;

    const clear = el.querySelector('[data-f="clear"]');
    clear.onclick = () => {
      if (!armed) { // destructive: never on a single click
        armed = true;
        clear.classList.add("armed");
        clear.textContent = "CLICK AGAIN TO CONFIRM";
        setTimeout(() => {
          armed = false;
          clear.classList.remove("armed");
          clear.textContent = "FORGET EVERYTHING";
        }, 4000);
        return;
      }
      armed = false;
      clear.classList.remove("armed");
      clear.textContent = "FORGET EVERYTHING";
      JBus.send("memory.command", { action: "forget_all" });
      window.toast?.("warn", "Memory cleared, sir.");
    };
    render();
  },
  onOpen() { JBus.send("memory.command", { action: "list" }); },
  onClose() { body = null; },
});
