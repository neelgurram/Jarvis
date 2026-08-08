// WET-SPINNING / CREATION-ANIMATION HOLOGRAM — JARVIS shows HOW a fiber is
// MANUFACTURED, not just what the molecule looks like. A labeled manufacturing
// line builds on the shared holographic stage:
//
//   DOPE reservoir  ->  SPINNERET plate  ->  COAGULATION BATH  ->  DRAW  ->  WIND
//
// A glowing dope stream is extruded downward through the spinneret's fine holes
// into a translucent cyan coagulation bath, solidifies into a continuous fiber,
// is drawn horizontally out of the bath, and wound onto a rotating spool. Flowing
// particles run along the stream + fiber to show motion; the fiber advances and
// loops forever. Floating cyan stage labels mark each step, with the caller's
// stages[].note text beneath.
//
// HONESTY: this depicts the REAL manufacturing steps of protein/polymer fiber
// wet-spinning (dope extrusion, coagulation, post-draw alignment, winding). It is
// a schematic of a real process — it invents no result, number, or verdict.
//
// Driven entirely by the bus:
//   JBus.on("sim.process", {
//     type:"wet_spinning"|"extrusion"|"generic", material, label,
//     stages:[{ name, note }], fiber_color?
//   })
//
// Standalone projector: owns its own root group on the shared stage and reuses
// the shared scene / camera / frame loop. ONE thing on the pedestal at a time —
// showing the process clears any molecule / scenario / design; and any of those
// taking the stage clears the process. Fully defensive: every field has a sane
// default; nothing here ever throws. Exposes window.ProcessView = { show, clear }.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, camera, onFrame, lookTarget } from "../stage.js";
import { holoTime } from "../hologram/holo-material.js";

/* ---------------------------------------------------------------- constants */
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
const CYAN = new THREE.Color(0x4de8ff);
const GREEN = new THREE.Color(0x58ffb1);
const AMBER = new THREE.Color(0xffb84d);

// The line lives on the shared pedestal, matching molecule.js / scenario.js.
const PEDESTAL = new THREE.Vector3(HOLO_DISPLAY ? 0 : 0.1, 0, 0.3);

// Layout (root-local world units). The dope sits top-left, extrudes down through
// the spinneret into the bath, then the fiber is drawn right and wound on a spool.
const DOPE_X = -1.7;          // reservoir / spinneret x
const SPINNERET_Y = 2.35;     // spinneret plate height
const BATH_TOP_Y = 1.95;      // top surface of the coagulation bath
const BATH_BOT_Y = 0.95;      // bottom of the bath tank
const BATH_HALF_W = 0.62;     // bath half-width (x)
const BATH_HALF_D = 0.42;     // bath half-depth (z)
const DRAW_Y = 1.45;          // height the fiber is drawn out at
const SPOOL_X = 1.75;         // winding spool x
const N_STREAM = 22;          // flowing particles on the vertical dope stream
const N_FIBER = 26;           // flowing particles along the drawn fiber

/* ------------------------------------------------------------- holo shaders */
// Reuse the molecule/scenario holographic look: fresnel rim + scanline sweep.
const HOLO_VERT = /* glsl */ `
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
const HOLO_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
uniform float uAlpha;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 2.2);
  float scan = smoothstep(0.0, 0.14, 0.14 - abs(fract(vWorldY * 0.6 - uTime * 0.15) - 0.5) * 0.28);
  float body = 0.30 + fres * 0.95 + scan * 0.3;
  float a = clamp((0.42 + fres * 0.45 + scan * 0.08) * uAlpha, 0.0, 1.0);
  vec3 col = uColor * body + vec3(0.30, 0.90, 1.0) * (fres * 0.32);
  gl_FragColor = vec4(col * (1.0 + uBoost), a * (1.0 + uBoost * 0.6));
}
`;

function holoMat(color = CYAN, alpha = 1.0, blend = THREE.NormalBlending) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: (color instanceof THREE.Color ? color : new THREE.Color(color)).clone() },
      uTime: holoTime,
      uBoost: { value: 0 },
      uAlpha: { value: alpha },
    },
    vertexShader: HOLO_VERT,
    fragmentShader: HOLO_FRAG,
    transparent: true,
    blending: blend,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/* --------------------------------------------------------- shared geometry */
