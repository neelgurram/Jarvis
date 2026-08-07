// whiteboard.js — JARVIS teaching whiteboard (Master Plan Phase 21).
//
// Local-first custom board: Canvas 2D surface that JARVIS can draw on
// PROGRAMMATICALLY via a compact draw-ops model (title/node/arrow/text/
// underline/highlight/clear) plus a local template engine. Ops are revealed
// one-at-a-time ("progressive reveal") so a lesson builds up like a real
// instructor at a whiteboard.
//
// --- Excalidraw swap path (documented per assignment) -------------------
// This file is the "baseline" whiteboard. To swap in self-hosted Excalidraw
// (Master Plan Phase 21 step 1) without touching the rest of JARVIS:
//   1. Mount the Excalidraw React root inside `mount(bodyEl)` instead of the
//      <canvas>.
//   2. Map each draw-op in `commit()`/`enqueue()` to an Excalidraw element
//      (title->text, node->rectangle/ellipse+bound text, arrow->arrow
//      binding, etc.) and call excalidrawAPI.updateScene({elements}).
//   3. Keep the SAME bus contract: JBus.on('whiteboard.draw',{ops,board}),
//      'whiteboard.board', 'whiteboard.boards', and JBus.send(
//      'whiteboard.command', ...). Nothing upstream changes.
// Everything below degrades gracefully with no server: templates, local
// save/load (localStorage), export, and reveal all work offline.
// -----------------------------------------------------------------------

const { JBus, JARVIS } = window;

/* ============================ styling ============================ */
(function injectCSS() {
  if (document.getElementById("wb-style")) return;
  const s = document.createElement("style");
  s.id = "wb-style";
  s.textContent = `
  .wb-root{position:absolute;inset:0;display:flex;flex-direction:column;
    font-family:var(--font-ui);color:var(--text);}
  .wb-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;
    padding:7px 9px;border-bottom:1px solid rgba(77,232,255,.16);
    background:linear-gradient(90deg,var(--cyan-faint),transparent 70%);flex:0 0 auto;}
  .wb-bar .sp{flex:1 1 auto;}
  .wb-tool{padding:5px 10px;cursor:pointer;background:var(--cyan-faint);
    border:1px solid var(--glass-border);border-radius:3px;color:var(--cyan);
    font-family:var(--font-mono);font-size:10px;letter-spacing:1.5px;transition:.18s;
    white-space:nowrap;}
  .wb-tool:hover{border-color:var(--cyan);box-shadow:0 0 10px rgba(77,232,255,.22);}
  .wb-tool.on{background:rgba(77,232,255,.2);border-color:var(--cyan);
    box-shadow:0 0 12px rgba(77,232,255,.3);color:#eafcff;}
  .wb-tool.danger{color:var(--red);border-color:rgba(255,93,108,.4);
    background:rgba(255,93,108,.08);}
  .wb-sel{padding:5px 8px;background:rgba(2,10,20,.7);color:var(--cyan);
    border:1px solid var(--glass-border);border-radius:3px;font-family:var(--font-mono);
    font-size:10px;letter-spacing:1px;cursor:pointer;outline:none;}
  .wb-stage{position:relative;flex:1 1 auto;overflow:hidden;}
  .wb-canvas{position:absolute;inset:0;width:100%;height:100%;
    touch-action:none;cursor:crosshair;display:block;}
  .wb-canvas.select{cursor:default;}
  .wb-canvas.text{cursor:text;}
  .wb-canvas.erase{cursor:cell;}
  .wb-hint{position:absolute;left:10px;bottom:8px;font-family:var(--font-mono);
    font-size:9.5px;letter-spacing:1px;color:var(--text-dim);pointer-events:none;
    opacity:.75;}
  .wb-qchip{position:absolute;right:10px;top:9px;font-family:var(--font-mono);
    font-size:10px;letter-spacing:1px;color:var(--amber);
    border:1px solid rgba(255,184,77,.4);background:rgba(255,184,77,.08);
    padding:2px 8px;border-radius:3px;pointer-events:none;transition:.2s;}
  .wb-qchip.hide{opacity:0;}
  .wb-confirm{display:flex;align-items:center;gap:5px;}
  .wb-picker{position:absolute;left:50%;top:12%;transform:translateX(-50%);
    z-index:5;width:min(340px,86%);max-height:74%;overflow:auto;padding:12px;
    background:var(--glass);border:1px solid var(--glass-border);border-radius:8px;
    backdrop-filter:blur(10px);box-shadow:0 0 26px rgba(0,0,0,.55);}
  .wb-picker h4{font-family:var(--font-display);font-size:11px;letter-spacing:3px;
    color:var(--cyan);margin-bottom:10px;display:flex;justify-content:space-between;}
  .wb-picker .x{cursor:pointer;color:var(--text-dim);border:1px solid var(--glass-border);
    border-radius:3px;width:18px;height:18px;line-height:16px;text-align:center;font-size:11px;}
  .wb-picker .x:hover{color:var(--cyan);border-color:var(--cyan);}
  .wb-board-row{display:flex;align-items:center;justify-content:space-between;gap:8px;
    padding:8px 10px;margin-bottom:6px;cursor:pointer;border-radius:4px;
    border:1px solid rgba(77,232,255,.16);background:rgba(2,10,20,.5);transition:.15s;}
  .wb-board-row:hover{border-color:var(--cyan);background:rgba(77,232,255,.08);}
  .wb-board-row .nm{font-size:14px;color:var(--text);}
  .wb-board-row .tag{font-family:var(--font-mono);font-size:9px;letter-spacing:1px;color:var(--text-dim);}
  .wb-empty{color:var(--text-dim);font-family:var(--font-mono);font-size:11px;
    text-align:center;padding:22px 8px;letter-spacing:1px;}
  `;
  document.head.appendChild(s);
})();

