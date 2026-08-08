// DESIGN HOLOGRAM RENDERER — JARVIS projects a DESIGN SPEC as an interactive
// hologram: the designed device floats on the pedestal, every part is
// selectable + labeled with its FUNCTION, explodable, with a DOWNLOAD STL
// button. This is Jarvis showing you the thing he designed.
//
//   JBus.on("design.model", { spec })  where spec =
//     { name,
//       parts: [{ id, name, function, shape, size, pos, rot, color, group }],
//       summary }
//
//   shape ∈ box|cylinder|cone|sphere|torus|tube|capsule
//   size  : per-primitive dims in CENTIMETRES (see SHAPES below)
//   pos   : [x,y,z] cm (device space, origin ~centre) ; rot : [x,y,z] radians
//
//   JBus.on("design.result", { stl_url })  → reveals a DOWNLOAD STL button
//     that fetches the engine-built mesh. If no url ever arrives, the button
//     still exports an ASCII STL assembled from the primitives we rendered.
//
// HONESTY: this renders the DESIGN the engine handed us. A shape that reads as
// engineering-sound and prints is NOT a guaranteed working physical device —
// the STL is the geometry we drew, nothing here validates that it functions.
//
// Standalone projector: owns its own root group, reuses the shared camera /
// raycast / frame loop (mirrors molecule.js). One thing on the pedestal at a
// time — showing a design clears the molecule + scenario, and they clear us.
// Fully defensive: unknown shape → skip that part; empty spec → toast; never
// throws. Exposes window.DesignView = { show, clear, explode }.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, camera, onFrame, raycast, lookTarget } from "../stage.js";
import { holoSurface, holoEdges, holoTime, setBoost } from "./holo-material.js";

/* ---------- stage placement (mirrors molecule.js pedestal) ---------- */
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
const PEDESTAL = HOLO_DISPLAY
  ? new THREE.Vector3(0, 0, 0.5)
  : new THREE.Vector3(0.1, 0, 0.4);
const MOUNT_HOME = new THREE.Vector3(0, 1.3, 0);
const ENVELOPE = 2.6; // longest device dimension → world units (design centred)

const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings — same pedestal signature as viewer.js / molecule.js
for (const [r, op] of [[1.5, 0.5], [1.28, 0.25], [1.05, 0.15]]) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(r - 0.02, r, 72),
    new THREE.MeshBasicMaterial({
      color: 0x4de8ff, transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  root.add(ring);
}

const mount = new THREE.Group();      // the whole device; spins + scales
mount.position.copy(MOUNT_HOME);
root.add(mount);

const partGroup = new THREE.Group();  // every part lives here
mount.add(partGroup);

/* ---------- state ---------- */
const appearSpring = new Spring(0, 55, 13);
const scaleSpring = new Spring(1, 60, 14);
const explodeSpring = new Spring(0, 45, 12); // 0 assembled … 1 exploded
let spin = true;
let hovered = null;
let selected = null;
let modelName = "Design";
let stlUrl = null;               // set by design.result
let lastSpec = null;             // for replay

// current parts: [{ mesh, part, home:Vector3, dir:Vector3 }]
let parts = [];

const _v = new THREE.Vector3();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

/* ---------- primitive builders (all dims in CENTIMETRES) ------------------
   size shapes:
     box:      [w, h, d]
     cylinder: [radius, height]   or [rTop, rBottom, height]
     cone:     [radius, height]
     sphere:   [radius]
     torus:    [radius, tube]
     capsule:  [radius, length]
     tube:     [radius, length]   (rendered as a short swept curve)          */
const num = (v, d = 1) => (Number.isFinite(Number(v)) ? Number(v) : d);
const arr = (v) => (Array.isArray(v) ? v : []);

function makeGeometry(shape, size) {
  const s = arr(size);
  switch (String(shape || "").toLowerCase()) {
    case "box":
    case "cube":
    case "block":
      return new THREE.BoxGeometry(num(s[0], 1), num(s[1], 1), num(s[2], 1));
    case "cylinder":
    case "tube_solid": {
      if (s.length >= 3)
        return new THREE.CylinderGeometry(num(s[0], 0.5), num(s[1], 0.5), num(s[2], 1), 40);
      return new THREE.CylinderGeometry(num(s[0], 0.5), num(s[0], 0.5), num(s[1], 1), 40);
    }
    case "cone":
      return new THREE.ConeGeometry(num(s[0], 0.5), num(s[1], 1), 40);
    case "sphere":
    case "ball":
      return new THREE.SphereGeometry(num(s[0], 0.5), 32, 24);
    case "torus":
    case "ring":
      return new THREE.TorusGeometry(num(s[0], 0.6), num(s[1], 0.18), 20, 48);
    case "capsule":
    case "pill":
      return new THREE.CapsuleGeometry(num(s[0], 0.3), num(s[1], 1), 12, 24);
    case "tube":
    case "pipe":
    case "hose": {
      // a short swept curve so a "tube" reads as a bent conduit, not a rod
      const r = num(s[0], 0.15), len = num(s[1], 1.2);
      const h = len * 0.5;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-h, 0, 0),
        new THREE.Vector3(-h * 0.3, h * 0.35, 0),
        new THREE.Vector3(h * 0.3, -h * 0.35, 0),
        new THREE.Vector3(h, 0, 0),
      ]);
      return new THREE.TubeGeometry(curve, 40, r, 16, false);
    }
    default:
      return null; // unknown → caller skips
  }
}

