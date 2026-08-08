// PHYSICS-SIMULATION HOLOGRAM — the Tony-Stark "run the simulation" moment.
// A stylized figure swings (or is dropped / pulled) on a single strand, and the
// strand HOLDS or SNAPS based on REAL numbers computed upstream (server/research
// _calc.py: pendulum peak tension T(theta)=m*g*(3cos(theta)-2cos(theta0)),
// breaking force = tensile_strength * cross-section area).
//
// HONESTY CONTRACT: this module NEVER decides pass/fail. The upstream engine
// hands us `peak_tension_N`, `break_force_N`, and `holds` — the animation merely
// VISUALIZES that verdict. The live strand color/thickness track the real,
// physically-integrated tension at each instant of the swing; the moment the
// real tension first crosses the real break force is exactly where the strand
// snaps. If the numbers say it holds, it holds; if they say it snaps, it snaps.
// Nothing here is faked to make the picture prettier than the physics.
//
// Driven entirely by the bus:
//   JBus.on("sim.scenario", {
//     type:"swing"|"drop"|"pull", material, material_name, mass_kg, strand_mm,
//     length_m, angle_deg, peak_tension_N, break_force_N, holds:bool,
//     safety_factor, gravity:9.81, label
//   })
//
// LOOK: engineered test rig (I-beam + bracket + bolts + load cell), an
// articulated figure with secondary limb motion, a swept CatmullRom strand that
// sags, thins under strain and carries a travelling stress shimmer, motion-blur
// ghosts at speed, and a two-rope whipping recoil on failure. Every surface is a
// readable translucent CORE plus a shared fresnel rim from holo-material.js.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, camera, onFrame, lookTarget } from "../stage.js";
import * as HOLO from "../hologram/holo-material.js";

/* ------------------------------------------- shared holo-material bridge ---
   holo-material.js owns the material family. Use its exports; degrade quietly
   if one is ever renamed so the sim never takes the whole stage down. */
const holoTime = HOLO.holoTime || { value: 0 };

function rimMaterial(hex) {
  if (typeof HOLO.holoRim === "function") {
    try { return HOLO.holoRim(hex); } catch { /* fall through */ }
  }
  return new THREE.MeshBasicMaterial({
    color: hex, transparent: true, opacity: 0.16,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.FrontSide,
  });
}
function edgeLines(geo, hex = 0x7cebff, op = 0.5) {
  if (typeof HOLO.holoEdges === "function") {
    try { return HOLO.holoEdges(geo, hex, op); } catch { /* fall through */ }
  }
  return new THREE.LineSegments(
    new THREE.EdgesGeometry(geo, 18),
    new THREE.LineBasicMaterial({
      color: hex, transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
}
function tagSprite(text, size = 0.15, color = "#1fa8c9") {
  if (typeof HOLO.textSprite === "function") {
    try { return HOLO.textSprite(text, size, color); } catch { /* fall through */ }
  }
  return null;
}

/* ---------------------------------------------------------------- palette */
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
const CYAN = new THREE.Color(0x4de8ff);
const CYAN_LO = new THREE.Color(0x1fa8c9);
const GREEN = new THREE.Color(0x58ffb1);
const AMBER = new THREE.Color(0xffb84d);
const RED = new THREE.Color(0xff5d6c);

/* ----------------------------------------------------------------- layout */
const PEDESTAL = new THREE.Vector3(HOLO_DISPLAY ? 0 : 0.1, 0, 0.3);
const ANCHOR_Y = 3.42;          // strand attach point (load-cell eye)
const STRAND_SPAN = 1.72;       // on-screen strand length at rest
const FIGURE_SCALE = 0.92;      // humanoid scale (1.56 tall in rig units)
const LOOK_Y = 1.72;            // camera target — puts the rig on thirds

/* =============================== CORE MATERIAL ============================
   A readable translucent solid (depth-written, normal blended) with fresnel
   rim, a soft key highlight and distance fog so far parts recede. The additive
   glow lives in a separate rim shell from holo-material.js — never neon soup. */
const CORE_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
varying float vWorldY;
varying float vDepth;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  vWorldY = (modelMatrix * vec4(position, 1.0)).y;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;
const CORE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uAlpha;
uniform float uFlash;
uniform float uFill;
varying vec3 vNormal;
varying vec3 vView;
varying float vWorldY;
varying float vDepth;
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float fres = pow(1.0 - abs(dot(N, V)), 2.4);
  float key  = pow(max(dot(N, normalize(vec3(-0.35, 0.78, 0.52))), 0.0), 10.0);
  float scan = smoothstep(0.0, 0.10, 0.10 - abs(fract(vWorldY * 0.55 - uTime * 0.13) - 0.5) * 0.2);
  float fog  = clamp(1.0 - (vDepth - 5.0) / 9.5, 0.42, 1.0);
  vec3 col = uColor * (uFill + fres * 1.30 + scan * 0.20)
           + vec3(0.72, 0.94, 1.0) * (key * 0.42 + pow(fres, 4.0) * 0.55)
           + vec3(1.0, 0.93, 0.82) * uFlash;
  float a = clamp(uFill * 1.7 + fres * 0.60 + scan * 0.06 + uFlash * 0.8, 0.0, 1.0);
  gl_FragColor = vec4(col * fog, a * uAlpha * fog);
}
`;
function coreMat(color, fill = 0.15) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uTime: holoTime,
      uAlpha: { value: 1 },
      uFlash: { value: 0 },
      uFill: { value: fill },
    },
    vertexShader: CORE_VERT,
    fragmentShader: CORE_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/* ============================== STRAND MATERIAL ===========================
   Gradient along the tube (stress concentrates at the anchor), a travelling
   shimmer that runs down from the fitting, and a strain-driven flash. */
const STRAND_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;
const STRAND_FRAG = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uBot;
uniform float uTime;
uniform float uStress;
uniform float uAlpha;
uniform float uFlash;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 1.7);
  vec3 base = mix(uTop, uBot, smoothstep(0.0, 0.55, vUv.x));
  float head = fract(uTime * 0.55);
  float shim = exp(-pow((vUv.x - head) * 7.5, 2.0)) * uStress;
  vec3 col = base * (0.52 + fres * 1.55)
           + vec3(0.80, 0.96, 1.0) * shim * 0.95
           + vec3(1.0) * uFlash;
  float a = clamp(0.52 + fres * 0.50 + shim * 0.55 + uFlash, 0.0, 1.0) * uAlpha;
  gl_FragColor = vec4(col, a);
}
`;
function strandMaterial(top, bot) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: top.clone() },
      uBot: { value: bot.clone() },
      uTime: holoTime,
      uStress: { value: 0 },
      uAlpha: { value: 1 },
      uFlash: { value: 0 },
    },
    vertexShader: STRAND_VERT,
    fragmentShader: STRAND_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/* ================================ TUBE MESH ===============================
   A cylinder-topology BufferGeometry rewritten in place every frame — smooth
   curved strands with zero per-frame allocation. */
const _tT = new THREE.Vector3(), _tB = new THREE.Vector3(),
  _tN = new THREE.Vector3(), _tREF = new THREE.Vector3(0, 0, 1),
  _tALT = new THREE.Vector3(1, 0, 0);