/* ============================ palette ============================ */
const COL = {};
function loadPalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n, fb) => (cs.getPropertyValue(n).trim() || fb);
  COL.cyan = v("--cyan", "#4de8ff");
  COL.cyanDim = v("--cyan-dim", "#1fa8c9");
  COL.amber = v("--amber", "#ffb84d");
  COL.text = v("--text", "#d8f4ff");
  COL.dim = v("--text-dim", "#7fb4c9");
  COL.green = v("--green", "#58ffb1");
  COL.bg = v("--bg-1", "#04101f");
  COL.grid = "rgba(77,232,255,0.10)";
}

/* ============================ state ============================ */
let currentOps = []; // committed board model
let queue = []; // ops waiting for progressive reveal
let animating = null; // {op, elapsed, last}
let paused = false;
let nextAt = 0;
let history = []; // snapshots for undo
let mounted = false;
let raf = 0;
let tool = "select"; // select | pen | erase | text
let drawing = null; // active freehand stroke
let userDrew = false;
let firstFillDone = false;
let els = {};
let canvas = null, g = null, dpr = 1, Wcss = 0, Hcss = 0;
let ro = null;

const PAD = 30, PAD_TOP = 34;
const DURATION = 460, GAP = 130;
const FONT_NODE = '600 13px "Rajdhani",sans-serif';
const FONT_TITLE = '700 20px "Orbitron",sans-serif';
const FONT_LABEL = '11px "Share Tech Mono",monospace';
const fontText = (px) => `500 ${px}px "Rajdhani",sans-serif`;

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const VX = (x, W) => PAD + (x / 100) * (W - 2 * PAD);
const VY = (y, H) => PAD_TOP + (y / 100) * (H - PAD_TOP - PAD);
const IVX = (px, W) => ((px - PAD) / (W - 2 * PAD)) * 100;
const IVY = (py, H) => ((py - PAD_TOP) / (H - PAD_TOP - PAD)) * 100;

/* ============================ history ============================ */
function snapshot() {
  history.push(JSON.parse(JSON.stringify(currentOps)));
  if (history.length > 60) history.shift();
}
function undo() {
  if (!history.length) return;
  currentOps = history.pop();
}