/* ---------- part colour: designer hint blended toward holo cyan ---------- */
const CYAN = new THREE.Color(0x4de8ff);
function partColor(hex) {
  let c;
  try {
    c = hex == null ? CYAN.clone() : new THREE.Color(hex);
  } catch {
    c = CYAN.clone();
  }
  return "#" + c.lerp(CYAN, 0.35).getHexString();
}

/* ---------- build one part (holo material + edge overlay + metadata) ------ */
function buildPart(spec, index) {
  const geo = makeGeometry(spec.shape, spec.size);
  if (!geo) {
    console.info(`[design] skipping part "${spec?.name || spec?.id || index}" — unknown shape "${spec?.shape}"`);
    return null;
  }
  const colorHex = partColor(spec.color);
  const mesh = new THREE.Mesh(geo, holoSurface(colorHex));
  mesh.add(holoEdges(geo, 0x7cebff, 0.5));

  const p = arr(spec.pos);
  mesh.position.set(num(p[0], 0), num(p[1], 0), num(p[2], 0));
  const r = arr(spec.rot);
  mesh.rotation.set(num(r[0], 0), num(r[1], 0), num(r[2], 0));

  mesh.userData.part = {
    id: spec.id || spec.name || `part_${index}`,
    name: spec.name || `Component ${index + 1}`,
    blurb: spec.function || spec.blurb || "No function on file.",
    group: spec.group || null,
  };
  return mesh;
}

/* ---------- fit the whole device into the stage envelope, centred -------- */
function fitAndCenter() {
  partGroup.position.set(0, 0, 0);
  partGroup.scale.setScalar(1);
  partGroup.updateMatrixWorld(true);
  _box.setFromObject(partGroup);
  if (_box.isEmpty()) return;
  _box.getSize(_size);
  _box.getCenter(_center);
  const span = Math.max(_size.x, _size.y, _size.z, 0.001);
  const scale = ENVELOPE / span;
  // centre the parts about the group origin, then uniformly scale the group
  for (const pt of parts) {
    pt.mesh.position.sub(_center);
    pt.home.copy(pt.mesh.position);
  }
  partGroup.scale.setScalar(scale);
  computeExplodeDirs();
}

/* ---------- radial explode directions from device centre ---------- */
function computeExplodeDirs() {
  for (const pt of parts) {
    pt.dir.copy(pt.home);
    if (pt.dir.lengthSq() < 1e-6) {
      // a centred part still needs a way out — push it up so it clears
      pt.dir.set(0, 1, 0);
    } else {
      pt.dir.normalize();
    }
  }
}

