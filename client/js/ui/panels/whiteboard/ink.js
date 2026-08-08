// ink.js — holographic ink primitives for the whiteboard canvases.
// Every mark is drawn TWICE: a soft 8px-blur glow pass underneath, then a
// 1.5px bright core on top — translucent cyan light on dark glass. Amber is
// reserved for highlights/underlines. Text renders in Rajdhani and types on
// with a luminous block caret. All functions are defensive: bad input draws
// nothing rather than throwing.

import { NODE_FONT, TITLE_FONT, LABEL_FONT, textFont } from "./ops.js";

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
export const easeOut = (t) => 1 - Math.pow(1 - clamp01(t), 3);

/* ---------------- palette (tokens.css, cached) ---------------- */
let PAL = null;

export function palette(refresh = false) {
  if (PAL && !refresh) return PAL;
  let cs = null;
  try {
    cs = getComputedStyle(document.documentElement);
  } catch {
    /* no DOM — fall back to token defaults */
  }
  const v = (name, fb) => {
    const s = cs ? cs.getPropertyValue(name).trim() : "";
    return s || fb;
  };
  PAL = {
    cyan: v("--cyan-400", "#4de8ff"),
    bright: v("--cyan-200", "#bff4ff"),
    dim: v("--cyan-500", "#1fa8c9"),
    amber: v("--amber", "#ffb84d"),
    green: v("--green", "#58ffb1"),
    text: v("--text", "#d8f4ff"),
    faintText: v("--text-dim", "#7fb4c9"),
    bg: v("--bg-1", "#04101f"),
  };
  return PAL;
}

// "#rgb"/"#rrggbb" -> rgba(); anything else passes through untouched.
export function alpha(color, a) {
  if (typeof color !== "string") return color;
  const c = color.trim();
  let r, g, b;
  if (/^#[0-9a-f]{6}$/i.test(c)) {
    r = parseInt(c.slice(1, 3), 16);
    g = parseInt(c.slice(3, 5), 16);
    b = parseInt(c.slice(5, 7), 16);
  } else if (/^#[0-9a-f]{3}$/i.test(c)) {
    r = parseInt(c[1] + c[1], 16);
    g = parseInt(c[2] + c[2], 16);
    b = parseInt(c[3] + c[3], 16);
  } else {
    return color;
  }
  return `rgba(${r},${g},${b},${clamp01(a)})`;
}

function coreOf(color) {
  const p = palette();
  if (color === p.amber) return "#ffe9c4";
  if (color === p.cyan) return p.bright;
  return color;
}

export function clearCtx(ctx, W, H) {
  try {
    ctx.clearRect(0, 0, W, H);
  } catch {
    /* detached context */
  }
}

/* ---------------- the double-pass stroke ---------------- */
// build(ctx) adds path segments; stroked twice (glow under, core over).
export function glowStroke(ctx, build, o = {}) {
  const p = palette();
  const color = o.color || p.cyan;
  ctx.save();
  try {
    ctx.lineJoin = ctx.lineCap = "round";
    if (o.alpha != null) ctx.globalAlpha *= clamp01(o.alpha);
    if (o.dash) {
      try {
        ctx.setLineDash(o.dash);
        ctx.lineDashOffset = o.dashOffset || 0;
      } catch {
        /* dash unsupported — draw solid */
      }
    }
    // pass 1 — soft glow underneath
    ctx.strokeStyle = alpha(color, 0.5);
    ctx.lineWidth = o.glowWidth || 3.5;
    ctx.shadowColor = color;
    ctx.shadowBlur = o.blur == null ? 8 : o.blur;
    ctx.beginPath();
    build(ctx);
    ctx.stroke();
    // pass 2 — thin bright core
    ctx.shadowBlur = 0;
    ctx.strokeStyle = o.coreColor || coreOf(color);
    ctx.lineWidth = o.coreWidth || 1.5;
    ctx.beginPath();
    build(ctx);
    ctx.stroke();
  } catch {
    /* never let one mark kill the frame */
  }
  ctx.restore();
}

