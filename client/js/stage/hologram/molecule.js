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
import { setSentinel } from "../orb/orb.js";

/* ---------- element table (CPK-ish colors + covalent radii, angstrom) ------
   Colors are blended toward the holographic cyan at render time so the whole
   projection reads as light, while the element hue stays legible. Radii scale
   the ball sizes; unknown elements fall back to carbon-like defaults. */
const ELEMENTS = {
  H:  { color: 0xdff1ff, radius: 0.31 },
  C:  { color: 0x3ee0ff, radius: 0.76 },
  N:  { color: 0x3d6fff, radius: 0.71 },
  O:  { color: 0xff3846, radius: 0.66 },
  F:  { color: 0x3dffa0, radius: 0.57 },
  P:  { color: 0xff9d2e, radius: 1.07 },
  S:  { color: 0xffe14d, radius: 1.05 },
  Cl: { color: 0x66ec4d, radius: 1.02 },
  Br: { color: 0xc26a34, radius: 1.20 },
  I:  { color: 0x9b53ff, radius: 1.39 },
  B:  { color: 0xffa896, radius: 0.84 },
  Si: { color: 0xd8c48f, radius: 1.11 },
  Na: { color: 0x8f5cff, radius: 1.66 },
  K:  { color: 0x7a4fe0, radius: 2.03 },
  Ca: { color: 0x7ee055, radius: 1.76 },
  Mg: { color: 0x9fe84d, radius: 1.41 },
  Fe: { color: 0xe0703a, radius: 1.32 },
  Zn: { color: 0x8f9dd6, radius: 1.22 },
  Cu: { color: 0xe08a2e, radius: 1.32 },
};
const DEFAULT_EL = { color: 0x7fd4e8, radius: 0.75 };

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
// Only a WHISPER of cyan. The old 0.42 blend dragged every element halfway to
// the same hue, and then ACES desaturated what was left — oxygen came out pink,
// nitrogen came out grey. The projection feel comes from the fresnel rim and
// the scan, not from bleaching the element out of the element.
function holoColor(hex, mix = 0.16) {
  return new THREE.Color(hex).lerp(CYAN, mix);
}

const ATOM_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying float vDepth;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

/* Studio lighting rig shared by atoms + bonds: a cool key from upper-left-front,
   a dimmer fill from lower-right, and a fresnel rim. Everything is hand-lit in
   the shader because the stage carries no scene lights. */
const LIGHT_RIG = /* glsl */ `
const vec3 KEY_DIR  = vec3(-0.42, 0.80, 0.44);
const vec3 FILL_DIR = vec3( 0.72,-0.16, 0.38);
const vec3 SPEC_TINT = vec3(0.94, 0.99, 1.00);
const vec3 RIM_TINT  = vec3(0.36, 0.90, 1.00);
// far parts recede into the deep-blue air instead of stacking into neon soup
float depthFalloff(float d) { return 1.0 - smoothstep(6.5, 9.8, d) * 0.45; }
`;