/* ---------- dispose current device ---------- */
function disposeDevice() {
  for (const pt of parts) {
    pt.mesh.geometry?.dispose?.();
    pt.mesh.material?.dispose?.();
    const line = pt.mesh.children.find((c) => c.isLineSegments);
    line?.geometry?.dispose?.();
    line?.material?.dispose?.();
  }
  while (partGroup.children.length) partGroup.remove(partGroup.children[0]);
  parts = [];
  hovered = selected = null;
  hideCallout();
}

/* ---------- entry point: the bus command ---------- */
function show(payload) {
  const spec = payload && payload.spec ? payload.spec
             : (payload && Array.isArray(payload.parts) ? payload : null);
  if (!spec || typeof spec !== "object") {
    window.toast?.("warn", "Empty design payload — nothing to project.");
    return;
  }
  if (!Array.isArray(spec.parts) || spec.parts.length === 0) {
    window.toast?.("warn", "Design spec had no parts to project.");
    return;
  }

  // One thing on the pedestal at a time — clear the other projectors.
  try { window.MolSim?.close?.(); } catch {}
  try { window.Scenario?.clear?.(); } catch {}

  disposeDevice();
  lastSpec = spec;
  stlUrl = null;

  spec.parts.forEach((ps, i) => {
    const mesh = buildPart(ps || {}, i);
    if (!mesh) return;
    partGroup.add(mesh);
    parts.push({
      mesh,
      part: mesh.userData.part,
      home: mesh.position.clone(),
      dir: new THREE.Vector3(),
    });
  });

  if (!parts.length) {
    window.toast?.("warn", "No usable parts in this design — all shapes unknown.");
    return;
  }

  fitAndCenter();

  modelName = typeof spec.name === "string" && spec.name.trim()
    ? spec.name.trim() : "Design";

  root.visible = true;
  appearSpring.snap(0); appearSpring.target = 1;
  scaleSpring.snap(HOLO_DISPLAY ? 1.1 : 1.0);
  explodeSpring.snap(0);
  spin = true;
  mount.rotation.set(0, 0, 0);
  lookTarget.set(HOLO_DISPLAY ? 0 : 0.1, 1.15, 0);

  ensureControls();
  setLabel(modelName);
  buildPartList();
  updateStlButton();
  showcaseLayout(); // holograms get visual priority — dock work panels aside
  window.toast?.("info", `Projecting design: ${modelName}`);
  JBus.emitLocal("design.rendered", {
    name: modelName, parts: parts.length, summary: spec.summary || "",
  });
}

/* ---------- coexistence: dock work panels aside (mirrors molecule.js) ----- */
function showcaseLayout() {
  const P = window.Panels;
  if (!P) return;
  const w = innerWidth, h = innerHeight;
  const colW = Math.min(430, Math.max(340, w * 0.30));
  const colX = w - colW - 14;
  let y = 62;
  for (const id of ["whiteboard", "rnd", "research", "tutor"]) {
    const el = P.isOpen?.(id) ? P.el?.(id) : null;
    if (!el) continue;
    el.classList.remove("fullscreen");
    el.style.left = colX + "px";
    el.style.top = y + "px";
    el.style.width = colW + "px";
    el.style.height = Math.min(360, h - y - 90) + "px";
    try { P.el(id).__def?.onResize?.(); } catch {}
    y += Math.min(360, h - y - 90) + 12;
  }
}

function clear() {
  disposeDevice();
  root.visible = false;
  hideControls();
  lookTarget.set(0, 1.15, 0);
}

/* ---------- bus wiring ---------- */
JBus.on("design.model", show);
JBus.on("design.clear", clear);
JBus.on("design.result", (d) => {
  if (d && typeof d.stl_url === "string" && d.stl_url) {
    stlUrl = d.stl_url;
    updateStlButton();
  }
});
// A molecule / scenario taking the stage clears us (don't fight for the pedestal).
JBus.on("molsim.show", () => { if (root.visible) clear(); });
JBus.on("sim.scenario", () => { if (root.visible) clear(); });
JBus.on("hologram.load", () => { if (root.visible) clear(); });
JBus.on("design.command", (d) => {
  if (!d?.action) return;
  if (d.action === "replay") replay();
  else if (d.action === "spin_toggle") spin = !spin;
  else if (d.action === "explode") explode(true);
  else if (d.action === "assemble") explode(false);
  else if (d.action === "close" || d.action === "clear") clear();
});