const SPHERE_GEO = new THREE.SphereGeometry(1, 16, 12);
const CYL_GEO = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true);
const BOX_GEO = new THREE.BoxGeometry(1, 1, 1);
const RING_GEO = new THREE.RingGeometry(0.98, 1, 64);
const TORUS_GEO = new THREE.TorusGeometry(1, 0.12, 10, 32);

const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();

/* ------------------------------------------------------------- stage plumbing */
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings on the floor so the line shares the pedestal look of the stage
for (const [r, op] of [[1.9, 0.42], [1.6, 0.22], [1.3, 0.13]]) {
  const ring = new THREE.Mesh(
    RING_GEO,
    new THREE.MeshBasicMaterial({
      color: 0x4de8ff, transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  ring.scale.setScalar(r);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  root.add(ring);
}

/* ----------------------------------------------------------------- helpers */
function box(w, h, d, x, y, z, mat) {
  const m = new THREE.Mesh(BOX_GEO, mat);
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  root.add(m);
  return m;
}
function cyl(rad, len, x, y, z, mat, axis = "y") {
  const m = new THREE.Mesh(CYL_GEO, mat);
  m.scale.set(rad, len, rad);
  m.position.set(x, y, z);
  if (axis === "x") m.rotation.z = Math.PI / 2;
  else if (axis === "z") m.rotation.x = Math.PI / 2;
  root.add(m);
  return m;
}
function sphere(rad, x, y, z, mat) {
  const m = new THREE.Mesh(SPHERE_GEO, mat);
  m.scale.setScalar(rad);
  m.position.set(x, y, z);
  root.add(m);
  return m;
}

/* ============================================================ BUILT STRUCTURE */
// Persistent scene furniture (built once at module load; recolored per show).
const line = new THREE.Group();
root.add(line);

// --- DOPE reservoir / syringe (top-left) ---------------------------------
const dopeMat = holoMat(CYAN, 0.9);
const dopeFillMat = holoMat(GREEN, 0.6, THREE.AdditiveBlending);
{
  // syringe barrel
  const barrel = new THREE.Mesh(CYL_GEO, dopeMat);
  barrel.scale.set(0.24, 0.62, 0.24);
  barrel.position.set(DOPE_X, SPINNERET_Y + 0.62, 0);
  line.add(barrel);
  // dope inside (glowing fill)
  const fill = new THREE.Mesh(CYL_GEO, dopeFillMat);
  fill.scale.set(0.17, 0.5, 0.17);
  fill.position.set(DOPE_X, SPINNERET_Y + 0.6, 0);
  line.add(fill);
  // plunger
  const plunger = new THREE.Mesh(CYL_GEO, holoMat(CYAN, 0.85));
  plunger.scale.set(0.26, 0.06, 0.26);
  plunger.position.set(DOPE_X, SPINNERET_Y + 1.0, 0);
  line.add(plunger);
  // neck down to the spinneret
  const neck = new THREE.Mesh(CYL_GEO, dopeMat);
  neck.scale.set(0.09, 0.18, 0.09);
  neck.position.set(DOPE_X, SPINNERET_Y + 0.24, 0);
  line.add(neck);
}

// --- SPINNERET plate (a disc with tiny holes) ----------------------------
const spinneretMat = holoMat(CYAN, 0.95);
{
  const plate = new THREE.Mesh(CYL_GEO, spinneretMat);
  plate.scale.set(0.3, 0.07, 0.3);
  plate.position.set(DOPE_X, SPINNERET_Y, 0);
  line.add(plate);
  // tiny holes hinted as small dark-rim rings on the underside
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const r = 0.16;
    const hole = new THREE.Mesh(RING_GEO, new THREE.MeshBasicMaterial({
      color: 0x0a2a3a, transparent: true, opacity: 0.7,
      blending: THREE.NormalBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    hole.scale.setScalar(0.03);
    hole.rotation.x = -Math.PI / 2;
    hole.position.set(DOPE_X + Math.cos(a) * r, SPINNERET_Y - 0.045, Math.sin(a) * r);
    line.add(hole);
  }
}

// --- COAGULATION BATH (translucent cyan glass tank with liquid) -----------
const bathGlassMat = new THREE.MeshBasicMaterial({
  color: 0x4de8ff, transparent: true, opacity: 0.10,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const bathLiquidMat = holoMat(CYAN, 0.35, THREE.AdditiveBlending);
{
  const bathCX = DOPE_X + BATH_HALF_W - 0.05;   // bath centered under/right of spinneret
  const bathCY = (BATH_TOP_Y + BATH_BOT_Y) / 2;
  const bathH = BATH_TOP_Y - BATH_BOT_Y;
  // glass box (wireframe edges + faint fill)
  const glass = new THREE.Mesh(BOX_GEO, bathGlassMat);
  glass.scale.set(BATH_HALF_W * 2, bathH, BATH_HALF_D * 2);
  glass.position.set(bathCX, bathCY, 0);
  line.add(glass);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(BOX_GEO),
    new THREE.LineBasicMaterial({
      color: 0x7cebff, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  edges.scale.copy(glass.scale);
  edges.position.copy(glass.position);
  line.add(edges);
  // liquid surface shimmer (a thin plane near the top)
  const liquid = new THREE.Mesh(BOX_GEO, bathLiquidMat);
  liquid.scale.set(BATH_HALF_W * 1.94, bathH * 0.92, BATH_HALF_D * 1.9);
  liquid.position.set(bathCX, bathCY - 0.02, 0);
  line.add(liquid);
  line.userData.bathCX = bathCX;
}

// --- DRAW rollers + WIND spool -------------------------------------------
const rollerMat = holoMat(CYAN, 0.95);
const spoolMat = holoMat(CYAN, 0.95);
let drawRoller = null, spool = null, spoolCore = null;
{
  // draw roller at the bath exit lifts the fiber to DRAW_Y
  drawRoller = new THREE.Mesh(TORUS_GEO, rollerMat);
  drawRoller.scale.setScalar(0.16);
  drawRoller.position.set(line.userData.bathCX + BATH_HALF_W + 0.08, DRAW_Y, 0);
  drawRoller.rotation.y = Math.PI / 2;   // axis along z, faces the draw direction
  line.add(drawRoller);

  // winding spool (a rotating drum) at the right
  spool = new THREE.Group();
  spool.position.set(SPOOL_X, DRAW_Y, 0);
  line.add(spool);
  spoolCore = new THREE.Mesh(CYL_GEO, spoolMat);
  spoolCore.scale.set(0.26, 0.5, 0.26);
  spoolCore.rotation.x = Math.PI / 2;    // drum axis along z
  spool.add(spoolCore);
  // flanges
  for (const zz of [-0.26, 0.26]) {
    const flange = new THREE.Mesh(CYL_GEO, holoMat(CYAN, 0.85));
    flange.scale.set(0.34, 0.03, 0.34);
    flange.rotation.x = Math.PI / 2;
    flange.position.z = zz;
    spool.add(flange);
  }
  // a few "wound turns" hint lines on the drum
  for (let i = 0; i < 4; i++) {
    const turn = new THREE.Mesh(TORUS_GEO, holoMat(GREEN, 0.7, THREE.AdditiveBlending));
    turn.scale.set(0.27, 0.27, 0.27);
    turn.rotation.y = Math.PI / 2;
    turn.position.z = -0.18 + i * 0.12;
    spool.add(turn);
  }
}

/* ------------------------------- the flowing DOPE STREAM + drawn FIBER ----- */
// The vertical stream: from the spinneret down into the bath. Rendered as a thin
// cylinder plus flowing particles. In the bath it "solidifies" (color shifts to
// the fiber color as it descends). Then the fiber runs to the draw roller and on
// to the spool, growing/advancing continuously.
const streamMat = holoMat(GREEN, 0.85, THREE.AdditiveBlending);
const stream = new THREE.Mesh(CYL_GEO, streamMat);
stream.scale.set(0.03, BATH_TOP_Y === SPINNERET_Y ? 0.5 : (SPINNERET_Y - BATH_BOT_Y), 0.03);
stream.position.set(DOPE_X, (SPINNERET_Y + BATH_BOT_Y) / 2, 0);
line.add(stream);

// The drawn fiber: a polyline (bath exit -> draw roller -> spool). Rebuilt as a
// tube-ish thin cylinder chain so it can curve. We keep it simple: two segments.
const fiberMat = holoMat(GREEN, 0.9, THREE.AdditiveBlending);
const fiberSeg1 = new THREE.Mesh(CYL_GEO, fiberMat);  // bath bottom -> draw roller
const fiberSeg2 = new THREE.Mesh(CYL_GEO, fiberMat);  // draw roller -> spool
line.add(fiberSeg1, fiberSeg2);

function layoutSeg(mesh, from, to, thick) {
  _v.copy(to).sub(from);
  const len = Math.max(1e-4, _v.length());
  _v.multiplyScalar(1 / len);
  _q.setFromUnitVectors(_up, _v);
  mesh.quaternion.copy(_q);
  mesh.scale.set(thick, len, thick);
  mesh.position.copy(from).addScaledVector(_v, len * 0.5);
}

// flowing particles — small glowing dots carried along the stream + fiber path
const flowMat = new THREE.MeshBasicMaterial({
  color: 0xbfffe4, transparent: true, opacity: 0.9,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const streamParticles = [];
for (let i = 0; i < N_STREAM; i++) {
  const p = new THREE.Mesh(SPHERE_GEO, flowMat);
  p.scale.setScalar(0.035);
  line.add(p);
  streamParticles.push({ mesh: p, u: i / N_STREAM });
}
const fiberParticles = [];
for (let i = 0; i < N_FIBER; i++) {
  const p = new THREE.Mesh(SPHERE_GEO, flowMat);
  p.scale.setScalar(0.03);
  line.add(p);
  fiberParticles.push({ mesh: p, u: i / N_FIBER });
}

// Path anchors (root-local). Filled at build; the stream goes spinneret->bath
// bottom, then fiber bath-bottom->draw roller->spool.
const P_SPINNERET = new THREE.Vector3(DOPE_X, SPINNERET_Y - 0.06, 0);
const P_BATH_BOT = new THREE.Vector3(DOPE_X, BATH_BOT_Y + 0.08, 0);
const P_DRAW = new THREE.Vector3(0, DRAW_Y, 0);   // set from draw roller pos at build
const P_SPOOL = new THREE.Vector3(SPOOL_X, DRAW_Y, 0);
P_DRAW.copy(drawRoller.position);

/* -------------------------------------------------------------- appear + state */
const appear = new Spring(0, 55, 13);
let data = null;
let speed = 1;
let playing = false;
let phase = 0;          // 0..1 overall build progress (loops)
let fiberColor = GREEN.clone();

/* --------------------------------------------------------- payload defaults */
function normalize(p) {
  p = (p && typeof p === "object") ? p : {};
  const type = ["wet_spinning", "extrusion", "generic"].includes(p.type)
    ? p.type : "wet_spinning";
  let stages = Array.isArray(p.stages) ? p.stages : [];
  stages = stages
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      name: String(s.name || "").slice(0, 40),
      note: String(s.note || "").slice(0, 80),
    }))
    .slice(0, 6);
  if (!stages.length) {
    stages = [
      { name: "Dope", note: "liquid protein solution" },
      { name: "Spinneret", note: "extruded through fine holes" },
      { name: "Coagulation bath", note: "solidifies into fiber" },
      { name: "Draw", note: "aligned + strengthened" },
      { name: "Wind", note: "collected on a spool" },
    ];
  }
  let fc = GREEN.clone();
  try { if (p.fiber_color != null) fc = new THREE.Color(p.fiber_color); } catch { /* keep default */ }
  return {
    type,
    material: String(p.material || "fiber").slice(0, 60),
    label: String(p.label || p.material || "Wet-spinning").slice(0, 60),
    stages,
    fiber_color: fc,
  };
}

/* ================================================================ SHOW / CLEAR */
function show(payload) {
  try {
    data = normalize(payload);
  } catch {
    data = normalize({});
  }
  fiberColor = data.fiber_color.clone();
  fiberMat.uniforms.uColor.value.copy(fiberColor);
  streamMat.uniforms.uColor.value.copy(GREEN);   // dope starts fluid/green, solidifies to fiberColor

  // ONE thing on the pedestal at a time — clear the others (defensive).
  try { window.MolSim?.close?.(); } catch { /* ignore */ }
  try { window.Scenario?.clear?.(); } catch { /* ignore */ }
  try { window.DesignView?.clear?.(); } catch { /* ignore */ }

  playing = true;
  phase = 0;
  root.visible = true;
  appear.snap(0); appear.target = 1;
  lookTarget.set(PEDESTAL.x, 1.6, 0);

  buildLabels();
  ensureControls();
  window.toast?.("info", `Manufacturing — ${data.label}`);
  JBus.emitLocal("sim.process.rendered", {
    type: data.type, material: data.material, stages: data.stages.length,
  });
}

function clear() {
  playing = false;
  root.visible = false;
  hideControls();
  clearLabels();
  lookTarget.set(0, 1.15, 0);
}

function replay() {
  if (data) { phase = 0; playing = true; }
}

/* -------------------------------------------------------- coexist / bus wiring */
JBus.on("sim.process", show);
JBus.on("sim.process.clear", clear);
// Anything else claiming the pedestal clears us (don't fight for the stage).
JBus.on("molsim.show", () => { if (root.visible) clear(); });
JBus.on("sim.scenario", () => { if (root.visible) clear(); });
JBus.on("design.model", () => { if (root.visible) clear(); });
JBus.on("hologram.load", () => { if (root.visible) clear(); });
JBus.on("sim.process.command", (d) => {
  if (!d || typeof d !== "object") return;
  if (d.action === "replay") replay();
  else if (d.action === "clear" || d.action === "close") clear();
  else if (d.action === "speed" && Number.isFinite(Number(d.value))) {
    speed = THREE.MathUtils.clamp(Number(d.value), 0.25, 4);
    syncSpeedBtn();
  }
});

/* ============================================================= 3D STAGE LABELS */
// Floating cyan text sprites at each step (built from data.stages). Each label
// carries its stage note beneath it.
const labelGroup = new THREE.Group();
root.add(labelGroup);

function makeTextSprite(text, size = 0.22, color = "#7cebff", weight = 600) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  const font = `${weight} 30px 'Share Tech Mono', monospace`;
  g.font = font;
  const w = Math.max(16, Math.ceil(g.measureText(text).width) + 20);
  c.width = w; c.height = 46;
  g.font = font;
  g.fillStyle = color;
  g.shadowColor = "rgba(77,232,255,0.85)";
  g.shadowBlur = 8;
  g.textBaseline = "middle";
  g.fillText(text, 10, 25);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(c), transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  sprite.scale.set((w / 46) * size, size, 1);
  return sprite;
}

// Anchor positions for up to 5 canonical stages (extra stages stack at the top).
const LABEL_ANCHORS = [
  new THREE.Vector3(DOPE_X, SPINNERET_Y + 1.35, 0),                    // DOPE
  new THREE.Vector3(DOPE_X, SPINNERET_Y + 0.02, 0.55),                 // SPINNERET
  new THREE.Vector3((line.userData.bathCX || 0), BATH_TOP_Y + 0.32, 0), // COAGULATION BATH
  new THREE.Vector3(P_DRAW.x + 0.05, DRAW_Y + 0.5, 0),                 // DRAW
  new THREE.Vector3(SPOOL_X, DRAW_Y + 0.72, 0),                        // WIND
];

function clearLabels() {
  while (labelGroup.children.length) {
    const s = labelGroup.children.pop();
    s.material?.map?.dispose?.();
    s.material?.dispose?.();
  }
}

function buildLabels() {
  clearLabels();
  if (!data) return;
  data.stages.forEach((st, i) => {
    const anchor = LABEL_ANCHORS[i] || new THREE.Vector3(
      DOPE_X + i * 0.4, SPINNERET_Y + 1.7 + i * 0.05, 0);
    const name = (st.name || `STEP ${i + 1}`).toUpperCase();
    const title = makeTextSprite(name, 0.24, "#aee8ff", 700);
    title.position.copy(anchor);
    labelGroup.add(title);
    if (st.note) {
      const note = makeTextSprite(st.note, 0.15, "#8fd8e8", 400);
      note.position.copy(anchor).add(new THREE.Vector3(0, -0.2, 0));
      labelGroup.add(note);
    }
  });
}

/* =============================================================== FRAME LOOP */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appear.update(dt);
  const s = Math.max(0.001, appear.value);
  line.scale.setScalar(s);
  labelGroup.scale.setScalar(s);

  if (playing) phase = (phase + dt * 0.18 * speed) % 1;

  // --- position the (static) stream + fiber segments -----------------------
  layoutSeg(stream, P_SPINNERET, P_BATH_BOT, 0.03 + Math.sin(t * 4) * 0.004);
  layoutSeg(fiberSeg1, P_BATH_BOT, P_DRAW, 0.028);
  layoutSeg(fiberSeg2, P_DRAW, P_SPOOL, 0.028);

  // --- solidify: stream color eases from fluid(green) -> fiberColor as it
  //     descends through the bath (shown by the fiber segments using fiberColor)
  streamMat.uniforms.uColor.value.copy(GREEN).lerp(fiberColor, 0.35);

  // --- flowing particles down the stream (dope extruding into the bath) ----
  for (const sp of streamParticles) {
    sp.u = (sp.u + dt * 0.32 * speed) % 1;
    sp.mesh.position.copy(P_SPINNERET).lerp(P_BATH_BOT, sp.u);
    // pulse the dot size as it descends (dope thinning as it solidifies)
    sp.mesh.scale.setScalar(0.035 * (0.7 + 0.3 * Math.sin(sp.u * Math.PI)));
    sp.mesh.visible = true;
  }

  // --- flowing particles along the drawn fiber (bath -> draw -> spool) ------
  for (const fp of fiberParticles) {
    fp.u = (fp.u + dt * 0.24 * speed) % 1;
    // two-segment path: first half bath->draw, second half draw->spool
    if (fp.u < 0.5) {
      const k = fp.u / 0.5;
      fp.mesh.position.copy(P_BATH_BOT).lerp(P_DRAW, k);
    } else {
      const k = (fp.u - 0.5) / 0.5;
      fp.mesh.position.copy(P_DRAW).lerp(P_SPOOL, k);
    }
    fp.mesh.visible = true;
  }

  // --- spin the winding spool + draw roller (the fiber is being wound) ------
  if (spool) spool.rotation.z -= dt * 2.4 * speed;
  if (drawRoller) drawRoller.rotation.z += dt * 2.0 * speed;

  updateReadouts();
});

/* ============================================================= DOM CONTROLS */
const layer = document.getElementById("callout-layer")
  || document.getElementById("hud-layer") || document.body;

let styleEl = document.getElementById("simproc-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "simproc-style";
  styleEl.textContent = `
    .simproc-panel {
      position: absolute; left: 18px; top: 74px; z-index: 42; pointer-events: none;
      font-family: var(--f-mono, monospace); min-width: 236px; max-width: 300px;
      padding: 12px 14px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 9px; background: rgba(4,16,31,0.72); backdrop-filter: blur(8px);
      color: var(--cyan-200, #aee8ff);
    }
    .simproc-panel.holo { left: 50%; transform: translateX(-50%); top: 20px; }
    .simproc-title { font-size: 11px; letter-spacing: 3px; color: var(--cyan-300,#7cebff);
      text-transform: uppercase; margin-bottom: 8px; text-shadow: 0 0 8px var(--a-glow,#4de8ff); }
    .simproc-row { display: flex; gap: 8px; align-items: baseline;
      font-size: 11px; letter-spacing: 1px; margin: 4px 0; color: var(--text-dim,#8fb8cc); }
    .simproc-row .n { color: var(--cyan-300,#7cebff); min-width: 14px; }
    .simproc-row b { color: var(--cyan-200,#aee8ff); font-weight: 400; }
    .simproc-row .note { color: var(--text-dim,#8fb8cc); font-size: 10px; opacity: .85; }
    .simproc-bar { height: 5px; border-radius: 3px; margin: 10px 0 2px;
      background: rgba(127,180,201,.16); overflow: hidden; }
    .simproc-bar > i { display:block; height:100%; width:0%;
      background: var(--green,#58ffb1); transition: width .1s linear; }
    .simproc-strip {
      position: absolute; left: 50%; transform: translateX(-50%); bottom: 90px;
      display: flex; gap: 10px; align-items: center; z-index: 43; pointer-events: auto;
      padding: 8px 12px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 8px; background: rgba(4,16,31,0.7); backdrop-filter: blur(8px);
      font-family: var(--f-mono, monospace);
    }
    .simproc-strip.holo { bottom: 40px; }
    .simproc-strip button {
      font-family: var(--f-mono, monospace); font-size: 10px; letter-spacing: 2px;
      color: var(--cyan-200, #aee8ff); background: rgba(2,10,20,.6);
      border: 1px solid var(--a-border, rgba(77,232,255,.4)); border-radius: 4px;
      padding: 5px 11px; cursor: pointer;
    }
    .simproc-strip button:hover { background: rgba(77,232,255,.18); }
    .simproc-strip .lbl { font-size: 10px; letter-spacing: 2px; color: var(--cyan-300,#7cebff);
      max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `;
  document.head.appendChild(styleEl);
}

let panel = null, strip = null, elTitle, elStages, elBar;
function ensureControls() {
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "simproc-panel" + (HOLO_DISPLAY ? " holo" : "");
    panel.innerHTML = `
      <div class="simproc-title" id="simproc-title">MANUFACTURING LINE</div>
      <div id="simproc-stages"></div>
      <div class="simproc-bar"><i id="simproc-fill"></i></div>`;
    layer.appendChild(panel);
    elTitle = panel.querySelector("#simproc-title");
    elStages = panel.querySelector("#simproc-stages");
    elBar = panel.querySelector("#simproc-fill");
  }
  panel.style.display = "block";
  if (data) {
    elTitle.textContent = data.label.toUpperCase();
    elStages.innerHTML = "";
    data.stages.forEach((st, i) => {
      const row = document.createElement("div");
      row.className = "simproc-row";
      row.innerHTML =
        `<span class="n">${i + 1}</span>` +
        `<div><b>${escapeHtml((st.name || "").toUpperCase())}</b>` +
        (st.note ? `<div class="note">${escapeHtml(st.note)}</div>` : "") +
        `</div>`;
      elStages.appendChild(row);
    });
  }

  if (!strip) {
    strip = document.createElement("div");
    strip.className = "simproc-strip" + (HOLO_DISPLAY ? " holo" : "");
    strip.innerHTML = `
      <span class="lbl" id="simproc-slabel">WET-SPINNING</span>
      <button id="simproc-speed">SPEED 1×</button>
      <button id="simproc-replay">REPLAY</button>
      <button id="simproc-close">CLOSE</button>`;
    layer.appendChild(strip);
    strip.querySelector("#simproc-speed").onclick = cycleSpeed;
    strip.querySelector("#simproc-replay").onclick = replay;
    strip.querySelector("#simproc-close").onclick = clear;
  }
  strip.style.display = "flex";
  const sl = strip.querySelector("#simproc-slabel");
  if (sl && data) sl.textContent = String(data.label).toUpperCase();
  syncSpeedBtn();
}
function hideControls() {
  if (panel) panel.style.display = "none";
  if (strip) strip.style.display = "none";
}

const SPEEDS = [0.5, 1, 2];
function cycleSpeed() {
  const i = SPEEDS.indexOf(speed);
  speed = SPEEDS[(i + 1) % SPEEDS.length] ?? 1;
  syncSpeedBtn();
}
function syncSpeedBtn() {
  const b = strip?.querySelector("#simproc-speed");
  if (b) b.textContent = `SPEED ${speed}×`;
}

function updateReadouts() {
  if (elBar) elBar.style.width = Math.min(100, phase * 100).toFixed(1) + "%";
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

/* --------------------------------------------------------------- debug hook */
window.ProcessView = { show, clear, replay,
  get visible() { return root.visible; },
  get stages() { return data ? data.stages.length : 0; },
};
