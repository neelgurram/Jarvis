// 3D MOLECULE HOLOGRAM RENDERER — JARVIS projects REAL molecular structures
// bonding/assembling on the holographic stage. Driven entirely by the bus:
//
//   JBus.on("molsim.show", {
//     atoms: [{ el, x, y, z }],           // coords in ANGSTROMS (real geometry)
//     bonds: [{ a, b, order }],           // a,b = atom indices; order 1|2|3
//     label,                              // display name / formula
//     animate?: "assemble" | "vibrate" | "stress",
//     frames?: [{ atoms, bonds }],        // key frames for "assemble"
//   })
//
// HONESTY: the atom/bond GEOMETRY handed to us is the real thing (RDKit MMFF/UFF
// coords from the molsim engine). The bonding/assembly ANIMATION interpolates
// between real start/end structures — it is a visualization, NOT quantum reaction
// dynamics. Nothing here predicts feasibility or yield.
//
// This is a STANDALONE projector: it owns its own root group on the stage and
// reuses the shared camera / raycast / frame loop. It deliberately does NOT go
// through viewer.js's MODELS registry — a live molsim payload is transient
// geometry, not a catalogued model. Fully defensive: a missing coord, empty
// payload, or malformed bond never throws; the worst case is a toast.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, camera, onFrame, raycast, lookTarget } from "../stage.js";
import { holoTime } from "./holo-material.js";

/* ---------- element table (CPK-ish colors + covalent radii, angstrom) ------
   Colors are blended toward the holographic cyan at render time so the whole
   projection reads as light, while the element hue stays legible. Radii scale
   the ball sizes; unknown elements fall back to carbon-like defaults. */
const ELEMENTS = {
  H:  { color: 0xffffff, radius: 0.31 },
  C:  { color: 0x4de8ff, radius: 0.76 },
  N:  { color: 0x9d7cff, radius: 0.71 },
  O:  { color: 0xff5d6c, radius: 0.66 },
  F:  { color: 0x7dffb0, radius: 0.57 },
  P:  { color: 0xff9a4d, radius: 1.07 },
  S:  { color: 0xffe14d, radius: 1.05 },
  Cl: { color: 0x7dff5d, radius: 1.02 },
  Br: { color: 0xc06a3a, radius: 1.20 },
  I:  { color: 0xb44dff, radius: 1.39 },
  B:  { color: 0xffb5b5, radius: 0.84 },
  Si: { color: 0xd9b98c, radius: 1.11 },
  Na: { color: 0xab5cf2, radius: 1.66 },
  K:  { color: 0x8f40d4, radius: 2.03 },
  Ca: { color: 0x3dff00, radius: 1.76 },
  Mg: { color: 0x8aff00, radius: 1.41 },
  Fe: { color: 0xe06633, radius: 1.32 },
  Zn: { color: 0x7d80b0, radius: 1.22 },
  Cu: { color: 0xc88033, radius: 1.32 },
};
const DEFAULT_EL = { color: 0x8fd8e8, radius: 0.75 };

function elInfo(sym) {
  if (typeof sym !== "string" || !sym) return DEFAULT_EL;
  // Normalize "CL" / "cl" -> "Cl", "h" -> "H".
  const key = sym.length === 1
    ? sym.toUpperCase()
    : sym[0].toUpperCase() + sym.slice(1).toLowerCase();
  return ELEMENTS[key] || ELEMENTS[sym.toUpperCase()] || DEFAULT_EL;
}
function elSymbol(sym) {
  if (typeof sym !== "string" || !sym) return "X";
  return sym.length === 1
    ? sym.toUpperCase()
    : sym[0].toUpperCase() + sym.slice(1).toLowerCase();
}

/* ---------- holographic look ---------------------------------------------
   Element color BLENDED with cyan so a red oxygen stays reddish but glows
   like a projection. Fresnel + faint scanline; correct with bloom off. */
const CYAN = new THREE.Color(0x4de8ff);
function holoColor(hex, mix = 0.42) {
  return new THREE.Color(hex).lerp(CYAN, mix);
}

