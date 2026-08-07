// templates.js — op-array generators for instant lesson layouts.
// Pure functions, no DOM, no bus: each returns a fresh array of draw-ops in
// the 0–100 virtual space (see ops.js). All inputs are coerced defensively —
// junk in produces a small sensible board, never a throw.
//
//   conceptMap(center, branches[])   radial map around a hub
//   timeline(events[{label, note}])  horizontal chain
//   architecture(layers[])           stacked layers, top to bottom
//   equation(steps[])                derivation lines, final one underlined
//
// DEMOS feeds the toolbar TEMPLATE dropdown with live examples so the board
// is never empty on first open.

const arr = (v) => (Array.isArray(v) ? v : []);
const s = (v, cap = 60) => (v == null ? "" : String(v)).slice(0, cap);

export function conceptMap(center, branches) {
  const c = s(center, 40).trim() || "CONCEPT";
  const bs = arr(branches)
    .map((b) => s(b, 34).trim())
    .filter(Boolean)
    .slice(0, 10);
  const ops = [
    { op: "title", text: c.toUpperCase() },
    { op: "node", id: "core", x: 50, y: 48, text: c, shape: "ellipse" },
  ];
  const n = bs.length;
  bs.forEach((b, i) => {
    const ang = ((-90 + (360 / n) * i) * Math.PI) / 180;
    const id = "b" + i;
    ops.push({
      op: "node",
      id,
      x: 50 + Math.cos(ang) * 34,
      y: 48 + Math.sin(ang) * 34,
      text: b,
      shape: "box",
    });
    ops.push({ op: "arrow", from: "core", to: id });
  });
  return ops;
}

export function timeline(events) {
  const ev = arr(events)
    .map((e) =>
      e && typeof e === "object" && !Array.isArray(e)
        ? { label: s(e.label, 26).trim(), note: s(e.note, 40).trim() }
        : { label: s(e, 26).trim(), note: "" }
    )
    .filter((e) => e.label)
    .slice(0, 8);
  const ops = [{ op: "title", text: "TIMELINE" }];
  const n = ev.length;
  const y = 44;
  ev.forEach((e, i) => {
    const x = n === 1 ? 50 : 10 + (80 / (n - 1)) * i;
    const id = "t" + i;
    ops.push({ op: "node", id, x, y, text: e.label, shape: "box" });
    if (i > 0) ops.push({ op: "arrow", from: "t" + (i - 1), to: id });
    if (e.note) ops.push({ op: "text", x: Math.max(2, x - 7), y: y + 13, text: e.note, size: 12 });
  });
  return ops;
}

export function architecture(layers) {
  const ls = arr(layers)
    .map((l) => s(l, 40).trim())
    .filter(Boolean)
    .slice(0, 7);
  const ops = [{ op: "title", text: "ARCHITECTURE" }];
  const n = ls.length;
  const top = 16;
  const bottom = 86;
  ls.forEach((l, i) => {
    const y = n === 1 ? 50 : top + ((bottom - top) / (n - 1)) * i;
    const id = "l" + i;
    ops.push({ op: "node", id, x: 50, y, text: l, shape: "box" });
    if (i > 0) ops.push({ op: "arrow", from: "l" + (i - 1), to: id });
  });
  return ops;
}

export function equation(steps) {
  const st = arr(steps)
    .map((x) => s(x, 60).trim())
    .filter(Boolean)
    .slice(0, 7);
  const ops = [{ op: "title", text: "DERIVATION" }];
  st.forEach((step, i) => {
    const y = 18 + i * 11;
    ops.push({ op: "text", x: 12, y, text: step, size: 17 });
    if (i === st.length - 1) {
      ops.push({
        op: "underline",
        x: 12,
        y: y + 9,
        w: Math.min(56, Math.max(12, step.length * 1.7)),
      });
    }
  });
  return ops;
}

/* ---------------- live demos for the TEMPLATE dropdown ---------------- */
export const DEMOS = [
  {
    key: "concept",
    label: "Concept Map",
    build: () =>
      conceptMap("JARVIS", ["HOLOGRAM", "WHITEBOARD", "TUTOR", "SMART HOME", "LAB", "BUDGET"]),
  },
  {
    key: "timeline",
    label: "Timeline",
    build: () =>
      timeline([
        { label: "WAKE", note: "hotword" },
        { label: "LISTEN", note: "speech → text" },
        { label: "THINK", note: "router → model" },
        { label: "ACT", note: "tools + bus" },
        { label: "SPEAK", note: "voice out" },
      ]),
  },
  {
    key: "architecture",
    label: "Architecture",
    build: () =>
      architecture(["CLIENT · HOLO UI", "EVENT BUS (WEBSOCKET)", "MODEL ROUTER", "TOOLS + MEMORY"]),
  },
  {
    key: "equation",
    label: "Equation",
    build: () => equation(["a² + b² = c²", "c² − b² = a²", "a = √(c² − b²)"]),
  },
];

export function demo(key) {
  const d = DEMOS.find((t) => t.key === key);
  return d ? d.build() : null;
}

export function defaultDemo() {
  return DEMOS[0].build();
}