class Tube {
  constructor(segs, radial, material) {
    this.segs = segs; this.radial = radial;
    const n = (segs + 1) * (radial + 1);
    this.pos = new Float32Array(n * 3);
    this.nor = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const idx = [];
    for (let i = 0; i <= segs; i++) {
      for (let j = 0; j <= radial; j++) {
        const k = i * (radial + 1) + j;
        uv[k * 2] = i / segs;
        uv[k * 2 + 1] = j / radial;
      }
    }
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < radial; j++) {
        const a = i * (radial + 1) + j;
        const b = a + radial + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    this.geo = g;
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
  }
  /** pts: Vector3[segs+1]; radiusFn(u) -> radius */
  update(pts, radiusFn) {
    const { segs, radial, pos, nor } = this;
    for (let i = 0; i <= segs; i++) {
      const p = pts[i];
      _tT.copy(pts[Math.min(segs, i + 1)]).sub(pts[Math.max(0, i - 1)]);
      if (_tT.lengthSq() < 1e-12) _tT.set(0, -1, 0);
      _tT.normalize();
      _tB.crossVectors(_tT, _tREF);
      if (_tB.lengthSq() < 1e-8) _tB.crossVectors(_tT, _tALT);
      _tB.normalize();
      _tN.crossVectors(_tB, _tT).normalize();
      const r = radiusFn(i / segs);
      for (let j = 0; j <= radial; j++) {
        const a = (j / radial) * Math.PI * 2;
        const c = Math.cos(a), s = Math.sin(a);
        const nx = _tB.x * c + _tN.x * s;
        const ny = _tB.y * c + _tN.y * s;
        const nz = _tB.z * c + _tN.z * s;
        const k = (i * (radial + 1) + j) * 3;
        nor[k] = nx; nor[k + 1] = ny; nor[k + 2] = nz;
        pos[k] = p.x + nx * r; pos[k + 1] = p.y + ny * r; pos[k + 2] = p.z + nz * r;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }
}

/* ------------------------------------------------------- canvas sprite art */
function radialTexture(inner = "rgba(255,255,255,1)", outer = "rgba(120,220,255,0)") {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, inner);
  grd.addColorStop(0.35, "rgba(160,235,255,0.55)");
  grd.addColorStop(1, outer);
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const GLOW_TEX = radialTexture();

/* ------------------------------------------------------------ shared geo */
const SPHERE_GEO = new THREE.SphereGeometry(1, 20, 14);
const RING_GEO = new THREE.RingGeometry(0.9, 1, 72);
const SHOCK_GEO = new THREE.RingGeometry(0.72, 1, 80);

/* ------------------------------------------------------------ stage plumbing */
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

const matBody = coreMat(CYAN, 0.16);
const matBodyRim = rimMaterial(0x4de8ff);
const matRig = coreMat(CYAN_LO, 0.13);
const matRigRim = rimMaterial(0x1fa8c9);

/* ------------------------------------------------- floor / ground reference */
const floorGroup = new THREE.Group();
root.add(floorGroup);
for (const [r, op] of [[1.62, 0.42], [1.34, 0.2], [1.08, 0.12]]) {
  const ring = new THREE.Mesh(RING_GEO, new THREE.MeshBasicMaterial({
    color: 0x4de8ff, transparent: true, opacity: op,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  }));
  ring.scale.setScalar(r);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  floorGroup.add(ring);
}
// faint reference deck far below the figure so the fall reads
{
  const pts = [];
  for (let i = -4; i <= 4; i++) {
    pts.push(new THREE.Vector3(i * 0.45, 0, -1.8), new THREE.Vector3(i * 0.45, 0, 1.8));
    pts.push(new THREE.Vector3(-1.8, 0, i * 0.45), new THREE.Vector3(1.8, 0, i * 0.45));
  }
  const deck = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({
      color: 0x0e5f7a, transparent: true, opacity: 0.34,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  deck.position.y = 0.006;
  floorGroup.add(deck);
}
// soft contact glow that tracks the figure — the depth cue that sells the drop
const contact = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({
    map: GLOW_TEX, color: 0x4de8ff, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  })
);
contact.rotation.x = -Math.PI / 2;
contact.position.y = 0.02;
floorGroup.add(contact);

/* ---------------------------------------------------- height reference scale */
const scaleGroup = new THREE.Group();
scaleGroup.position.x = -2.86;
root.add(scaleGroup);
{
  const pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, ANCHOR_Y, 0)];
  const spine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineDashedMaterial({
      color: 0x0e5f7a, transparent: true, opacity: 0.45, dashSize: 0.08, gapSize: 0.06,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  spine.computeLineDistances();
  scaleGroup.add(spine);
}
const tickLines = new THREE.Group();
scaleGroup.add(tickLines);
const scaleLabels = new THREE.Group();
scaleGroup.add(scaleLabels);

function clearScaleLabels() {
  while (scaleLabels.children.length) {
    const s = scaleLabels.children.pop();
    s.material?.map?.dispose?.();
    s.material?.dispose?.();
  }
  while (tickLines.children.length) {
    const l = tickLines.children.pop();
    l.geometry?.dispose?.();
    l.material?.dispose?.();
  }
}
// Ticks are labelled in REAL metres using the honest display mapping
// (STRAND_SPAN world units == data.length_m metres).
function buildScale() {
  clearScaleLabels();
  if (!data) return;
  const perMetre = STRAND_SPAN / Math.max(0.1, data.length_m);   // world units / m
  let step = 1;
  const spanM = ANCHOR_Y / perMetre;
  if (spanM > 12) step = 5; else if (spanM > 6) step = 2;
  else if (spanM < 1.6) step = 0.25; else if (spanM < 3.2) step = 0.5;
  const tickPts = [];
  for (let m = 0; m * perMetre <= ANCHOR_Y + 1e-3; m += step) {
    const y = m * perMetre;
    tickPts.push(new THREE.Vector3(0, y, 0), new THREE.Vector3(0.16, y, 0));
    const sp = tagSprite(`${m.toFixed(step < 1 ? 2 : 0)} m`, 0.135, "#1fa8c9");
    if (sp) { sp.position.set(-0.30, y, 0); scaleLabels.add(sp); }
  }
  const ticks = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(tickPts),
    new THREE.LineBasicMaterial({
      color: 0x1fa8c9, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  tickLines.add(ticks);
}

/* ================================ ANCHOR RIG ==============================
   Reads as engineering: I-beam with flanges, a bolted bracket, gussets and a
   load cell with a shackle eye where the strand terminates. */
const anchorGroup = new THREE.Group();
anchorGroup.position.set(0, ANCHOR_Y, 0);
root.add(anchorGroup);

function rigPart(geo, x, y, z, opts = {}) {
  const m = new THREE.Mesh(geo, opts.mat || matRig);
  m.position.set(x, y, z);
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.rz) m.rotation.z = opts.rz;
  if (opts.rim !== false) {
    const rim = new THREE.Mesh(geo, opts.rimMat || matRigRim);
    rim.scale.setScalar(1.05);
    m.add(rim);
  }
  if (opts.edges) m.add(edgeLines(geo, opts.edgeHex || 0x4de8ff, opts.edgeOp ?? 0.42));
  anchorGroup.add(m);
  return m;
}
{
  const WEB = new THREE.BoxGeometry(2.30, 0.085, 0.10);
  const FLANGE = new THREE.BoxGeometry(2.34, 0.045, 0.30);
  rigPart(WEB, 0, 0.40, 0, { edges: true });
  rigPart(FLANGE, 0, 0.465, 0, { edges: true, edgeOp: 0.3 });
  rigPart(FLANGE, 0, 0.335, 0, { edges: true, edgeOp: 0.3 });
  // bracket plate + gussets
  const PLATE = new THREE.BoxGeometry(0.46, 0.055, 0.30);
  rigPart(PLATE, 0, 0.295, 0, { edges: true });
  const GUSSET = new THREE.BoxGeometry(0.20, 0.02, 0.22);
  rigPart(GUSSET, -0.13, 0.235, 0, { rz: 0.62, edges: true, edgeOp: 0.28 });
  rigPart(GUSSET, 0.13, 0.235, 0, { rz: -0.62, edges: true, edgeOp: 0.28 });
  // bolts
  const BOLT = new THREE.CylinderGeometry(0.028, 0.028, 0.34, 10);
  for (const bx of [-0.175, -0.085, 0.085, 0.175]) {
    rigPart(BOLT, bx, 0.295, 0, { rx: Math.PI / 2, rim: false });
  }
  // load cell + shackle eye (the strand's real termination)
  const CELL = new THREE.CylinderGeometry(0.085, 0.10, 0.20, 20);
  rigPart(CELL, 0, 0.165, 0, { edges: true, edgeOp: 0.3 });
  const EYE = new THREE.TorusGeometry(0.062, 0.020, 10, 28);
  rigPart(EYE, 0, 0.038, 0, {});
  rigPart(new THREE.SphereGeometry(0.036, 16, 12), 0, 0.005, 0, { rim: false });
}
// anchor status halo — green settle pulse / red failure flash live here
const anchorHalo = new THREE.Mesh(SHOCK_GEO, new THREE.MeshBasicMaterial({
  color: 0x58ffb1, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
}));
anchorHalo.position.set(0, ANCHOR_Y, 0);
anchorHalo.scale.setScalar(0.2);
root.add(anchorHalo);

/* =================================== FIGURE ===============================
   Rig: figure (origin = hands) -> rigArms | rigTorso -> rigLegs -> legL/legR.
   Each group carries a damped lag spring so limbs trail the swing. */
const figure = new THREE.Group();
root.add(figure);
const rigArms = new THREE.Group();
const rigTorso = new THREE.Group();
const rigLegs = new THREE.Group();
const legL = new THREE.Group();
const legR = new THREE.Group();
figure.add(rigArms, rigTorso);
rigTorso.position.y = -0.42;          // pivot at the shoulder line
rigTorso.add(rigLegs);
rigLegs.position.y = -0.44;           // pivot at the hips
rigLegs.add(legL, legR);

function addCapsule(parent, ax, ay, bx, by, r, z = 0, rim = true) {
  const dx = bx - ax, dy = by - ay;
  const L = Math.hypot(dx, dy);
  const geo = new THREE.CapsuleGeometry(r, Math.max(0.002, L - 2 * r), 6, 16);
  const m = new THREE.Mesh(geo, matBody);
  m.position.set((ax + bx) / 2, (ay + by) / 2, z);
  m.rotation.z = Math.atan2(-dx, dy);
  if (rim) { const s = new THREE.Mesh(geo, matBodyRim); s.scale.setScalar(1.06); m.add(s); }
  parent.add(m);
  return m;
}
function addBall(parent, x, y, z, rx, ry = rx, rz = rx) {
  const m = new THREE.Mesh(SPHERE_GEO, matBody);
  m.scale.set(rx, ry, rz);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
{
  // hands / grip on the strand
  addBall(rigArms, 0, -0.030, 0, 0.055, 0.045, 0.050);
  // arms: hands -> elbow -> shoulder (joint balls at the elbows)
  for (const s of [-1, 1]) {
    addCapsule(rigArms, s * 0.028, -0.055, s * 0.105, -0.245, 0.040);
    addBall(rigArms, s * 0.105, -0.245, 0, 0.047);
    addCapsule(rigArms, s * 0.105, -0.245, s * 0.152, -0.415, 0.046);
  }
  // head + neck (torso-local: shoulders at 0)
  addCapsule(rigTorso, 0, 0.02, 0, -0.03, 0.038, 0, false);
  const head = addBall(rigTorso, 0, 0.118, 0.012, 0.083, 0.098, 0.086);
  const headRim = new THREE.Mesh(SPHERE_GEO, matBodyRim);
  headRim.scale.setScalar(1.07);
  head.add(headRim);
  // shoulder girdle + tapered torso + pelvis
  addBall(rigTorso, 0, 0.0, 0, 0.152, 0.075, 0.105);
  {
    const geo = new THREE.CylinderGeometry(0.128, 0.098, 0.42, 22, 1);
    const m = new THREE.Mesh(geo, matBody);
    m.position.y = -0.22;
    const rim = new THREE.Mesh(geo, matBodyRim);
    rim.scale.setScalar(1.05);
    m.add(rim);
    rigTorso.add(m);
  }
  addBall(rigTorso, 0, -0.44, 0, 0.112, 0.088, 0.100);
  // legs (leg-group local: hip at 0)
  for (const [g, s] of [[legL, -1], [legR, 1]]) {
    addCapsule(g, s * 0.052, -0.01, s * 0.060, -0.340, 0.056);
    addBall(g, s * 0.060, -0.340, 0, 0.050);
    addCapsule(g, s * 0.060, -0.340, s * 0.066, -0.630, 0.043);
    addBall(g, s * 0.066, -0.630, 0, 0.042, 0.038, 0.042);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.042, 0.150), matBody);
    foot.position.set(s * 0.066, -0.665, 0.040);
    g.add(foot);
  }
}
figure.scale.setScalar(FIGURE_SCALE);

/* -------------------------------------------------------- motion-blur ghosts */
const GHOSTS = 4;
const ghosts = [];
for (let i = 0; i < GHOSTS; i++) {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x4de8ff, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const g = new THREE.Group();
  const head = new THREE.Mesh(SPHERE_GEO, mat);
  head.scale.set(0.085, 0.10, 0.088);
  head.position.y = -0.30;
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.115, 0.30, 4, 12), mat);
  torso.position.y = -0.64;
  const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.52, 4, 12), mat);
  legs.position.y = -1.20;
  g.add(head, torso, legs);
  g.scale.setScalar(FIGURE_SCALE);
  g.visible = false;
  root.add(g);
  ghosts.push({ group: g, mat });
}
const HIST = 26;
const hist = Array.from({ length: HIST }, () => ({ x: 0, y: 0, r: 0 }));
let histI = 0;

