// WET-SPINNING / CREATION-ANIMATION HOLOGRAM — JARVIS shows HOW a fiber is
// MANUFACTURED, not just what the molecule looks like. A labeled manufacturing
// line builds on the shared holographic stage, reading left to right:
//
//   DOPE vessel -> SPINNERET -> COAGULATION BATH -> DRAW godets -> WIND spool
//
// One continuous fiber runs the whole line as a single smooth tube: it leaves
// the spinneret as a thick fluid dope stream, visibly SOLIDIFIES part-way down
// the bath (colour + opacity + surface detail all shift), thins as it is drawn
// between the two godets (the real draw ratio), and accumulates as visible
// turns on the winding spool.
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
// the shared scene / camera / frame loop. ONE thing on the pedestal at a time.
// Fully defensive: every field has a sane default; nothing here ever throws.
// Exposes window.ProcessView = { show, clear, replay }.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, onFrame, lookTarget } from "../stage.js";
import { Quality } from "../../core/quality.js";
import { setSentinel } from "../orb/orb.js";
import * as HOLO from "../hologram/holo-material.js";

/* ------------------------------------------- shared holo-material bridge ---
   holo-material.js owns the material family. Use its exports; degrade quietly
   if one is ever renamed so the line never takes the whole stage down. */
const holoTime = HOLO.holoTime || { value: 0 };

/* The SHARED GLSL payload + helper library, so the line lights and recedes
   exactly like the molecule / design / scenario projectors: one fresnel curve,
   one projector scan, one depth falloff matched to scene.fog. Local fallbacks
   exist only so an upstream rename degrades instead of black-screening. */
