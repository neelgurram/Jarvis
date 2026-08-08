// ops.js — whiteboard draw-op model: validation, virtual-space geometry,
// node measurement, arrow resolution, eraser hit-testing, and the undoable
// board model. Coordinates live in a 0–100 virtual space mapped into the
// canvas with padding so boards rescale with the panel.
//
// Op vocabulary (proven in the retired v1 board):
//   {op:"title", text}
//   {op:"node", id, x, y, text, shape:"box"|"ellipse"}
//   {op:"arrow", from, to, label}          from/to = node id or {x,y}
//   {op:"text", x, y, text, size}
//   {op:"underline", x, y, w}
//   {op:"highlight", id}
//   {op:"stroke", points:[[x,y]...], width, color}
//   {op:"clear"}
// Teaching-lesson ops (progressive-reveal study board):
//   {op:"section", x, y, text}            section header + underline rule
//   {op:"bullet",  x, y, w, text, check}  checklist / step line
//   {op:"concept", x, y, w, term, def}    key-concept box: bold term + definition
// Unknown or malformed ops are skipped silently — bad data must never
// blank the board or throw.

export const PAD = 28; // px inset left / right / bottom
export const PAD_TOP = 46; // px inset top (room for the title band)

export const NODE_FONT = '600 13px "Rajdhani", sans-serif';
export const TITLE_FONT = '700 19px "Orbitron", sans-serif';
export const LABEL_FONT = '10px "Share Tech Mono", monospace';
export const textFont = (px) => `500 ${px}px "Rajdhani", sans-serif`;

/* ---------------- coercion helpers ---------------- */
const num = (v, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};
const clamp = (v, lo, hi, fb) => Math.min(hi, Math.max(lo, num(v, fb)));
const str = (v, cap = 400) => (v == null ? "" : String(v)).slice(0, cap);

/* ---------------- virtual space <-> pixels ---------------- */
export const vx = (x, W) => PAD + (clamp(x, 0, 100, 50) / 100) * Math.max(1, W - PAD * 2);
export const vy = (y, H) => PAD_TOP + (clamp(y, 0, 100, 50) / 100) * Math.max(1, H - PAD_TOP - PAD);
export const ivx = (px, W) => Math.min(100, Math.max(0, ((px - PAD) / Math.max(1, W - PAD * 2)) * 100));
export const ivy = (py, H) => Math.min(100, Math.max(0, ((py - PAD_TOP) / Math.max(1, H - PAD_TOP - PAD)) * 100));

/* ---------------- sanitize ---------------- */
function endpoint(v) {
  if (typeof v === "string" || typeof v === "number") {
    const id = str(v, 60);
    return id || null;
  }
  if (v && typeof v === "object") {
    return { x: clamp(v.x, 0, 100, 50), y: clamp(v.y, 0, 100, 50) };
  }
  return null;
}