/* ==================================== STRAND ============================== */
const SEG = 46;
const strandMat = strandMaterial(GREEN, GREEN);
const strandTube = new Tube(SEG, 9, strandMat);
root.add(strandTube.mesh);
const strandPts = Array.from({ length: SEG + 1 }, () => new THREE.Vector3());
const ctrl = Array.from({ length: 5 }, () => new THREE.Vector3());
const strandCurve = new THREE.CatmullRomCurve3(ctrl, false, "centripetal", 0.5);

// two whipping halves after a break — tiny verlet ropes
function makeRope(n, len, mat) {
  return {
    n, seg: len / (n - 1),
    p: Array.from({ length: n }, () => new THREE.Vector3()),
    q: Array.from({ length: n }, () => new THREE.Vector3()),
    tube: new Tube(n - 1, 8, mat),
  };
}
const ropeTopMat = strandMaterial(RED, AMBER);
const ropeBotMat = strandMaterial(AMBER, RED);
const ropeTop = makeRope(14, STRAND_SPAN * 0.56, ropeTopMat);
const ropeBot = makeRope(12, STRAND_SPAN * 0.46, ropeBotMat);
root.add(ropeTop.tube.mesh, ropeBot.tube.mesh);
ropeTop.tube.mesh.visible = ropeBot.tube.mesh.visible = false;

const _rv = new THREE.Vector3(), _rd = new THREE.Vector3();
function seedRope(rope, from, dir, kick) {
  for (let i = 0; i < rope.n; i++) {
    rope.p[i].copy(from).addScaledVector(dir, rope.seg * i);
    const k = Math.pow(i / (rope.n - 1), 2) * kick;
    rope.q[i].copy(rope.p[i]).addScaledVector(_rd, -k);
  }
}
function stepRope(rope, dt, pin, g) {
  const damp = 0.985;
  for (let i = 0; i < rope.n; i++) {
    if (i === 0) { rope.p[0].copy(pin); rope.q[0].copy(pin); continue; }
    _rv.copy(rope.p[i]).sub(rope.q[i]).multiplyScalar(damp);
    rope.q[i].copy(rope.p[i]);
    rope.p[i].add(_rv);
    rope.p[i].y -= g * dt * dt;
  }
  for (let it = 0; it < 7; it++) {
    for (let i = 0; i < rope.n - 1; i++) {
      const a = rope.p[i], b = rope.p[i + 1];
      _rv.copy(b).sub(a);
      const d = Math.max(1e-5, _rv.length());
      _rv.multiplyScalar((d - rope.seg) / d * (i === 0 ? 1 : 0.5));
      if (i !== 0) a.add(_rv);
      b.sub(i === 0 ? _rv : _rv);
    }
    rope.p[0].copy(pin);
  }
}

/* ------------------------------------------------------------ break effects */
const flashSprite = new THREE.Sprite(new THREE.SpriteMaterial({
  map: GLOW_TEX, color: 0xfff0d0, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false,
}));
flashSprite.scale.setScalar(0.1);
root.add(flashSprite);

const shock = new THREE.Mesh(SHOCK_GEO, new THREE.MeshBasicMaterial({
  color: 0xffd9a0, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
}));
shock.scale.setScalar(0.05);
root.add(shock);