/* ---------------- glowing text (single string) ---------------- */
export function glowText(ctx, text, x, y, o = {}) {
  const p = palette();
  const color = o.color || p.text;
  ctx.save();
  try {
    ctx.font = o.font || textFont(o.size || 14);
    ctx.textAlign = o.align || "left";
    ctx.textBaseline = o.baseline || "top";
    if (o.alpha != null) ctx.globalAlpha *= clamp01(o.alpha);
    ctx.shadowColor = o.glowColor || color;
    ctx.shadowBlur = 8;
    ctx.fillStyle = alpha(color, 0.6);
    ctx.fillText(text, x, y);
    ctx.shadowBlur = 0;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  } catch {
    /* bad text input — skip */
  }
  ctx.restore();
}

/* ---------------- typed-on text with caret ---------------- */
// o: {x, y, text, size, prog, time, caret, font, color, align, glowColor}
export function typeOn(ctx, o = {}) {
  const full = String(o.text ?? "");
  const prog = clamp01(o.prog == null ? 1 : o.prog);
  const size = o.size || 14;
  const font = o.font || textFont(size);
  const p = palette();
  const color = o.color || p.text;
  const chars = prog >= 1 ? full.length : Math.floor(prog * full.length);
  const shown = full.slice(0, chars);
  const lines = shown.split("\n");
  const lh = size * 1.32;
  for (let i = 0; i < lines.length; i++) {
    glowText(ctx, lines[i], o.x, o.y + i * lh, {
      font,
      color,
      align: o.align,
      glowColor: o.glowColor,
    });
  }
  if (o.caret && prog < 1) {
    // luminous block caret at the write head (blinks on a 700ms cycle)
    const on = ((o.time || 0) % 700) < 490;
    if (on) {
      ctx.save();
      try {
        ctx.font = font;
        const last = lines[lines.length - 1] || "";
        let w = 0;
        try {
          w = ctx.measureText(last).width;
        } catch {
          /* keep 0 */
        }
        const cx = o.x + (o.align === "center" ? w / 2 : w) + 2;
        const cy = o.y + (lines.length - 1) * lh;
        ctx.shadowColor = p.cyan;
        ctx.shadowBlur = 8;
        ctx.fillStyle = alpha(p.cyan, 0.9);
        ctx.fillRect(cx, cy + size * 0.08, Math.max(2, size * 0.42), size);
      } catch {
        /* caret is decoration only */
      }
      ctx.restore();
    }
  }
}

/* ---------------- shapes ---------------- */
function roundRectPath(c, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

// n: {cx, cy, w, h, shape, text} — scales in as prog runs 0->1.
export function node(ctx, n, prog, o = {}) {
  if (!n) return;
  const p = palette();
  const t = clamp01(prog);
  const s = 0.72 + 0.28 * easeOut(t);
  const color = o.highlighted ? p.amber : p.cyan;
  ctx.save();
  try {
    ctx.globalAlpha = t;
    ctx.translate(n.cx, n.cy);
    ctx.scale(s, s);
    ctx.translate(-n.cx, -n.cy);
    const path = (c) => {
      if (n.shape === "ellipse") c.ellipse(n.cx, n.cy, n.w / 2, n.h / 2, 0, 0, Math.PI * 2);
      else roundRectPath(c, n.cx - n.w / 2, n.cy - n.h / 2, n.w, n.h, 5);
    };
    ctx.fillStyle = alpha(color, o.highlighted ? 0.1 : 0.07);
    ctx.beginPath();
    path(ctx);
    ctx.fill();
    glowStroke(ctx, path, { color });
    const textAlpha = clamp01((t - 0.35) / 0.65);
    if (n.text && textAlpha > 0) {
      glowText(ctx, n.text, n.cx, n.cy + 1, {
        font: NODE_FONT,
        color: o.highlighted ? "#ffe9c4" : p.text,
        align: "center",
        baseline: "middle",
        alpha: textAlpha,
        glowColor: color,
      });
    }
  } catch {
    /* skip malformed node */
  }
  ctx.restore();
}

// Arrow draws on via dash offset along the path; head + label fade in late.
export function arrow(ctx, a, b, o = {}) {
  if (!a || !b) return;
  const p = palette();
  const t = clamp01(o.prog == null ? 1 : o.prog);
  const L = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(L > 0) || t <= 0) return;
  glowStroke(
    ctx,
    (c) => {
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
    },
    { color: p.cyan, dash: [L, L], dashOffset: L * (1 - t) }
  );
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  if (t > 0.8) {
    const ha = clamp01((t - 0.8) / 0.2);
    const hl = 9;
    glowStroke(
      ctx,
      (c) => {
        c.moveTo(b.x, b.y);
        c.lineTo(b.x - hl * Math.cos(ang - 0.42), b.y - hl * Math.sin(ang - 0.42));
        c.moveTo(b.x, b.y);
        c.lineTo(b.x - hl * Math.cos(ang + 0.42), b.y - hl * Math.sin(ang + 0.42));
      },
      { color: p.cyan, alpha: ha }
    );
  }
  if (o.label && t > 0.55) {
    const la = clamp01((t - 0.55) / 0.45);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    ctx.save();
    try {
      ctx.globalAlpha = la;
      ctx.font = LABEL_FONT;
      let tw = 30;
      try {
        tw = ctx.measureText(o.label).width;
      } catch {
        /* keep fallback */
      }
      ctx.fillStyle = alpha(p.bg, 0.85);
      ctx.fillRect(mx - tw / 2 - 5, my - 9, tw + 10, 18);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = p.faintText;
      ctx.fillText(o.label, mx, my + 0.5);
    } catch {
      /* label is optional decoration */
    }
    ctx.restore();
  }
}