/* ============================ commit / reveal ============================ */
function commit(op) {
  snapshot();
  if (op.op === "clear") currentOps = [];
  else currentOps.push(op);
}
function enqueue(ops) {
  if (!Array.isArray(ops)) return;
  for (const op of ops) if (op && op.op) queue.push(op);
}
function revealNextInstant() {
  if (animating) {
    commit(animating.op);
    animating = null;
    nextAt = performance.now();
  } else if (queue.length) {
    commit(queue.shift());
  }
}
function step(now) {
  if (animating) {
    if (!paused) animating.elapsed += now - animating.last;
    animating.last = now;
    if (animating.elapsed >= DURATION) {
      commit(animating.op);
      animating = null;
      nextAt = now + GAP;
    }
  } else if (!paused && queue.length && now >= nextAt) {
    animating = { op: queue.shift(), elapsed: 0, last: now };
  }
}

/* ============================ geometry ============================ */
function measureNode(op) {
  g.font = FONT_NODE;
  const tw = g.measureText(op.text || "").width;
  return { w: Math.max(70, tw + 28), h: 32 };
}
function collectNodes(committed, anim, W, H) {
  const map = {};
  const put = (op, prog) => {
    if (op.op !== "node" || op.id == null) return;
    const { w, h } = measureNode(op);
    map[op.id] = { cx: VX(op.x, W), cy: VY(op.y, H), w, h, shape: op.shape || "box", text: op.text, prog };
  };
  for (const op of committed) put(op, 1);
  if (anim && anim.op.op === "node") put(anim.op, clamp01(anim.elapsed / DURATION));
  return map;
}
function edgePoint(node, toward) {
  const ux = toward.x - node.cx, uy = toward.y - node.cy;
  const hw = node.w / 2 + 3, hh = node.h / 2 + 3;
  if (node.shape === "ellipse") {
    const d = Math.hypot(ux / hw, uy / hh) || 1e-6;
    return { x: node.cx + ux / d, y: node.cy + uy / d };
  }
  const t = Math.min(hw / (Math.abs(ux) || 1e-6), hh / (Math.abs(uy) || 1e-6));
  return { x: node.cx + ux * t, y: node.cy + uy * t };
}

/* ============================ drawing primitives ============================ */
function drawGrid(ctx, W, H) {
  ctx.save();
  ctx.fillStyle = COL.grid;
  const gap = 22;
  for (let x = gap; x < W; x += gap)
    for (let y = gap; y < H; y += gap) { ctx.beginPath(); ctx.arc(x, y, 0.8, 0, 7); ctx.fill(); }
  ctx.restore();
}
function drawNode(ctx, n, prog, highlighted) {
  const s = 0.65 + 0.35 * easeOut(prog);
  ctx.save();
  ctx.globalAlpha = clamp01(prog);
  ctx.translate(n.cx, n.cy);
  ctx.scale(s, s);
  ctx.translate(-n.cx, -n.cy);
  const stroke = highlighted ? COL.amber : COL.cyan;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.6;
  ctx.shadowColor = highlighted ? COL.amber : COL.cyanDim;
  ctx.shadowBlur = highlighted ? 16 : 9;
  ctx.fillStyle = highlighted ? "rgba(255,184,77,0.08)" : "rgba(77,232,255,0.06)";
  const x = n.cx - n.w / 2, y = n.cy - n.h / 2;
  ctx.beginPath();
  if (n.shape === "ellipse") ctx.ellipse(n.cx, n.cy, n.w / 2, n.h / 2, 0, 0, 7);
  else roundRect(ctx, x, y, n.w, n.h, 5);
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.fillStyle = highlighted ? "#fff1da" : COL.text;
  ctx.font = FONT_NODE;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(n.text || "", n.cx, n.cy + 1);
  ctx.restore();
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
}
function drawArrow(ctx, a, b, label, prog) {
  const p = clamp01(prog);
  const tx = a.x + (b.x - a.x) * p, ty = a.y + (b.y - a.y) * p;
  ctx.save();
  ctx.strokeStyle = COL.cyan;
  ctx.lineWidth = 1.5;
  ctx.shadowColor = COL.cyanDim;
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(tx, ty);
  ctx.stroke();
  // arrowhead at current tip
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const hl = 9;
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx - hl * Math.cos(ang - 0.4), ty - hl * Math.sin(ang - 0.4));
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx - hl * Math.cos(ang + 0.4), ty - hl * Math.sin(ang + 0.4));
  ctx.stroke();
  ctx.shadowBlur = 0;
  if (label && p > 0.55) {
    ctx.globalAlpha = clamp01((p - 0.55) / 0.45);
    ctx.font = FONT_LABEL;
    ctx.fillStyle = COL.dim;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(4,16,31,0.85)";
    ctx.fillRect(mx - tw / 2 - 4, my - 8, tw + 8, 16);
    ctx.fillStyle = COL.dim;
    ctx.fillText(label, mx, my + 1);
  }
  ctx.restore();
}
function drawTypeText(ctx, x, y, text, px, prog, opts = {}) {
  const full = String(text ?? "");
  const shown = prog >= 1 ? full : full.slice(0, Math.floor(prog * full.length));
  ctx.save();
  ctx.font = opts.font || fontText(px);
  ctx.fillStyle = opts.color || COL.text;
  ctx.textAlign = opts.align || "left";
  ctx.textBaseline = "top";
  if (opts.glow) { ctx.shadowColor = opts.glow; ctx.shadowBlur = 12; }
  const lines = shown.split("\n");
  const lh = px * 1.3;
  lines.forEach((ln, i) => ctx.fillText(ln, x, y + i * lh));
  ctx.restore();
}