const NP = 36;
const partGeo = new THREE.BufferGeometry();
const partPos = new Float32Array(NP * 3);
partGeo.setAttribute("position", new THREE.BufferAttribute(partPos, 3));
const partVel = Array.from({ length: NP }, () => new THREE.Vector3());
const debris = new THREE.Points(partGeo, new THREE.PointsMaterial({
  map: GLOW_TEX, color: 0xffd9a0, size: 0.14, transparent: true, opacity: 0,
  blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
}));
debris.frustumCulled = false;
root.add(debris);

/* ------------------------------------------------------------------- state */
const appear = new Spring(0, 55, 13);
const lookY = new Spring(1.15, 26, 9);
const bodyAlpha = new Spring(1, 40, 12);
const lagBody = new Spring(0, 58, 13);
const lagLegs = new Spring(0, 26, 8.5);
const lagArms = new Spring(0, 92, 16);
const gaugeSmooth = new Spring(0, 90, 17);

let data = null;
let mode = "swing";
let speed = 1;
let playing = false;
let phase = "idle";
let loops = 0;
let theta = 0, theta0 = 0, omega = 0;
let curTension = 0;
let snapAngle = null;
let fallV = new THREE.Vector3();
let fallP = new THREE.Vector3();
let tumble = 0, tumbleV = 0;
let flash = 0, sparkT = 0, shockT = 0, debrisT = 0;
let haloT = 0, haloColorPass = true;
let arrestT = 0;
let _lastSign = 0;
let impacted = false;

const _v = new THREE.Vector3();
const _hands = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _sag = new THREE.Vector3();
const _col = new THREE.Color();
const _colB = new THREE.Color();
const anchorLocal = new THREE.Vector3(0, ANCHOR_Y, 0);
const DROP_SLACK = 0.62;

/* --------------------------------------------------------- payload defaults */
function num(v, fb) {
  const x = Number(v);
  return Number.isFinite(x) ? x : fb;
}
function normalize(p) {
  p = (p && typeof p === "object") ? p : {};
  const g = Math.max(0.1, num(p.gravity, 9.81));
  const mass = Math.max(0.1, num(p.mass_kg, 75));
  const angle = THREE.MathUtils.clamp(num(p.angle_deg, 55), 0, 89.5);
  const length = Math.max(0.1, num(p.length_m, 3));
  const strandMm = Math.max(0.01, num(p.strand_mm, 4));
  let breakN = num(p.break_force_N, NaN);
  let peakN = num(p.peak_tension_N, NaN);
  const theta0r = THREE.MathUtils.degToRad(angle);

  // If the engine gave a peak, trust it (it's the real integrated value). Else
  // derive it from the honest analytic pendulum result so the visual still moves
  // on real physics: T_peak = m*g*(3 - 2*cos(theta0)) at the bottom.
  if (!Number.isFinite(peakN)) peakN = mass * g * (3 - 2 * Math.cos(theta0r));
  // Break force must be real; if absent we cannot honestly decide, so fall back
  // to "just holds" (break = peak) rather than inventing a verdict.
  if (!Number.isFinite(breakN)) breakN = peakN;

  const holds = typeof p.holds === "boolean" ? p.holds : peakN <= breakN;
  const sf = num(p.safety_factor, breakN > 0 ? breakN / Math.max(1e-6, peakN) : 0);
  const type = ["swing", "drop", "pull"].includes(p.type) ? p.type : "swing";
  return {
    type,
    material: String(p.material || p.material_name || "material"),
    material_name: String(p.material_name || p.material || "Material"),
    mass_kg: mass,
    strand_mm: strandMm,
    length_m: length,
    angle_deg: angle,
    theta0: theta0r,
    gravity: g,
    peak_tension_N: peakN,
    break_force_N: breakN,
    holds,
    safety_factor: sf,
    label: String(p.label || "Structural test"),
  };
}

/* --------------------------------------- REAL pendulum tension at an angle */
// T(theta) = m*g*(3*cos(theta) - 2*cos(theta0)).  Peaks at the bottom (theta=0)
// where it equals m*g*(3 - 2*cos(theta0)) = peak_tension_N.
function tensionAt(rad) {
  if (!data) return 0;
  const raw = data.mass_kg * data.gravity *
    (3 * Math.cos(rad) - 2 * Math.cos(data.theta0));
  const rawPeak = data.mass_kg * data.gravity * (3 - 2 * Math.cos(data.theta0));
  const k = rawPeak > 1e-6 ? data.peak_tension_N / rawPeak : 1;
  return Math.max(0, raw * k);
}
function stressFrac() {
  if (!data || !(data.break_force_N > 0)) return 0;
  return THREE.MathUtils.clamp(curTension / data.break_force_N, 0, 1.2);
}
/* SMOOTH green -> amber -> red ramp (never a hard switch). */
function stressColor(frac, out) {
  const f = THREE.MathUtils.clamp(frac, 0, 1);
  if (f < 0.58) out.copy(GREEN).lerp(AMBER, THREE.MathUtils.smoothstep(f, 0.05, 0.58));
  else out.copy(AMBER).lerp(RED, THREE.MathUtils.smoothstep(f, 0.58, 0.98));
  return out;
}
function strandRadius() {
  if (!data) return 0.022;
  return THREE.MathUtils.clamp(0.010 + data.strand_mm * 0.0042, 0.012, 0.055);
}

/* ================================================================= SHOW */
function show(payload) {
  data = normalize(payload);
  mode = data.type;
  loops = 0;
  playing = true;
  snapAngle = null;
  sparkT = shockT = debrisT = haloT = 0;
  flash = 0;
  curTension = 0;
  tumble = 0; tumbleV = 0;
  impacted = false;
  _lastSign = 0;
  arrestT = 0;
  strandTube.mesh.visible = true;
  ropeTop.tube.mesh.visible = ropeBot.tube.mesh.visible = false;
  flashSprite.material.opacity = 0;
  shock.material.opacity = 0;
  debris.material.opacity = 0;
  anchorHalo.material.opacity = 0;
  bodyAlpha.snap(1);
  lagBody.snap(0); lagLegs.snap(0); lagArms.snap(0);
  gaugeSmooth.snap(0);
  for (const g of ghosts) { g.group.visible = false; g.mat.opacity = 0; }
  figure.rotation.set(0, 0, 0);

  theta0 = data.theta0;
  if (mode === "swing") {
    theta = theta0;
    omega = 0;
    phase = "swing";
    if (!data.holds) snapAngle = firstSnapAngle();
  } else if (mode === "drop") {
    theta = 0; omega = 0;
    phase = "dropfall";
    fallP.set(0, 0, 0);
    fallV.set(0, 0, 0);
  } else {
    theta = 0; omega = 0;
    phase = "pulling";
  }

  root.visible = true;
  appear.snap(0); appear.target = 1;
  lookY.snap(lookTarget.y);
  lookY.target = LOOK_Y;

  buildScale();
  ensureControls();
  updateReadouts(true);
  window.toast?.("info", `Running simulation — ${data.material_name}`);
  JBus.emitLocal("sim.rendered", {
    type: mode, material: data.material_name, holds: data.holds,
    peak_tension_N: data.peak_tension_N, break_force_N: data.break_force_N,
  });
}

// The first angle (coming down from theta0 toward 0) where real tension >= break.
function firstSnapAngle() {
  const m = data.mass_kg, g = data.gravity, br = data.break_force_N;
  const rawPeak = m * g * (3 - 2 * Math.cos(theta0));
  const k = rawPeak > 1e-6 ? data.peak_tension_N / rawPeak : 1;
  const denom = k * m * g;
  if (denom <= 1e-6) return 0;
  const c = (br / denom + 2 * Math.cos(theta0)) / 3;
  if (c >= 1) return 0;
  if (c <= Math.cos(theta0)) return theta0;
  return Math.acos(THREE.MathUtils.clamp(c, -1, 1));
}

function clear() {
  playing = false;
  phase = "idle";
  root.visible = false;
  hideControls();
  lookTarget.set(0, 1.15, 0);
}
function replay() { if (data) show(data); }