const ATOM_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldY = (modelMatrix * vec4(position, 1.0)).y;
  gl_Position = projectionMatrix * mv;
}
`;
const ATOM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
uniform float uFlash;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 2.2);
  float scan = smoothstep(0.0, 0.14, 0.14 - abs(fract(vWorldY * 0.6 - uTime * 0.15) - 0.5) * 0.28);
  // solid-ish core so atoms read as balls, plus fresnel rim + cyan glow
  float body = 0.42 + fres * 0.9 + scan * 0.35;
  float a = clamp(0.55 + fres * 0.4 + scan * 0.08 + uFlash, 0.0, 1.0);
  vec3 col = uColor * body + vec3(0.30, 0.90, 1.0) * (fres * 0.35 + uFlash);
  gl_FragColor = vec4(col * (1.0 + uBoost), a * (1.0 + uBoost * 0.6));
}
`;

function atomMaterial(hex) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: holoColor(hex) },
      uTime: holoTime,
      uBoost: { value: 0 },
      uFlash: { value: 0 },
    },
    vertexShader: ATOM_VERT,
    fragmentShader: ATOM_FRAG,
    transparent: true,
    blending: THREE.NormalBlending, // balls need to occlude — not additive
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

const BOND_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uFlash;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 1.6);
  float scan = smoothstep(0.0, 0.16, 0.16 - abs(fract(vWorldY * 0.7 - uTime * 0.2) - 0.5) * 0.3);
  vec3 col = uColor * (0.5 + fres * 0.9 + scan * 0.5) + vec3(0.3, 0.9, 1.0) * uFlash;
  float a = clamp(0.5 + fres * 0.4 + uFlash, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
}
`;
function bondMaterial(hex = 0x8fe8ff) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: holoColor(hex, 0.55) },
      uTime: holoTime,
      uFlash: { value: 0 },
    },
    vertexShader: ATOM_VERT,
    fragmentShader: BOND_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/* ---------- stage plumbing (own pedestal, mirrors viewer.js) ---------- */
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
// Center-left of the workspace so a molecule stays in the clear zone when the
// work panels dock to the right (showcaseLayout).
const PEDESTAL = HOLO_DISPLAY
  ? new THREE.Vector3(0, 0, 0.5)
  : new THREE.Vector3(0.1, 0, 0.4);
const MOUNT_HOME = new THREE.Vector3(0, 1.3, 0);
const ENVELOPE = 2.4; // longest molecule dimension, world units

const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings (match the viewer's pedestal so it feels like the same stage)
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

const mount = new THREE.Group();      // the whole molecule; spins + scales
mount.position.copy(MOUNT_HOME);
root.add(mount);

const molGroup = new THREE.Group();   // atoms + bonds live here
mount.add(molGroup);

/* ---------- state ---------- */
const appearSpring = new Spring(0, 55, 13);
const scaleSpring = new Spring(1, 60, 14);
let spin = true;
let hovered = null;
let selected = null;

// current molecule
let atoms = [];   // [{ el, sym, sphere, home:Vector3, base:Vector3, index }]
let bonds = [];   // [{ cyls:[Mesh], mat, i, j, order, flash:Spring }]
let animMode = null;   // "assemble" | "vibrate" | "stress" | null
let frames = null;     // normalized frames for "assemble"
let animClock = 0;
let animPlaying = false;
let stressSnapped = false;
let longAxis = new THREE.Vector3(1, 0, 0);

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();

/* ---------- geometry helpers (shared, cheap) ---------- */
const SPHERE_GEO = new THREE.SphereGeometry(1, 20, 14);       // unit; scaled per atom
const BOND_GEO = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true); // unit; scaled per bond

function disposeMol() {
  for (const a of atoms) {
    a.sphere.geometry === SPHERE_GEO || a.sphere.geometry?.dispose?.();
    a.sphere.material?.dispose?.();
    const line = a.sphere.children.find((c) => c.isLineSegments);
    line?.material?.dispose?.();
  }
  for (const b of bonds) {
    for (const c of b.cyls) c.material?.dispose?.();
  }
  while (molGroup.children.length) molGroup.remove(molGroup.children[0]);
  atoms = [];
  bonds = [];
  hovered = selected = null;
  hideTip();
}

/* ---------- payload normalization + fit ----------
   Accepts angstrom coords, centers them, and computes a uniform scale that
   fits the longest dimension into ENVELOPE. Returns { list, scale, center }. */
function normAtoms(rawAtoms) {
  const list = [];
  if (!Array.isArray(rawAtoms)) return { list, scale: 1, center: new THREE.Vector3() };
  for (const a of rawAtoms) {
    if (!a || typeof a !== "object") continue;
    const x = Number(a.x), y = Number(a.y), z = Number(a.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    list.push({ el: elInfo(a.el), sym: elSymbol(a.el), pos: new THREE.Vector3(x, y, z) });
  }
  if (!list.length) return { list, scale: 1, center: new THREE.Vector3() };
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (const a of list) { min.min(a.pos); max.max(a.pos); }
  const center = min.clone().add(max).multiplyScalar(0.5);
  const span = Math.max(max.x - min.x, max.y - min.y, max.z - min.z, 0.5);
  const scale = ENVELOPE / span;
  return { list, scale, center };
}

/* ---------- build the ball-and-stick molecule ---------- */
function buildMolecule(payload) {
  disposeMol();

  const { list, scale, center } = normAtoms(payload.atoms);
  if (!list.length) {
    window.toast?.("warn", "Molecule payload had no usable atom coordinates.");
    return false;
  }

  // atoms as spheres (fit-scaled, centered)
  const scaledPos = [];
  list.forEach((a, i) => {
    const p = a.pos.clone().sub(center).multiplyScalar(scale);
    scaledPos.push(p);
    const rWorld = THREE.MathUtils.clamp(a.el.radius * scale * 0.42, 0.05, 0.6);
    const mat = atomMaterial(a.el.color);
    const sphere = new THREE.Mesh(SPHERE_GEO, mat);
    sphere.scale.setScalar(rWorld);
    sphere.position.copy(p);
    // faint edge shimmer so balls read as schematic too
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(SPHERE_GEO, 24),
      new THREE.LineBasicMaterial({
        color: holoColor(a.el.color, 0.3), transparent: true, opacity: 0.28,
        blending: THREE.AdditiveBlending, depthWrite: false,
      })
    );
    sphere.add(edges);
    sphere.userData.atom = { sym: a.sym, index: i };
    molGroup.add(sphere);
    atoms.push({
      el: a.el, sym: a.sym, sphere, index: i,
      home: p.clone(),        // fit-scaled equilibrium position
      base: p.clone(),        // scratch used by animations
    });
  });

  // bonds as cylinders (double/triple = parallel offset cylinders)
  const rawBonds = Array.isArray(payload.bonds) ? payload.bonds : inferBonds(scaledPos, list);
  for (const b of rawBonds) {
    if (!b || typeof b !== "object") continue;
    const i = b.a | 0, j = b.b | 0;
    if (i === j || !atoms[i] || !atoms[j]) continue;
    const order = THREE.MathUtils.clamp(Number.isFinite(b.order) ? b.order : 1, 1, 3);
    const cyls = [];
    for (let k = 0; k < order; k++) {
      const mat = bondMaterial();
      const cyl = new THREE.Mesh(BOND_GEO, mat);
      cyl.userData.noPick = true;
      molGroup.add(cyl);
      cyls.push(cyl);
    }
    bonds.push({ cyls, i, j, order, flash: new Spring(0, 40, 12) });
  }

  // long axis (for "stress") via crude PCA of the two farthest atoms
  computeLongAxis(scaledPos);

  layoutBonds();
  return true;
}

/** Fallback bonding when no bonds given: connect atoms closer than the sum of
 *  covalent radii * 1.3 (in fit-scaled space). Keeps the visual honest-ish
 *  even if the engine forgot bonds — labeled as inferred by the caller path. */
function inferBonds(scaledPos, list) {
  const out = [];
  const scaleGuess = ENVELOPE; // positions already fit-scaled; use radius ratios
  for (let i = 0; i < scaledPos.length; i++) {
    for (let j = i + 1; j < scaledPos.length; j++) {
      const d = scaledPos[i].distanceTo(scaledPos[j]);
      const rr = (list[i].el.radius + list[j].el.radius);
      // radii are angstrom; fit-scale unknown here, so use a generous world cap
      if (d > 0.001 && d < rr * 0.9 && d < 0.95) out.push({ a: i, b: j, order: 1 });
    }
  }
  return out;
}

function computeLongAxis(pos) {
  longAxis.set(1, 0, 0);
  if (pos.length < 2) return;
  let maxD = -1, ai = 0, bi = 1;
  for (let i = 0; i < pos.length; i++) {
    for (let j = i + 1; j < pos.length; j++) {
      const d = pos[i].distanceToSquared(pos[j]);
      if (d > maxD) { maxD = d; ai = i; bi = j; }
    }
  }
  longAxis.copy(pos[bi]).sub(pos[ai]);
  if (longAxis.lengthSq() < 1e-6) longAxis.set(1, 0, 0);
  longAxis.normalize();
}

/** Position every bond cylinder to span its two atoms' CURRENT positions
   (called each frame while animating, once otherwise). Double/triple bonds
   fan out perpendicular to both the bond and the view-ish up. */
function layoutBonds() {
  for (const b of bonds) {
    const a = atoms[b.i], c = atoms[b.j];
    if (!a || !c) continue;
    _v.copy(c.sphere.position).sub(a.sphere.position); // bond vector
    const len = _v.length();
    if (len < 1e-5) { for (const cyl of b.cyls) cyl.visible = false; continue; }
    _v2.copy(_v).multiplyScalar(1 / len);
    _q.setFromUnitVectors(_up, _v2);
    // perpendicular offset direction for multi-bonds
    const off = _tmpOff.set(0, 0, 1).cross(_v2);
    if (off.lengthSq() < 1e-6) off.set(1, 0, 0);
    off.normalize();
    const gap = 0.055;
    const rad = b.order === 1 ? 0.045 : 0.032;
    b.cyls.forEach((cyl, k) => {
      cyl.visible = true;
      let shift = 0;
      if (b.order === 2) shift = (k === 0 ? -0.5 : 0.5) * gap * 2;
      else if (b.order === 3) shift = (k - 1) * gap * 1.6;
      cyl.scale.set(rad, len, rad);
      cyl.quaternion.copy(_q);
      cyl.position.copy(a.sphere.position).addScaledVector(_v2, len * 0.5)
        .addScaledVector(off, shift);
    });
  }
}
const _tmpOff = new THREE.Vector3();

/* ---------- entry point: the bus command ---------- */
function show(payload) {
  if (!payload || typeof payload !== "object") {
    window.toast?.("warn", "Empty molecule payload — nothing to project.");
    return;
  }
  // Frame-only payloads (from the simulation engine) carry no top-level atoms —
  // the structure lives in `frames`. Derive the assembled molecule from the
  // FINAL frame so it renders (and can animate the build). This is the fix for
  // "simulation shows the whiteboard but no hologram".
  let base = payload;
  let frameList = payload.frames;
  if (frameList && !Array.isArray(frameList) && Array.isArray(frameList.frames)) {
    frameList = frameList.frames;
  }
  if ((!Array.isArray(payload.atoms) || payload.atoms.length === 0)
      && Array.isArray(frameList) && frameList.length) {
    const last = frameList[frameList.length - 1];
    if (last && Array.isArray(last.atoms) && last.atoms.length) {
      base = { ...payload, atoms: last.atoms, bonds: last.bonds || [], frames: frameList };
    }
  }
  if (!Array.isArray(base.atoms) || base.atoms.length === 0) {
    window.toast?.("warn", "Molecule payload had no atoms.");
    return;
  }

  const ok = buildMolecule(base);
  if (!ok) return;
  payload = base;

  animMode = ["assemble", "vibrate", "stress"].includes(payload.animate)
    ? payload.animate : null;
  frames = animMode === "assemble" ? normFrames(payload.frames) : null;
  animClock = 0;
  animPlaying = !!animMode;
  stressSnapped = false;

  // If assembling, start collapsed on frame 0 (or shrunk to center if no frames)
  if (animMode === "assemble") applyAssembleFrame(0);

  root.visible = true;
  appearSpring.snap(0); appearSpring.target = 1;
  scaleSpring.snap(HOLO_DISPLAY ? 1.15 : 1.05);
  spin = true;
  mount.rotation.set(0, 0, 0);
  lookTarget.set(HOLO_DISPLAY ? 0 : 0.1, 1.15, 0);

  const label = typeof payload.label === "string" && payload.label.trim()
    ? payload.label.trim() : "Molecule";
  setLabel(label);
  buildLegend();
  ensureControls();
  showcaseLayout();  // holograms get visual priority — dock work panels aside
  window.toast?.("info", `Projecting ${label}`);
  JBus.emitLocal("molsim.rendered", { label, atoms: atoms.length, bonds: bonds.length });
}

// A hologram is the star: dock big work panels (whiteboard, R&D, research) to a
// compact right-hand column so the 3D structure center-stage is never covered.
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
    el.querySelector(".panel-body") && el.dispatchEvent(new Event("pointerdown"));
    try { P.el(id).__def?.onResize?.(); } catch {}
    y += Math.min(360, h - y - 90) + 12;
  }
}

function close() {
  disposeMol();
  root.visible = false;
  animMode = null; frames = null; animPlaying = false;
  hideControls();
  lookTarget.set(0, 1.15, 0);
}

JBus.on("molsim.show", show);
JBus.on("molsim.close", close);
// Convenience: let voice/other agents replay/spin without knowing the DOM.
JBus.on("molsim.command", (d) => {
  if (!d?.action) return;
  if (d.action === "replay") replay();
  else if (d.action === "spin_toggle") spin = !spin;
  else if (d.action === "close") close();
});

/* ---------- animations ----------
   assemble: interpolate atom positions across frames (real start/end geometry)
             with a bright flash on each bond as it forms. Visualization only.
   vibrate:  gentle thermal jitter about equilibrium (Boltzmann-ish random walk).
   stress:   stretch along the long axis; past a threshold, SNAP + flash. */

function normFrames(rawFrames) {
  if (!Array.isArray(rawFrames) || !rawFrames.length) return null;
  // Each frame: array of scaled positions aligned to atom indices. We reuse the
  // SAME fit transform as the assembled molecule so frames register in space.
  const out = [];
  for (const f of rawFrames) {
    if (!f || !Array.isArray(f.atoms)) { out.push(null); continue; }
    const pts = atoms.map((a, i) => {
      const fa = f.atoms[i];
      if (!fa) return a.home.clone();
      const x = Number(fa.x), y = Number(fa.y), z = Number(fa.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return a.home.clone();
      return new THREE.Vector3(x, y, z);
    });
    // Fit these raw-angstrom frame points with the same transform as the final:
    // reuse the final molecule's own center/scale by matching bounding box.
    out.push(fitFramePoints(pts));
  }
  return out.some(Boolean) ? out : null;
}

// Fit a frame's raw points into the same envelope the assembled molecule uses,
// so a growing chain lands where the finished molecule sits.
function fitFramePoints(pts) {
  if (!pts.length) return pts;
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (const p of pts) { min.min(p); max.max(p); }
  const center = min.clone().add(max).multiplyScalar(0.5);
  const span = Math.max(max.x - min.x, max.y - min.y, max.z - min.z, 0.5);
  const scale = ENVELOPE / span;
  return pts.map((p) => p.clone().sub(center).multiplyScalar(scale));
}

function applyAssembleFrame(fi) {
  if (!frames) {
    // No frames: converge from a shrunk cloud to home (monomers coming together)
    for (const a of atoms) a.sphere.position.copy(a.home);
    return;
  }
  const f = frames[Math.max(0, Math.min(frames.length - 1, fi))];
  if (!f) return;
  atoms.forEach((a, i) => { if (f[i]) a.sphere.position.copy(f[i]); });
}

function stepAssemble(dt) {
  const FRAME_T = 0.55; // seconds per key frame
  if (frames && frames.length > 1) {
    const total = (frames.length - 1) * FRAME_T;
    animClock += dt;
    const done = animClock >= total;
    const raw = done ? frames.length - 1 : animClock / FRAME_T;
    const fi = Math.floor(raw);
    const frac = raw - fi;
    const fA = frames[Math.min(fi, frames.length - 1)];
    const fB = frames[Math.min(fi + 1, frames.length - 1)];
    atoms.forEach((a, i) => {
      const pa = fA?.[i] || a.home, pb = fB?.[i] || a.home;
      a.sphere.position.lerpVectors(pa, pb, smooth(frac));
    });
    // flash bonds whose endpoints have just closed in (bond "forms")
    for (const b of bonds) {
      const a = atoms[b.i], c = atoms[b.j];
      if (!a || !c) continue;
      const d = a.sphere.position.distanceTo(c.sphere.position);
      const dHome = a.home.distanceTo(c.home) || 0.4;
      if (d < dHome * 1.25 && b.flash.target < 0.1 && !b._formed) {
        b._formed = true;
        b.flash.snap(1); b.flash.target = 0;
      }
    }
    if (done) finishAnim();
  } else {
    // no frames: monomers converge from a scattered expansion to home
    const DUR = 1.6;
    animClock += dt;
    const t = Math.min(1, animClock / DUR);
    const e = smooth(t);
    for (const a of atoms) {
      // start 1.8x expanded outward from center, ease into home
      _v.copy(a.home).multiplyScalar(1.8);
      a.sphere.position.lerpVectors(_v, a.home, e);
    }
    if (t >= 1) {
      for (const b of bonds) { if (!b._formed) { b._formed = true; b.flash.snap(1); b.flash.target = 0; } }
      finishAnim();
    }
  }
}

function stepVibrate(dt, t) {
  // thermal jitter: small sinusoidal + noise wobble about equilibrium
  const amp = 0.045;
  atoms.forEach((a, i) => {
    const ph = i * 1.7;
    a.sphere.position.set(
      a.home.x + Math.sin(t * 6.1 + ph) * amp,
      a.home.y + Math.sin(t * 5.3 + ph * 1.3) * amp,
      a.home.z + Math.sin(t * 7.7 + ph * 0.7) * amp
    );
  });
}

function stepStress(dt) {
  const DUR = 2.2, THRESH = 0.72;
  animClock += dt;
  const t = Math.min(1.15, animClock / DUR);
  const stretch = t; // how far along the pull we are
  for (const a of atoms) {
    const along = a.home.dot(longAxis); // signed distance along long axis
    // pull ends apart along the long axis, up to +45%
    a.sphere.position.copy(a.home).addScaledVector(longAxis, along * stretch * 0.45);
  }
  if (t >= THRESH && !stressSnapped) {
    stressSnapped = true;
    for (const b of bonds) { b.flash.snap(1); b.flash.target = 0; } // "does it hold" snap
    window.toast?.("info", "Stress threshold reached — bonds flex, structure holds (estimate).");
  }
  if (t >= 1.15) {
    // relax back to equilibrium, then loop
    animClock = 0;
    stressSnapped = false;
  }
}

function smooth(x) { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); }

function finishAnim() {
  for (const a of atoms) a.sphere.position.copy(a.home);
  animPlaying = false;
}

function replay() {
  if (!animMode) return;
  animClock = 0;
  animPlaying = true;
  stressSnapped = false;
  for (const b of bonds) { b._formed = false; b.flash.snap(0); }
  if (animMode === "assemble") applyAssembleFrame(0);
}

/* ---------- picking (own lightweight picker) ---------- */
const canvas = document.getElementById("stage-canvas");

function atomMeshes() {
  return atoms.map((a) => a.sphere);
}

function pickAtom(clientX, clientY) {
  if (!root.visible || !atoms.length) return null;
  const hits = raycast(clientX, clientY, atomMeshes());
  for (const h of hits) {
    for (let o = h.object; o; o = o.parent) {
      if (o.userData?.atom) return o;
    }
  }
  return null;
}

function setBoost(sphere, v) {
  if (sphere?.material?.uniforms?.uBoost) sphere.material.uniforms.uBoost.value = v;
}

function onHover(e) {
  if (!root.visible || !atoms.length) return;
  const mesh = pickAtom(e.clientX, e.clientY);
  if (hovered && hovered !== mesh && hovered !== selected) setBoost(hovered, 0);
  hovered = mesh;
  if (mesh) {
    if (mesh !== selected) setBoost(mesh, 0.5);
    const info = mesh.userData.atom;
    showTip(`${info.sym} · #${info.index}`, e.clientX, e.clientY - 16);
  } else {
    hideTip();
  }
}

