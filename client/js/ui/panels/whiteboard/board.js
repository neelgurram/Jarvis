// board.js — JARVIS holographic whiteboard panel (entry module).
// Three DPR-crisp layered canvases inside the panel body:
//   grid  — blueprint dot-grid backdrop (redrawn on resize only)
//   ink   — committed ops (redrawn when the model version changes)
//   live  — the op currently animating in + the freehand stroke in progress
// Ops arrive on "whiteboard.draw" and reveal ONE at a time (~450ms each:
// nodes scale in, arrows draw on via dash offset, text types on with a
// caret). NEXT advances instantly; the "freeze" gesture pauses/resumes.
// Board persistence rides "whiteboard.command" / "whiteboard.board(s)".

import { Panels } from "../../shell.js";
import { JBus } from "../../../core/bus.js";
import * as Ops from "./ops.js";
import * as Ink from "./ink.js";
import { defaultDemo } from "./templates.js";
import { createTools } from "./tools.js";

/* ---------------- styles (injected once) ---------------- */
(function injectCSS() {
  if (document.getElementById("wb-style")) return;
  const st = document.createElement("style");
  st.id = "wb-style";
  st.textContent = `
  .wb-root{position:absolute;inset:0;display:flex;flex-direction:column;font-family:var(--f-ui);color:var(--text);}
  .wb-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 9px;flex:0 0 auto;
    border-bottom:1px solid rgba(77,232,255,0.16);background:linear-gradient(90deg,var(--a-fill),transparent 70%);}
  .wb-sp{flex:1 1 auto;}
  .wb-tool{padding:5px 10px;cursor:pointer;background:var(--a-fill);border:1px solid var(--a-border);
    border-radius:3px;color:var(--cyan-400);font-family:var(--f-mono);font-size:10px;letter-spacing:1.5px;
    transition:.18s;white-space:nowrap;}
  .wb-tool:hover{border-color:var(--cyan-400);box-shadow:0 0 10px rgba(77,232,255,.22);}
  .wb-tool.on{background:rgba(77,232,255,.2);border-color:var(--cyan-400);color:var(--cyan-100);
    box-shadow:0 0 12px rgba(77,232,255,.3);}
  .wb-tool.danger{color:var(--red);border-color:rgba(255,93,108,.4);background:rgba(255,93,108,.07);}
  .wb-tool.danger.armed{color:var(--bg-0);background:var(--red);border-color:var(--red);}
  .wb-sel{padding:5px 8px;background:rgba(2,10,20,.72);color:var(--cyan-400);border:1px solid var(--a-border);
    border-radius:3px;font-family:var(--f-mono);font-size:10px;letter-spacing:1px;cursor:pointer;outline:none;}
  .wb-stage{position:relative;flex:1 1 auto;overflow:hidden;min-height:0;}
  .wb-layer{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;}
  canvas.wb-live{pointer-events:auto;touch-action:none;}
  .wb-live.pen{cursor:crosshair;}.wb-live.erase{cursor:cell;}.wb-live.text{cursor:text;}.wb-live.select{cursor:default;}
  .wb-hint{position:absolute;left:10px;bottom:7px;font-family:var(--f-mono);font-size:9px;letter-spacing:1.5px;
    color:var(--text-dim);opacity:.7;pointer-events:none;}
  .wb-queue{position:absolute;right:10px;top:8px;font-family:var(--f-mono);font-size:10px;letter-spacing:1.5px;
    color:var(--amber);border:1px solid rgba(255,184,77,.4);background:rgba(255,184,77,.08);
    padding:2px 8px;border-radius:3px;pointer-events:none;transition:opacity .2s;}
  .wb-next{position:absolute;right:10px;bottom:8px;padding:5px 13px;cursor:pointer;background:var(--a-fill);
    border:1px solid var(--a-border);border-radius:3px;color:var(--cyan-400);font-family:var(--f-mono);
    font-size:10px;letter-spacing:2px;transition:.18s;}
  .wb-next:hover{border-color:var(--cyan-400);box-shadow:0 0 12px rgba(77,232,255,.25);}
  .wb-hide{opacity:0;pointer-events:none;}
  .wb-modal{position:absolute;left:50%;top:14%;transform:translateX(-50%);z-index:6;width:min(330px,86%);
    max-height:72%;overflow:auto;padding:13px;background:var(--glass);border:1px solid var(--a-border);
    border-radius:8px;backdrop-filter: var(--glass-blur);box-shadow:0 0 26px rgba(0,0,0,.55);}
  .wb-modal h4{font-family:var(--f-display);font-size:10.5px;letter-spacing:3px;color:var(--cyan-400);
    margin:0 0 10px;display:flex;justify-content:space-between;align-items:center;}
  .wb-x{cursor:pointer;color:var(--text-dim);border:1px solid var(--a-border);background:transparent;
    border-radius:3px;width:19px;height:19px;line-height:1;font-size:11px;font-family:var(--f-mono);}
  .wb-x:hover{color:var(--cyan-400);border-color:var(--cyan-400);}
  .wb-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;
    margin-bottom:6px;cursor:pointer;border-radius:4px;border:1px solid rgba(77,232,255,.16);
    background:rgba(2,10,20,.5);transition:.15s;}
  .wb-row:hover{border-color:var(--cyan-400);background:var(--a-fill);}
  .wb-nm{font-size:14px;color:var(--text);}
  .wb-tag{font-family:var(--f-mono);font-size:9px;letter-spacing:1px;color:var(--text-dim);}
  .wb-empty{color:var(--text-dim);font-family:var(--f-mono);font-size:10.5px;text-align:center;
    padding:20px 8px;letter-spacing:1px;}
  .wb-name{width:100%;padding:7px 10px;margin-bottom:10px;background:rgba(2,10,20,.72);
    border:1px solid var(--a-border);border-radius:4px;color:var(--text);font-family:var(--f-ui);
    font-size:14.5px;outline:none;}
  .wb-name:focus{border-color:var(--cyan-400);box-shadow:0 0 12px rgba(77,232,255,.18);}
  .wb-actions{display:flex;gap:8px;justify-content:flex-end;}
  .wb-textin{position:absolute;z-index:5;min-width:120px;padding:4px 8px;background:rgba(2,10,20,.85);
    border:1px solid var(--cyan-400);border-radius:3px;color:var(--text);font-family:var(--f-ui);
    font-size:14.5px;outline:none;box-shadow:0 0 12px rgba(77,232,255,.25);}
  `;
  document.head.appendChild(st);
})();