/* ----------------------------------------- coexist: yield to molecule/holo */
JBus.on("sim.scenario", show);
JBus.on("sim.clear", clear);
JBus.on("molsim.show", () => { if (root.visible) clear(); });
JBus.on("hologram.load", () => { if (root.visible) clear(); });
JBus.on("sim.command", (d) => {
  if (!d || typeof d !== "object") return;
  if (d.action === "replay") replay();
  else if (d.action === "clear") clear();
  else if (d.action === "speed" && Number.isFinite(Number(d.value))) {
    speed = THREE.MathUtils.clamp(Number(d.value), 0.25, 4);
    syncSpeedBtn();
  }
});

/* ================================================================ PHYSICS */
function stepSwing(dt) {
  const g = data.gravity, L = Math.max(0.1, data.length_m);
  const sub = 4;
  const h = dt / sub;
  for (let i = 0; i < sub; i++) {
    const alpha = -(g / L) * Math.sin(theta);
    omega += alpha * h;
    const prev = theta;
    theta += omega * h;
    if (snapAngle !== null && phase === "swing") {
      const crossedDown = (prev > snapAngle && theta <= snapAngle) ||
                          (prev < -snapAngle && theta >= -snapAngle);
      const overAtBottom = Math.abs(theta) <= snapAngle + 1e-3 &&
                           tensionAt(Math.abs(theta)) >= data.break_force_N;
      if (crossedDown || overAtBottom) { doSnap(); return; }
    }
  }
  curTension = tensionAt(Math.abs(theta));
  if (Math.sign(theta) !== _lastSign && _lastSign !== 0) {
    loops++;
    if (data.holds && loops >= 5) phase = "hold";
  }
  _lastSign = Math.sign(theta) || _lastSign;
}

function stepDrop(dt) {
  const g = data.gravity;
  if (phase === "dropfall") {
    fallV.y -= g * dt;
    fallP.y += fallV.y * dt;
    curTension = 0;
    if (fallP.y <= -DROP_SLACK) {
      if (data.holds) { phase = "arrest"; arrestT = 0; }
      else doSnap();
    }
  } else if (phase === "arrest") {
    arrestT += dt * 2.4;
    const e = Math.min(1, arrestT);
    curTension = data.peak_tension_N * Math.sin(Math.min(Math.PI, arrestT * 2.2)) * (1 - e * 0.15);
    fallP.y = -DROP_SLACK + Math.sin(Math.min(Math.PI, arrestT * 2.2)) * 0.14;
    if (arrestT >= 1.4) {
      phase = "hold";
      curTension = data.mass_kg * data.gravity;
      pulseAnchor(true);
    }
  }
}

function stepPull(dt) {
  const target = data.holds ? data.peak_tension_N : data.break_force_N;
  const ramp = target / 2.6;
  curTension = Math.min(target, curTension + ramp * dt);
  if (!data.holds && curTension >= data.break_force_N - 1e-6) { doSnap(); return; }
  if (data.holds && curTension >= data.peak_tension_N - 1e-6) {
    if (phase !== "hold") pulseAnchor(true);
    phase = "hold";
  }
}

function settleHold(dt) {
  omega *= Math.max(0, 1 - dt * 1.4);
  theta += omega * dt;
  theta *= Math.max(0, 1 - dt * 1.2);
  curTension = tensionAt(Math.abs(theta));
  if (Math.abs(theta) < 0.02 && Math.abs(omega) < 0.05) {
    theta = 0; omega = 0; curTension = data.mass_kg * data.gravity;
  }
}

function stepFall(dt) {
  fallV.y -= data.gravity * 0.34 * dt;
  fallP.addScaledVector(fallV, dt);
  tumble += tumbleV * dt;
  const feet = fallP.y - 1.56 * FIGURE_SCALE * appear.value * 0.86;
  if (!impacted && feet <= 0.02) {
    impacted = true;
    burst(fallP.x, 0.06, 0.55, 0xff9d8a);
    shockT = 1;
    shock.position.set(fallP.x, 0.05, 0);
    shock.rotation.set(-Math.PI / 2, 0, 0);
    bodyAlpha.target = 0;
    window.toast?.("warn", "IMPACT — load not arrested.");
  }
  if (fallP.y < -1.6) playing = false;
}

function pulseAnchor(pass) {
  haloT = 1;
  haloColorPass = pass;
  anchorHalo.material.color.set(pass ? 0x58ffb1 : 0xff5d6c);
}

function burst(x, y, power, colorHex) {
  debrisT = 1;
  debris.material.color.setHex(colorHex);
  for (let i = 0; i < NP; i++) {
    partPos[i * 3] = x;
    partPos[i * 3 + 1] = y;
    partPos[i * 3 + 2] = (Math.random() - 0.5) * 0.05;
    const a = Math.random() * Math.PI * 2;
    const sp = (0.35 + Math.random() * 1.15) * power;
    partVel[i].set(Math.cos(a) * sp, Math.abs(Math.sin(a)) * sp * 1.25, (Math.random() - 0.5) * sp * 0.5);
  }
  partGeo.attributes.position.needsUpdate = true;
}

function doSnap() {
  phase = "snapped";
  curTension = data.break_force_N;
  strandTube.mesh.visible = false;

  const dispLen = STRAND_SPAN * appear.value;
  handsAt(theta, dispLen, _hands);
  if (mode !== "swing") _hands.copy(figure.position);

  // break point sits a little below the anchor — where stress concentrates
  const bx = anchorLocal.x + (_hands.x - anchorLocal.x) * 0.22;
  const by = anchorLocal.y + (_hands.y - anchorLocal.y) * 0.22;
  flashSprite.position.set(bx, by, 0.02);
  sparkT = 1;
  flash = 1;
  shock.position.set(bx, by, 0.02);
  shock.scale.setScalar(0.06);
  shockT = 1;
  burst(bx, by, 1.0, 0xffd9a0);
  pulseAnchor(false);

  // whipping halves
  _rd.set(_hands.x - anchorLocal.x, _hands.y - anchorLocal.y, 0).normalize();
  ropeTop.tube.mesh.visible = ropeBot.tube.mesh.visible = true;
  seedRope(ropeTop, anchorLocal, _rd, 0.42);
  _rd.set(-_rd.x, -_rd.y, 0);
  seedRope(ropeBot, _hands, _rd, 0.30);

  // launch the figure on a parabolic fall from its current state
  fallP.copy(figure.position);
  if (mode === "swing") {
    const L = STRAND_SPAN * appear.value;
    const speedTang = omega * L;
    fallV.set(Math.cos(theta) * speedTang, Math.sin(theta) * speedTang, 0);
    tumbleV = -omega * 1.35 - Math.sign(omega || 1) * 1.6;
  } else {
    fallV.set(0, -0.5, 0);
    tumbleV = 1.9;
  }
  window.toast?.("warn", "STRAND SNAPPED — structure failed under load.");
  JBus.emitLocal("sim.result", {
    material: data.material_name, holds: false, verdict: "FAILURE",
    peak_tension_N: data.peak_tension_N, break_force_N: data.break_force_N,
  });
}

/* ------------------------------------------------------- strand geometry */
function handsAt(rad, len, out) {
  return out.set(anchorLocal.x + Math.sin(rad) * len,
                 anchorLocal.y - Math.cos(rad) * len, 0);
}

// Lay the CatmullRom control points from anchor -> hands with a catenary sag
// that eases out as tension rises (a loaded line pulls straight) plus a swing
// lag bow so the strand trails the motion.
function layoutStrand(hands, restLen, frac) {
  _v.copy(hands).sub(anchorLocal);
  const chord = Math.max(1e-4, _v.length());
  _v.multiplyScalar(1 / chord);
  _perp.set(-_v.y, _v.x, 0);
  const slack = Math.max(0, restLen - chord);
  const cat = 0.62 * Math.sqrt(Math.max(0, slack) * restLen);
  const gravBow = 0.11 * (1 - THREE.MathUtils.clamp(frac, 0, 1) * 0.82) * Math.abs(Math.sin(theta));
  const lag = THREE.MathUtils.clamp(-omega * 0.045, -0.16, 0.16);
  const amt = -(cat + gravBow) - lag;   // perp points "left" of the chord
  _sag.copy(_perp).multiplyScalar(amt);

  for (let i = 0; i < 5; i++) {
    const u = i / 4;
    const w = Math.sin(u * Math.PI);
    ctrl[i].copy(anchorLocal).addScaledVector(_v, chord * u).addScaledVector(_sag, w);
  }
  strandCurve.updateArcLengths?.();
  for (let i = 0; i <= SEG; i++) strandCurve.getPoint(i / SEG, strandPts[i]);

  const r0 = strandRadius();
  const thin = 1 - THREE.MathUtils.clamp(frac, 0, 1) * 0.26;   // strain thinning
  strandTube.update(strandPts, (u) => r0 * thin * (1 + 0.55 * Math.exp(-u * 16) + 0.25 * Math.exp(-(1 - u) * 22)));
}