const SHARED_VERT = HOLO.HOLO_VERT || /* glsl */ `
varying vec3 vNormal; varying vec3 vViewDir; varying float vWorldY; varying float vDepth;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldY = (modelMatrix * vec4(position, 1.0)).y;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const SHARED_LIB = HOLO.HOLO_LIB || /* glsl */ `
uniform vec2 uFade;
float holoFresnel(vec3 n, vec3 v, float t) {
  float f = 1.0 - abs(dot(normalize(n), normalize(v)));
  return mix(f * f * (3.0 - 2.0 * f), pow(f, 4.0), t);
}
float holoScan(float y, float t, float d) {
  float b = fract(y * 0.2 - t * 0.055);
  return exp(-pow((b - 0.5) * 6.5, 2.0)) * 0.75
       + (0.5 + 0.5 * sin(y * 34.0 - t * 0.7)) * 0.25 * (1.0 - smoothstep(6.0, 16.0, d));
}
float holoDepthFade(float d) { return 1.0 - smoothstep(uFade.x, uFade.y, d); }`;
const SHARED_FADE = HOLO.HOLO_FADE || { value: new THREE.Vector2(15.0, 32.0) };

function surfaceMaterial(hex) {
  if (typeof HOLO.holoSurface === "function") {
    try { return HOLO.holoSurface(hex); } catch { /* fall through */ }
  }
  return new THREE.MeshBasicMaterial({
    color: hex, transparent: true, opacity: 0.12,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
}
function rimMaterial(hex) {
  if (typeof HOLO.holoRim === "function") {
    try { return HOLO.holoRim(hex); } catch { /* fall through */ }
  }
  return new THREE.MeshBasicMaterial({
    color: hex, transparent: true, opacity: 0.15,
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
function tagSprite(text, size = 0.2, color = "#bff4ff") {
  if (typeof HOLO.textSprite === "function") {
    try { return HOLO.textSprite(text, size, color); } catch { /* fall through */ }
  }
  return null;
}

/* ---------------------------------------------------------------- palette */
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
/* Dedicated simulation projection screen, same pattern as /hologram. CSS owns
   the placement via the stable #sim-process-readout / #sim-process-controls
   ids below — never rename those, restyle them. */
const SIM_DISPLAY = document.body.classList.contains("sim-display");
const BIG_SCREEN = HOLO_DISPLAY || SIM_DISPLAY;
const CYAN = new THREE.Color(0x4de8ff);
const CYAN_LO = new THREE.Color(0x1fa8c9);
const GREEN = new THREE.Color(0x58ffb1);
const AMBER = new THREE.Color(0xffb84d);
const DOPE_COL = new THREE.Color(0xa9f0ff);   // fluid dope — pale cyan

/* ----------------------------------------------------------------- layout */
const PEDESTAL = new THREE.Vector3(BIG_SCREEN ? 0 : 0.1, 0, 0.3);
const LOOK_Y = 2.02;

const DOPE_X = -3.00;
const VESSEL_BOT = 2.98, VESSEL_TOP = 3.66;
const SPIN_X = -1.75, SPIN_Y = 2.58;
const BATH_L = -2.06, BATH_R = 0.22, BATH_TOP = 2.30, BATH_BOT = 1.10, BATH_D = 0.44;
const BATH_CX = (BATH_L + BATH_R) / 2;
const GA = { x: 0.95, y: 2.62, r: 0.28 };     // godet A (slow)
const GB = { x: 1.62, y: 2.28, r: 0.24 };     // godet B (fast — the draw)
const SPOOL_X = 2.85, SPOOL_Y = 2.02, SPOOL_R = 0.40;
const RAIL_Y = 0.86;

/* ================================ TUBE MESH =============================== */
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

/* ============================== CORE MATERIAL =============================
   Readable translucent solid + fresnel rim + depth fog. The additive glow is a
   separate rim shell from holo-material.js — machines read as objects. */
const CORE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uAlpha;
uniform float uFill;
uniform vec3 uKey;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
varying float vDepth;
${SHARED_LIB}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  float ndv  = abs(dot(N, V));
  float fres = holoFresnel(N, V, 0.30);
  float core = ndv * ndv;                                   // denser facing us
  float scan = holoScan(vWorldY, uTime, vDepth);
  float key  = pow(max(dot(N, uKey), 0.0), 5.0);            // warm 3/4 key
  float bnc  = pow(max(dot(N, vec3(0.20, -0.95, 0.24)), 0.0), 2.5); // plate uplight

  vec3 col = uColor * (uFill + core * 0.30 + fres * 1.05 + scan * 0.20)
           + vec3(0.76, 0.93, 1.00) * key * 0.50
           + vec3(0.05, 0.30, 0.42) * bnc * 0.42;

  float a = uFill * 1.45 + core * 0.20 + fres * 0.42 + scan * 0.05;
  a *= holoDepthFade(vDepth);
  gl_FragColor = vec4(col, clamp(a * uAlpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
const KEY_DIR = new THREE.Vector3(-0.42, 0.74, 0.52).normalize();
function coreMat(color, fill = 0.15) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uTime: holoTime,
      uAlpha: { value: 1 },
      uFill: { value: fill },
      uKey: { value: KEY_DIR.clone() },
      uFade: SHARED_FADE,
    },
    vertexShader: SHARED_VERT,
    fragmentShader: CORE_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/* ================================ LIQUID ==================================
   The coagulation bath: denser toward the bottom, a bright meniscus line at
   the surface, slow caustic drift, fresnel at the glass walls. */
const LIQ_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uTop;
uniform float uBot;
uniform float uAlpha;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
varying float vDepth;
${SHARED_LIB}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  // Tight fresnel: the glass reads at its EDGES, so the tank looks like a
  // vessel you could reach into rather than a block of coloured fog.
  float fres = holoFresnel(N, V, 0.52);
  float d = clamp((uTop - vWorldY) / max(0.0001, uTop - uBot), 0.0, 1.0);
  float depthTint = 0.14 + d * 0.38;                       // denser toward the floor
  // the meniscus: one crisp bright line exactly at the liquid surface
  float surf = smoothstep(0.05, 0.0,
    abs(vWorldY - uTop + sin(vWorldY * 3.0 + uTime * 0.9) * 0.004));
  float caustic = 0.5 + 0.5 * sin(vWorldY * 9.0 - uTime * 1.1);
  vec3 col = uColor * (depthTint + fres * 0.80 + caustic * 0.05)
           + vec3(0.75, 0.97, 1.0) * surf * 0.85;
  float a = (0.10 + d * 0.13 + fres * 0.26 + surf * 0.50) * uAlpha;
  a *= holoDepthFade(vDepth);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
function liquidMat(color) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uTime: holoTime,
      uTop: { value: BATH_TOP },
      uBot: { value: BATH_BOT },
      uAlpha: { value: 1 },
      uFade: SHARED_FADE,
    },
    vertexShader: SHARED_VERT,
    fragmentShader: LIQ_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/* ================================= FIBER ==================================
   One tube for the whole line. uv.x carries process position, so the shader
   can show the dope SOLIDIFYING: colour, opacity and surface detail all shift
   through the coagulation zone, and drawn fiber picks up an aligned sheen. */
const FIBER_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vDepth;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;
const FIBER_FRAG = /* glsl */ `
uniform vec3 uDope;
uniform vec3 uFiber;
uniform float uTime;
uniform float uSolidA;
uniform float uSolidB;
uniform float uAlpha;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vDepth;
${SHARED_LIB}
void main() {
  float u = vUv.x;
  float solid = smoothstep(uSolidA, uSolidB, u);
  float fres = holoFresnel(vNormal, vViewDir, 0.42);
  vec3 base = mix(uDope, uFiber, solid);

  // extrusion flow — travelling bands in the still-fluid dope
  float flow = (0.5 + 0.5 * sin(u * 90.0 - uTime * 3.4)) * (1.0 - solid);
  // crystallisation front — a soft breathing band right at the transition
  float front = exp(-pow((u - mix(uSolidA, uSolidB, 0.5)) * 11.0, 2.0))
              * (0.55 + 0.45 * sin(uTime * 2.2));
  // aligned sheen on the drawn (solid) fiber
  float sheen = (0.5 + 0.5 * sin(u * 240.0 - uTime * 1.2)) * solid * 0.16;

  vec3 col = base * (0.42 + fres * 1.45 + flow * 0.30 + sheen)
           + vec3(0.80, 0.98, 1.0) * front * 0.75;
  float a = (0.30 + solid * 0.34 + fres * 0.42 + flow * 0.12 + front * 0.4) * uAlpha;
  a *= holoDepthFade(vDepth);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
function fiberMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uDope: { value: DOPE_COL.clone() },
      uFiber: { value: GREEN.clone() },
      uTime: holoTime,
      uSolidA: { value: 0.14 },
      uSolidB: { value: 0.40 },
      uAlpha: { value: 1 },
      uFade: SHARED_FADE,
    },
    vertexShader: FIBER_VERT,
    fragmentShader: FIBER_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/* ------------------------------------------------------- canvas sprite art */
function radialTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.35, "rgba(160,235,255,0.5)");
  grd.addColorStop(1, "rgba(120,220,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const GLOW_TEX = radialTexture();

/* --------------------------------------------------------- shared geometry */
const RING_GEO = new THREE.RingGeometry(0.9, 1, 72);

/* ------------------------------------------------------------ stage plumbing */
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

const line = new THREE.Group();
root.add(line);

const matRig = coreMat(CYAN, 0.15);
const matRigRim = rimMaterial(0x4de8ff);
const matStruct = coreMat(CYAN_LO, 0.11);
const matStructRim = rimMaterial(0x1fa8c9);
const matGlass = surfaceMaterial(0x1fa8c9);
const matLiquid = liquidMat(CYAN);
const matFiber = fiberMaterial();

/* pedestal rings — the line shares the stage floor */
for (const [r, op] of [[2.05, 0.38], [1.72, 0.2], [1.4, 0.12]]) {
  const ring = new THREE.Mesh(RING_GEO, new THREE.MeshBasicMaterial({
    color: 0x4de8ff, transparent: true, opacity: op,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  }));
  ring.scale.setScalar(r);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  root.add(ring);
}

/* ----------------------------------------------------------------- helpers */
function part(geo, x, y, z, opts = {}) {
  const m = new THREE.Mesh(geo, opts.mat || matRig);
  m.position.set(x, y, z);
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.ry) m.rotation.y = opts.ry;
  if (opts.rz) m.rotation.z = opts.rz;
  if (opts.rim !== false) {
    const rim = new THREE.Mesh(geo, opts.rimMat || matRigRim);
    rim.scale.setScalar(opts.rimScale || 1.05);
    m.add(rim);
  }
  if (opts.edges) m.add(edgeLines(geo, opts.edgeHex || 0x4de8ff, opts.edgeOp ?? 0.4));
  (opts.parent || line).add(m);
  return m;
}

/* ======================= 1 · DOPE VESSEL + METERING PUMP =================== */
let dopeLevel = null, stirrer = null, spinHot = null, bathSurface = null;
{
  const H = VESSEL_TOP - VESSEL_BOT;
  const body = new THREE.CylinderGeometry(0.30, 0.30, H, 28, 1, true);
  part(body, DOPE_X, (VESSEL_TOP + VESSEL_BOT) / 2, 0, { mat: matGlass, rim: false });
  part(new THREE.TorusGeometry(0.30, 0.018, 8, 32), DOPE_X, VESSEL_TOP, 0, { rx: Math.PI / 2 });
  part(new THREE.TorusGeometry(0.30, 0.018, 8, 32), DOPE_X, VESSEL_BOT, 0, { rx: Math.PI / 2 });
  // dope inside — a level that gently sloshes (set per frame)
  dopeLevel = part(
    new THREE.CylinderGeometry(0.265, 0.265, 1, 24, 1, false),
    DOPE_X, VESSEL_BOT + H * 0.34, 0,
    { mat: liquidMat(DOPE_COL), rim: false }
  );
  dopeLevel.material.uniforms.uTop.value = VESSEL_BOT + H * 0.72;
  dopeLevel.material.uniforms.uBot.value = VESSEL_BOT;
  dopeLevel.scale.y = H * 0.68;
  // lid + stirrer shaft
  part(new THREE.CylinderGeometry(0.33, 0.33, 0.05, 24), DOPE_X, VESSEL_TOP + 0.03, 0, { edges: true });
  stirrer = new THREE.Group();
  stirrer.position.set(DOPE_X, VESSEL_BOT + 0.34, 0);
  line.add(stirrer);
  part(new THREE.CylinderGeometry(0.022, 0.022, 0.95, 10), 0, 0.42, 0, { parent: stirrer, rim: false });
  for (const a of [0, Math.PI / 2]) {
    part(new THREE.BoxGeometry(0.34, 0.012, 0.07), 0, 0, 0, { parent: stirrer, ry: a, rim: false });
  }
  // metering pump + feed pipe across to the spinneret
  part(new THREE.BoxGeometry(0.26, 0.20, 0.22), DOPE_X, VESSEL_BOT - 0.20, 0, { edges: true });
  part(new THREE.CylinderGeometry(0.055, 0.055, 0.34, 14), DOPE_X, VESSEL_BOT - 0.46, 0, { rim: false });
  part(new THREE.CylinderGeometry(0.055, 0.055, 1.30, 14), DOPE_X + 0.62, VESSEL_BOT - 0.62, 0,
    { rz: Math.PI / 2, rim: false });
  part(new THREE.CylinderGeometry(0.055, 0.055, 0.62, 14), SPIN_X, VESSEL_BOT - 0.92, 0, { rim: false });
}