/* ---------------- module state (survives close/reopen) ---------------- */
const model = new Ops.BoardModel();
let queue = []; // sanitized ops awaiting progressive reveal
let animating = null; // { op, elapsed, last, dur }
let paused = false;
let nextAt = 0;
let userTouched = false;
let autoFilled = false;

let mounted = false;
let raf = 0;
let ro = null;
let tools = null;
let els = {};
let gGrid = null;
let gInk = null;
let gLive = null;
let Wcss = 0;
let Hcss = 0;
let renderedVersion = -1;
let liveStroke = null; // {points:[[vx,vy]...]} from the pen tool

const DURATION = 450;
const GAP = 140;

const el = (tag, cls) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

/* ---------------- reveal engine ---------------- */
function durFor(op) {
  if (op.op === "text" || op.op === "title") {
    const n = String(op.text || "").length;
    return Math.min(1500, Math.max(DURATION, 260 + n * 26));
  }
  if (op.op === "stroke") return Math.min(1200, DURATION + op.points.length * 6);
  if (op.op === "section") {
    const n = String(op.text || "").length;
    return Math.min(1100, Math.max(520, 320 + n * 22));
  }
  if (op.op === "bullet") {
    const n = String(op.text || "").length;
    return Math.min(1500, Math.max(560, 340 + n * 20));
  }
  if (op.op === "concept") {
    const n = String(op.term || "").length + String(op.def || "").length;
    return Math.min(1900, Math.max(700, 420 + n * 16));
  }
  return DURATION;
}