/* =============================================================== FRAME LOOP */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appear.update(dt);
  bodyAlpha.update(dt);
  lookY.update(dt);
  lookTarget.set(PEDESTAL.x * 0.5, lookY.value, 0);

  const sdt = Math.min(0.05, dt) * speed;

  if (playing && data) {
    if (mode === "swing" && phase === "swing") stepSwing(sdt);
    else if (mode === "swing" && phase === "hold") {
      if (loops >= 5 && haloT <= 0 && Math.abs(omega) < 0.4) pulseAnchor(true);
      settleHold(sdt);
    } else if (mode === "drop" && (phase === "dropfall" || phase === "arrest")) stepDrop(sdt);
    else if (mode === "drop" && phase === "hold") settleHold(sdt);
    else if (mode === "pull" && phase === "pulling") stepPull(sdt);
    if (phase === "snapped") stepFall(sdt);
  }

  const s = Math.max(0.001, appear.value);
  const dispLen = STRAND_SPAN * s;
  const frac = stressFrac();

  /* ---- place the figure + strand ---- */
  if (phase === "snapped") {
    figure.position.copy(fallP);
    figure.rotation.z = tumble;
  } else if (mode === "drop") {
    handsAt(0, dispLen - DROP_SLACK * s - fallP.y * -1, _hands);
    _hands.set(anchorLocal.x, anchorLocal.y - dispLen + DROP_SLACK * s + fallP.y, 0);
    figure.position.copy(_hands);
    figure.rotation.z = 0;
    layoutStrand(_hands, dispLen, frac);
  } else if (mode === "pull") {
    const stretch = dispLen * (1 + 0.055 * frac);
    _hands.set(anchorLocal.x, anchorLocal.y - stretch, 0);
    figure.position.copy(_hands);
    figure.rotation.z = 0;
    layoutStrand(_hands, dispLen, frac);
  } else {
    handsAt(theta, dispLen, _hands);
    figure.position.copy(_hands);
    figure.rotation.z = theta;
    layoutStrand(_hands, dispLen, frac);
  }
  figure.scale.setScalar(FIGURE_SCALE * s);

  /* ---- secondary motion: limbs trail the swing, body breathes ---- */
  if (phase === "snapped") {
    const w = Math.sin(t * 9.0);
    lagBody.target = w * 0.16;
    lagLegs.target = Math.sin(t * 7.4 + 1.1) * 0.42;
    lagArms.target = Math.sin(t * 8.2 + 2.0) * 0.5;
  } else {
    const bend = Math.sin(theta) * 0.20 + THREE.MathUtils.clamp(-omega * 0.05, -0.12, 0.12);
    lagBody.target = bend;
    lagLegs.target = bend * 1.9;
    lagArms.target = -bend * 0.42;
  }
  lagBody.update(dt); lagLegs.update(dt); lagArms.update(dt);
  rigTorso.rotation.z = lagBody.value;
  rigLegs.rotation.z = lagLegs.value - lagBody.value * 0.35;
  rigArms.rotation.z = lagArms.value;
  const breath = 1 + Math.sin(t * 1.15) * 0.012;
  rigTorso.scale.set(1, breath, 1);
  legL.rotation.z = 0.055 + Math.sin(t * 0.8) * 0.03 + lagLegs.value * 0.16;
  legR.rotation.z = -0.075 + Math.sin(t * 0.8 + 2.2) * 0.03 - lagLegs.value * 0.12;
  matBody.uniforms.uAlpha.value = bodyAlpha.value;
  matBodyRim.uniforms
    ? (matBodyRim.uniforms.uBoost.value = flash * 0.9)
    : (matBodyRim.opacity = 0.16);

  /* ---- ghost trail (cheap motion blur at speed) ---- */
  histI = (histI + 1) % HIST;
  hist[histI].x = figure.position.x;
  hist[histI].y = figure.position.y;
  hist[histI].r = figure.rotation.z;
  const spd = phase === "snapped"
    ? Math.min(1, fallV.length() * 0.5)
    : Math.min(1, Math.abs(omega) * 0.34);
  for (let i = 0; i < GHOSTS; i++) {
    const g = ghosts[i];
    const h = hist[(histI - (i + 1) * 4 + HIST * 2) % HIST];
    const op = spd * 0.24 * (1 - i / GHOSTS) * bodyAlpha.value;
    g.mat.opacity = op;
    g.group.visible = op > 0.006;
    g.group.position.set(h.x, h.y, 0);
    g.group.rotation.z = h.r;
    g.group.scale.setScalar(FIGURE_SCALE * s);
  }

  /* ---- contact glow on the deck ---- */
  const hgt = Math.max(0.05, figure.position.y - 1.2 * FIGURE_SCALE);
  contact.position.x = figure.position.x;
  contact.scale.setScalar(THREE.MathUtils.clamp(1.5 + hgt * 0.55, 1.2, 3.2));
  contact.material.opacity = THREE.MathUtils.clamp(0.30 - hgt * 0.055, 0.03, 0.30) * s * bodyAlpha.value;

  /* ---- live strand colour from the REAL stress fraction ---- */
  stressColor(frac * 1.12, _col);        // anchor end runs hotter (stress riser)
  stressColor(frac, _colB);
  strandMat.uniforms.uTop.value.copy(_col);
  strandMat.uniforms.uBot.value.copy(_colB);
  strandMat.uniforms.uStress.value = THREE.MathUtils.clamp((frac - 0.25) / 0.75, 0, 1);
  strandMat.uniforms.uAlpha.value = s;
  strandMat.uniforms.uFlash.value = Math.max(0,
    (frac - 0.86) / 0.14 * (0.18 + 0.14 * Math.sin(t * 14)));

  /* ---- whipping halves after the break ---- */
  if (phase === "snapped") {
    stepRope(ropeTop, Math.min(0.033, sdt), anchorLocal, data ? data.gravity * 0.28 : 2.7);
    _v.copy(figure.position);
    stepRope(ropeBot, Math.min(0.033, sdt), _v, data ? data.gravity * 0.28 : 2.7);
    const rr = strandRadius();
    ropeTop.tube.update(ropeTop.p, (u) => rr * (1 + 0.5 * Math.exp(-u * 12)) * (1 - u * 0.35));
    ropeBot.tube.update(ropeBot.p, (u) => rr * (1 - u * 0.4));
    ropeTopMat.uniforms.uAlpha.value = bodyAlpha.value * 0.5 + 0.5;
    ropeBotMat.uniforms.uAlpha.value = bodyAlpha.value;
  }

  /* ---- flash / shock / debris / halo decay (all eased) ---- */
  if (sparkT > 0) {
    sparkT = Math.max(0, sparkT - dt * 1.9);
    const e = sparkT * sparkT;
    flashSprite.material.opacity = Math.min(1, e * 1.6);
    flashSprite.scale.setScalar(0.25 + (1 - sparkT) * 1.5);
  } else flashSprite.material.opacity = 0;

  if (shockT > 0) {
    shockT = Math.max(0, shockT - dt * 1.15);
    const k = 1 - shockT;
    shock.scale.setScalar(0.06 + k * k * 1.9);
    shock.material.opacity = shockT * shockT * 0.85;
    if (shock.rotation.x === 0) shock.quaternion.copy(camera.quaternion);
  } else shock.material.opacity = 0;

  if (debrisT > 0) {
    debrisT = Math.max(0, debrisT - dt * 0.75);
    for (let i = 0; i < NP; i++) {
      partVel[i].y -= 2.4 * dt;
      partPos[i * 3] += partVel[i].x * dt;
      partPos[i * 3 + 1] += partVel[i].y * dt;
      partPos[i * 3 + 2] += partVel[i].z * dt;
    }
    partGeo.attributes.position.needsUpdate = true;
    debris.material.opacity = debrisT * debrisT;
    debris.material.size = 0.055 + debrisT * 0.10;
  } else debris.material.opacity = 0;

  if (haloT > 0) {
    haloT = Math.max(0, haloT - dt * 0.85);
    const k = 1 - haloT;
    anchorHalo.quaternion.copy(camera.quaternion);
    anchorHalo.scale.setScalar(0.12 + k * k * (haloColorPass ? 1.15 : 1.6));
    anchorHalo.material.opacity = haloT * haloT * 0.9;
  } else anchorHalo.material.opacity = 0;

  if (flash > 0) flash = Math.max(0, flash - dt * 1.7);
  matBody.uniforms.uFlash.value = flash * 0.5;
  matRig.uniforms.uFlash.value = flash * 0.35;

  scaleGroup.scale.setScalar(s);
  anchorGroup.scale.setScalar(s);
  anchorGroup.position.y = ANCHOR_Y * (0.7 + 0.3 * s);

  updateReadouts(false);
});