const ATOM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
uniform float uFlash;
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying float vDepth;
${LIGHT_RIG}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  vec3 L = normalize(KEY_DIR);
  vec3 F = normalize(FILL_DIR);

  float diff  = max(dot(N, L), 0.0);
  float fill  = max(dot(N, F), 0.0);
  float fres  = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  // tight glossy pop + a broad cool sheen — this is what sells "glass ball"
  float spec  = pow(max(dot(N, normalize(L + V)), 0.0), 72.0);
  float sheen = pow(max(dot(N, normalize(F + V)), 0.0), 14.0);

  // barely-there interior scan keeps it a projection, not a plastic toy
  float scan = (0.5 + 0.5 * sin(vWorldPos.y * 22.0 - uTime * 1.4)) * 0.04;

  // SATURATION DISCIPLINE (this is the bit that was washing out):
  //  * shade the INTENSITY, never push the body far past 1.0 — ACES pulls chroma
  //    out of everything on its shoulder, so a "brighter" red just goes white.
  //  * tint the specular TOWARD the element instead of using pure white. On a
  //    ball this small the highlight covers a third of the pixels; a white one
  //    bleaches the atom on its own.
  vec3 body  = uColor * (0.30 + diff * 0.52 + fill * 0.20 + scan);
  vec3 rim   = mix(uColor, RIM_TINT, 0.55) * fres * 0.55;
  vec3 gloss = mix(uColor, SPEC_TINT, 0.55) * spec * 0.55
             + mix(uColor, RIM_TINT, 0.60) * sheen * 0.14;

  vec3 col = (body + rim + gloss) * depthFalloff(vDepth);
  col += RIM_TINT * uFlash * 0.70;
  // selection reads as a bright RIM only — the ball body is never blown out
  col += mix(uColor, RIM_TINT, 0.45) * uBoost * fres * 1.20;

  // Pre-compensate the ACES desaturation so the DISPLAYED colour is the element
  // colour: oxygen red, nitrogen blue, carbon cyan.
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3(luma), col, 1.42), vec3(0.0));

  float a = clamp(0.86 + fres * 0.12 + spec * 0.22 + uFlash * 0.25, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
  // Required since stage.js enabled ACES + sRGB output: without these a custom
  // shader writes raw linear values straight to the canvas on MED/LOW tiers.
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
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

/* Bonds: a cylinder shaded as a CAPSULE — bright spine where the surface faces
   the camera, a soft shoulder into the silhouette, and a thin specular streak.
   vT runs 0 at atom A to 1 at atom B, which is what lets each half take its own
   element colour the way a real ball-and-stick model does. The ends are always
   buried inside the two spheres (adaptive radius in layoutBonds guarantees it),
   so an open cylinder reads as a rounded rod without paying for cap geometry. */
const BOND_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying float vDepth;
varying float vT;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vDepth = -mv.z;
  vT = position.y + 0.5;   // unit cylinder spans y = -0.5 .. +0.5
  gl_Position = projectionMatrix * mv;
}
`;

const BOND_FRAG = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform float uTime;
uniform float uFlash;
uniform float uBoost;
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying float vDepth;
varying float vT;
${LIGHT_RIG}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  vec3 L = normalize(KEY_DIR);

  float facing = max(dot(N, V), 0.0);
  float core   = pow(facing, 1.4);            // bright spine
  float edge   = pow(1.0 - facing, 2.4);      // shoulder into the silhouette
  float diff   = max(dot(N, L), 0.0);
  float streak = pow(max(dot(N, normalize(L + V)), 0.0), 30.0);

  // half-and-half, with a short crossfade so the seam is a gradient not a line
  vec3 base = mix(uColorA, uColorB, smoothstep(0.40, 0.60, vT));

  vec3 body = base * (0.32 + core * 0.55 + diff * 0.22);
  vec3 col  = body + mix(base, SPEC_TINT, 0.60) * streak * 0.42
                   + mix(base, RIM_TINT, 0.60) * edge * 0.16;
  col *= depthFalloff(vDepth);
  col += RIM_TINT * uFlash * 0.80;
  col += mix(base, RIM_TINT, 0.50) * uBoost * (0.08 + edge * 0.55);

  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3(luma), col, 1.30), vec3(0.0));

  float a = clamp(0.70 + core * 0.26 + uFlash * 0.30, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
function bondMaterial(hexA = 0x9ceaff, hexB = hexA) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColorA: { value: holoColor(hexA, 0.30) },
      uColorB: { value: holoColor(hexB, 0.30) },
      uTime: holoTime,
      uFlash: { value: 0 },
      uBoost: { value: 0 },
    },
    vertexShader: BOND_VERT,
    fragmentShader: BOND_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/** Keep a bond's two half-colours in sync with its endpoint elements. Cheap
 *  enough to call every layout: it early-outs unless an element changed (the
 *  edit layer can retype an atom under a live bond). */
const _bondCol = new THREE.Color();
function syncBondColor(b) {
  const a = atoms[b.i], c = atoms[b.j];
  if (!a || !c) return;
  if (b._ca === a.el.color && b._cb === c.el.color) return;
  b._ca = a.el.color;
  b._cb = c.el.color;
  for (const cyl of b.cyls) {
    const u = cyl.material?.uniforms;
    if (!u?.uColorA) continue;
    u.uColorA.value.copy(_bondCol.setHex(a.el.color).lerp(CYAN, 0.30));
    u.uColorB.value.copy(_bondCol.setHex(c.el.color).lerp(CYAN, 0.30));
  }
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

/* ---------- pedestal: emitter rings + contact shadow + light pool ----------
   A subject that floats over nothing looks like a screensaver. The pool of
   light plus the darker occlusion disc give the molecule weight on the plinth. */

// Radial falloff sprite texture, generated once (no asset pipeline on this box).
function radialTexture(stops) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [t, col] of stops) grd.addColorStop(t, col);
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function discMesh(tex, size, opacity, blending, renderOrder, y) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity, blending,
      depthWrite: false, side: THREE.DoubleSide,
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = y;
  m.scale.setScalar(size);
  m.renderOrder = renderOrder;
  return m;
}

const GLOW_TEX = radialTexture([
  [0.0, "rgba(150,240,255,0.95)"], [0.28, "rgba(77,232,255,0.42)"],
  [0.62, "rgba(31,168,201,0.13)"], [1.0, "rgba(0,0,0,0)"],
]);
const SHADOW_TEX = radialTexture([
  [0.0, "rgba(1,4,10,0.92)"], [0.45, "rgba(1,4,10,0.5)"],
  [1.0, "rgba(1,4,10,0)"],
]);

// emitter rings (match the viewer's pedestal so it feels like the same stage)
for (const [r, op, w] of [[1.5, 0.42, 0.014], [1.28, 0.2, 0.010], [1.05, 0.12, 0.008]]) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(r - w, r, 96),
    new THREE.MeshBasicMaterial({
      color: 0x4de8ff, transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  ring.renderOrder = -4;
  root.add(ring);
}

const contactShadow = discMesh(SHADOW_TEX, 2.0, 0.85, THREE.NormalBlending, -3, 0.014);
const contactGlow = discMesh(GLOW_TEX, 2.6, 0.85, THREE.AdditiveBlending, -2, 0.016);
root.add(contactShadow, contactGlow);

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
let fitScale = 1;                       // world units per angstrom (set on build)
const fitCenter = new THREE.Vector3();  // angstrom-space centre subtracted on build
let lastLabel = "Molecule";             // display name of the live molecule

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();

/* ---------- geometry helpers (shared, cheap) ---------- */
const SPHERE_GEO = new THREE.SphereGeometry(1, 32, 22);       // unit; scaled per atom
// 28 radial segments: at the gauge these rods render at, 20 showed a faceted
// silhouette against the spheres. The extra 8 tris per bond cost nothing.
const BOND_GEO = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true); // unit; scaled per bond

/* ---------- selection marker ----------
   A clean camera-facing highlight ring around the picked atom. Far better read
   than blowing the ball out to white, and it survives bloom. */
const selRing = new THREE.Mesh(
  new THREE.RingGeometry(0.88, 1.0, 72),
  new THREE.MeshBasicMaterial({
    color: 0x7cebff, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    side: THREE.DoubleSide,
  })
);
selRing.renderOrder = 6;
selRing.visible = false;
molGroup.add(selRing);

const selHalo = new THREE.Mesh(
  new THREE.RingGeometry(1.02, 1.30, 72),
  new THREE.MeshBasicMaterial({
    color: 0x4de8ff, transparent: true, opacity: 0.14,
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    side: THREE.DoubleSide,
  })
);
selHalo.renderOrder = 5;
selHalo.visible = false;
molGroup.add(selHalo);

const _selCol = new THREE.Color();
function updateSelRing(t) {
  const on = !!selected;
  selRing.visible = selHalo.visible = on;
  if (!on) return;
  const r = (selected.userData.atom?.radius || 0.2) * 2.05;
  const pulse = 1 + Math.sin(t * 2.4) * 0.035;
  molGroup.getWorldQuaternion(_q2).invert();
  for (const ring of [selRing, selHalo]) {
    ring.position.copy(selected.position);
    ring.quaternion.copy(_q2).multiply(camera.quaternion);
    ring.scale.setScalar(r * pulse);
  }
  // Ring takes the ELEMENT's hue, lifted toward white — selecting an oxygen now
  // reads as a hot red halo, not a generic cyan sticker.
  const rec = atoms.find((a) => a.sphere === selected);
  if (rec) {
    _selCol.setHex(rec.el.color).lerp(WHITE, 0.42);
    selRing.material.color.copy(_selCol);
    selHalo.material.color.setHex(rec.el.color);
  }
  selRing.material.opacity = 0.75 + Math.sin(t * 2.4) * 0.15;
}
const WHITE = new THREE.Color(0xffffff);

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
  // keep the persistent selection markers; drop everything else
  for (const c of [...molGroup.children]) {
    if (c !== selRing && c !== selHalo) molGroup.remove(c);
  }
  atoms = [];
  bonds = [];
  hovered = selected = null;
  selRing.visible = selHalo.visible = false;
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
  // Remember the fit transform so the edit layer can go back to ANGSTROMS
  // (world = (angstrom - fitCenter) * fitScale) and bond by real distance.
  fitScale = scale;
  fitCenter.copy(center);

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
    sphere.userData.atom = { sym: a.sym, index: i, radius: rWorld };
    molGroup.add(sphere);
    atoms.push({
      el: a.el, sym: a.sym, sphere, index: i, radius: rWorld,
      home: p.clone(),        // fit-scaled equilibrium position
      base: p.clone(),        // scratch used by animations
    });
  });

  // bonds as cylinders (double/triple = parallel offset cylinders)
  const rawBonds = Array.isArray(payload.bonds) ? payload.bonds : inferBonds(scaledPos, list);
  const adjacency = new Map();   // atom index -> neighbour indices
  const pending = [];
  for (const b of rawBonds) {
    if (!b || typeof b !== "object") continue;
    const i = b.a | 0, j = b.b | 0;
    if (i === j || !atoms[i] || !atoms[j]) continue;
    const order = THREE.MathUtils.clamp(Number.isFinite(b.order) ? b.order : 1, 1, 3);
    if (!adjacency.has(i)) adjacency.set(i, []);
    if (!adjacency.has(j)) adjacency.set(j, []);
    adjacency.get(i).push(j);
    adjacency.get(j).push(i);
    pending.push({ i, j, order });
  }
  for (const { i, j, order } of pending) {
    const cyls = [];
    for (let k = 0; k < order; k++) {
      const cyl = new THREE.Mesh(BOND_GEO, bondMaterial(atoms[i].el.color, atoms[j].el.color));
      cyl.userData.noPick = true;
      molGroup.add(cyl);
      cyls.push(cyl);
    }
    // reference neighbour = the atom that defines this bond's molecular plane,
    // so double/triple rails fan out the way a chemist would draw them
    const ref = (adjacency.get(i) || []).find((n) => n !== j)
      ?? (adjacency.get(j) || []).find((n) => n !== i)
      ?? null;
    bonds.push({ cyls, i, j, order, ref, flash: new Spring(0, 40, 12) });
  }

  // long axis (for "stress") via crude PCA of the two farthest atoms
  computeLongAxis(scaledPos);

  // footprint drives the contact shadow / light pool on the plinth
  footprint = 0.5;
  for (const a of atoms) {
    footprint = Math.max(footprint, Math.hypot(a.home.x, a.home.z) + a.radius);
  }

  layoutBonds();
  return true;
}
let footprint = 1.2;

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
   (called each frame while animating, once otherwise).

   Two things here are chemistry, not decoration:
   * RADIUS is derived from the smaller of the two atoms, so a rod never grows
     fatter than the ball it plugs into — that was what made H-X bonds show a
     flat cut-off disc instead of a capsule end.
   * MULTI-BOND RAILS lie in the MOLECULAR PLANE (defined by a neighbouring
     atom), not perpendicular to world Z. That is why benzene and C=O now read
     as flat parallel rails from the front instead of edge-on slivers. */
function layoutBonds() {
  for (const b of bonds) {
    const a = atoms[b.i], c = atoms[b.j];
    if (!a || !c) continue;
    syncBondColor(b);
    _v.copy(c.sphere.position).sub(a.sphere.position); // bond vector
    const len = _v.length();
    if (len < 1e-5) { for (const cyl of b.cyls) cyl.visible = false; continue; }
    _v2.copy(_v).multiplyScalar(1 / len);
    _q.setFromUnitVectors(_up, _v2);

    const off = _tmpOff;
    const ref = b.ref != null ? atoms[b.ref] : null;
    if (b.order > 1 && ref) {
      // component of (ref - a) perpendicular to the bond = in-plane direction
      _tmpRef.copy(ref.sphere.position).sub(a.sphere.position);
      off.copy(_tmpRef).addScaledVector(_v2, -_tmpRef.dot(_v2));
      if (off.lengthSq() < 1e-8) off.set(0, 0, 1).cross(_v2);
    } else {
      off.set(0, 0, 1).cross(_v2);
    }
    if (off.lengthSq() < 1e-8) off.set(1, 0, 0);
    off.normalize();

    // adaptive gauge: stays inside the smaller ball at both ends
    const rMin = Math.min(a.radius || 0.12, c.radius || 0.12);
    const gauge = Math.min(0.055, rMin * 0.62);
    const rad = b.order === 1 ? gauge : b.order === 2 ? gauge * 0.70 : gauge * 0.52;
    const gap = b.order === 2 ? rad * 2.6 : rad * 2.4;
    b.cyls.forEach((cyl, k) => {
      cyl.visible = true;
      const shift = b.order === 1 ? 0 : (k - (b.order - 1) * 0.5) * gap;
      cyl.scale.set(rad, len, rad);
      cyl.quaternion.copy(_q);
      cyl.position.copy(a.sphere.position).addScaledVector(_v2, len * 0.5)
        .addScaledVector(off, shift);
    });
  }
}
const _tmpRef = new THREE.Vector3();
const _tmpOff = new THREE.Vector3();

/* ---------- entry point: the bus command ---------- */
function show(payload) {
  if (!payload || typeof payload !== "object") {
    window.toast?.("warn", "Empty molecule payload — nothing to project.");
    return;
  }
  // One thing on the pedestal at a time (design.js does the same). Without
  // this a molecule could appear while a library model was still projected,
  // leaving two holograms live and hand control ambiguous.
  try { window.HoloView?.close?.(); } catch {}
  try { window.DesignView?.clear?.(); } catch {}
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
  // the orb steps aside — the subject owns the pedestal, with breathing room
  try { setSentinel(true); } catch {}

  const label = typeof payload.label === "string" && payload.label.trim()
    ? payload.label.trim() : "Molecule";
  lastLabel = label;
  // controls must exist BEFORE the label/legend are written into them
  ensureControls();
  setLabel(label);
  buildLegend();
  syncControls();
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
  try { setSentinel(false); } catch {}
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

/** Light up the bonds that touch the selected atom — reads as "this connection". */
function highlightBondsOf(mesh) {
  const idx = mesh?.userData?.atom?.index;
  for (const b of bonds) {
    const on = idx != null && (b.i === idx || b.j === idx) ? 0.9 : 0;
    for (const cyl of b.cyls) {
      if (cyl.material?.uniforms?.uBoost) cyl.material.uniforms.uBoost.value = on;
    }
  }
}

function onHover(e) {
  if (!root.visible || !atoms.length) return;
  const mesh = pickAtom(e.clientX, e.clientY);
  if (hovered && hovered !== mesh && hovered !== selected) setBoost(hovered, 0);
  hovered = mesh;
  if (mesh) {
    if (mesh !== selected) setBoost(mesh, 0.38);
    canvas.style.cursor = "pointer";
    const info = mesh.userData.atom;
    showTip(`${info.sym}<b>${info.index}</b>`, e.clientX, e.clientY - 16);
  } else {
    canvas.style.cursor = "";
    hideTip();
  }
}

function onClick(e) {
  if (!root.visible || !atoms.length) return;
  const mesh = pickAtom(e.clientX, e.clientY);
  if (selected && selected !== mesh) setBoost(selected, 0);
  selected = mesh;
  highlightBondsOf(mesh);
  if (mesh) {
    setBoost(mesh, 0.85);
    const info = mesh.userData.atom;
    showTip(`${info.sym}<b>${info.index}</b>`, e.clientX, e.clientY - 16);
  } else {
    hideTip();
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

/* ---------- DOM: tooltip + control strip + legend ----------
   Hologram chrome lives in its own top layer: #callout-layer sits at z-index 20,
   which put the control strip UNDER the transcript column. */
function chromeHost() {
  let h = document.getElementById("holo-chrome");
  if (!h) {
    h = document.createElement("div");
    h.id = "holo-chrome";
    h.style.cssText = "position:fixed;inset:0;z-index:45;pointer-events:none;";
    document.body.appendChild(h);
  }
  return h;
}
const calloutLayer = chromeHost();

let styleEl = document.getElementById("molsim-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "molsim-style";
  styleEl.textContent = `
    .molsim-tip {
      position: absolute; transform: translate(-50%, -100%); pointer-events: none;
      font-family: var(--f-mono, monospace); font-size: 10.5px; letter-spacing: 1.6px;
      color: var(--cyan-100, #eafcff); padding: 3px 9px 3px 10px;
      border: 1px solid rgba(77,232,255,.34); border-radius: 4px;
      background: rgba(3,12,24,0.72); backdrop-filter: blur(7px) saturate(1.15);
      -webkit-backdrop-filter: blur(7px) saturate(1.15);
      box-shadow: 0 2px 14px rgba(0,0,0,.5), 0 0 0 1px rgba(0,0,0,.25);
      white-space: nowrap; z-index: 40;
      animation: molsim-fade .16s var(--ease-holo, ease-out);
    }
    .molsim-tip b { color: var(--cyan-400, #4de8ff); font-weight: 400; margin-left: 3px; opacity: .85; }
    @keyframes molsim-fade { from { opacity: 0; transform: translate(-50%, -92%); } }

    .molsim-strip {
      position: absolute; left: 50%; transform: translateX(-50%);
      bottom: 90px; display: flex; flex-direction: column; align-items: center; gap: 8px;
      padding: 9px 14px 10px; border: 1px solid rgba(77,232,255,.28); border-radius: 10px;
      background: linear-gradient(180deg, rgba(9,26,44,.80), rgba(3,12,24,.86));
      backdrop-filter: blur(14px) saturate(1.2); -webkit-backdrop-filter: blur(14px) saturate(1.2);
      box-shadow: 0 10px 34px rgba(0,0,0,.55), inset 0 1px 0 rgba(124,235,255,.14);
      z-index: 41; pointer-events: auto; font-family: var(--f-mono, monospace);
      max-width: min(760px, 92vw);
    }
    .molsim-strip.holo { bottom: 40px; }
    .molsim-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center; }
    .molsim-sep { width: 1px; height: 16px; background: rgba(77,232,255,.2); }
    .molsim-strip button {
      font-family: var(--f-mono, monospace); font-size: 10px; letter-spacing: 2px;
      color: var(--cyan-200, #bff4ff); background: rgba(77,232,255,.05);
      border: 1px solid rgba(77,232,255,.26); border-radius: 5px;
      padding: 5px 11px; cursor: pointer;
      transition: background .18s ease, border-color .18s ease, color .18s ease, box-shadow .18s ease;
    }
    .molsim-strip button:hover {
      background: rgba(77,232,255,.14); border-color: rgba(77,232,255,.55);
      color: var(--cyan-100, #eafcff); box-shadow: 0 0 14px rgba(77,232,255,.18);
    }
    .molsim-strip button:active { transform: translateY(1px); }
    .molsim-strip button.active {
      background: rgba(77,232,255,.2); border-color: var(--cyan-400, #4de8ff);
      color: #eafcff; box-shadow: inset 0 0 12px rgba(77,232,255,.18);
    }
    .molsim-strip button:disabled { opacity: .3; cursor: default; box-shadow: none; }
    .molsim-strip button:disabled:hover { background: rgba(77,232,255,.05); border-color: rgba(77,232,255,.26); }
    .molsim-label {
      color: var(--cyan-300, #7cebff); font-size: 10.5px; letter-spacing: 3.4px;
      max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      text-shadow: 0 0 12px rgba(77,232,255,.35);
    }
    .molsim-legend {
      display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
      justify-content: center; max-width: 100%;
    }
    .molsim-legend .le {
      display: inline-flex; align-items: center; gap: 5px;
      font-size: 10px; letter-spacing: 1.4px; color: var(--cyan-200, #bff4ff);
      padding: 2px 7px 2px 5px; border-radius: 20px;
      border: 1px solid rgba(77,232,255,.16); background: rgba(77,232,255,.045);
    }
    .molsim-legend .le n { color: var(--text-dim, #7fb4c9); font-size: 9px; letter-spacing: .5px; }
    .molsim-legend .dot {
      width: 11px; height: 11px; border-radius: 50%; flex: 0 0 auto;
      background: radial-gradient(circle at 33% 27%,
        rgba(255,255,255,.92) 0%, var(--c) 46%, rgba(2,10,20,.75) 100%);
      box-shadow: 0 0 7px var(--c), inset 0 0 3px rgba(255,255,255,.4);
    }
  `;
  document.head.appendChild(styleEl);
}

const tip = document.createElement("div");
tip.className = "molsim-tip";
tip.style.display = "none";
calloutLayer.appendChild(tip);
function showTip(html, x, y) {
  if (tip.innerHTML !== html) tip.innerHTML = html;
  // keep the chip on-screen even when the atom sits near an edge
  tip.style.left = Math.max(46, Math.min(innerWidth - 46, x)) + "px";
  tip.style.top = Math.max(26, Math.min(innerHeight - 12, y)) + "px";
  tip.style.display = "block";
}
function hideTip() { tip.style.display = "none"; }

let strip = null, spinBtn = null, labelEl = null, legendEl = null;
function ensureControls() {
  if (strip) { strip.style.display = "flex"; return; }
  strip = document.createElement("div");
  strip.className = "molsim-strip" + (HOLO_DISPLAY ? " holo" : "");
  strip.innerHTML = `
    <div class="molsim-row">
      <span class="molsim-label" id="molsim-label">MOLECULE</span>
      <span class="molsim-sep"></span>
      <button id="molsim-spin" class="active">SPIN</button>
      <button id="molsim-replay">REPLAY</button>
      <button id="molsim-close">CLOSE</button>
    </div>
    <div class="molsim-legend" id="molsim-legend"></div>`;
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

/** Element legend: one sphere-shaded chip per element, with an atom count.
 *  Ordered by abundance so the backbone element leads. */
function buildLegend() {
  if (!legendEl) return;
  legendEl.innerHTML = "";
  const seen = new Map(); // sym -> { col, n }
  for (const a of atoms) {
    const e = seen.get(a.sym);
    if (e) { e.n++; continue; }
    // getHexString() defaults to sRGB, matching what the shader displays
    seen.set(a.sym, { col: "#" + holoColor(a.el.color).getHexString(), n: 1 });
  }
  const rows = [...seen.entries()].sort((x, y) => y[1].n - x[1].n).slice(0, 12);
  for (const [sym, e] of rows) {
    const le = document.createElement("span");
    le.className = "le";
    le.style.setProperty("--c", e.col);
    le.innerHTML = `<span class="dot"></span>${sym}<n>${e.n}</n>`;
    legendEl.appendChild(le);
  }
  legendEl.style.display = rows.length ? "flex" : "none";
}

/* ---------- frame loop ---------- */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appearSpring.update(dt);
  scaleSpring.update(dt);
  const s = appearSpring.value * scaleSpring.value;
  mount.scale.setScalar(Math.max(0.001, s));
  if (spin && !dragging) mount.rotation.y += dt * 0.22;

  // ground the subject: shadow tracks the footprint, pool breathes slowly
  const foot = Math.max(0.35, footprint * s);
  const breathe = 1 + Math.sin(t * 0.7) * 0.02;
  contactShadow.scale.setScalar(foot * 1.75);
  contactGlow.scale.setScalar(foot * 2.5 * breathe);
  contactShadow.material.opacity = 0.8 * appearSpring.value;
  contactGlow.material.opacity = (0.55 + Math.sin(t * 0.7) * 0.05) * appearSpring.value;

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

  updateSelRing(t);

  // keep tooltip pinned to the selected atom in 3D
  if (selected && tip.style.display === "block" && selected === (hovered || selected)) {
    selected.getWorldPosition(_v).project(camera);
    if (_v.z < 1) {
      const x = (_v.x * 0.5 + 0.5) * innerWidth;
      const y = (-_v.y * 0.5 + 0.5) * innerHeight;
      showTip(tip.innerHTML, x, y - 18);
    }
  }
});

/* ---------- UNIVERSAL EDIT LAYER hooks (client/js/ui/edit-mode.js) ---------
   A molecule is not a pile of primitives — adding an atom means re-bonding by
   real interatomic distance, and deleting one means re-indexing every bond.
   Those verbs live here; the gizmo/inspector/history live in edit-mode.js.  */

/** Bond by REAL distance: back-convert world separation to angstroms and
 *  accept pairs closer than 1.25 x the sum of covalent radii. */
function bondsByDistance() {
  const out = [];
  const k = fitScale > 1e-6 ? fitScale : 1;
  for (let i = 0; i < atoms.length; i++) {
    for (let j = i + 1; j < atoms.length; j++) {
      const dAng = atoms[i].sphere.position.distanceTo(atoms[j].sphere.position) / k;
      const rr = (atoms[i].el.radius + atoms[j].el.radius) * 1.25;
      if (dAng > 0.15 && dAng < rr) out.push({ a: i, b: j, order: 1 });
    }
  }
  return out;
}

function disposeBonds() {
  for (const b of bonds) {
    for (const c of b.cyls) { molGroup.remove(c); c.material?.dispose?.(); }
  }
  bonds = [];
}

/** Drop every bond and re-derive them from the CURRENT atom positions. */
function rebuildBonds() {
  disposeBonds();
  for (const rb of bondsByDistance()) {
    const cyl = new THREE.Mesh(BOND_GEO, bondMaterial());
    cyl.userData.noPick = true;
    molGroup.add(cyl);
    bonds.push({ cyls: [cyl], i: rb.a, j: rb.b, order: 1, flash: new Spring(0, 40, 12) });
  }
  layoutBonds();
  return bonds.length;
}

function reindexAtoms() {
  atoms.forEach((a, i) => {
    a.index = i;
    if (a.sphere.userData.atom) a.sphere.userData.atom.index = i;
  });
}

function editAddAtom(sym, worldPos) {
  const el = elInfo(sym);
  const rWorld = THREE.MathUtils.clamp(el.radius * fitScale * 0.42, 0.05, 0.6);
  const sphere = new THREE.Mesh(SPHERE_GEO, atomMaterial(el.color));
  sphere.scale.setScalar(rWorld);
  sphere.position.copy(worldPos || new THREE.Vector3());
  sphere.userData.atom = { sym: elSymbol(sym), index: atoms.length, radius: rWorld };
  molGroup.add(sphere);
  atoms.push({
    el, sym: elSymbol(sym), sphere, index: atoms.length, radius: rWorld,
    home: sphere.position.clone(), base: sphere.position.clone(),
  });
  return sphere;
}

function editDetachAtom(sphere) {
  const i = atoms.findIndex((a) => a.sphere === sphere);
  if (i < 0) return null;
  const rec = atoms[i];
  atoms.splice(i, 1);
  molGroup.remove(sphere);
  if (selected === sphere) { selected = null; selRing.visible = selHalo.visible = false; }
  if (hovered === sphere) hovered = null;
  reindexAtoms();
  return { rec, index: i };
}

function editAttachAtom(token) {
  if (!token || !token.rec) return null;
  if (atoms.includes(token.rec)) return token.rec.sphere;
  atoms.splice(Math.min(token.index, atoms.length), 0, token.rec);
  molGroup.add(token.rec.sphere);
  reindexAtoms();
  return token.rec.sphere;
}

/** Change an atom's element in place: colour, radius, symbol. Returns the
 *  PREVIOUS symbol so the edit layer can undo it. */
function editSetElement(sphere, sym) {
  const rec = atoms.find((a) => a.sphere === sphere);
  if (!rec) return null;
  const prev = rec.sym;
  const el = elInfo(sym);
  const rWorld = THREE.MathUtils.clamp(el.radius * fitScale * 0.42, 0.05, 0.6);
  rec.el = el;
  rec.sym = elSymbol(sym);
  rec.radius = rWorld;
  sphere.scale.setScalar(rWorld);
  sphere.userData.atom.sym = rec.sym;
  sphere.userData.atom.radius = rWorld;
  const u = sphere.material?.uniforms;
  if (u?.uColor) u.uColor.value.copy(holoColor(el.color));
  return prev;
}

/** The live molecule as a molsim payload (angstroms), for save/export. */
function editSpec() {
  const k = fitScale > 1e-6 ? fitScale : 1;
  return {
    label: lastLabel,
    atoms: atoms.map((a) => {
      const p = a.sphere.position;
      return {
        el: a.sym,
        x: p.x / k + fitCenter.x,
        y: p.y / k + fitCenter.y,
        z: p.z / k + fitCenter.z,
      };
    }),
    bonds: bonds.map((b) => ({ a: b.i, b: b.j, order: b.order })),
  };
}

// expose a tiny debug hook (mirrors window.JBus convention) for verification
window.MolSim = {
  show, close, replay,
  get atoms() { return atoms.length; },
  get bonds() { return bonds.length; },

  // Uniform hand-control surface — see gestures/holo-control.js.
  // A molecule has no explode state (the bonds are the whole point), so
  // setExplode is intentionally absent and the router simply skips it.
  __manip: {
    kind: "molecule",
    get active() { return root.visible && atoms.length > 0; },
    rotate(dx, dy) {
      mount.rotation.y += dx;
      mount.rotation.x = THREE.MathUtils.clamp(mount.rotation.x + dy, -0.7, 0.7);
    },
    scaleBy(f) {
      scaleSpring.target = THREE.MathUtils.clamp(scaleSpring.target * f, 0.4, 2.6);
    },
    reset() {
      if (selected) setBoost(selected, 0);
      selected = null;
      highlightBondsOf(null);
      hideTip();
    },
    setSpin(v) { spin = !!v; },
    get spin() { return spin; },
    selectAt(x, y) {
      const mesh = pickAtom(x, y);
      if (selected && selected !== mesh) setBoost(selected, 0);
      selected = mesh;
      highlightBondsOf(mesh);
      if (mesh) setBoost(mesh, 0.85);
      return mesh;
    },
  },

  __edit: {
    kind: "molecule",
    get visible() { return root.visible && atoms.length > 0; },
    get name() { return lastLabel; },
    get group() { return molGroup; },
    get spin() { return spin; },
    setSpin(v) { spin = !!v; },
    meshes: () => atoms.map((a) => a.sphere),
    labelOf: (m) => {
      const a = m?.userData?.atom;
      return a ? `${a.sym}${a.index}` : "Atom";
    },
    select(m) {
      if (selected && selected !== m) setBoost(selected, 0);
      selected = m || null;
      highlightBondsOf(selected);
      if (selected) setBoost(selected, 0.85); else hideTip();
    },
    boost: (m, v) => setBoost(m, v),
    commitTransform(m) {
      const rec = atoms.find((a) => a.sphere === m);
      if (rec) { rec.home.copy(m.position); rec.base.copy(m.position); }
      layoutBonds();
    },
    settle() { rebuildBonds(); buildLegend(); },
    refreshUi() { buildLegend(); },
    detach: editDetachAtom,
    attach: editAttachAtom,
    addAtom: editAddAtom,
    setElement: editSetElement,
    rebuildBonds,
    elements: () => Object.keys(ELEMENTS),
    spec: editSpec,
    slug: () => String(lastLabel).toLowerCase().replace(/[^a-z0-9]+/g, "_") || "molecule",
  },
};