function stepReveal(now) {
  if (animating) {
    if (now - animating.last > 1500) animating.last = now; // tab-sleep guard
    if (!paused) animating.elapsed += now - animating.last;
    animating.last = now;
    if (animating.elapsed >= animating.dur) {
      model.commit(animating.op);
      animating = null;
      nextAt = now + GAP;
    }
  } else if (!paused && queue.length && now >= nextAt) {
    const op = queue.shift();
    if (op.op === "clear") {
      model.commit(op); // clears land instantly
      nextAt = now + GAP;
    } else {
      animating = { op, elapsed: 0, last: now, dur: durFor(op) };
    }
  }
}

// NEXT / swipe-up: land the current op (or the next queued one) instantly.
function revealNext() {
  if (animating) {
    model.commit(animating.op);
    animating = null;
    nextAt = 0;
  } else if (queue.length) {
    model.commit(queue.shift());
    nextAt = 0;
  }
}

function enqueue(rawOps) {
  const ops = Ops.sanitizeOps(rawOps);
  if (ops.length) queue.push(...ops);
}

function clearAll() {
  queue = [];
  animating = null;
  liveStroke = null;
  model.clear();
  userTouched = true;
}

function replaceInstant(rawOps) {
  queue = [];
  animating = null;
  model.replace(rawOps);
  userTouched = true;
}

/* ---------------- rendering ---------------- */
function renderOp(ctx, op, prog, nodes, highlights, W, H, now) {
  switch (op.op) {
    case "title":
      Ink.title(ctx, W, op.text, prog, now);
      break;
    case "node": {
      const n = nodes[op.id];
      if (n) Ink.node(ctx, n, prog, { highlighted: highlights.has(op.id), time: now });
      break;
    }
    case "arrow": {
      const r = Ops.resolveArrow(op, nodes, W, H);
      if (r) Ink.arrow(ctx, r.a, r.b, { label: op.label, prog });
      break;
    }
    case "text":
      Ink.typeOn(ctx, {
        x: Ops.vx(op.x, W),
        y: Ops.vy(op.y, H),
        text: op.text,
        size: op.size,
        prog,
        time: now,
        caret: prog < 1,
      });
      break;
    case "underline":
      Ink.underline(ctx, Ops.vx(op.x, W), Ops.vx(op.x + op.w, W), Ops.vy(op.y, H), prog);
      break;
    case "highlight": {
      const n = nodes[op.id];
      if (n && prog < 1) Ink.highlightRing(ctx, n, prog);
      break;
    }
    case "stroke":
      Ink.freehand(
        ctx,
        op.points.map((pt) => [Ops.vx(pt[0], W), Ops.vy(pt[1], H)]),
        prog,
        op.color,
        op.width
      );
      break;
    case "section":
      Ink.section(ctx, {
        x: Ops.vx(op.x, W),
        y: Ops.vy(op.y, H),
        w: (op.w != null ? op.w : 0) / 100 * Math.max(1, W - Ops.PAD * 2),
        text: op.text,
        prog,
        time: now,
      });
      break;
    case "bullet":
      Ink.bullet(ctx, {
        x: Ops.vx(op.x, W),
        y: Ops.vy(op.y, H),
        w: (op.w / 100) * Math.max(1, W - Ops.PAD * 2),
        text: op.text,
        check: op.check,
        prog,
        time: now,
      });
      break;
    case "concept":
      Ink.concept(ctx, {
        x: Ops.vx(op.x, W),
        y: Ops.vy(op.y, H),
        w: (op.w / 100) * Math.max(1, W - Ops.PAD * 2),
        term: op.term,
        def: op.def,
        prog,
        time: now,
      });
      break;
    default:
      break; // "clear" and unknowns render nothing
  }
}