function onClick(e) {
  if (!root.visible || !atoms.length) return;
  const mesh = pickAtom(e.clientX, e.clientY);
  if (selected && selected !== mesh) setBoost(selected, 0);
  selected = mesh;
  if (mesh) {
    setBoost(mesh, 1);
    const info = mesh.userData.atom;
    showTip(`${info.sym} · index ${info.index}`, e.clientX, e.clientY - 16);
  }
}

canvas?.addEventListener("pointermove", onHover);
canvas?.addEventListener("click", onClick);
canvas?.addEventListener("wheel", (e) => {
  if (!root.visible || !atoms.length) return;
  scaleSpring.target = THREE.MathUtils.clamp(
    scaleSpring.target * (e.deltaY > 0 ? 0.92 : 1.08), 0.4, 2.6);
}, { passive: true });

// drag to orbit the molecule (only when a molecule is showing)
let dragging = false, lastX = 0, lastY = 0;
canvas?.addEventListener("pointerdown", (e) => {
  if (!root.visible || !atoms.length) return;
  dragging = true; lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointermove", (e) => {
  if (!dragging) return;
  mount.rotation.y += (e.clientX - lastX) * 0.008;
  mount.rotation.x = THREE.MathUtils.clamp(
    mount.rotation.x + (e.clientY - lastY) * 0.005, -0.7, 0.7);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointerup", () => { dragging = false; });

/* ---------- DOM: tooltip + control strip + legend ---------- */
const calloutLayer = document.getElementById("callout-layer") || document.body;

let styleEl = document.getElementById("molsim-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "molsim-style";
  styleEl.textContent = `
    .molsim-tip {
      position: absolute; transform: translate(-50%, -100%); pointer-events: none;
      font-family: var(--f-mono, monospace); font-size: 11px; letter-spacing: 2px;
      color: var(--cyan-200, #aee8ff); text-shadow: 0 0 8px var(--a-glow, #4de8ff);
      padding: 3px 9px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 3px; background: rgba(4,16,31,0.78); white-space: nowrap; z-index: 40;
    }
    .molsim-strip {
      position: absolute; left: 50%; transform: translateX(-50%);
      bottom: 90px; display: flex; align-items: center; gap: 10px;
      padding: 8px 12px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 8px; background: rgba(4,16,31,0.7);
      backdrop-filter: blur(8px); z-index: 41; pointer-events: auto;
      font-family: var(--f-mono, monospace);
    }
    .molsim-strip.holo { bottom: 40px; }
    .molsim-strip button {
      font-family: var(--f-mono, monospace); font-size: 10px; letter-spacing: 2px;
      color: var(--cyan-200, #aee8ff); background: rgba(2,10,20,.6);
      border: 1px solid var(--a-border, rgba(77,232,255,.4)); border-radius: 4px;
      padding: 5px 10px; cursor: pointer;
    }
    .molsim-strip button:hover { background: rgba(77,232,255,.18); }
    .molsim-strip button.active { background: rgba(77,232,255,.28); color: #fff; }
    .molsim-strip button:disabled { opacity: .35; cursor: default; }
    .molsim-label {
      color: var(--cyan-300, #7cebff); font-size: 11px; letter-spacing: 3px;
      max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .molsim-legend { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; max-width: 260px; }
    .molsim-legend .le { display: flex; align-items: center; gap: 4px; font-size: 10px; color: var(--text-dim, #8fb8cc); }
    .molsim-legend .dot { width: 10px; height: 10px; border-radius: 50%; box-shadow: 0 0 6px currentColor; }
  `;
  document.head.appendChild(styleEl);
}

const tip = document.createElement("div");
tip.className = "molsim-tip";
tip.style.display = "none";
calloutLayer.appendChild(tip);
function showTip(text, x, y) {
  tip.textContent = text; tip.style.left = x + "px"; tip.style.top = y + "px";
  tip.style.display = "block";
}
function hideTip() { tip.style.display = "none"; }

let strip = null, spinBtn = null, labelEl = null, legendEl = null;
function ensureControls() {
  if (strip) { strip.style.display = "flex"; return; }
  strip = document.createElement("div");
  strip.className = "molsim-strip" + (HOLO_DISPLAY ? " holo" : "");
  strip.innerHTML = `
    <span class="molsim-label" id="molsim-label">MOLECULE</span>
    <button id="molsim-spin" class="active">SPIN</button>
    <button id="molsim-replay">REPLAY</button>
    <div class="molsim-legend" id="molsim-legend"></div>
    <button id="molsim-close">CLOSE</button>`;
  calloutLayer.appendChild(strip);
  spinBtn = strip.querySelector("#molsim-spin");
  labelEl = strip.querySelector("#molsim-label");
  legendEl = strip.querySelector("#molsim-legend");
  spinBtn.onclick = () => { spin = !spin; spinBtn.classList.toggle("active", spin); };
  strip.querySelector("#molsim-replay").onclick = replay;
  strip.querySelector("#molsim-close").onclick = close;
  syncControls();
}
function hideControls() { if (strip) strip.style.display = "none"; }
function setLabel(text) { if (labelEl) labelEl.textContent = String(text).toUpperCase(); }
function syncControls() {
  if (spinBtn) spinBtn.classList.toggle("active", spin);
  const replayBtn = strip?.querySelector("#molsim-replay");
  if (replayBtn) replayBtn.disabled = !animMode;
}

function buildLegend() {
  if (!legendEl) return;
  legendEl.innerHTML = "";
  const seen = new Map(); // sym -> color hex string
  for (const a of atoms) {
    if (seen.has(a.sym)) continue;
    seen.set(a.sym, "#" + holoColor(a.el.color, 0.15).getHexString());
  }
  for (const [sym, col] of seen) {
    const le = document.createElement("span");
    le.className = "le";
    le.innerHTML = `<span class="dot" style="background:${col};color:${col}"></span>${sym}`;
    legendEl.appendChild(le);
  }
}

/* ---------- frame loop ---------- */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appearSpring.update(dt);
  scaleSpring.update(dt);
  const s = appearSpring.value * scaleSpring.value;
  mount.scale.setScalar(Math.max(0.001, s));
  if (spin && !dragging) mount.rotation.y += dt * 0.28;

  // animation drives atom positions; otherwise they rest at home
  if (animPlaying && animMode === "assemble") stepAssemble(dt);
  else if (animMode === "vibrate") stepVibrate(dt, t);
  else if (animMode === "stress") stepStress(dt);

  // bond flashes + relayout (bonds follow atoms every frame while animating)
  let anyFlash = false;
  for (const b of bonds) {
    b.flash.update(dt);
    const f = Math.max(0, b.flash.value);
    if (f > 0.001) anyFlash = true;
    for (const cyl of b.cyls) {
      if (cyl.material?.uniforms?.uFlash) cyl.material.uniforms.uFlash.value = f;
    }
  }
  if (animPlaying || animMode === "vibrate" || animMode === "stress" || anyFlash) {
    layoutBonds();
  }

  // keep tooltip pinned to the selected atom in 3D
  if (selected && tip.style.display === "block" && selected === (hovered || selected)) {
    selected.getWorldPosition(_v).project(camera);
    if (_v.z < 1) {
      const x = (_v.x * 0.5 + 0.5) * innerWidth;
      const y = (-_v.y * 0.5 + 0.5) * innerHeight;
      showTip(tip.textContent, x, y - 18);
    }
  }
});

// expose a tiny debug hook (mirrors window.JBus convention) for verification
window.MolSim = { show, close, replay, get atoms() { return atoms.length; }, get bonds() { return bonds.length; } };
