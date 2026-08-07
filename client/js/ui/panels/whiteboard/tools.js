// tools.js — whiteboard toolbar and user input tools.
// PEN (freehand -> stroke ops) · ERASE (segment hit-test removal) ·
// TEXT (click -> inline input) · SELECT · UNDO · CLEAR (inline two-click
// confirm) · TEMPLATE dropdown (live demos) · SAVE / LOAD (bus contract
// "whiteboard.command" with a localStorage mirror so it works offline) ·
// EXPORT PNG (delegated composite from board.js).
//
// createTools(api) wires everything into the DOM the board built; destroy()
// removes every listener/overlay so the panel can close and reopen cleanly.

import { JBus } from "../../../core/bus.js";
import * as Ops from "./ops.js";
import { DEMOS } from "./templates.js";

const LS_KEY = "jarvis.wb.boards";

function localBoards() {
  try {
    const b = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
  } catch {
    return {};
  }
}

function saveLocal(name, ops) {
  try {
    const b = localBoards();
    b[name] = ops;
    localStorage.setItem(LS_KEY, JSON.stringify(b));
  } catch {
    /* storage full/blocked — server copy still goes out */
  }
}

// api: { bar, stage, canvas, model, enqueue(ops), clearAll(), exportPNG(),
//        replaceInstant(ops), getSize()->{W,H}, measureCtx()->ctx,
//        touch(), setLiveStroke(strokeOrNull) }
export function createTools(api) {
  let tool = "select";
  let drawing = null; // active freehand stroke {points:[[x,y]...]}
  let overlay = null; // save prompt or load picker
  let pickerBody = null; // rows container while load picker is open
  let textIn = null; // active inline text input
  let armTimer = 0;
  const toolBtns = [];

  /* ---------------- toolbar ---------------- */
  const btn = (label, cls) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "wb-tool" + (cls ? " " + cls : "");
    b.textContent = label;
    api.bar.appendChild(b);
    return b;
  };

  const sel = document.createElement("select");
  sel.className = "wb-sel";
  sel.innerHTML =
    `<option value="">TEMPLATE ▾</option>` +
    DEMOS.map((d) => `<option value="${d.key}">${d.label}</option>`).join("");
  sel.onchange = () => {
    const d = DEMOS.find((t) => t.key === sel.value);
    if (d) {
      api.touch();
      api.enqueue([{ op: "clear" }, ...d.build()]);
    }
    sel.value = "";
  };
  api.bar.appendChild(sel);

  for (const [label, t] of [
    ["PEN", "pen"],
    ["ERASE", "erase"],
    ["TEXT", "text"],
    ["SELECT", "select"],
  ]) {
    const b = btn(label);
    b.dataset.tool = t;
    b.onclick = () => setTool(t);
    toolBtns.push(b);
  }
  setTool("select");

  btn("UNDO").onclick = () => {
    api.touch();
    api.model.undo();
  };

  // inline two-click confirm — first press arms, second wipes
  const clearB = btn("CLEAR", "danger");
  clearB.onclick = () => {
    if (clearB.dataset.armed) {
      clearTimeout(armTimer);
      delete clearB.dataset.armed;
      clearB.classList.remove("armed");
      clearB.textContent = "CLEAR";
      api.clearAll();
    } else {
      clearB.dataset.armed = "1";
      clearB.classList.add("armed");
      clearB.textContent = "SURE?";
      armTimer = setTimeout(() => {
        delete clearB.dataset.armed;
        clearB.classList.remove("armed");
        clearB.textContent = "CLEAR";
      }, 2600);
    }
  };

  const sp = document.createElement("span");
  sp.className = "wb-sp";
  api.bar.appendChild(sp);

  btn("SAVE").onclick = openSavePrompt;
  btn("LOAD").onclick = openLoadPicker;
  btn("EXPORT").onclick = () => api.exportPNG();

  function setTool(t) {
    tool = t;
    for (const b of toolBtns) b.classList.toggle("on", b.dataset.tool === t);
    api.canvas.className = "wb-layer wb-live " + t;
  }

  /* ---------------- pointer tools ---------------- */
  function pt(e) {
    const r = api.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function eraseAt(x, y) {
    const { W, H } = api.getSize();
    const ctx = api.measureCtx();
    if (!ctx) return;
    const i = Ops.hitIndex(ctx, api.model.ops, x, y, W, H);
    if (i >= 0) api.model.removeAt(i);
  }

  function onDown(e) {
    if (e.button != null && e.button !== 0) return;
    const { x, y } = pt(e);
    const { W, H } = api.getSize();
    if (tool === "pen") {
      api.touch();
      try {
        api.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best-effort */
      }
      drawing = { points: [[Ops.ivx(x, W), Ops.ivy(y, H)]] };
      api.setLiveStroke(drawing);
    } else if (tool === "erase") {
      api.touch();
      try {
        api.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best-effort */
      }
      eraseAt(x, y);
    } else if (tool === "text") {
      api.touch();
      spawnTextInput(x, y);
    }
  }

  function onMove(e) {
    if (tool === "pen" && drawing) {
      const { x, y } = pt(e);
      const { W, H } = api.getSize();
      const X = Ops.ivx(x, W);
      const Y = Ops.ivy(y, H);
      const last = drawing.points[drawing.points.length - 1];
      if (Math.hypot(X - last[0], Y - last[1]) > 0.35) {
        drawing.points.push([X, Y]);
        api.setLiveStroke(drawing);
      }
    } else if (tool === "erase" && e.buttons) {
      const { x, y } = pt(e);
      eraseAt(x, y);
    }
  }

  function onUp() {
    if (drawing && drawing.points.length > 1) {
      api.model.commit({ op: "stroke", points: drawing.points, width: 2 });
    }
    drawing = null;
    api.setLiveStroke(null);
  }

  api.canvas.addEventListener("pointerdown", onDown);
  api.canvas.addEventListener("pointermove", onMove);
  api.canvas.addEventListener("pointerup", onUp);
  api.canvas.addEventListener("pointercancel", onUp);

  /* ---------------- inline text input ---------------- */
  function spawnTextInput(x, y) {
    commitTextInput(); // only one live input at a time
    const { W, H } = api.getSize();
    const tx = Ops.ivx(x, W);
    const ty = Ops.ivy(y, H);
    const inp = document.createElement("input");
    inp.className = "wb-textin";
    inp.style.left = Math.min(x, Math.max(10, W - 150)) + "px";
    inp.style.top = Math.max(2, y - 13) + "px";
    inp.spellcheck = false;
    inp.maxLength = 200;
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const t = inp.value.trim();
      if (commit && t) api.model.commit({ op: "text", x: tx, y: ty, text: t, size: 15 });
      inp.remove();
      if (textIn === inp) textIn = null;
    };
    inp.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    };
    inp.onblur = () => finish(true);
    api.stage.appendChild(inp);
    textIn = inp;
    setTimeout(() => inp.focus(), 0);
  }

  function commitTextInput() {
    if (textIn) textIn.onblur?.();
  }

  /* ---------------- modal scaffolding ---------------- */
  function modal(titleText) {
    closeOverlay();
    const box = document.createElement("div");
    box.className = "wb-modal";
    const h = document.createElement("h4");
    h.textContent = titleText;
    const x = document.createElement("button");
    x.type = "button";
    x.className = "wb-x";
    x.textContent = "✕";
    x.onclick = closeOverlay;
    h.appendChild(x);
    box.appendChild(h);
    api.stage.appendChild(box);
    overlay = box;
    return box;
  }

  function closeOverlay() {
    if (overlay) {
      overlay.remove();
      overlay = null;
      pickerBody = null;
    }
  }

  /* ---------------- save ---------------- */
  function openSavePrompt() {
    const box = modal("SAVE BOARD");
    const inp = document.createElement("input");
    inp.className = "wb-name";
    inp.placeholder = "board name…";
    inp.spellcheck = false;
    inp.maxLength = 48;
    const actions = document.createElement("div");
    actions.className = "wb-actions";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "wb-tool";
    ok.textContent = "SAVE";
    const doSave = () => {
      const name = inp.value.trim().slice(0, 48);
      if (!name) {
        inp.focus();
        return;
      }
      const ops = api.model.toJSON();
      saveLocal(name, ops);
      JBus.send("whiteboard.command", { action: "save", name, ops });
      closeOverlay();
      window.toast?.("info", `Board “${name}” saved`);
    };
    ok.onclick = doSave;
    inp.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") doSave();
      else if (e.key === "Escape") closeOverlay();
    };
    actions.appendChild(ok);
    box.append(inp, actions);
    setTimeout(() => inp.focus(), 0);
  }

  /* ---------------- load ---------------- */
  function openLoadPicker() {
    const box = modal("LOAD BOARD");
    pickerBody = document.createElement("div");
    box.appendChild(pickerBody);
    renderRows(null); // local names immediately; server list patches in
    JBus.send("whiteboard.command", { action: "list" });
  }

  function renderRows(serverNames) {
    if (!pickerBody) return;
    const local = localBoards();
    const names = new Map();
    for (const n of Object.keys(local)) names.set(n, "LOCAL");
    for (const raw of Array.isArray(serverNames) ? serverNames : []) {
      const n = String(raw);
      names.set(n, names.has(n) ? "SYNCED" : "SERVER");
    }
    pickerBody.innerHTML = "";
    if (!names.size) {
      const e = document.createElement("div");
      e.className = "wb-empty";
      e.textContent = serverNames ? "NO SAVED BOARDS YET" : "NO LOCAL BOARDS — QUERYING SERVER…";
      pickerBody.appendChild(e);
      return;
    }
    for (const [name, tag] of names) {
      const row = document.createElement("div");
      row.className = "wb-row";
      const nm = document.createElement("span");
      nm.className = "wb-nm";
      nm.textContent = name;
      const tg = document.createElement("span");
      tg.className = "wb-tag";
      tg.textContent = tag;
      row.append(nm, tg);
      row.onclick = () => {
        const lb = localBoards();
        if (Array.isArray(lb[name])) api.replaceInstant(lb[name]);
        else JBus.send("whiteboard.command", { action: "load", name });
        closeOverlay();
      };
      pickerBody.appendChild(row);
    }
  }

  const offBoards = JBus.on("whiteboard.boards", (d) => renderRows(d && d.boards));

  /* ---------------- teardown ---------------- */
  function destroy() {
    clearTimeout(armTimer);
    api.canvas.removeEventListener("pointerdown", onDown);
    api.canvas.removeEventListener("pointermove", onMove);
    api.canvas.removeEventListener("pointerup", onUp);
    api.canvas.removeEventListener("pointercancel", onUp);
    commitTextInput();
    closeOverlay();
    drawing = null;
    api.setLiveStroke(null);
    try {
      offBoards();
    } catch {
      /* already unsubscribed */
    }
  }

  return { destroy, setTool, getTool: () => tool };
}