// Amber emphasis line, wipes left to right.
export function underline(ctx, x0, x1, y, prog) {
  const p = palette();
  const t = clamp01(prog == null ? 1 : prog);
  if (t <= 0) return;
  const xe = x0 + (x1 - x0) * t;
  glowStroke(
    ctx,
    (c) => {
      c.moveTo(x0, y);
      c.lineTo(xe, y);
    },
    { color: p.amber, coreWidth: 1.6 }
  );
}

// Freehand stroke; pts are pixel-space [x, y] pairs, drawn point-by-point.
export function freehand(ctx, pts, prog, colorToken, width) {
  if (!Array.isArray(pts) || pts.length < 2) return;
  const p = palette();
  const t = clamp01(prog == null ? 1 : prog);
  const shown = t >= 1 ? pts.length : Math.max(2, Math.round(t * pts.length));
  const color = colorToken === "amber" ? p.amber : p.cyan;
  const w = Number.isFinite(width) ? width : 2;
  glowStroke(
    ctx,
    (c) => {
      c.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < shown; i++) c.lineTo(pts[i][0], pts[i][1]);
    },
    { color, coreWidth: Math.max(1.2, w * 0.75), glowWidth: w + 2 }
  );
}

// Board title: Orbitron, centered, typed on, with a luminous rule beneath.
export function title(ctx, W, text, prog, time) {
  const p = palette();
  const t = clamp01(prog == null ? 1 : prog);
  typeOn(ctx, {
    x: W / 2,
    y: 10,
    text,
    size: 19,
    prog: t,
    time,
    caret: t < 1,
    font: TITLE_FONT,
    color: p.cyan,
    align: "center",
    glowColor: p.cyan,
  });
  let tw = 120;
  try {
    ctx.save();
    ctx.font = TITLE_FONT;
    tw = ctx.measureText(String(text || "")).width + 26;
    ctx.restore();
  } catch {
    /* keep fallback */
  }
  const w = Math.min(W - 60, tw) * easeOut(t);
  if (w > 2) {
    glowStroke(
      ctx,
      (c) => {
        c.moveTo(W / 2 - w / 2, 36);
        c.lineTo(W / 2 + w / 2, 36);
      },
      { color: p.cyan, alpha: 0.6, coreWidth: 1.2, glowWidth: 2.5 }
    );
  }
}

// Amber attention ring that blooms around a node during the highlight reveal.
export function highlightRing(ctx, n, prog) {
  if (!n) return;
  const p = palette();
  const t = clamp01(prog);
  const grow = 1 + 0.45 * easeOut(t);
  const fade = clamp01(1 - Math.abs(t - 0.55) / 0.55);
  if (fade <= 0) return;
  glowStroke(
    ctx,
    (c) => c.ellipse(n.cx, n.cy, (n.w / 2 + 9) * grow, (n.h / 2 + 9) * grow, 0, 0, Math.PI * 2),
    { color: p.amber, alpha: fade, blur: 14 }
  );
}