/* ============================================================= DOM READOUTS */
const layer = document.getElementById("callout-layer")
  || document.getElementById("hud-layer") || document.body;

let styleEl = document.getElementById("simscn-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "simscn-style";
  styleEl.textContent = `
    .simscn-panel {
      position: absolute; top: 66px; right: 16px; width: 246px; z-index: 42;
      pointer-events: none; font-family: var(--f-mono, monospace);
      color: var(--cyan-200, #bff4ff);
      padding: 12px 13px 11px; border-radius: 10px;
      border: 1px solid var(--a-border, rgba(77,232,255,.35));
      background: linear-gradient(180deg, rgba(7,26,46,.84), rgba(3,13,26,.80));
      backdrop-filter: blur(10px);
      box-shadow: inset 0 1px 0 rgba(191,244,255,.10), 0 20px 50px -24px #000;
      opacity: 0; transform: translateY(-8px);
      transition: opacity .3s var(--ease-holo, ease), transform .3s var(--ease-holo, ease);
      font-variant-numeric: tabular-nums;
    }
    .simscn-panel.on { opacity: 1; transform: none; }
    .simscn-panel.holo { top: 16px; right: 16px; }
    .simscn-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px;
      border-bottom: 1px solid rgba(77,232,255,.16); padding-bottom: 7px; }
    .simscn-hd .t { font-size: 10px; letter-spacing: 2.4px; color: var(--cyan-300, #7cebff);
      text-shadow: 0 0 10px var(--a-glow, #4de8ff); white-space: nowrap; }
    .simscn-hd .s { font-size: 8.5px; letter-spacing: 1.6px; color: var(--text-dim, #7fb4c9);
      display: flex; align-items: center; gap: 5px; }
    .simscn-hd .s i { width: 5px; height: 5px; border-radius: 50%;
      background: var(--green, #58ffb1); box-shadow: 0 0 7px var(--green, #58ffb1);
      animation: simscn-blink 1.5s steps(1, end) infinite; }
    @keyframes simscn-blink { 50% { opacity: .25; } }
    .simscn-mat { font-size: 11.5px; letter-spacing: 1.6px; color: var(--cyan-200, #bff4ff);
      margin: 8px 0 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .simscn-gauge { position: relative; margin: 2px 0 4px; }
    .simscn-gauge svg { display: block; width: 100%; height: auto; overflow: visible; }
    .simscn-gauge .trk { fill: none; stroke: rgba(127,180,201,.20); stroke-width: 7; stroke-linecap: round; }
    .simscn-gauge .val { fill: none; stroke: var(--green, #58ffb1); stroke-width: 7; stroke-linecap: round;
      transition: stroke .25s linear; filter: drop-shadow(0 0 5px currentColor); }
    .simscn-gauge .pk { stroke: var(--amber, #ffb84d); stroke-width: 2; opacity: .85; }
    .simscn-gauge .lim { stroke: var(--red, #ff5d6c); stroke-width: 2.4; opacity: .9; }
    .simscn-read { position: absolute; inset: 0; display: flex; flex-direction: column;
      align-items: center; justify-content: center; padding-top: 8px; pointer-events: none; }
    .simscn-read .n { font-size: 25px; line-height: 1; color: var(--cyan-100, #eafcff);
      text-shadow: 0 0 14px var(--a-glow, #4de8ff); letter-spacing: 0.5px; }
    .simscn-read .u { font-size: 9.5px; letter-spacing: 3px; color: var(--cyan-300, #7cebff); margin-top: 3px; }
    .simscn-read .c { font-size: 8px; letter-spacing: 2.6px; color: var(--text-dim, #7fb4c9); margin-top: 5px; }
    .simscn-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 10px; margin: 4px 0 9px; }
    .simscn-grid > div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .simscn-grid span { font-size: 8px; letter-spacing: 2px; color: var(--text-dim, #7fb4c9); }
    .simscn-grid b { font-size: 12px; font-weight: 400; letter-spacing: .8px;
      color: var(--cyan-200, #bff4ff); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .simscn-grid b.hot { color: var(--amber, #ffb84d); }
    .simscn-badge { text-align: center; font-size: 12.5px; letter-spacing: 3.4px;
      padding: 8px 0 7px; border-radius: 6px; border: 1px solid transparent;
      transition: background .3s var(--ease-holo, ease), color .3s, box-shadow .3s; }
    .simscn-badge .sub { display: block; font-size: 8px; letter-spacing: 2px; opacity: .72; margin-top: 3px; }
    .simscn-badge.run { color: var(--cyan-300, #7cebff); background: rgba(77,232,255,.07);
      border-color: rgba(77,232,255,.28); }
    .simscn-badge.pass { color: #03231a; background: var(--green, #58ffb1);
      box-shadow: 0 0 22px -4px rgba(88,255,177,.75); animation: simscn-pop .45s var(--ease-holo, ease); }
    .simscn-badge.fail { color: #2b0409; background: var(--red, #ff5d6c);
      box-shadow: 0 0 24px -4px rgba(255,93,108,.8); animation: simscn-pop .45s var(--ease-holo, ease); }
    @keyframes simscn-pop { from { transform: scale(.94); opacity: .4; } to { transform: none; opacity: 1; } }
    .simscn-strip {
      position: absolute; left: 18px; bottom: calc(var(--console-h, 62px) + 18px);
      display: flex; gap: 8px; align-items: center; z-index: 43; pointer-events: auto;
      padding: 7px 10px; border: 1px solid var(--a-border, rgba(77,232,255,.35));
      border-radius: 8px; background: rgba(4,16,31,.72); backdrop-filter: blur(9px);
      font-family: var(--f-mono, monospace);
      opacity: 0; transform: translateY(6px);
      transition: opacity .3s var(--ease-holo, ease), transform .3s var(--ease-holo, ease);
    }
    .simscn-strip.on { opacity: 1; transform: none; }
    .simscn-strip.holo { bottom: 30px; }
    .simscn-strip button {
      font-family: var(--f-mono, monospace); font-size: 9.5px; letter-spacing: 2px;
      color: var(--cyan-200, #bff4ff); background: rgba(2,10,20,.55);
      border: 1px solid rgba(77,232,255,.28); border-radius: 4px;
      padding: 5px 10px; cursor: pointer; transition: .18s var(--ease-holo, ease);
    }
    .simscn-strip button:hover { background: rgba(77,232,255,.16); border-color: var(--cyan-400, #4de8ff); }
    .simscn-strip .lbl { font-size: 9px; letter-spacing: 2px; color: var(--cyan-300, #7cebff);
      max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      padding-right: 4px; border-right: 1px solid rgba(77,232,255,.18); }
  `;
  document.head.appendChild(styleEl);
}