/* ============================ scene render ============================ */
function drawScene(ctx, W, H, committed, anim, time, opaque) {
  if (opaque) {
    ctx.fillStyle = COL.bg;
    ctx.fillRect(0, 0, W, H);
  } else {
    ctx.clearRect(0, 0, W, H);
  }
  drawGrid(ctx, W, H);

  const nodes = collectNodes(committed, anim, W, H);
  const highlights = new Set();
  for (const op of committed) if (op.op === "highlight" && op.id != null) highlights.add(op.id);

  const renderOp = (op, prog) => {
    switch (op.op) {
      case "title": {
        drawTypeText(ctx, W / 2, 10, op.text, 20, prog, {
          font: FONT_TITLE, color: COL.cyan, align: "center", glow: COL.cyanDim,
        });
        const tw = Math.min(W - 40, (op.text || "").length * 12 * prog);
        ctx.save();
        ctx.strokeStyle = COL.cyan; ctx.globalAlpha = 0.5; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(W / 2 - tw / 2, 34); ctx.lineTo(W / 2 + tw / 2, 34); ctx.stroke();
        ctx.restore();
        break;
      }
      case "node": {
        const n = nodes[op.id];
        if (n) drawNode(ctx, n, prog, highlights.has(op.id));
        break;
      }
      case "arrow": {
        const resolve = (ref, otherCenter) => {
          if (typeof ref === "string") {
            const n = nodes[ref];
            if (!n) return null;
            return otherCenter ? edgePoint(n, otherCenter) : { x: n.cx, y: n.cy };
          }
          if (ref && typeof ref === "object") return { x: VX(ref.x, W), y: VY(ref.y, H) };
          return null;
        };
        const ac = resolve(op.from, null), bc = resolve(op.to, null);
        if (!ac || !bc) break;
        const a = resolve(op.from, bc), b = resolve(op.to, ac);
        drawArrow(ctx, a, b, op.label, prog);
        break;
      }
      case "text":
        drawTypeText(ctx, VX(op.x, W), VY(op.y, H), op.text, op.size || 14, prog);
        break;
      case "underline": {
        ctx.save();
        ctx.strokeStyle = COL.amber; ctx.lineWidth = 1.6;
        ctx.shadowColor = COL.amber; ctx.shadowBlur = 8;
        const x0 = VX(op.x, W), x1 = VX(op.x + (op.w || 20), W), y = VY(op.y, H);
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + (x1 - x0) * clamp01(prog), y); ctx.stroke();
        ctx.restore();
        break;
      }
      case "highlight": {
        const n = nodes[op.id];
        if (n) {
          const r = 1 + easeOut(clamp01(prog));
          ctx.save();
          ctx.globalAlpha = 0.5 * (1 - Math.abs(0.6 - prog));
          ctx.strokeStyle = COL.amber; ctx.lineWidth = 2;
          ctx.shadowColor = COL.amber; ctx.shadowBlur = 18;
          ctx.beginPath();
          ctx.ellipse(n.cx, n.cy, (n.w / 2 + 8) * r, (n.h / 2 + 8) * r, 0, 0, 7);
          ctx.stroke();
          ctx.restore();
        }
        break;
      }
      case "stroke": {
        const pts = op.points || [];
        if (pts.length < 2) break;
        const shown = prog >= 1 ? pts.length : Math.max(2, Math.floor(prog * pts.length));
        ctx.save();
        ctx.strokeStyle = op.color || COL.cyan;
        ctx.lineWidth = op.width || 2;
        ctx.lineJoin = ctx.lineCap = "round";
        ctx.shadowColor = op.color || COL.cyanDim;
        ctx.shadowBlur = 6;
        ctx.beginPath();
        ctx.moveTo(VX(pts[0].x, W), VY(pts[0].y, H));
        for (let i = 1; i < shown; i++) ctx.lineTo(VX(pts[i].x, W), VY(pts[i].y, H));
        ctx.stroke();
        ctx.restore();
        break;
      }
    }
  };

  for (const op of committed) renderOp(op, 1);
  if (anim) renderOp(anim.op, clamp01(anim.elapsed / DURATION));

  // live freehand in progress
  if (drawing && drawing.points.length > 1) {
    renderOp({ op: "stroke", points: drawing.points, color: drawing.color, width: 2 }, 1);
  }
}