function replay() {
  if (lastSpec) show({ spec: lastSpec });
}

/* ---------- explode / assemble ---------- */
function explode(on) {
  explodeSpring.target = on ? 1 : 0;
  syncControls();
}
function isExploded() { return explodeSpring.target > 0.5; }

/* ---------- picking (own lightweight picker, mirrors molecule.js) ---------- */
const canvas = document.getElementById("stage-canvas");

function partMeshes() { return parts.map((p) => p.mesh); }

function partOf(obj) {
  for (let o = obj; o; o = o.parent) {
    if (o.isMesh && o.userData?.part) return o;
  }
  return null;
}

function pickPart(clientX, clientY) {
  if (!root.visible || !parts.length) return null;
  const hits = raycast(clientX, clientY, partMeshes());
  for (const h of hits) {
    const mesh = partOf(h.object);
    if (mesh) return mesh;
  }
  return null;
}

function selectMesh(mesh) {
  if (selected && selected !== mesh) setBoost(selected, 0);
  selected = mesh;
  if (mesh) {
    setBoost(mesh, 1);
    showCallout(mesh);
  } else {
    hideCallout();
  }
  syncPartList();
}

function onHover(e) {
  if (!root.visible || !parts.length || dragging) return;
  const mesh = pickPart(e.clientX, e.clientY);
  if (hovered && hovered !== mesh && hovered !== selected) setBoost(hovered, 0);
  hovered = mesh;
  if (mesh) {
    if (mesh !== selected) setBoost(mesh, 0.5);
    canvas.style.cursor = "pointer";
  } else {
    canvas.style.cursor = "";
  }
}

function onClick(e) {
  if (!root.visible || !parts.length) return;
  if (suppressClick) { suppressClick = false; return; }
  selectMesh(pickPart(e.clientX, e.clientY));
}

canvas?.addEventListener("pointermove", onHover);
canvas?.addEventListener("click", onClick);
canvas?.addEventListener("wheel", (e) => {
  if (!root.visible || !parts.length) return;
  scaleSpring.target = THREE.MathUtils.clamp(
    scaleSpring.target * (e.deltaY > 0 ? 0.92 : 1.08), 0.4, 2.6);
}, { passive: true });

// drag to orbit (only when a design is showing)
let dragging = false, lastX = 0, lastY = 0, dragTravel = 0, suppressClick = false;
canvas?.addEventListener("pointerdown", (e) => {
  if (!root.visible || !parts.length) return;
  dragging = true; dragTravel = 0; lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointermove", (e) => {
  if (!dragging) return;
  dragTravel += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
  mount.rotation.y += (e.clientX - lastX) * 0.008;
  mount.rotation.x = THREE.MathUtils.clamp(
    mount.rotation.x + (e.clientY - lastY) * 0.005, -0.7, 0.7);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointerup", () => {
  if (dragging && dragTravel > 4) suppressClick = true; // a drag is not a click
  dragging = false;
});

/* ---------- DOM: control strip + part list + callout --------------------- */
const calloutLayer = document.getElementById("callout-layer") || document.body;