/* gauge geometry — a 240 degree arc, drawn once */
const G_CX = 74, G_CY = 66, G_R = 52, G_A0 = 150, G_SWEEP = 240;
const G_LEN = (G_SWEEP * Math.PI / 180) * G_R;
function gpt(deg, r) {
  const a = deg * Math.PI / 180;
  return [G_CX + Math.cos(a) * r, G_CY + Math.sin(a) * r];
}
function arcPath() {
  const [x0, y0] = gpt(G_A0, G_R);
  const [x1, y1] = gpt(G_A0 + G_SWEEP, G_R);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${G_R} ${G_R} 0 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
function tickAttrs(frac, inset, outset) {
  const deg = G_A0 + THREE.MathUtils.clamp(frac, 0, 1) * G_SWEEP;
  const [ax, ay] = gpt(deg, G_R - inset);
  const [bx, by] = gpt(deg, G_R + outset);
  return { x1: ax.toFixed(2), y1: ay.toFixed(2), x2: bx.toFixed(2), y2: by.toFixed(2) };
}

let panel = null, strip = null;
let elTitle, elMat, elVal, elUnit, elArc, elPeakTick, elPeak, elBreak, elSF, elLoad, elBadge;
const cache = {};
function setText(el, txt) {
  if (!el) return;
  if (cache[el.id] !== txt) { cache[el.id] = txt; el.textContent = txt; }
}

function ensureControls() {
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "simscn-panel" + (HOLO_DISPLAY ? " holo" : "");
    panel.innerHTML = `
      <div class="simscn-hd">
        <span class="t" id="simscn-title">STRUCTURAL TEST</span>
        <span class="s"><i></i>LIVE</span>
      </div>
      <div class="simscn-mat" id="simscn-mat">—</div>
      <div class="simscn-gauge">
        <svg viewBox="0 0 148 104" aria-hidden="true">
          <path class="trk" d="${arcPath()}"></path>
          <path class="val" id="simscn-arc" d="${arcPath()}"
                stroke-dasharray="${G_LEN.toFixed(2)}" stroke-dashoffset="${G_LEN.toFixed(2)}"></path>
          <line class="pk" id="simscn-pktick" x1="0" y1="0" x2="0" y2="0"></line>
          <line class="lim" ${Object.entries(tickAttrs(1, 9, 6)).map(([k, v]) => `${k}="${v}"`).join(" ")}></line>
        </svg>
        <div class="simscn-read">
          <span class="n" id="simscn-val">0</span>
          <span class="u" id="simscn-unit">N</span>
          <span class="c">LIVE TENSION</span>
        </div>
      </div>
      <div class="simscn-grid">
        <div><span>PEAK</span><b id="simscn-peak">—</b></div>
        <div><span>BREAK</span><b id="simscn-break">—</b></div>
        <div><span>SAFETY FACTOR</span><b id="simscn-sf">—</b></div>
        <div><span>LOAD</span><b id="simscn-load">—</b></div>
      </div>
      <div class="simscn-badge run" id="simscn-badge">RUNNING<span class="sub">INTEGRATING</span></div>`;
    layer.appendChild(panel);
    elTitle = panel.querySelector("#simscn-title");
    elMat = panel.querySelector("#simscn-mat");
    elVal = panel.querySelector("#simscn-val");
    elUnit = panel.querySelector("#simscn-unit");
    elArc = panel.querySelector("#simscn-arc");
    elPeakTick = panel.querySelector("#simscn-pktick");
    elPeak = panel.querySelector("#simscn-peak");
    elBreak = panel.querySelector("#simscn-break");
    elSF = panel.querySelector("#simscn-sf");
    elLoad = panel.querySelector("#simscn-load");
    elBadge = panel.querySelector("#simscn-badge");
  }
  panel.style.display = "block";
  requestAnimationFrame(() => panel.classList.add("on"));

  if (!strip) {
    strip = document.createElement("div");
    strip.className = "simscn-strip" + (HOLO_DISPLAY ? " holo" : "");
    strip.innerHTML = `
      <span class="lbl" id="simscn-slabel">SIMULATION</span>
      <button id="simscn-replay">REPLAY</button>
      <button id="simscn-speed">1.0&times;</button>
      <button id="simscn-close">CLOSE</button>`;
    layer.appendChild(strip);
    strip.querySelector("#simscn-replay").onclick = replay;
    strip.querySelector("#simscn-speed").onclick = cycleSpeed;
    strip.querySelector("#simscn-close").onclick = clear;
  }
  strip.style.display = "flex";
  requestAnimationFrame(() => strip.classList.add("on"));
  const sl = strip.querySelector("#simscn-slabel");
  if (sl && data) sl.textContent = String(data.label).toUpperCase();
}
function hideControls() {
  panel?.classList.remove("on");
  strip?.classList.remove("on");
  if (panel) panel.style.display = "none";
  if (strip) strip.style.display = "none";
}

const SPEEDS = [0.5, 1, 2, 4];
function cycleSpeed() {
  const i = SPEEDS.indexOf(speed);
  speed = SPEEDS[(i + 1) % SPEEDS.length] ?? 1;
  syncSpeedBtn();
}
function syncSpeedBtn() {
  const b = strip?.querySelector("#simscn-speed");
  if (b) b.innerHTML = `${speed.toFixed(1)}&times;`;
}

function fmtN(n) {
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + " MN";
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(2) + " kN";
  return n.toFixed(0) + " N";
}
function splitN(n) {
  if (!Number.isFinite(n)) return ["—", ""];
  if (Math.abs(n) >= 1e6) return [(n / 1e6).toFixed(2), "MN"];
  if (Math.abs(n) >= 1e3) return [(n / 1e3).toFixed(2), "kN"];
  return [n.toFixed(0), "N"];
}

function updateReadouts(full) {
  if (!panel || !data) return;
  if (full) {
    setText(elMat, data.material_name.toUpperCase());
    setText(elPeak, fmtN(data.peak_tension_N));
    setText(elBreak, fmtN(data.break_force_N));
    setText(elSF, Number.isFinite(data.safety_factor) ? data.safety_factor.toFixed(2) + "×" : "—");
    setText(elLoad, `${data.mass_kg.toFixed(0)} kg · ${data.angle_deg.toFixed(0)}°`);
    setText(elTitle,
      mode === "drop" ? "FALL-ARREST TEST"
      : mode === "pull" ? "TENSILE PULL TEST"
      : "SWING LOAD TEST");
    const pf = data.break_force_N > 0 ? data.peak_tension_N / data.break_force_N : 0;
    if (elPeakTick) {
      const a = tickAttrs(pf, 8, 5);
      for (const [k, v] of Object.entries(a)) elPeakTick.setAttribute(k, v);
      elPeakTick.style.opacity = pf > 0.02 && pf <= 1 ? "0.85" : "0";
    }
    syncSpeedBtn();
  }

  const frac = stressFrac();
  gaugeSmooth.target = Math.min(1, frac);
  gaugeSmooth.update(1 / 60);
  const g = THREE.MathUtils.clamp(gaugeSmooth.value, 0, 1);
  if (elArc) {
    elArc.setAttribute("stroke-dashoffset", (G_LEN * (1 - g)).toFixed(2));
    stressColor(g, _col);
    elArc.setAttribute("stroke", "#" + _col.getHexString());
  }
  const [nv, nu] = splitN(curTension);
  setText(elVal, nv);
  setText(elUnit, nu);
  if (elLoad) elLoad.classList.toggle("hot", frac > 0.85);

  const want = phase === "snapped" ? "fail" : phase === "hold" ? "pass" : "run";
  if (elBadge && elBadge.dataset.v !== want) {
    elBadge.dataset.v = want;
    elBadge.className = "simscn-badge " + want;
    elBadge.innerHTML = want === "fail"
      ? `FAILURE<span class="sub">STRAND SNAPPED AT ${fmtN(data.break_force_N)}</span>`
      : want === "pass"
        ? `PASS<span class="sub">HELD — SF ${Number.isFinite(data.safety_factor) ? data.safety_factor.toFixed(2) : "—"}×</span>`
        : `RUNNING<span class="sub">INTEGRATING</span>`;
  }
}

/* --------------------------------------------------------------- debug hook */
window.Scenario = {
  show, clear, replay,
  get phase() { return phase; },
  get tension() { return curTension; },
};