function renderBoardTo(ctx, W, H, now) {
  const nodes = Ops.collectNodes(ctx, model.ops, null, 1, W, H);
  const highlights = Ops.highlightSet(model.ops);
  for (const op of model.ops) {
    try {
      renderOp(ctx, op, 1, nodes, highlights, W, H, now);
    } catch {
      /* one bad op must never blank the board */
    }
  }
}

function renderCommitted(now) {
  Ink.clearCtx(gInk, Wcss, Hcss);
  renderBoardTo(gInk, Wcss, Hcss, now);
  renderedVersion = model.version;
}

function renderLive(now) {
  Ink.clearCtx(gLive, Wcss, Hcss);
  if (animating) {
    const prog = Math.min(1, animating.elapsed / animating.dur);
    const nodes = Ops.collectNodes(
      gLive,
      model.ops,
      animating.op.op === "node" ? animating.op : null,
      prog,
      Wcss,
      Hcss
    );
    const highlights = Ops.highlightSet(model.ops);
    try {
      renderOp(gLive, animating.op, prog, nodes, highlights, Wcss, Hcss, now);
    } catch {
      /* skip a bad frame, keep animating */
    }
  }
  if (liveStroke && Array.isArray(liveStroke.points) && liveStroke.points.length > 1) {
    Ink.freehand(
      gLive,
      liveStroke.points.map((pt) => [Ops.vx(pt[0], Wcss), Ops.vy(pt[1], Hcss)]),
      1,
      null,
      2
    );
  }
}

function syncHud() {
  if (!els.queueChip) return;
  const n = queue.length + (animating ? 1 : 0);
  const show = n > 0;
  els.queueChip.classList.toggle("wb-hide", !show);
  els.nextBtn.classList.toggle("wb-hide", !show);
  if (show) els.queueChip.textContent = `${paused ? "❚❚" : "▷"} ${n} QUEUED`;
}

function frame(now) {
  if (!mounted) return;
  stepReveal(now);
  if (model.version !== renderedVersion) renderCommitted(now);
  renderLive(now);
  syncHud();
  raf = requestAnimationFrame(frame);
}