/* ============================ animation loop ============================ */
function frame(now) {
  if (!mounted) return;
  step(now);
  drawScene(g, Wcss, Hcss, currentOps, animating, now, false);
  updateQueueChip();
  raf = requestAnimationFrame(frame);
}
function updateQueueChip() {
  if (!els.qchip) return;
  const n = queue.length + (animating ? 1 : 0);
  if (n > 0) {
    els.qchip.classList.remove("hide");
    els.qchip.textContent = `${paused ? "❚❚ " : "▷ "}${n} QUEUED`;
  } else {
    els.qchip.classList.add("hide");
  }
}

/* ============================ templates ============================ */
function conceptMap(center, branches) {
  const ops = [{ op: "title", text: center }, { op: "node", id: "c", x: 50, y: 50, text: center, shape: "ellipse" }];
  const n = branches.length;
  branches.forEach((b, i) => {
    const ang = (-90 + (360 / n) * i) * (Math.PI / 180);
    const x = 50 + Math.cos(ang) * 34;
    const y = 50 + Math.sin(ang) * 32;
    const id = "b" + i;
    ops.push({ op: "node", id, x, y, text: b, shape: "box" });
    ops.push({ op: "arrow", from: "c", to: id });
  });
  return ops;
}
function timeline(items) {
  const ops = [{ op: "title", text: "TIMELINE" }];
  const n = items.length;
  const y = 46;
  items.forEach((it, i) => {
    const x = n === 1 ? 50 : 12 + (76 / (n - 1)) * i;
    const id = "t" + i;
    ops.push({ op: "node", id, x, y, text: it.label, shape: "box" });
    if (it.note) ops.push({ op: "text", x: x - 8, y: y + 12, text: it.note, size: 12 });
    if (i > 0) ops.push({ op: "arrow", from: "t" + (i - 1), to: id });
  });
  return ops;
}
function architecture(layers) {
  const ops = [{ op: "title", text: "ARCHITECTURE" }];
  const n = layers.length;
  const top = 22, span = 58;
  layers.forEach((l, i) => {
    const y = top + (n === 1 ? 0 : (span / (n - 1)) * i);
    const id = "l" + i;
    ops.push({ op: "node", id, x: 50, y, text: l, shape: "box" });
    if (i > 0) ops.push({ op: "arrow", from: "l" + (i - 1), to: id });
  });
  return ops;
}
function equation(steps) {
  const ops = [{ op: "title", text: "DERIVATION" }];
  const top = 28, gap = 11;
  steps.forEach((s, i) => {
    const y = top + gap * i;
    ops.push({ op: "text", x: 12, y, text: s, size: 16 });
    if (i === steps.length - 1) ops.push({ op: "underline", x: 12, y: y + 8, w: Math.min(50, s.length * 1.6) });
  });
  return ops;
}
const TEMPLATES = {
  jarvis: () => conceptMap("JARVIS", ["HOLOGRAM", "WHITEBOARD", "TUTOR", "SMART HOME", "LAB", "HUD"]),
  timeline: () => timeline([
    { label: "IDLE CORE", note: "wake word" },
    { label: "CONVERSE", note: "STT → LLM" },
    { label: "TASK CORE", note: "modules" },
    { label: "RESPONSE", note: "TTS out" },
  ]),
  architecture: () => architecture(["CLIENT / PWA", "EVENT BUS (WS)", "MODEL ROUTER", "LOCAL + GROK"]),
  equation: () => equation(["a² + b² = c²", "c² − b² = a²", "a = √(c² − b²)"]),
};