export function sanitizeOp(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.op !== "string") return null;
  switch (raw.op) {
    case "title": {
      const text = str(raw.text, 120).trim();
      return text ? { op: "title", text } : null;
    }
    case "node": {
      if (raw.id == null) return null;
      return {
        op: "node",
        id: str(raw.id, 60),
        x: clamp(raw.x, 0, 100, 50),
        y: clamp(raw.y, 0, 100, 50),
        text: str(raw.text, 90),
        shape: raw.shape === "ellipse" ? "ellipse" : "box",
      };
    }
    case "arrow": {
      const from = endpoint(raw.from);
      const to = endpoint(raw.to);
      if (from == null || to == null) return null;
      const out = { op: "arrow", from, to };
      const label = str(raw.label, 60).trim();
      if (label) out.label = label;
      return out;
    }
    case "text": {
      const text = str(raw.text, 600);
      if (!text.trim()) return null;
      return {
        op: "text",
        x: clamp(raw.x, 0, 100, 50),
        y: clamp(raw.y, 0, 100, 50),
        text,
        size: clamp(raw.size, 9, 40, 14),
      };
    }
    case "underline":
      return {
        op: "underline",
        x: clamp(raw.x, 0, 100, 50),
        y: clamp(raw.y, 0, 100, 50),
        w: clamp(raw.w, 1, 100, 20),
      };
    case "highlight":
      return raw.id == null ? null : { op: "highlight", id: str(raw.id, 60) };
    case "stroke": {
      if (!Array.isArray(raw.points)) return null;
      const pts = [];
      for (const p of raw.points.slice(0, 4000)) {
        if (Array.isArray(p) && p.length >= 2) {
          pts.push([clamp(p[0], 0, 100, 50), clamp(p[1], 0, 100, 50)]);
        } else if (p && typeof p === "object") {
          pts.push([clamp(p.x, 0, 100, 50), clamp(p.y, 0, 100, 50)]);
        }
      }
      if (pts.length < 2) return null;
      const out = { op: "stroke", points: pts, width: clamp(raw.width, 1, 6, 2) };
      if (raw.color === "amber") out.color = "amber";
      return out;
    }
    case "section": {
      const text = str(raw.text, 60).trim();
      if (!text) return null;
      return {
        op: "section",
        x: clamp(raw.x, 0, 100, 6),
        y: clamp(raw.y, 0, 100, 8),
        text,
      };
    }
    case "bullet": {
      const text = str(raw.text, 200).trim();
      if (!text) return null;
      return {
        op: "bullet",
        x: clamp(raw.x, 0, 100, 6),
        y: clamp(raw.y, 0, 100, 20),
        w: clamp(raw.w, 4, 100, 42),
        text,
        check: raw.check !== false && raw.check !== 0,
      };
    }
    case "concept": {
      const term = str(raw.term, 60).trim();
      const def = str(raw.def, 200).trim();
      if (!term && !def) return null;
      return {
        op: "concept",
        x: clamp(raw.x, 0, 100, 6),
        y: clamp(raw.y, 0, 100, 20),
        w: clamp(raw.w, 8, 100, 42),
        term,
        def,
      };
    }
    case "clear":
      return { op: "clear" };
    default:
      return null; // unknown op — skipped silently
  }
}

export function sanitizeOps(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, 600)) {
    const op = sanitizeOp(raw);
    if (op) out.push(op);
  }
  return out;
}

/* ---------------- node geometry ---------------- */
export function measureNode(ctx, op) {
  let tw = 60;
  try {
    ctx.save();
    ctx.font = NODE_FONT;
    tw = ctx.measureText(op.text || "").width;
    ctx.restore();
  } catch {
    /* measurement is best-effort */
  }
  const w = Math.max(72, tw + 30);
  const h = 34;
  return op.shape === "ellipse" ? { w: w + 14, h: h + 6 } : { w, h };
}

export function collectNodes(ctx, committed, animOp, animProg, W, H) {
  const map = Object.create(null);
  const put = (op, prog) => {
    if (!op || op.op !== "node") return;
    const { w, h } = measureNode(ctx, op);
    map[op.id] = {
      id: op.id,
      cx: vx(op.x, W),
      cy: vy(op.y, H),
      w,
      h,
      shape: op.shape,
      text: op.text,
      prog,
    };
  };
  for (const op of committed) put(op, 1);
  if (animOp) put(animOp, animProg);
  return map;
}

export function edgePoint(node, toward) {
  const ux = toward.x - node.cx;
  const uy = toward.y - node.cy;
  const hw = node.w / 2 + 4;
  const hh = node.h / 2 + 4;
  if (node.shape === "ellipse") {
    const d = Math.hypot(ux / hw, uy / hh) || 1e-6;
    return { x: node.cx + ux / d, y: node.cy + uy / d };
  }
  const t = Math.min(hw / (Math.abs(ux) || 1e-6), hh / (Math.abs(uy) || 1e-6));
  return { x: node.cx + ux * t, y: node.cy + uy * t };
}

export function resolveArrow(op, nodes, W, H) {
  const centre = (ref) => {
    if (typeof ref === "string") {
      const n = nodes[ref];
      return n ? { x: n.cx, y: n.cy } : null;
    }
    return { x: vx(ref.x, W), y: vy(ref.y, H) };
  };
  const ca = centre(op.from);
  const cb = centre(op.to);
  if (!ca || !cb) return null; // endpoint node not on the board (yet) — skip
  const a = typeof op.from === "string" ? edgePoint(nodes[op.from], cb) : ca;
  const b = typeof op.to === "string" ? edgePoint(nodes[op.to], ca) : cb;
  if (Math.hypot(b.x - a.x, b.y - a.y) < 2) return null;
  return { a, b };
}

export function highlightSet(committed) {
  const s = new Set();
  for (const op of committed) if (op.op === "highlight") s.add(op.id);
  return s;
}