/* ============================== 2 · SPINNERET ============================== */
{
  part(new THREE.CylinderGeometry(0.16, 0.16, 0.14, 20), SPIN_X, SPIN_Y + 0.16, 0, { edges: true });
  part(new THREE.CylinderGeometry(0.28, 0.20, 0.10, 28), SPIN_X, SPIN_Y + 0.03, 0, { edges: true });
  // die face + the fine holes (a hot ring — the only amber on the line)
  part(new THREE.CylinderGeometry(0.20, 0.185, 0.05, 28), SPIN_X, SPIN_Y - 0.035, 0, {});
  const hot = new THREE.Mesh(new THREE.TorusGeometry(0.185, 0.012, 8, 30), new THREE.MeshBasicMaterial({
    color: AMBER.getHex(), transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  hot.rotation.x = Math.PI / 2;
  hot.position.set(SPIN_X, SPIN_Y - 0.055, 0);
  line.add(hot);
  spinHot = hot;
}

/* ========================= 3 · COAGULATION BATH ============================ */
{
  const W = BATH_R - BATH_L, H = BATH_TOP - BATH_BOT;
  const shell = new THREE.BoxGeometry(W, H, BATH_D * 2);
  part(shell, BATH_CX, (BATH_TOP + BATH_BOT) / 2, 0,
    { mat: matGlass, rim: false, edges: true, edgeHex: 0x7cebff, edgeOp: 0.55 });
  const liq = new THREE.Mesh(new THREE.BoxGeometry(W * 0.985, H * 0.97, BATH_D * 1.97), matLiquid);
  liq.position.set(BATH_CX, (BATH_TOP + BATH_BOT) / 2 - H * 0.015, 0);
  line.add(liq);
  // bright meniscus line at the liquid surface
  const surf = new THREE.Mesh(
    new THREE.PlaneGeometry(W * 0.985, BATH_D * 1.97),
    new THREE.MeshBasicMaterial({
      color: 0x7cebff, transparent: true, opacity: 0.16,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  surf.rotation.x = -Math.PI / 2;
  surf.position.set(BATH_CX, BATH_TOP - 0.004, 0);
  line.add(surf);
  bathSurface = surf;
  // bath cradle
  part(new THREE.BoxGeometry(W + 0.14, 0.05, BATH_D * 2 + 0.14), BATH_CX, BATH_BOT - 0.045, 0,
    { mat: matStruct, rimMat: matStructRim, edges: true, edgeHex: 0x1fa8c9, edgeOp: 0.3 });
}
// entry ripples on the bath surface
const ripples = [];
for (let i = 0; i < 3; i++) {
  const r = new THREE.Mesh(RING_GEO, new THREE.MeshBasicMaterial({
    color: 0x7cebff, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  }));
  r.rotation.x = -Math.PI / 2;
  r.position.set(SPIN_X, BATH_TOP + 0.004, 0);
  line.add(r);
  ripples.push({ mesh: r, t: i / 3 });
}

/* ============================ 4 · DRAW GODETS ============================== */
function godet(g) {
  const grp = new THREE.Group();
  grp.position.set(g.x, g.y, 0);
  line.add(grp);
  const drum = new THREE.CylinderGeometry(g.r, g.r, 0.34, 30, 1, true);
  part(drum, 0, 0, 0, { parent: grp, rx: Math.PI / 2 });
  for (const z of [-0.175, 0.175]) {
    part(new THREE.TorusGeometry(g.r, 0.016, 8, 32), 0, 0, z, { parent: grp, rim: false });
  }
  // spokes so the rotation reads
  for (let i = 0; i < 4; i++) {
    part(new THREE.BoxGeometry(g.r * 1.9, 0.022, 0.022), 0, 0, 0.185,
      { parent: grp, rz: (i / 4) * Math.PI, rim: false });
  }
  part(new THREE.CylinderGeometry(0.05, 0.05, 0.46, 12), 0, 0, 0, { parent: grp, rx: Math.PI / 2, rim: false });
  return grp;
}
const godetA = godet(GA);
const godetB = godet(GB);

/* ============================== 5 · WIND SPOOL ============================= */
const spool = new THREE.Group();
spool.position.set(SPOOL_X, SPOOL_Y, 0);
line.add(spool);
{
  part(new THREE.CylinderGeometry(SPOOL_R * 0.62, SPOOL_R * 0.62, 0.58, 26, 1, true), 0, 0, 0,
    { parent: spool, rx: Math.PI / 2 });
  for (const z of [-0.30, 0.30]) {
    part(new THREE.CylinderGeometry(SPOOL_R, SPOOL_R, 0.035, 30), 0, 0, z,
      { parent: spool, rx: Math.PI / 2, rimScale: 1.02 });
  }
  part(new THREE.CylinderGeometry(0.055, 0.055, 0.86, 12), 0, 0, 0,
    { parent: spool, rx: Math.PI / 2, rim: false });
}
// accumulated turns — revealed one at a time as the spool winds
const TURNS = 18;
const turns = [];
const turnMat = new THREE.MeshBasicMaterial({
  color: 0x58ffb1, transparent: true, opacity: 0.0,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
for (let i = 0; i < TURNS; i++) {
  const t = new THREE.Mesh(new THREE.TorusGeometry(SPOOL_R * 0.66, 0.019, 8, 40), turnMat.clone());
  t.position.z = -0.255 + (i / (TURNS - 1)) * 0.51;
  t.visible = false;
  spool.add(t);
  turns.push(t);
}

/* ============================ frame / support rail ========================= */
{
  part(new THREE.BoxGeometry(6.35, 0.06, 0.34), 0.0, RAIL_Y, 0,
    { mat: matStruct, rimMat: matStructRim, edges: true, edgeHex: 0x1fa8c9, edgeOp: 0.32 });
  for (const x of [-2.9, -1.2, 1.3, 2.9]) {
    part(new THREE.BoxGeometry(0.075, RAIL_Y - 0.02, 0.14), x, (RAIL_Y - 0.02) / 2 + 0.01, 0,
      { mat: matStruct, rimMat: matStructRim, rim: false });
  }
  // stanchions up to the godets + spool
  for (const [x, y] of [[GA.x, GA.y], [GB.x, GB.y], [SPOOL_X, SPOOL_Y]]) {
    part(new THREE.BoxGeometry(0.06, y - RAIL_Y, 0.10), x, (y + RAIL_Y) / 2, -0.30,
      { mat: matStruct, rimMat: matStructRim, rim: false });
  }
  part(new THREE.BoxGeometry(0.06, VESSEL_BOT - RAIL_Y - 0.6, 0.10), DOPE_X, (VESSEL_BOT - 0.6 + RAIL_Y) / 2, -0.26,
    { mat: matStruct, rimMat: matStructRim, rim: false });
  part(new THREE.BoxGeometry(0.06, SPIN_Y - RAIL_Y, 0.10), SPIN_X, (SPIN_Y + RAIL_Y) / 2, -0.26,
    { mat: matStruct, rimMat: matStructRim, rim: false });
}

/* =============================== THE FIBER PATH ===========================
   One continuous route: spinneret -> down the bath -> along the bath floor ->
   up through the surface -> over godet A -> S-wrap under godet B -> spool. */
function onCircle(c, deg, pad = 0.03) {
  const a = deg * Math.PI / 180;
  return new THREE.Vector3(c.x + Math.cos(a) * (c.r + pad), c.y + Math.sin(a) * (c.r + pad), 0);
}
const PATH = [
  new THREE.Vector3(SPIN_X, SPIN_Y - 0.06, 0),
  new THREE.Vector3(SPIN_X, BATH_TOP, 0),
  new THREE.Vector3(SPIN_X + 0.01, 1.95, 0),
  new THREE.Vector3(SPIN_X + 0.05, 1.70, 0),
  new THREE.Vector3(SPIN_X + 0.13, 1.52, 0),
  // the run sits at mid-depth, not on the tank floor, so the coagulating
  // fiber is visibly surrounded by bath liquid on every side
  new THREE.Vector3(SPIN_X + 0.33, 1.44, 0),
  new THREE.Vector3(-1.02, 1.42, 0),
  new THREE.Vector3(-0.58, 1.46, 0),
  new THREE.Vector3(-0.20, 1.66, 0),
  new THREE.Vector3(0.02, 1.92, 0),
  new THREE.Vector3(0.14, BATH_TOP, 0),
  new THREE.Vector3(0.50, 2.46, 0),
  onCircle(GA, 190), onCircle(GA, 130), onCircle(GA, 90), onCircle(GA, 40), onCircle(GA, 2),
  onCircle(GB, 168), onCircle(GB, 250), onCircle(GB, 310), onCircle(GB, 2),
  new THREE.Vector3(2.25, 2.34, 0),
  new THREE.Vector3(2.58, 2.37, 0),
  new THREE.Vector3(SPOOL_X, SPOOL_Y + SPOOL_R * 0.72, 0),
];
const fiberCurve = new THREE.CatmullRomCurve3(PATH, false, "centripetal", 0.5);
const FSEG = 150;
const fiberPts = Array.from({ length: FSEG + 1 }, () => new THREE.Vector3());
for (let i = 0; i <= FSEG; i++) fiberCurve.getPoint(i / FSEG, fiberPts[i]);
const fiberTube = new Tube(FSEG, 9, matFiber);
line.add(fiberTube.mesh);

// Radius profile — thick fluid dope at the die (with a touch of die swell),
// thinning through coagulation and again across the draw godets (draw ratio).
const U_BATH_IN = 0.055, U_SOLID = 0.30, U_DRAW_A = 0.63, U_DRAW_B = 0.83;
function fiberRadius(u) {
  const swell = 1 + 0.22 * Math.exp(-Math.pow(u / 0.035, 2));
  const coag = THREE.MathUtils.lerp(0.052, 0.038, THREE.MathUtils.smoothstep(u, U_BATH_IN, U_SOLID));
  const drawn = THREE.MathUtils.lerp(coag, 0.019, THREE.MathUtils.smoothstep(u, U_DRAW_A, U_DRAW_B));
  return drawn * swell;
}
fiberTube.update(fiberPts, fiberRadius);
matFiber.uniforms.uSolidA.value = U_BATH_IN + 0.04;
matFiber.uniforms.uSolidB.value = U_SOLID + 0.05;

/* --------------------------------------- flowing dope particles on the path */
const NFLOW = 26;
const flowGeo = new THREE.BufferGeometry();
const flowPos = new Float32Array(NFLOW * 3);
flowGeo.setAttribute("position", new THREE.BufferAttribute(flowPos, 3));
const flowU = new Float32Array(NFLOW);
for (let i = 0; i < NFLOW; i++) flowU[i] = i / NFLOW;
const flow = new THREE.Points(flowGeo, new THREE.PointsMaterial({
  map: GLOW_TEX, color: 0xbff4ff, size: 0.085, transparent: true, opacity: 0.85,
  blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
}));
flow.frustumCulled = false;
line.add(flow);
const _fp = new THREE.Vector3();

/* ------------------------------------------------------------ quality tiers
   The line's silhouette — vessel, bath, godets, spool, fiber — is the picture
   and never degrades. What scales is the garnish: how many dope particles ride
   the path, and whether the bath surface ripples at all. setDrawRange keeps a
   single draw call and allocates nothing, so demoting mid-run is free. */
let flowCount = NFLOW;
let ripplesOn = true;
function applyQuality() {
  const t = Quality.tier;
  flowCount = t === "HIGH" ? NFLOW : t === "MED" ? Math.round(NFLOW * 0.6) : Math.round(NFLOW * 0.35);
  ripplesOn = t !== "LOW";
  flowGeo.setDrawRange(0, flowCount);
  // respace the survivors evenly along the path, or a thinned tier would bunch
  // every remaining particle into the first stretch of the line
  for (let i = 0; i < flowCount; i++) flowU[i] = i / flowCount;
  for (const r of ripples) if (!ripplesOn) r.mesh.visible = false;
}
Quality.onChange(applyQuality);
applyQuality();

/* ============================== STAGE LABELS ==============================
   Two tidy rows on thin leader lines — labels never overlap and never sit on
   top of the machinery. */
const labelGroup = new THREE.Group();
root.add(labelGroup);
const leaderMat = new THREE.LineBasicMaterial({
  color: 0x1fa8c9, transparent: true, opacity: 0.4,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
// [label x, label y, station x, station y]
const LABEL_SLOTS = [
  [DOPE_X, 4.04, DOPE_X, VESSEL_TOP + 0.10],
  [SPIN_X, 3.36, SPIN_X, SPIN_Y + 0.26],
  [BATH_CX + 0.15, 4.04, BATH_CX + 0.15, BATH_TOP + 0.06],
  [GA.x + 0.30, 3.36, GA.x + 0.05, GA.y + GA.r + 0.10],
  [SPOOL_X, 4.04, SPOOL_X, SPOOL_Y + SPOOL_R + 0.08],
];
const labelRefs = [];

function clearLabels() {
  while (labelGroup.children.length) {
    const o = labelGroup.children.pop();
    o.material?.map?.dispose?.();
    o.material?.dispose?.();
    o.geometry?.dispose?.();
  }
  labelRefs.length = 0;
}

function buildLabels() {
  clearLabels();
  if (!data) return;
  data.stages.forEach((st, i) => {
    const slot = LABEL_SLOTS[i] || [DOPE_X + i * 1.2, 4.5, DOPE_X + i * 1.2, 4.2];
    const [lx, ly, sx, sy] = slot;
    const name = `${i + 1}  ${(st.name || `STEP ${i + 1}`).toUpperCase()}`;
    const sp = tagSprite(name, 0.215, "#bff4ff");
    if (sp) {
      sp.position.set(lx, ly, 0);
      sp.material.opacity = 0.9;
      labelGroup.add(sp);
      labelRefs.push({ sprite: sp, base: 0.215 });
    }
    const knee = Math.min(ly - 0.16, sy + (ly - sy) * 0.45);
    const leader = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(lx, ly - 0.145, 0),
        new THREE.Vector3(lx, knee, 0),
        new THREE.Vector3(sx, sy, 0),
      ]),
      leaderMat
    );
    labelGroup.add(leader);
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.022, 10, 8),
      new THREE.MeshBasicMaterial({
        color: 0x7cebff, transparent: true, opacity: 0.8,
        blending: THREE.AdditiveBlending, depthWrite: false,
      })
    );
    dot.position.set(sx, sy, 0);
    labelGroup.add(dot);
  });
}

/* -------------------------------------------------------- appear + state */
const appear = new Spring(0, 55, 13);
const lookY = new Spring(1.15, 26, 9);
let data = null;
let speed = 1;
let playing = false;
let phase = 0;                 // 0..1 line progress (loops)
let wound = 0;                 // 0..1 spool fill
let fiberColor = GREEN.clone();
let activeStage = -1;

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
  try { data = normalize(payload); } catch { data = normalize({}); }
  fiberColor = data.fiber_color.clone();
  matFiber.uniforms.uFiber.value.copy(fiberColor);
  for (const t of turns) t.material.color.copy(fiberColor);

  // ONE thing on the pedestal at a time — clear the others (defensive).
  try { window.MolSim?.close?.(); } catch { /* ignore */ }
  try { window.Scenario?.clear?.(); } catch { /* ignore */ }
  try { window.DesignView?.clear?.(); } catch { /* ignore */ }

  playing = true;
  phase = 0;
  wound = 0;
  activeStage = -1;
  for (const t of turns) { t.visible = false; t.material.opacity = 0; }
  root.visible = true;
  appear.snap(0); appear.target = 1;
  lookY.snap(lookTarget.y);
  lookY.target = LOOK_Y;
  // the orb steps aside — the line owns the pedestal, with breathing room
  try { setSentinel(true); } catch { /* orb optional */ }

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
  try { setSentinel(false); } catch { /* orb optional */ }
}
function replay() { if (data) { phase = 0; wound = 0; playing = true; } }

/* -------------------------------------------------------- coexist / bus wiring */
JBus.on("sim.process", show);
JBus.on("sim.process.clear", clear);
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

/* =============================================================== FRAME LOOP */
// The "process head" sweeps the line left to right, lighting each station in
// turn (label pulse + DOM row highlight) so the flow reads as a sequence.
function stageAt(u) {
  if (u < 0.11) return 0;   // dope vessel
  if (u < 0.24) return 1;   // spinneret
  if (u < 0.54) return 2;   // coagulation bath
  if (u < 0.80) return 3;   // draw godets
  return 4;                 // wind
}

onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appear.update(dt);
  lookY.update(dt);
  lookTarget.set(PEDESTAL.x * 0.5, lookY.value, 0);

  const s = Math.max(0.001, appear.value);
  line.scale.setScalar(s);
  labelGroup.scale.setScalar(s);
  matFiber.uniforms.uAlpha.value = s;
  matLiquid.uniforms.uAlpha.value = s;

  if (playing) {
    phase = (phase + dt * 0.14 * speed) % 1;
    wound = Math.min(1, wound + dt * 0.055 * speed);
    if (wound >= 1) wound = 0;                 // doff the full spool, start again
  }

  /* ---- machinery motion (all eased, nothing linear-popping) ---- */
  stirrer.rotation.y += dt * 1.5 * speed;
  godetA.rotation.z -= dt * 1.35 * speed;
  godetB.rotation.z -= dt * 1.85 * speed;      // faster — that's the draw ratio
  spool.rotation.z -= dt * 2.15 * speed;
  spinHot.material.opacity = 0.4 + 0.2 * Math.sin(t * 2.4);
  bathSurface.material.opacity = (0.13 + 0.05 * Math.sin(t * 0.8)) * s;

  /* ---- dope level breathes; bath surface ripples at the entry point ---- */
  if (ripplesOn) {
    for (const r of ripples) {
      r.t = (r.t + dt * 0.55 * speed) % 1;
      const k = r.t;
      r.mesh.visible = true;
      r.mesh.scale.setScalar(0.05 + k * 0.34);
      r.mesh.material.opacity = (1 - k) * (1 - k) * 0.35 * s;
    }
  }

  /* ---- flowing dope particles ride the real path ---- */
  for (let i = 0; i < flowCount; i++) {
    flowU[i] = (flowU[i] + dt * 0.075 * speed) % 1;
    const u = flowU[i];
    fiberCurve.getPoint(u, _fp);
    flowPos[i * 3] = _fp.x; flowPos[i * 3 + 1] = _fp.y; flowPos[i * 3 + 2] = _fp.z + 0.005;
  }
  flowGeo.attributes.position.needsUpdate = true;
  flow.material.opacity = 0.75 * s;

  /* ---- spool turns accumulate, then the full spool is doffed (fades out) ---- */
  const shown = Math.floor(wound * TURNS);
  const doff = 1 - THREE.MathUtils.smoothstep(wound, 0.93, 1.0);
  for (let i = 0; i < TURNS; i++) {
    const on = i < shown;
    turns[i].visible = on && doff > 0.02;
    if (on) {
      const age = THREE.MathUtils.clamp((shown - i) / 3, 0, 1);
      turns[i].material.opacity = (0.25 + age * 0.35) * doff * s;
      turns[i].scale.setScalar(THREE.MathUtils.lerp(0.82, 1, age));
    }
  }

  /* ---- the moving "process head" pulses its stage label + DOM row ---- */
  const st = stageAt(phase);
  if (st !== activeStage) { activeStage = st; markStage(st); }
  for (let i = 0; i < labelRefs.length; i++) {
    const on = i === activeStage;
    const L = labelRefs[i];
    const target = on ? 1.0 : 0.55;
    L.sprite.material.opacity += (target - L.sprite.material.opacity) * Math.min(1, dt * 6);
    const k = on ? 1 + 0.045 * Math.sin(t * 3.2) : 1;
    L.sprite.scale.set(L.sprite.scale.x, L.base * k, 1);
  }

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
      position: absolute; top: 118px; right: 16px; width: 250px; z-index: 42;
      pointer-events: none; font-family: var(--f-mono, monospace);
      color: var(--cyan-200, #bff4ff);
      padding: 12px 13px 11px; border-radius: 10px;
      border: 1px solid var(--a-border, rgba(77,232,255,.35));
      background: linear-gradient(180deg, rgba(7,26,46,.84), rgba(3,13,26,.80));
      backdrop-filter: var(--glass-blur);
      box-shadow: inset 0 1px 0 rgba(191,244,255,.10), 0 20px 50px -24px #000;
      opacity: 0; transform: translateY(-8px);
      transition: opacity .3s var(--ease-holo, ease), transform .3s var(--ease-holo, ease);
    }
    .simproc-panel.on { opacity: 1; transform: none; }
    .simproc-panel.holo { top: 16px; right: 16px; }
    .simproc-hd { display: flex; align-items: center; justify-content: space-between; gap: 8px;
      border-bottom: 1px solid rgba(77,232,255,.16); padding-bottom: 7px; }
    .simproc-hd .t { font-size: 10px; letter-spacing: 2.4px; color: var(--cyan-300, #7cebff);
      text-shadow: 0 0 10px var(--a-glow, #4de8ff);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .simproc-hd .s { font-size: 8.5px; letter-spacing: 1.6px; color: var(--text-dim, #7fb4c9);
      display: flex; align-items: center; gap: 5px; flex: none; }
    .simproc-hd .s i { width: 5px; height: 5px; border-radius: 50%;
      background: var(--green, #58ffb1); box-shadow: 0 0 7px var(--green, #58ffb1);
      animation: simproc-blink 1.5s steps(1, end) infinite; }
    @keyframes simproc-blink { 50% { opacity: .25; } }
    .simproc-row { display: grid; grid-template-columns: 16px 1fr; gap: 0 8px;
      padding: 6px 0 5px; border-bottom: 1px solid rgba(77,232,255,.07); }
    .simproc-row:last-of-type { border-bottom: none; }
    .simproc-row .n { font-size: 9px; letter-spacing: 1px; color: var(--cyan-500, #1fa8c9);
      line-height: 1.5; transition: color .3s; }
    .simproc-row b { font-size: 10.5px; font-weight: 400; letter-spacing: 1.7px;
      color: var(--text-dim, #7fb4c9); transition: color .3s, text-shadow .3s; display: block; }
    .simproc-row .note { font-size: 9px; letter-spacing: .4px; color: rgba(127,180,201,.62);
      margin-top: 2px; line-height: 1.35; }
    .simproc-row.on .n { color: var(--cyan-300, #7cebff); }
    .simproc-row.on b { color: var(--cyan-100, #eafcff); text-shadow: 0 0 10px var(--a-glow, #4de8ff); }
    .simproc-bar { position: relative; height: 3px; border-radius: 2px; margin: 10px 0 2px;
      background: rgba(127,180,201,.16); overflow: hidden; }
    .simproc-bar > i { display: block; height: 100%; width: 0%; border-radius: 2px;
      background: linear-gradient(90deg, rgba(77,232,255,.25), var(--green, #58ffb1)); }
    .simproc-foot { display: flex; justify-content: space-between; margin-top: 6px;
      font-size: 8px; letter-spacing: 1.8px; color: var(--text-dim, #7fb4c9); }
    .simproc-strip {
      position: absolute; left: 18px; bottom: calc(var(--console-h, 62px) + 18px);
      display: flex; gap: 8px; align-items: center; z-index: 43; pointer-events: auto;
      padding: 7px 10px; border: 1px solid var(--a-border, rgba(77,232,255,.35));
      border-radius: 8px; background: rgba(4,16,31,.72); backdrop-filter: var(--glass-blur);
      font-family: var(--f-mono, monospace);
      opacity: 0; transform: translateY(6px);
      transition: opacity .3s var(--ease-holo, ease), transform .3s var(--ease-holo, ease);
    }
    .simproc-strip.on { opacity: 1; transform: none; }
    .simproc-strip.holo { bottom: 30px; }
    .simproc-strip button {
      font-family: var(--f-mono, monospace); font-size: 9.5px; letter-spacing: 2px;
      color: var(--cyan-200, #bff4ff); background: rgba(2,10,20,.55);
      border: 1px solid rgba(77,232,255,.28); border-radius: 4px;
      padding: 5px 10px; cursor: pointer; transition: .18s var(--ease-holo, ease);
    }
    .simproc-strip button:hover { background: rgba(77,232,255,.16); border-color: var(--cyan-400, #4de8ff); }
    .simproc-strip .lbl { font-size: 9px; letter-spacing: 2px; color: var(--cyan-300, #7cebff);
      max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      padding-right: 4px; border-right: 1px solid rgba(77,232,255,.18); }
  `;
  document.head.appendChild(styleEl);
}

let panel = null, strip = null, elTitle, elStages, elBar, elPct;
let rowEls = [];
function ensureControls() {
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "sim-process-readout";
    panel.className = "simproc-panel sim-process-readout" + (BIG_SCREEN ? " holo" : "");
    panel.innerHTML = `
      <div class="simproc-hd">
        <span class="t" id="simproc-title">MANUFACTURING LINE</span>
        <span class="s"><i></i>RUN</span>
      </div>
      <div id="simproc-stages"></div>
      <div class="simproc-bar"><i id="simproc-fill"></i></div>
      <div class="simproc-foot"><span>LINE THROUGHPUT</span><span id="simproc-pct">0%</span></div>`;
    layer.appendChild(panel);
    elTitle = panel.querySelector("#simproc-title");
    elStages = panel.querySelector("#simproc-stages");
    elBar = panel.querySelector("#simproc-fill");
    elPct = panel.querySelector("#simproc-pct");
  }
  panel.style.display = "block";
  requestAnimationFrame(() => panel.classList.add("on"));

  if (data) {
    elTitle.textContent = data.label.toUpperCase();
    elStages.innerHTML = "";
    rowEls = data.stages.map((st, i) => {
      const row = document.createElement("div");
      row.className = "simproc-row";
      row.innerHTML =
        `<span class="n">${String(i + 1).padStart(2, "0")}</span>` +
        `<div><b>${escapeHtml((st.name || "").toUpperCase())}</b>` +
        (st.note ? `<div class="note">${escapeHtml(st.note)}</div>` : "") +
        `</div>`;
      elStages.appendChild(row);
      return row;
    });
  }

  if (!strip) {
    strip = document.createElement("div");
    strip.id = "sim-process-controls";
    strip.className = "simproc-strip sim-process-controls" + (BIG_SCREEN ? " holo" : "");
    strip.innerHTML = `
      <span class="lbl" id="simproc-slabel">WET-SPINNING</span>
      <button id="simproc-speed">1.0&times;</button>
      <button id="simproc-replay">REPLAY</button>
      <button id="simproc-close">CLOSE</button>`;
    layer.appendChild(strip);
    strip.querySelector("#simproc-speed").onclick = cycleSpeed;
    strip.querySelector("#simproc-replay").onclick = replay;
    strip.querySelector("#simproc-close").onclick = clear;
  }
  strip.style.display = "flex";
  requestAnimationFrame(() => strip.classList.add("on"));
  const sl = strip.querySelector("#simproc-slabel");
  if (sl && data) sl.textContent = String(data.label).toUpperCase();
  syncSpeedBtn();
}
function hideControls() {
  panel?.classList.remove("on");
  strip?.classList.remove("on");
  if (panel) panel.style.display = "none";
  if (strip) strip.style.display = "none";
}

function markStage(i) {
  for (let k = 0; k < rowEls.length; k++) rowEls[k].classList.toggle("on", k === i);
}

const SPEEDS = [0.5, 1, 2];
function cycleSpeed() {
  const i = SPEEDS.indexOf(speed);
  speed = SPEEDS[(i + 1) % SPEEDS.length] ?? 1;
  syncSpeedBtn();
}
function syncSpeedBtn() {
  const b = strip?.querySelector("#simproc-speed");
  if (b) b.innerHTML = `${speed.toFixed(1)}&times;`;
}

let _lastPct = -1;
function updateReadouts() {
  const pct = Math.min(100, wound * 100);
  if (elBar) elBar.style.width = pct.toFixed(1) + "%";
  const rounded = Math.round(pct);
  if (elPct && rounded !== _lastPct) { _lastPct = rounded; elPct.textContent = rounded + "%"; }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

/* --------------------------------------------------------------- debug hook */
window.ProcessView = {
  show, clear, replay,
  get visible() { return root.visible; },
  get stages() { return data ? data.stages.length : 0; },

  // Uniform hand-control surface — see gestures/holo-control.js. This is a
  // running animation rather than an object, so it exposes orbit + zoom only:
  // there is no part to pull out and nothing to explode. `line` (not `root`)
  // is the content group — root carries the pedestal position.
  __manip: {
    kind: "process",
    get active() { return root.visible; },
    rotate(dx, dy) {
      line.rotation.y += dx;
      line.rotation.x = THREE.MathUtils.clamp(line.rotation.x + dy, -0.7, 0.7);
    },
    scaleBy(f) {
      const s = THREE.MathUtils.clamp((line.scale.x || 1) * f, 0.4, 2.6);
      line.scale.setScalar(s);
    },
    reset() {
      line.rotation.set(0, 0, 0);
      line.scale.setScalar(1);
    },
  },
};