/* ============================ user tools ============================ */
function pointerPx(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function eraseAt(px, py) {
  const near = (ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy || 1;
    let t = ((px - ax) * dx + (py - ay) * dy) / L2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  };
  for (let i = currentOps.length - 1; i >= 0; i--) {
    const op = currentOps[i];
    let hit = false;
    if (op.op === "stroke") {
      const p = op.points || [];
      for (let k = 1; k < p.length && !hit; k++)
        if (near(VX(p[k - 1].x, Wcss), VY(p[k - 1].y, Hcss), VX(p[k].x, Wcss), VY(p[k].y, Hcss)) < 9) hit = true;
    } else if (op.op === "node") {
      const { w, h } = measureNode(op);
      const cx = VX(op.x, Wcss), cy = VY(op.y, Hcss);
      hit = Math.abs(px - cx) < w / 2 + 4 && Math.abs(py - cy) < h / 2 + 4;
    } else if (op.op === "text") {
      g.font = fontText(op.size || 14);
      const w = g.measureText((op.text || "").split("\n")[0]).width;
      const x = VX(op.x, Wcss), y = VY(op.y, Hcss);
      hit = px > x - 4 && px < x + w + 6 && py > y - 4 && py < y + (op.size || 14) * 1.4;
    } else if (op.op === "title") {
      hit = py < 40;
    } else if (op.op === "underline") {
      hit = near(VX(op.x, Wcss), VY(op.y, Hcss), VX(op.x + (op.w || 20), Wcss), VY(op.y, Hcss)) < 9;
    }
    if (hit) { snapshot(); currentOps.splice(i, 1); return true; }
  }
  return false;
}
function bindCanvas() {
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = pointerPx(e);
    if (tool === "pen") {
      userDrew = true;
      drawing = { points: [{ x: IVX(p.x, Wcss), y: IVY(p.y, Hcss) }], color: COL.cyan };
    } else if (tool === "erase") {
      userDrew = true; eraseAt(p.x, p.y);
    } else if (tool === "text") {
      const txt = window.prompt("Text:");
      if (txt) { snapshot(); currentOps.push({ op: "text", x: IVX(p.x, Wcss), y: IVY(p.y, Hcss), text: txt, size: 15 }); userDrew = true; }
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointerPx(e);
    if (tool === "pen" && drawing) drawing.points.push({ x: IVX(p.x, Wcss), y: IVY(p.y, Hcss) });
    else if (tool === "erase" && e.buttons) eraseAt(p.x, p.y);
  });
  const finish = () => {
    if (drawing && drawing.points.length > 1) { snapshot(); currentOps.push({ op: "stroke", points: drawing.points, color: drawing.color, width: 2 }); }
    drawing = null;
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", finish);
}
function setTool(t) {
  tool = t;
  els.tools.forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  canvas.className = "wb-canvas " + t;
}

/* ============================ save / load ============================ */
const LS_BOARDS = "jarvis.wb.boards";
function localBoards() {
  try { return JSON.parse(localStorage.getItem(LS_BOARDS) || "{}"); } catch { return {}; }
}
function saveLocalBoard(name, ops) {
  const b = localBoards();
  b[name] = ops;
  try { localStorage.setItem(LS_BOARDS, JSON.stringify(b)); } catch {}
}
function replaceBoard(ops) {
  snapshot();
  currentOps = JSON.parse(JSON.stringify(ops || []));
  queue = []; animating = null; userDrew = true;
  closePicker();
}
function openPicker(serverNames) {
  closePicker();
  const local = localBoards();
  const names = new Map();
  Object.keys(local).forEach((n) => names.set(n, "LOCAL"));
  (serverNames || []).forEach((n) => names.set(n, names.has(n) ? "SYNCED" : "SERVER"));
  const box = document.createElement("div");
  box.className = "wb-picker";
  box.innerHTML = `<h4>LOAD BOARD <span class="x">✕</span></h4>`;
  box.querySelector(".x").onclick = closePicker;
  if (!names.size) {
    const e = document.createElement("div");
    e.className = "wb-empty";
    e.textContent = "NO SAVED BOARDS YET — SAVE ONE FIRST";
    box.appendChild(e);
  } else {
    for (const [nm, tag] of names) {
      const row = document.createElement("div");
      row.className = "wb-board-row";
      row.innerHTML = `<span class="nm"></span><span class="tag">${tag}</span>`;
      row.querySelector(".nm").textContent = nm;
      row.onclick = () => {
        const lb = localBoards();
        if (lb[nm]) replaceBoard(lb[nm]);
        else JBus.send("whiteboard.command", { action: "load", name: nm });
        closePicker();
      };
      box.appendChild(row);
    }
  }
  els.stage.appendChild(box);
  els.picker = box;
}
function closePicker() {
  if (els.picker) { els.picker.remove(); els.picker = null; }
}

/* ============================ export ============================ */
function exportPNG() {
  const scale = 2;
  const c = document.createElement("canvas");
  c.width = Wcss * scale; c.height = Hcss * scale;
  const cg = c.getContext("2d");
  cg.scale(scale, scale);
  drawScene(cg, Wcss, Hcss, currentOps, null, performance.now(), true);
  const a = document.createElement("a");
  a.download = "jarvis-whiteboard.png";
  a.href = c.toDataURL("image/png");
  a.click();
  JARVIS.toast("info", "Whiteboard exported as PNG");
}

/* ============================ toolbar ============================ */
function buildToolbar(bar) {
  const mk = (label, cls) => {
    const b = document.createElement("button");
    b.className = "wb-tool" + (cls ? " " + cls : "");
    b.textContent = label;
    return b;
  };
  // template dropdown
  const sel = document.createElement("select");
  sel.className = "wb-sel";
  sel.innerHTML = `<option value="">TEMPLATE ▾</option>
    <option value="jarvis">Concept Map</option>
    <option value="timeline">Timeline</option>
    <option value="architecture">Architecture</option>
    <option value="equation">Equation</option>`;
  sel.onchange = () => {
    const key = sel.value;
    if (TEMPLATES[key]) { enqueue([{ op: "clear" }, ...TEMPLATES[key]()]); userDrew = true; }
    sel.value = "";
  };
  bar.appendChild(sel);

  els.tools = [];
  [["PEN", "pen"], ["ERASE", "erase"], ["TEXT", "text"], ["SELECT", "select"]].forEach(([lbl, t]) => {
    const b = mk(lbl);
    b.dataset.tool = t;
    b.onclick = () => setTool(t);
    els.tools.push(b);
    bar.appendChild(b);
  });

  const undoB = mk("UNDO");
  undoB.onclick = undo;
  bar.appendChild(undoB);

  // inline-confirm clear
  const clearWrap = document.createElement("span");
  clearWrap.className = "wb-confirm";
  const clearB = mk("CLEAR", "danger");
  clearWrap.appendChild(clearB);
  let confirmT = 0;
  clearB.onclick = () => {
    if (clearWrap.dataset.armed) return;
    clearWrap.dataset.armed = "1";
    clearB.textContent = "CONFIRM?";
    const cancel = mk("✕");
    clearWrap.appendChild(cancel);
    const reset = () => { clearTimeout(confirmT); delete clearWrap.dataset.armed; clearB.textContent = "CLEAR"; cancel.remove(); };
    cancel.onclick = (e) => { e.stopPropagation(); reset(); };
    clearB.onclick = () => { snapshot(); currentOps = []; queue = []; animating = null; reset(); clearB.onclick = arm; };
    confirmT = setTimeout(reset, 3000);
  };
  const arm = clearB.onclick;
  bar.appendChild(clearWrap);

  const sp = document.createElement("span"); sp.className = "sp"; bar.appendChild(sp);

  [["SAVE", () => {
    const name = window.prompt("Save board as:");
    if (!name) return;
    saveLocalBoard(name, currentOps);
    JBus.send("whiteboard.command", { action: "save", name, ops: currentOps });
    JARVIS.toast("info", `Board “${name}” saved`);
  }], ["LOAD", () => { JBus.send("whiteboard.command", { action: "list" }); openPicker(null); }],
  ["EXPORT", exportPNG]].forEach(([lbl, fn]) => {
    const b = mk(lbl); b.onclick = fn; bar.appendChild(b);
  });
}

/* ============================ resize ============================ */
function resize() {
  if (!canvas) return;
  const r = els.stage.getBoundingClientRect();
  Wcss = Math.max(10, r.width);
  Hcss = Math.max(10, r.height);
  dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(Wcss * dpr);
  canvas.height = Math.round(Hcss * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* ============================ panel ============================ */
JARVIS.registerPanel({
  id: "whiteboard", title: "WHITEBOARD", icon: "▤", order: 2, w: 880, h: 560,
  mount(body) {
    loadPalette();
    els = {};
    const root = document.createElement("div");
    root.className = "wb-root";
    const bar = document.createElement("div");
    bar.className = "wb-bar";
    const stage = document.createElement("div");
    stage.className = "wb-stage";
    canvas = document.createElement("canvas");
    canvas.className = "wb-canvas select";
    const hint = document.createElement("div");
    hint.className = "wb-hint";
    hint.textContent = "PEN · ERASE · TEXT · SELECT — swipe-up reveals next · templates never leave the board empty";
    const qchip = document.createElement("div");
    qchip.className = "wb-qchip hide";
    stage.appendChild(canvas);
    stage.appendChild(hint);
    stage.appendChild(qchip);
    root.appendChild(bar);
    root.appendChild(stage);
    body.appendChild(root);

    els.root = root; els.stage = stage; els.qchip = qchip;
    g = canvas.getContext("2d");
    buildToolbar(bar);
    bindCanvas();

    root.tabIndex = 0;
    root.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    });

    resize();
    ro = new ResizeObserver(resize);
    ro.observe(stage);

    mounted = true;
    raf = requestAnimationFrame(frame);
  },
  onOpen() {
    // never leave the surface empty on first open
    if (!firstFillDone && !userDrew && !currentOps.length && !queue.length && !animating) {
      enqueue(TEMPLATES.jarvis());
    }
    firstFillDone = true;
  },
  onClose() {
    mounted = false;
    cancelAnimationFrame(raf);
    if (ro) { ro.disconnect(); ro = null; }
  },
  onResize() { resize(); },
});

/* ============================ bus wiring ============================ */
JBus.on("whiteboard.draw", (d) => {
  if (!d) return;
  if (d.board && Array.isArray(d.board.ops)) { /* full board carried along */ }
  enqueue(d.ops || []);
  userDrew = true;
  JARVIS.panels.open("whiteboard");
});
JBus.on("whiteboard.board", (d) => {
  if (!d || !Array.isArray(d.ops)) return;
  JARVIS.panels.open("whiteboard");
  replaceBoard(d.ops);
  if (d.name) JARVIS.toast("info", `Loaded board “${d.name}”`);
});
JBus.on("whiteboard.boards", (d) => {
  if (els.picker) openPicker((d && d.boards) || []);
});
JBus.on("gesture.action", (d) => {
  const name = typeof d === "string" ? d : (d && (d.action || d.name || d.gesture || d.type)) || "";
  if (!mounted) return;
  if (name === "swipe_up") revealNextInstant();
  else if (name === "freeze") { paused = !paused; JARVIS.toast("info", paused ? "Reveal paused" : "Reveal resumed"); }
});