let styleEl = document.getElementById("design-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "design-style";
  styleEl.textContent = `
    .design-strip {
      position: absolute; left: 50%; transform: translateX(-50%);
      bottom: 90px; display: flex; align-items: center; gap: 10px;
      padding: 8px 12px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 8px; background: rgba(4,16,31,0.7);
      backdrop-filter: blur(8px); z-index: 41; pointer-events: auto;
      font-family: var(--f-mono, monospace); max-width: 92vw; flex-wrap: wrap;
    }
    .design-strip.holo { bottom: 40px; }
    .design-strip button, .design-strip a.design-dl {
      font-family: var(--f-mono, monospace); font-size: 10px; letter-spacing: 2px;
      color: var(--cyan-200, #aee8ff); background: rgba(2,10,20,.6);
      border: 1px solid var(--a-border, rgba(77,232,255,.4)); border-radius: 4px;
      padding: 5px 10px; cursor: pointer; text-decoration: none; display: inline-block;
    }
    .design-strip button:hover, .design-strip a.design-dl:hover { background: rgba(77,232,255,.18); }
    .design-strip button.active { background: rgba(77,232,255,.28); color: #fff; }
    .design-strip a.design-dl { color: #cfffe0; border-color: rgba(125,255,176,.5); }
    .design-strip a.design-dl:hover { background: rgba(125,255,176,.16); }
    .design-label {
      color: var(--cyan-300, #7cebff); font-size: 11px; letter-spacing: 3px;
      max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .design-list {
      position: absolute; left: 14px; top: 50%; transform: translateY(-50%);
      width: 210px; max-height: 66vh; overflow-y: auto; z-index: 40;
      padding: 10px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 8px; background: rgba(4,16,31,0.66);
      backdrop-filter: blur(8px); font-family: var(--f-mono, monospace);
      pointer-events: auto;
    }
    .design-list.holo { left: 20px; }
    .design-list .dl-head {
      font-family: var(--f-display, sans-serif); font-size: 10px; letter-spacing: 3px;
      color: var(--cyan-300, #7cebff); margin-bottom: 8px; padding-bottom: 6px;
      border-bottom: 1px solid var(--a-border, rgba(77,232,255,.25));
    }
    .design-list .dl-item {
      display: flex; align-items: center; gap: 7px; padding: 5px 6px; cursor: pointer;
      font-size: 11px; color: var(--cyan-200, #aee8ff); border-radius: 4px;
      letter-spacing: 1px; line-height: 1.3;
    }
    .design-list .dl-item:hover { background: rgba(77,232,255,.12); }
    .design-list .dl-item.sel { background: rgba(77,232,255,.24); color: #fff; }
    .design-list .dl-dot { width: 9px; height: 9px; border-radius: 2px; flex: 0 0 auto;
      box-shadow: 0 0 6px currentColor; }
    .design-callout {
      position: absolute; width: 236px; pointer-events: auto; z-index: 42;
      background: var(--glass, rgba(7,22,38,0.7)); border: 1px solid var(--cyan-400, #4de8ff);
      border-radius: 6px; padding: 10px 12px; backdrop-filter: blur(8px);
      box-shadow: 0 0 20px rgba(77,232,255,0.2);
      font-family: var(--f-ui, sans-serif);
    }
    .design-callout .dc-name {
      font-family: var(--f-display, sans-serif); font-size: 11px; letter-spacing: 3px;
      color: var(--cyan-300, #7cebff); margin-bottom: 5px;
    }
    .design-callout .dc-fn { font-size: 13px; line-height: 1.45; color: var(--text, #dff); }
    .design-leader {
      position: absolute; pointer-events: none; height: 1.5px; z-index: 41;
      background: linear-gradient(90deg, var(--cyan-400, #4de8ff), transparent);
      transform-origin: 0 50%; box-shadow: 0 0 6px var(--a-glow, #4de8ff); opacity: .8;
    }
  `;
  document.head.appendChild(styleEl);
}

let strip = null, spinBtn = null, explodeBtn = null, labelEl = null, dlLink = null;
let listEl = null, listItemsEl = null;