/* ---------------- eraser hit-testing ---------------- */
export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

// Topmost op under (px, py), or -1. Radius tuned for finger-ish precision.
export function hitIndex(ctx, ops, px, py, W, H) {
  const nodes = collectNodes(ctx, ops, null, 1, W, H);
  const R = 9;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    let hit = false;
    switch (op.op) {
      case "stroke": {
        const p = op.points;
        for (let k = 1; k < p.length && !hit; k++) {
          hit = segDist(px, py, vx(p[k - 1][0], W), vy(p[k - 1][1], H), vx(p[k][0], W), vy(p[k][1], H)) < R;
        }
        break;
      }
      case "node": {
        const n = nodes[op.id];
        if (n) hit = Math.abs(px - n.cx) < n.w / 2 + 5 && Math.abs(py - n.cy) < n.h / 2 + 5;
        break;
      }
      case "text": {
        let w = 40;
        const lines = String(op.text).split("\n");
        try {
          ctx.save();
          ctx.font = textFont(op.size);
          w = Math.max(10, ...lines.map((l) => ctx.measureText(l).width));
          ctx.restore();
        } catch {
          /* keep fallback width */
        }
        const x = vx(op.x, W);
        const y = vy(op.y, H);
        hit = px > x - 5 && px < x + w + 6 && py > y - 5 && py < y + lines.length * op.size * 1.32 + 4;
        break;
      }
      case "title":
        hit = py < PAD_TOP;
        break;
      case "underline":
        hit = segDist(px, py, vx(op.x, W), vy(op.y, H), vx(op.x + op.w, W), vy(op.y, H)) < R;
        break;
      case "arrow": {
        const r = resolveArrow(op, nodes, W, H);
        if (r) hit = segDist(px, py, r.a.x, r.a.y, r.b.x, r.b.y) < R;
        break;
      }
      case "section": {
        const x = vx(op.x, W);
        const y = vy(op.y, H);
        const w = (op.w != null ? op.w : 30) / 100 * Math.max(1, W - PAD * 2);
        hit = px > x - 5 && px < x + Math.max(90, w) + 6 && py > y - 6 && py < y + 22;
        break;
      }
      case "bullet": {
        const x = vx(op.x, W);
        const y = vy(op.y, H);
        const w = (op.w / 100) * Math.max(1, W - PAD * 2);
        hit = px > x - 5 && px < x + Math.max(60, w) + 6 && py > y - 6 && py < y + 22;
        break;
      }
      case "concept": {
        const x = vx(op.x, W);
        const y = vy(op.y, H);
        const w = (op.w / 100) * Math.max(1, W - PAD * 2);
        hit = px > x - 5 && px < x + w + 6 && py > y - 6 && py < y + 44;
        break;
      }
      default:
        break; // highlight/clear are not directly erasable
    }
    if (hit) return i;
  }
  return -1;
}

/* ---------------- board model (undoable) ---------------- */
export function cloneOps(ops) {
  try {
    return structuredClone(ops);
  } catch {
    /* fall through */
  }
  try {
    return JSON.parse(JSON.stringify(ops));
  } catch {
    return [];
  }
}

export class BoardModel {
  constructor() {
    this.ops = [];
    this.history = [];
    this.version = 0; // bumped on every mutation — renderers watch this
  }

  _snapshot() {
    this.history.push(cloneOps(this.ops));
    if (this.history.length > 60) this.history.shift();
  }

  commit(raw) {
    const op = sanitizeOp(raw);
    if (!op) return false;
    this._snapshot();
    if (op.op === "clear") this.ops = [];
    else this.ops.push(op);
    this.version++;
    return true;
  }

  removeAt(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.ops.length) return false;
    this._snapshot();
    this.ops.splice(i, 1);
    this.version++;
    return true;
  }

  undo() {
    if (!this.history.length) return false;
    this.ops = this.history.pop();
    this.version++;
    return true;
  }

  clear() {
    if (this.ops.length) this._snapshot();
    this.ops = [];
    this.version++;
  }

  // Full replacement (board load) — folds embedded clears.
  replace(rawOps) {
    this._snapshot();
    this.ops = [];
    for (const op of sanitizeOps(rawOps)) {
      if (op.op === "clear") this.ops = [];
      else this.ops.push(op);
    }
    this.version++;
  }

  toJSON() {
    return cloneOps(this.ops);
  }
}