/* ---------------- layout ---------------- */
function resize() {
  if (!els.stage || !gGrid) return;
  const r = els.stage.getBoundingClientRect();
  Wcss = Math.max(10, Math.floor(r.width));
  Hcss = Math.max(10, Math.floor(r.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  for (const c of [els.cGrid, els.cInk, els.cLive]) {
    c.width = Math.round(Wcss * dpr);
    c.height = Math.round(Hcss * dpr);
  }
  for (const g of [gGrid, gInk, gLive]) g.setTransform(dpr, 0, 0, dpr, 0, 0);
  Ink.clearCtx(gGrid, Wcss, Hcss);
  Ink.dotGrid(gGrid, Wcss, Hcss);
  renderedVersion = -1; // force an ink re-render at the new size
}

/* ---------------- export ---------------- */
function exportPNG() {
  try {
    const W = Math.max(320, Wcss);
    const H = Math.max(220, Hcss);
    const scale = 2;
    const c = document.createElement("canvas");
    c.width = W * scale;
    c.height = H * scale;
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = Ink.palette().bg; // composite onto dark glass, not transparency
    ctx.fillRect(0, 0, W, H);
    Ink.dotGrid(ctx, W, H);
    renderBoardTo(ctx, W, H, performance.now());
    const a = document.createElement("a");
    a.download = "jarvis-whiteboard.png";
    a.href = c.toDataURL("image/png");
    a.click();
    window.toast?.("info", "Whiteboard exported as PNG");
  } catch (e) {
    console.error("[whiteboard] export failed", e);
    window.toast?.("error", "Whiteboard export failed");
  }
}

/* ---------------- panel ---------------- */
function onKey(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    model.undo();
  }
}

function mount(body) {
  Ink.palette(true); // re-read tokens in case the theme shifted

  const root = el("div", "wb-root");
  const bar = el("div", "wb-bar");
  const stage = el("div", "wb-stage");
  const cGrid = el("canvas", "wb-layer");
  const cInk = el("canvas", "wb-layer");
  const cLive = el("canvas", "wb-layer wb-live select");
  const hint = el("div", "wb-hint");
  hint.textContent = "PEN · ERASE · TEXT — NEXT ADVANCES · FREEZE GESTURE PAUSES";
  const queueChip = el("div", "wb-queue wb-hide");
  const nextBtn = el("button", "wb-next wb-hide");
  nextBtn.type = "button";
  nextBtn.textContent = "NEXT ▸";
  nextBtn.onclick = revealNext;

  stage.append(cGrid, cInk, cLive, hint, queueChip, nextBtn);
  root.append(bar, stage);
  body.appendChild(root);

  els = { root, bar, stage, cGrid, cInk, cLive, queueChip, nextBtn };
  gGrid = cGrid.getContext("2d");
  gInk = cInk.getContext("2d");
  gLive = cLive.getContext("2d");

  tools = createTools({
    bar,
    stage,
    canvas: cLive,
    model,
    enqueue,
    clearAll,
    exportPNG,
    replaceInstant,
    getSize: () => ({ W: Wcss, H: Hcss }),
    measureCtx: () => gInk,
    touch: () => {
      userTouched = true;
    },
    setLiveStroke: (s) => {
      liveStroke = s;
    },
  });

  root.tabIndex = 0;
  root.addEventListener("keydown", onKey);

  resize();
  ro = new ResizeObserver(resize);
  ro.observe(stage);

  renderedVersion = -1;
  mounted = true;
  raf = requestAnimationFrame(frame);
}

Panels.register({
  id: "whiteboard",
  title: "WHITEBOARD",
  icon: "▤",
  order: 2,
  size: [840, 540],
  mount,
  onOpen() {
    // never an empty surface on first open — reveal a live demo
    if (!autoFilled && !userTouched && !model.ops.length && !queue.length && !animating) {
      autoFilled = true;
      enqueue(defaultDemo());
    }
  },
  onClose() {
    mounted = false;
    cancelAnimationFrame(raf);
    if (ro) {
      try {
        ro.disconnect();
      } catch {
        /* already gone */
      }
      ro = null;
    }
    if (tools) {
      try {
        tools.destroy();
      } catch {
        /* teardown is best-effort */
      }
      tools = null;
    }
    liveStroke = null;
    els = {};
    gGrid = gInk = gLive = null;
  },
  onResize() {
    if (mounted) resize();
  },
});

/* ---------------- bus wiring (module-lifetime) ---------------- */
JBus.on("whiteboard.draw", (d) => {
  const ops = Ops.sanitizeOps(d && d.ops);
  if (!ops.length) return;
  userTouched = true; // incoming lesson beats the auto demo
  Panels.open("whiteboard");
  queue.push(...ops);
});

JBus.on("whiteboard.board", (d) => {
  if (!d || !Array.isArray(d.ops)) return;
  Panels.open("whiteboard");
  replaceInstant(d.ops);
  const name = d.name != null ? String(d.name) : "";
  if (name) window.toast?.("info", `Board “${name}” loaded`);
});

JBus.on("gesture.action", (g) => {
  if (!mounted) return;
  const name = typeof g === "string" ? g : (g && (g.name || g.action || g.gesture || g.type)) || "";
  if (name === "freeze") {
    paused = !paused;
    window.toast?.("info", paused ? "Whiteboard reveal paused" : "Whiteboard reveal resumed");
  } else if (name === "swipe_up") {
    revealNext();
  }
});