function ensureControls() {
  if (strip) { strip.style.display = "flex"; if (listEl) listEl.style.display = "block"; return; }
  strip = document.createElement("div");
  strip.className = "design-strip" + (HOLO_DISPLAY ? " holo" : "");
  strip.innerHTML = `
    <span class="design-label" id="design-label">DESIGN</span>
    <button id="design-explode">EXPLODE</button>
    <button id="design-spin" class="active">SPIN</button>
    <button id="design-replay">REPLAY</button>
    <a class="design-dl" id="design-dl" style="display:none">DOWNLOAD STL</a>
    <button id="design-close">CLOSE</button>`;
  calloutLayer.appendChild(strip);
  labelEl = strip.querySelector("#design-label");
  spinBtn = strip.querySelector("#design-spin");
  explodeBtn = strip.querySelector("#design-explode");
  dlLink = strip.querySelector("#design-dl");
  spinBtn.onclick = () => { spin = !spin; syncControls(); };
  explodeBtn.onclick = () => { explode(!isExploded()); };
  strip.querySelector("#design-replay").onclick = replay;
  strip.querySelector("#design-close").onclick = clear;
  dlLink.onclick = onDownloadClick;

  listEl = document.createElement("div");
  listEl.className = "design-list" + (HOLO_DISPLAY ? " holo" : "");
  listEl.innerHTML = `<div class="dl-head" id="design-list-head">PARTS</div><div id="design-list-items"></div>`;
  calloutLayer.appendChild(listEl);
  listItemsEl = listEl.querySelector("#design-list-items");

  syncControls();
}

function hideControls() {
  if (strip) strip.style.display = "none";
  if (listEl) listEl.style.display = "none";
  hideCallout();
}

function setLabel(text) { if (labelEl) labelEl.textContent = String(text).toUpperCase(); }

function syncControls() {
  if (spinBtn) spinBtn.classList.toggle("active", spin);
  if (explodeBtn) {
    explodeBtn.textContent = isExploded() ? "ASSEMBLE" : "EXPLODE";
    explodeBtn.classList.toggle("active", isExploded());
  }
}

function buildPartList() {
  if (!listItemsEl) return;
  listItemsEl.innerHTML = "";
  const head = listEl.querySelector("#design-list-head");
  if (head) head.textContent = `PARTS · ${parts.length}`;
  parts.forEach((pt) => {
    const item = document.createElement("div");
    item.className = "dl-item";
    item.dataset.id = pt.part.id;
    const col = pt.mesh.material?.uniforms?.uColor?.value
      ? "#" + pt.mesh.material.uniforms.uColor.value.getHexString()
      : "#4de8ff";
    item.innerHTML = `<span class="dl-dot" style="background:${col};color:${col}"></span><span>${pt.part.name}</span>`;
    item.onclick = () => focusPart(pt.mesh);
    listItemsEl.appendChild(item);
  });
  syncPartList();
}

function syncPartList() {
  if (!listItemsEl) return;
  const selId = selected?.userData?.part?.id;
  for (const item of listItemsEl.children) {
    item.classList.toggle("sel", item.dataset.id === selId);
  }
}

// Click a part name → select + gently zoom toward it.
function focusPart(mesh) {
  selectMesh(mesh);
  scaleSpring.target = THREE.MathUtils.clamp(Math.max(scaleSpring.target, 1.25), 0.4, 2.6);
}

/* ---------- callout (name + function, leader line to the 3D part) -------- */
let callout = null, leader = null, calloutAnchor = null;

function showCallout(mesh) {
  hideCallout();
  calloutAnchor = mesh;
  const p = mesh.userData.part;
  callout = document.createElement("div");
  callout.className = "design-callout";
  callout.innerHTML = `
    <div class="dc-name">${escapeHtml(p.name).toUpperCase()}</div>
    <div class="dc-fn">${escapeHtml(p.blurb || "No function on file.")}</div>`;
  leader = document.createElement("div");
  leader.className = "design-leader";
  calloutLayer.appendChild(leader);
  calloutLayer.appendChild(callout);
  updateCallout();
}

function hideCallout() {
  callout?.remove();
  leader?.remove();
  callout = leader = calloutAnchor = null;
}