/* ---------------- teaching-lesson primitives ---------------- */
// Wrap `text` to `maxW` px in the current ctx font; returns an array of lines.
function wrapLines(ctx, text, maxW) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const word of words) {
    const trial = cur ? cur + " " + word : word;
    let w = maxW + 1;
    try {
      w = ctx.measureText(trial).width;
    } catch {
      /* keep overflow guess */
    }
    if (w > maxW && cur) {
      lines.push(cur);
      cur = word;
    } else {
      cur = trial;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

// How many characters of a wrapped block to reveal at progress `prog`.
function typedSlice(lines, prog) {
  const total = lines.reduce((n, l) => n + l.length, 0);
  const show = prog >= 1 ? total : Math.floor(clamp01(prog) * total);
  const out = [];
  let left = show;
  for (const line of lines) {
    if (left <= 0) {
      out.push("");
      continue;
    }
    out.push(line.slice(0, left));
    left -= line.length;
  }
  return out;
}

// Section header (Orbitron-ish, cyan) with an amber rule wiping in beneath it.
// o: {x, y, w, prog, time}
export function section(ctx, o = {}) {
  const p = palette();
  const t = clamp01(o.prog == null ? 1 : o.prog);
  const label = String(o.text || "").toUpperCase();
  typeOn(ctx, {
    x: o.x,
    y: o.y,
    text: label,
    size: 13,
    prog: t,
    time: o.time,
    caret: t < 1,
    font: '700 13px "Orbitron", sans-serif',
    color: p.cyan,
    glowColor: p.cyan,
  });
  let tw = 90;
  try {
    ctx.save();
    ctx.font = '700 13px "Orbitron", sans-serif';
    tw = ctx.measureText(label).width;
    ctx.restore();
  } catch {
    /* keep fallback */
  }
  const ruleW = Math.max(tw + 6, o.w || 0);
  const xe = o.x + ruleW * easeOut(t);
  if (xe > o.x + 2) {
    glowStroke(
      ctx,
      (c) => {
        c.moveTo(o.x, o.y + 18);
        c.lineTo(xe, o.y + 18);
      },
      { color: p.amber, alpha: 0.7, coreWidth: 1.4, glowWidth: 2.5 }
    );
  }
}

// Checklist / step line. A holo check mark (green) or step dot draws in first,
// then the text types on beside it. o: {x, y, w, text, check, prog, time}
export function bullet(ctx, o = {}) {
  const p = palette();
  const t = clamp01(o.prog == null ? 1 : o.prog);
  const size = 12.5;
  const boxT = clamp01(t / 0.28); // marker completes in the first ~28%
  const bx = o.x;
  const by = o.y + 1;

  if (o.check) {
    // small rounded box + green check that draws on
    glowStroke(
      ctx,
      (c) => {
        const s = 12;
        c.moveTo(bx + 2, by);
        c.lineTo(bx + s, by);
        c.lineTo(bx + s, by + s - 2);
        c.lineTo(bx + 2, by + s - 2);
        c.closePath();
      },
      { color: p.cyan, alpha: 0.55 * boxT, coreWidth: 1.2 }
    );
    if (boxT > 0.15) {
      const ca = clamp01((boxT - 0.15) / 0.85);
      const s = 12;
      glowStroke(
        ctx,
        (c) => {
          c.moveTo(bx + 3, by + s / 2);
          c.lineTo(bx + s / 2 - 0.5, by + s - 3);
          c.lineTo(bx + s + 1, by + 1);
        },
        { color: p.green, alpha: ca, coreWidth: 1.6, glowWidth: 3 }
      );
    }
  } else {
    // step dot
    ctx.save();
    try {
      ctx.globalAlpha = boxT;
      ctx.shadowColor = p.cyan;
      ctx.shadowBlur = 8;
      ctx.fillStyle = alpha(p.cyan, 0.9);
      ctx.beginPath();
      ctx.arc(bx + 4, by + 5, 2.6, 0, Math.PI * 2);
      ctx.fill();
    } catch {
      /* dot is decoration */
    }
    ctx.restore();
  }

  // text types on after the marker (remap prog so text starts once marker set)
  const textProg = clamp01((t - 0.22) / 0.78);
  const tx = o.x + 20;
  const maxW = Math.max(40, (o.w || 42) - 4);
  ctx.save();
  ctx.font = textFont(size);
  const lines = wrapLines(ctx, o.text, maxW);
  ctx.restore();
  const shown = typedSlice(lines, textProg);
  const lh = size * 1.32;
  for (let i = 0; i < shown.length; i++) {
    glowText(ctx, shown[i], tx, o.y + i * lh, {
      font: textFont(size),
      color: p.text,
      glowColor: p.cyan,
    });
  }
}

// Key-concept card: a materialising box, a bold cyan TERM, and its definition
// wrapped beneath in dimmer text. o: {x, y, w, term, def, prog, time}
export function concept(ctx, o = {}) {
  const p = palette();
  const t = clamp01(o.prog == null ? 1 : o.prog);
  const termSize = 13;
  const defSize = 11;
  const x = o.x;
  const y = o.y;
  const wPx = o.w;

  // measure to size the box height (term line + wrapped def lines)
  ctx.save();
  ctx.font = textFont(defSize);
  const defLines = wrapLines(ctx, o.def, wPx - 18);
  ctx.restore();
  const padY = 6;
  const termH = 18;
  const defH = defLines.length * defSize * 1.28;
  const boxH = padY * 2 + termH + (o.def ? defH + 2 : 0);

  // box materialises (scales/fades in) over the first 30%
  const boxT = easeOut(clamp01(t / 0.3));
  ctx.save();
  try {
    ctx.globalAlpha = clamp01(t / 0.3);
    const cx = x + wPx / 2;
    const cy = y + boxH / 2;
    const sc = 0.85 + 0.15 * boxT;
    ctx.translate(cx, cy);
    ctx.scale(sc, sc);
    ctx.translate(-cx, -cy);
    ctx.fillStyle = alpha(p.cyan, 0.05);
    ctx.beginPath();
    roundRectPath(ctx, x, y, wPx, boxH, 5);
    ctx.fill();
    glowStroke(ctx, (c) => roundRectPath(c, x, y, wPx, boxH, 5), {
      color: p.cyan,
    });
  } catch {
    /* skip malformed card */
  }
  ctx.restore();

  // term types on (30%..65%), bold cyan
  const termProg = clamp01((t - 0.3) / 0.35);
  ctx.save();
  ctx.font = `700 ${termSize}px "Rajdhani", sans-serif`;
  const termLines = wrapLines(ctx, o.term, wPx - 16);
  ctx.restore();
  const termShown = typedSlice(termLines, termProg);
  for (let i = 0; i < termShown.length; i++) {
    glowText(ctx, termShown[i], x + 8, y + padY + i * termSize * 1.2, {
      font: `700 ${termSize}px "Rajdhani", sans-serif`,
      color: p.bright,
      glowColor: p.cyan,
    });
  }

  // definition types on last (65%..100%), dimmer
  if (o.def) {
    const defProg = clamp01((t - 0.6) / 0.4);
    const defShown = typedSlice(defLines, defProg);
    const dy = y + padY + termLines.length * termSize * 1.2 + 3;
    for (let i = 0; i < defShown.length; i++) {
      glowText(ctx, defShown[i], x + 8, dy + i * defSize * 1.28, {
        font: textFont(defSize),
        color: p.faintText,
        glowColor: p.dim,
      });
    }
  }
}

/* ---------------- blueprint dot-grid backdrop ---------------- */
export function dotGrid(ctx, W, H) {
  const p = palette();
  ctx.save();
  try {
    const gap = 24;
    for (let y = gap, ry = 0; y < H; y += gap, ry++) {
      for (let x = gap, rx = 0; x < W; x += gap, rx++) {
        const major = rx % 4 === 3 && ry % 4 === 3;
        ctx.fillStyle = alpha(p.cyan, major ? 0.16 : 0.08);
        ctx.beginPath();
        ctx.arc(x, y, major ? 1.1 : 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } catch {
    /* backdrop is cosmetic */
  }
  ctx.restore();
}