function updateCallout() {
  if (!callout || !leader || !calloutAnchor) return;
  calloutAnchor.getWorldPosition(_v).project(camera);
  if (_v.z > 1) { callout.style.display = "none"; leader.style.display = "none"; return; }
  callout.style.display = ""; leader.style.display = "";
  const x = (_v.x * 0.5 + 0.5) * innerWidth;
  const y = (-_v.y * 0.5 + 0.5) * innerHeight;
  const cx = Math.min(innerWidth - 252, x + 70);
  const cy = Math.max(60, y - 40);
  callout.style.left = cx + "px";
  callout.style.top = cy + "px";
  const dx = cx - x, dy = cy + 20 - y;
  leader.style.left = x + "px";
  leader.style.top = y + "px";
  leader.style.width = Math.hypot(dx, dy) + "px";
  leader.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- DOWNLOAD STL ---------- */
function updateStlButton() {
  if (!dlLink) return;
  // The button always appears once a design is up — it can export locally even
  // without an engine URL. When design.result gives a url, prefer it.
  dlLink.style.display = "inline-block";
  if (stlUrl) {
    dlLink.href = stlUrl;
    dlLink.setAttribute("download", `${slug(modelName)}.stl`);
    dlLink.textContent = "DOWNLOAD STL";
  } else {
    dlLink.removeAttribute("href");
    dlLink.textContent = "DOWNLOAD STL";
  }
}

function onDownloadClick(e) {
  if (stlUrl) return; // real anchor download — let the browser handle it
  e.preventDefault();
  const blob = exportAsciiStl();
  if (!blob) { window.toast?.("warn", "Nothing to export."); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug(modelName)}.stl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  window.toast?.("info", `Exported ${modelName} as STL`);
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "design";
}

// Assemble one ASCII STL from every part's world-space triangles (assembled
// pose, not exploded). This is the geometry we drew — engineering geometry, not
// a validated device.
const _wp = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _n = new THREE.Vector3();

function exportAsciiStl() {
  if (!parts.length) return null;
  // export from HOME (assembled) positions, current fit scale, no orbit spin
  partGroup.updateMatrixWorld(true);
  const savedExplode = explodeSpring.value;
  const lines = [`solid ${slug(modelName)}`];
  let tris = 0;
  for (const pt of parts) {
    const mesh = pt.mesh;
    // assembled world matrix: use home position (ignore explode offset)
    const savedPos = mesh.position.clone();
    mesh.position.copy(pt.home);
    mesh.updateMatrixWorld(true);
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) { mesh.position.copy(savedPos); continue; }
    const idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      _a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      _b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      _c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      _n.copy(_c).sub(_b).cross(_wp.copy(_a).sub(_b)).normalize();
      lines.push(`facet normal ${f(_n.x)} ${f(_n.y)} ${f(_n.z)}`);
      lines.push("  outer loop");
      lines.push(`    vertex ${f(_a.x)} ${f(_a.y)} ${f(_a.z)}`);
      lines.push(`    vertex ${f(_b.x)} ${f(_b.y)} ${f(_b.z)}`);
      lines.push(`    vertex ${f(_c.x)} ${f(_c.y)} ${f(_c.z)}`);
      lines.push("  endloop");
      lines.push("endfacet");
      tris++;
    }
    mesh.position.copy(savedPos);
  }
  lines.push(`endsolid ${slug(modelName)}`);
  // restore worldMatrix for the live (possibly exploded) pose
  explodeSpring.value = savedExplode;
  partGroup.updateMatrixWorld(true);
  if (!tris) return null;
  return new Blob([lines.join("\n")], { type: "model/stl" });
}
function f(x) { return (Number.isFinite(x) ? x : 0).toFixed(4); }

/* ---------- frame loop ---------- */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appearSpring.update(dt);
  scaleSpring.update(dt);
  explodeSpring.update(dt);
  const s = appearSpring.value * scaleSpring.value;
  mount.scale.setScalar(Math.max(0.001, s));
  if (spin && !dragging) mount.rotation.y += dt * 0.26;

  // explode: spring each part outward along its radial dir
  const ex = explodeSpring.value;
  if (Math.abs(ex) > 1e-4 || explodeSpring.velocity !== 0) {
    for (const pt of parts) {
      pt.mesh.position.copy(pt.home).addScaledVector(pt.dir, ex * 0.9);
    }
  }

  updateCallout();
});

/* ---------- debug/verification hook ---------- */
window.DesignView = {
  show, clear,
  explode: (on = true) => explode(!!on),
  get parts() { return parts.length; },
  get exploded() { return isExploded(); },
};
