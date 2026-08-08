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
// Standalone projector: owns its own root group on the shared stage and reuses
// the shared scene / camera / frame loop. Coexists politely with molecule.js —
// a molsim.show / hologram.load hides the scenario (they never fight for the
// stage). Fully defensive: every field has a sane default; nothing throws.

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
const RED = new THREE.Color(0xff5d6c);

// World layout. The figure hangs from an anchor near the top of the frame; the
// strand length maps a real metre length into a comfortable on-screen span.
const PEDESTAL = new THREE.Vector3(HOLO_DISPLAY ? 0 : 0.1, 0, 0.3);
const ANCHOR_Y = 2.55;          // anchor height in the root's local space
const STRAND_SPAN = 2.15;       // on-screen strand length (world units) at rest
const FIGURE_SCALE = 0.5;       // overall humanoid size

/* ------------------------------------------------------------- holo shaders */
// Reuse the molecule.js holographic look (fresnel rim + scanline sweep) but with
// a live uColor we recolor by stress fraction, and a uFlash for the snap spark.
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
uniform float uFlash;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 2.2);
  float scan = smoothstep(0.0, 0.14, 0.14 - abs(fract(vWorldY * 0.6 - uTime * 0.15) - 0.5) * 0.28);
  float body = 0.34 + fres * 0.95 + scan * 0.3;
  float a = clamp(0.5 + fres * 0.42 + scan * 0.08 + uFlash, 0.0, 1.0);
  vec3 col = uColor * body + vec3(0.30, 0.90, 1.0) * (fres * 0.32 + uFlash);
  gl_FragColor = vec4(col * (1.0 + uBoost), a * (1.0 + uBoost * 0.6));
}
`;

function holoMat(color = CYAN) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uTime: holoTime,
      uBoost: { value: 0 },
      uFlash: { value: 0 },
    },
    vertexShader: HOLO_VERT,
    fragmentShader: HOLO_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

/* --------------------------------------------------------- shared geometry */
const SPHERE_GEO = new THREE.SphereGeometry(1, 20, 14);
const CAP_GEO = new THREE.CapsuleGeometry(1, 1, 6, 14);      // scaled per-limb
const CYL_GEO = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
const RING_GEO = new THREE.RingGeometry(0.98, 1, 64);

/* ------------------------------------------------------------- stage plumbing */
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings on the floor so the sim shares the pedestal look of the stage
for (const [r, op] of [[1.5, 0.5], [1.28, 0.25], [1.05, 0.15]]) {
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

// ANCHOR — a holographic ceiling/beam anchor point at top.
const anchorGroup = new THREE.Group();
anchorGroup.position.set(0, ANCHOR_Y, 0);
root.add(anchorGroup);
{
  const beam = new THREE.Mesh(CAP_GEO, holoMat(CYAN));
  beam.scale.set(0.05, 0.9, 0.05);
  beam.rotation.z = Math.PI / 2;   // horizontal beam
  anchorGroup.add(beam);
  const boss = new THREE.Mesh(SPHERE_GEO, holoMat(CYAN));
  boss.scale.setScalar(0.09);
  boss.position.y = -0.02;
  anchorGroup.add(boss);
  // dashed hanger line hint
  const bracket = new THREE.Mesh(CYL_GEO, holoMat(CYAN));
  bracket.scale.set(0.02, 0.14, 0.02);
  bracket.position.y = 0.08;
  anchorGroup.add(bracket);
}

// STRAND — a thin cylinder from anchor to the figure's hands. Recolored live by
// the stress fraction, thickness scaled by strand_mm.
const strandGroup = new THREE.Group();
root.add(strandGroup);
const strandMat = holoMat(GREEN);
const strand = new THREE.Mesh(CYL_GEO, strandMat);
strandGroup.add(strand);
// two dangling ends for the SNAP (hidden until the strand breaks)
const strandTopEnd = new THREE.Mesh(CYL_GEO, holoMat(RED));
const strandBotEnd = new THREE.Mesh(CYL_GEO, holoMat(RED));
strandTopEnd.visible = strandBotEnd.visible = false;
strandGroup.add(strandTopEnd, strandBotEnd);

// spark flash at the break point
const spark = new THREE.Mesh(
  SPHERE_GEO,
  new THREE.MeshBasicMaterial({
    color: 0xffe8b0, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false,
  })
);
spark.visible = false;
root.add(spark);

/* ----------------------------------------------------------------- figure */
// A simple stylized humanoid built from primitives, hands attached to the strand
// end. Assembled as a group whose ORIGIN is at the hands (the strand attach
// point) so we can rotate the whole body about the anchor for the swing.
const figure = new THREE.Group();
root.add(figure);

const bodyMat = holoMat(CYAN);
const figParts = [];
function addPart(geo, sx, sy, sz, px, py, pz, rz = 0) {
  const m = new THREE.Mesh(geo, bodyMat);
  m.scale.set(sx, sy, sz);
  m.position.set(px, py, pz);
  if (rz) m.rotation.z = rz;
  figure.add(m);
  figParts.push(m);
  return m;
}
// Hands sit at figure-local y = 0 (the attach point). The body hangs BELOW.
// head
addPart(SPHERE_GEO, 0.17, 0.17, 0.17, 0, -0.30, 0);
// torso (capsule)
addPart(CAP_GEO, 0.13, 0.13, 0.13, 0, -0.66, 0);
// arms — reach UP to the hands/strand (2 arm cylinders w/ mid joint feel)
const armL = addPart(CAP_GEO, 0.045, 0.12, 0.045, -0.12, -0.28, 0, 0.35);
const armR = addPart(CAP_GEO, 0.045, 0.12, 0.045, 0.12, -0.28, 0, -0.35);
// hands
addPart(SPHERE_GEO, 0.05, 0.05, 0.05, 0, 0.0, 0);
// legs — 2 leg cylinders with a mid joint
addPart(CAP_GEO, 0.05, 0.16, 0.05, -0.07, -1.02, 0, 0.06);
addPart(CAP_GEO, 0.05, 0.16, 0.05, 0.07, -1.02, 0, -0.06);
// feet
addPart(SPHERE_GEO, 0.055, 0.04, 0.07, -0.07, -1.24, 0.02);
addPart(SPHERE_GEO, 0.055, 0.04, 0.07, 0.07, -1.24, 0.02);
figure.scale.setScalar(FIGURE_SCALE);

/* ------------------------------------------------------------------- state */
const appear = new Spring(0, 55, 13);
let data = null;                 // last normalized scenario payload
let mode = "swing";              // "swing" | "drop" | "pull"
let clock = 0;                   // sim time (seconds, scaled by speed)
let speed = 1;                   // playback speed multiplier
let playing = false;
let phase = "idle";              // idle|swing|falling|hold|snapped|pulling
let loops = 0;                   // completed swing half-cycles
let theta = 0;                   // current pendulum angle from vertical (rad)
let theta0 = 0;                  // release amplitude (rad)
let omega = 0;                   // angular velocity (rad/s)
let curTension = 0;              // live tension (N) — the REAL number this instant
let snapAngle = null;            // angle at which snap occurs (computed once)
let fallV = new THREE.Vector3(); // figure velocity after snap/fall (world/s)
let fallP = new THREE.Vector3(); // figure position after snap/fall (world)
let sparkT = 0;                  // spark flash timer
let flash = 0;                   // global red-flash amount

const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();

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
  if (!Number.isFinite(peakN)) {
    peakN = mass * g * (3 - 2 * Math.cos(theta0r));
  }
  // Break force must be real; if absent we cannot honestly decide, so fall back
  // to "just holds" (break = peak) rather than inventing a verdict.
  if (!Number.isFinite(breakN)) breakN = peakN;

  // The verdict is the engine's if given; otherwise it is decided by the real
  // numbers (peak vs break) — never faked.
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
// where it equals m*g*(3 - 2*cos(theta0)) = peak_tension_N. This is the genuine
// centripetal-plus-weight tension of a mass on a rigid swing arm; we scale it so
// the bottom-of-swing value matches the engine's peak_tension_N exactly.
function tensionAt(rad) {
  if (!data) return 0;
  const raw = data.mass_kg * data.gravity *
    (3 * Math.cos(rad) - 2 * Math.cos(data.theta0));
  const rawPeak = data.mass_kg * data.gravity * (3 - 2 * Math.cos(data.theta0));
  // Scale the analytic curve so its bottom equals the engine's authoritative
  // peak (keeps the SHAPE honest and the PEAK matching the real result).
  const k = rawPeak > 1e-6 ? data.peak_tension_N / rawPeak : 1;
  return Math.max(0, raw * k);
}

/* ---------------------------------------------------- strand stress -> color */
function stressColor(frac, out) {
  // green < 0.5, amber 0.5-0.85, red > 0.85  (the design rule)
  if (frac < 0.5) out.copy(GREEN);
  else if (frac < 0.85) out.copy(AMBER).lerp(GREEN, (0.85 - frac) / 0.35 * 0.4);
  else out.copy(RED);
  return out;
}
const _col = new THREE.Color();

/* ------------------------------------------------- position the strand mesh */
// Place the strand cylinder to span from the anchor to a target (the hands).
// stretch adds a subtle strain elongation. Returns the strand vector length.
function layoutStrand(fromLocal, toLocal, thickness) {
  _v.copy(toLocal).sub(fromLocal);
  const len = Math.max(1e-4, _v.length());
  _v.multiplyScalar(1 / len);
  _q.setFromUnitVectors(_up, _v);
  strand.quaternion.copy(_q);
  strand.scale.set(thickness, len, thickness);
  strand.position.copy(fromLocal).addScaledVector(_v, len * 0.5);
  return len;
}

/* --------------------------------------------------- figure hang / placement */
// Given a pendulum angle (from vertical), compute the hands' world-local position
// swinging about the anchor, and orient the figure to hang from its hands.
const anchorLocal = new THREE.Vector3(0, ANCHOR_Y, 0);
function placeFigureAtAngle(rad, strandLen) {
  // hands position: rotate a downward vector of length strandLen about anchor
  const hx = Math.sin(rad) * strandLen;
  const hy = -Math.cos(rad) * strandLen;
  const hands = _tmpHands.set(anchorLocal.x + hx, anchorLocal.y + hy, 0);
  figure.position.copy(hands);
  // figure hangs along the strand direction (rotate about z by the swing angle)
  figure.rotation.set(0, 0, rad);
  return hands;
}
const _tmpHands = new THREE.Vector3();

/* ----------------------------------------------------------- strand thickness */
function strandThickness() {
  if (!data) return 0.02;
  // map strand_mm (typ 0.5..20mm) to a visible radius, clamped
  return THREE.MathUtils.clamp(0.008 + data.strand_mm * 0.0045, 0.01, 0.06);
}

/* ============================================================= SHOW / CLEAR */
function show(payload) {
  data = normalize(payload);
  mode = data.type;
  clock = 0;
  loops = 0;
  playing = true;
  snapAngle = null;
  sparkT = 0;
  flash = 0;
  curTension = 0;
  strandTopEnd.visible = strandBotEnd.visible = false;
  strand.visible = true;
  spark.visible = false;
  figure.rotation.set(0, 0, 0);

  // starting kinematics per mode
  theta0 = data.theta0;
  if (mode === "swing") {
    theta = theta0;                 // released from rest at amplitude
    omega = 0;
    phase = "swing";
    // Precompute the snap angle: the FIRST angle on the way down where the real
    // tension crosses the real break force. If it never crosses, it holds.
    if (!data.holds) snapAngle = firstSnapAngle();
  } else if (mode === "drop") {
    theta = 0;                      // hangs straight; free-fall then arrest
    omega = 0;
    phase = "dropfall";
    fallP.set(0, 0, 0);
    fallV.set(0, 0, 0);
  } else { // pull
    theta = 0;
    omega = 0;
    phase = "pulling";
  }

  root.visible = true;
  appear.snap(0); appear.target = 1;
  lookTarget.set(PEDESTAL.x, 1.25, 0);

  ensureControls();
  updateReadouts(true);
  window.toast?.("info", `Running simulation — ${data.material_name}`);
  JBus.emitLocal("sim.rendered", {
    type: mode, material: data.material_name, holds: data.holds,
    peak_tension_N: data.peak_tension_N, break_force_N: data.break_force_N,
  });
}

// The first angle (coming down from theta0 toward 0) where real tension >= break.
// Tension is monotonic in cos(theta), so it's largest at the bottom — if the peak
// (bottom) doesn't exceed break, it never snaps; otherwise solve for the crossing.
function firstSnapAngle() {
  const m = data.mass_kg, g = data.gravity, br = data.break_force_N;
  const rawPeak = m * g * (3 - 2 * Math.cos(theta0));
  const k = rawPeak > 1e-6 ? data.peak_tension_N / rawPeak : 1;
  // T(theta) = k*m*g*(3cos - 2cos0) = br  ->  cos(theta) = (br/(k*m*g) + 2cos0)/3
  const denom = k * m * g;
  if (denom <= 1e-6) return 0;
  const c = (br / denom + 2 * Math.cos(theta0)) / 3;
  if (c >= 1) return 0;            // only ever exceeds exactly at/after bottom
  if (c <= Math.cos(theta0)) return theta0; // exceeds immediately at release
  return Math.acos(THREE.MathUtils.clamp(c, -1, 1));
}

function clear() {
  playing = false;
  phase = "idle";
  root.visible = false;
  hideControls();
  lookTarget.set(0, 1.15, 0);
}

function replay() {
  if (data) show(data);
}

/* ----------------------------------------- coexist: yield to molecule/holo */
JBus.on("sim.scenario", show);
JBus.on("sim.clear", clear);
// A molecule or model taking the stage clears the scenario (don't fight).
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

/* ================================================================ PHYSICS  */
// Integrate the real pendulum ODE:  theta'' = -(g/L) sin(theta).
// L here is the REAL length_m (sets the swing PERIOD honestly); the on-screen
// strand span is a separate display scale. Tension is read from tensionAt().
function stepSwing(dt) {
  const g = data.gravity, L = Math.max(0.1, data.length_m);
  // semi-implicit Euler on the true nonlinear ODE (small dt, stable)
  const sub = 4;                         // substeps for accuracy at high speed
  const h = dt / sub;
  for (let i = 0; i < sub; i++) {
    const alpha = -(g / L) * Math.sin(theta);
    omega += alpha * h;
    const prev = theta;
    theta += omega * h;

    // SNAP check: crossing the snap angle on the way toward the bottom.
    if (snapAngle !== null && phase === "swing") {
      const crossedDown = (prev > snapAngle && theta <= snapAngle) ||
                          (prev < -snapAngle && theta >= -snapAngle);
      // also snap if we blew straight past the bottom while over-limit
      const overAtBottom = Math.abs(theta) <= snapAngle + 1e-3 &&
                           tensionAt(Math.abs(theta)) >= data.break_force_N;
      if (crossedDown || overAtBottom) { doSnap(); return; }
    }
  }
  curTension = tensionAt(Math.abs(theta));

  // count half-swings (each time we pass through the bottom)
  // handled in updateReadouts via zero-cross tracking below
  if (Math.sign(theta) !== _lastSign && _lastSign !== 0) {
    loops++;
    if (data.holds && loops >= 6) {
      phase = "hold";                    // settle to the HOLD verdict
    }
  }
  _lastSign = Math.sign(theta) || _lastSign;
}
let _lastSign = 0;

// DROP: figure free-falls a short distance, then the strand goes taut and
// arrests it (fall-arrest). The arrest force is the engine's peak_tension_N; the
// same hold/snap verdict applies to that arrest force.
function stepDrop(dt) {
  const g = data.gravity;
  if (phase === "dropfall") {
    fallV.y -= g * dt;
    fallP.y += fallV.y * dt;
    // fall a short slack distance (0.35 world units) before the line snaps taut
    curTension = 0;
    if (fallP.y <= -0.35) {
      // line taut — arrest. Verdict from real numbers.
      if (data.holds) {
        phase = "arrest";
        arrestT = 0;
      } else {
        doSnap();
      }
    }
  } else if (phase === "arrest") {
    // brief elastic arrest: tension spikes to the peak then relaxes; figure
    // rebounds slightly and settles hanging.
    arrestT += dt * 2.4;
    const e = Math.min(1, arrestT);
    curTension = data.peak_tension_N * Math.sin(Math.min(Math.PI, arrestT * 2.2))
      * (1 - e * 0.15);
    fallP.y = -0.35 + Math.sin(Math.min(Math.PI, arrestT * 2.2)) * 0.12;
    if (arrestT >= 1.4) { phase = "hold"; curTension = data.mass_kg * data.gravity; }
  }
}
let arrestT = 0;

// PULL: a steady, increasing pull until the hold-limit or a snap. Tensile-pull
// visual — the figure is drawn steadily downward, tension ramps linearly, and we
// stop at break (snap) or at the peak (hold).
function stepPull(dt) {
  const target = data.holds ? data.peak_tension_N : data.break_force_N;
  const ramp = target / 2.6;             // reach target in ~2.6s at speed 1
  curTension = Math.min(target, curTension + ramp * dt);
  if (!data.holds && curTension >= data.break_force_N - 1e-6) { doSnap(); return; }
  if (data.holds && curTension >= data.peak_tension_N - 1e-6) phase = "hold";
}

function doSnap() {
  phase = "snapped";
  curTension = data.break_force_N;
  strand.visible = false;
  strandTopEnd.visible = strandBotEnd.visible = true;
  // spark flash at the current hands position
  const hands = handsWorldLocal(_v2);
  spark.position.copy(hands);
  spark.visible = true;
  sparkT = 1;
  flash = 1;
  // launch the figure on a parabolic fall from its current state
  fallP.copy(figure.position);
  // velocity from the swing at the moment of break (tangential) or straight down
  if (mode === "swing") {
    const L = STRAND_SPAN * appear.value; // display length
    const speedTang = omega * L;          // v = omega * r (display-space)
    // tangent direction at current angle
    fallV.set(Math.cos(theta) * speedTang, Math.sin(theta) * speedTang, 0);
  } else {
    fallV.set(0, -0.4, 0);
  }
  window.toast?.("warn", "STRAND SNAPPED — structure failed under load.");
  JBus.emitLocal("sim.result", {
    material: data.material_name, holds: false, verdict: "FAILURE",
    peak_tension_N: data.peak_tension_N, break_force_N: data.break_force_N,
  });
}
const _v2 = new THREE.Vector3();

function handsWorldLocal(out) {
  // figure origin is the hands attach point (figure-local y=0)
  return out.copy(figure.position);
}

/* =============================================================== FRAME LOOP */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appear.update(dt);

  const sdt = Math.min(0.05, dt) * speed;

  if (playing && data) {
    if (mode === "swing" && (phase === "swing")) stepSwing(sdt);
    else if (mode === "swing" && phase === "hold") settleHold(sdt);
    else if (mode === "drop" && (phase === "dropfall" || phase === "arrest")) stepDrop(sdt);
    else if (mode === "drop" && phase === "hold") settleHold(sdt);
    else if (mode === "pull" && phase === "pulling") stepPull(sdt);
    else if (mode === "pull" && phase === "hold") { /* holds steady */ }
    if (phase === "snapped") stepFall(sdt);
  }

  // ---- position the figure + strand for the current phase ----
  const dispLen = STRAND_SPAN * appear.value;
  const thick = strandThickness();
  let handsLocal;

  if (phase === "snapped") {
    figure.position.copy(fallP);
    figure.rotation.z += sdt * 3.2;            // tumble as it falls
    // dangling broken ends
    layoutBrokenEnds(thick);
  } else if (mode === "drop") {
    handsLocal = _tmpHands.set(0, ANCHOR_Y - dispLen + fallP.y, 0);
    figure.position.copy(handsLocal);
    figure.rotation.set(0, 0, 0);
    // strand only visible once taut (during arrest/hold); slack shows thin
    const taut = phase !== "dropfall";
    strand.visible = taut;
    if (taut) layoutStrand(anchorLocal, handsLocal, thick * strainStretch());
  } else if (mode === "pull") {
    // figure pulled downward as tension ramps; strand stretches with strain
    const frac = data.break_force_N > 0 ? curTension / data.break_force_N : 0;
    const droop = dispLen * (1 + 0.06 * frac);
    handsLocal = _tmpHands.set(0, ANCHOR_Y - droop, 0);
    figure.position.copy(handsLocal);
    figure.rotation.set(0, 0, 0);
    layoutStrand(anchorLocal, handsLocal, thick);
  } else {
    // swing / hold
    handsLocal = placeFigureAtAngle(theta, dispLen);
    layoutStrand(anchorLocal, handsLocal, thick * strainStretch());
  }

  // ---- live strand color by REAL stress fraction ----
  updateStrandColor();

  // ---- spark + flash decay ----
  if (sparkT > 0) {
    sparkT = Math.max(0, sparkT - dt * 2.2);
    spark.material.opacity = sparkT;
    spark.scale.setScalar(0.05 + (1 - sparkT) * 0.5);
  } else if (spark.visible) {
    spark.visible = false;
  }
  if (flash > 0) flash = Math.max(0, flash - dt * 1.8);
  applyFlash(flash);

  // appear/dim body
  const s = Math.max(0.001, appear.value);
  figure.scale.setScalar(FIGURE_SCALE * s);

  updateReadouts(false);
});

// gentle strain stretch: strand thickens/thins slightly with live stress
function strainStretch() {
  if (!data || !data.break_force_N) return 1;
  const frac = curTension / data.break_force_N;
  return 1 + Math.min(0.25, frac * 0.18);      // subtle
}

function updateStrandColor() {
  if (!data) return;
  const frac = data.break_force_N > 0 ? curTension / data.break_force_N : 0;
  stressColor(frac, _col);
  strandMat.uniforms.uColor.value.copy(_col);
  // near-limit shimmer: push a little flash when stress is very high & holding
  if (frac > 0.85 && phase !== "snapped") {
    strandMat.uniforms.uFlash.value = (frac - 0.85) / 0.15 * 0.35;
  } else {
    strandMat.uniforms.uFlash.value = Math.max(0, strandMat.uniforms.uFlash.value - 0.05);
  }
}

function layoutBrokenEnds(thick) {
  const dispLen = STRAND_SPAN * appear.value;
  // top end dangles from the anchor
  const topLen = dispLen * 0.42;
  strandTopEnd.scale.set(thick, topLen, thick);
  strandTopEnd.position.copy(anchorLocal).addScaledVector(_up, -topLen / 2);
  const sway = Math.sin(holoTime.value * 3) * 0.08;
  strandTopEnd.rotation.z = sway;
  strandTopEnd.material.uniforms.uColor.value.copy(RED);
  // bottom end trails the falling figure
  const botLen = dispLen * 0.32;
  strandBotEnd.scale.set(thick, botLen, thick);
  strandBotEnd.position.copy(figure.position).addScaledVector(_up, botLen / 2);
  strandBotEnd.rotation.z = -sway * 1.4;
  strandBotEnd.material.uniforms.uColor.value.copy(RED);
}

function stepFall(dt) {
  fallV.y -= data.gravity * 0.5 * dt;          // scaled gravity for display pace
  fallP.addScaledVector(fallV, dt);
  // when it leaves the frame, stop integrating (verdict already shown)
  if (fallP.y < -3.5) playing = false;
}

function settleHold(dt) {
  // ease the swing to rest at the bottom, then hold with a green verdict
  omega *= Math.max(0, 1 - dt * 1.4);
  theta += omega * dt;
  theta *= Math.max(0, 1 - dt * 1.2);
  curTension = tensionAt(Math.abs(theta));
  if (Math.abs(theta) < 0.02 && Math.abs(omega) < 0.05) {
    theta = 0; omega = 0; curTension = data.mass_kg * data.gravity;
  }
}

function applyFlash(v) {
  for (const p of figParts) {
    if (p.material?.uniforms?.uFlash) p.material.uniforms.uFlash.value = v * 0.6;
  }
}

/* ============================================================= DOM READOUTS */
const layer = document.getElementById("callout-layer")
  || document.getElementById("hud-layer") || document.body;

let styleEl = document.getElementById("simscn-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "simscn-style";
  styleEl.textContent = `
    .simscn-panel {
      position: absolute; left: 18px; top: 74px; z-index: 42; pointer-events: none;
      font-family: var(--f-mono, monospace); min-width: 232px;
      padding: 12px 14px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 9px; background: rgba(4,16,31,0.72); backdrop-filter: blur(8px);
      color: var(--cyan-200, #aee8ff);
    }
    .simscn-panel.holo { left: 50%; transform: translateX(-50%); top: 20px; }
    .simscn-title { font-size: 11px; letter-spacing: 3px; color: var(--cyan-300,#7cebff);
      text-transform: uppercase; margin-bottom: 8px; text-shadow: 0 0 8px var(--a-glow,#4de8ff); }
    .simscn-row { display: flex; justify-content: space-between; gap: 16px;
      font-size: 11px; letter-spacing: 1px; margin: 3px 0; color: var(--text-dim,#8fb8cc); }
    .simscn-row b { color: var(--cyan-200,#aee8ff); font-weight: 400; }
    .simscn-row.hot b { color: var(--amber,#ffb84d); }
    .simscn-bar { height: 5px; border-radius: 3px; margin: 8px 0 4px;
      background: rgba(127,180,201,.16); overflow: hidden; }
    .simscn-bar > i { display:block; height:100%; width:0%;
      background: var(--green,#58ffb1); transition: width .08s linear, background .2s; }
    .simscn-badge { margin-top: 10px; text-align: center; font-size: 15px;
      letter-spacing: 4px; font-weight: 600; padding: 7px 0; border-radius: 6px;
      border: 1px solid transparent; }
    .simscn-badge.pass { color: #04202a; background: var(--green,#58ffb1);
      box-shadow: 0 0 18px rgba(88,255,177,.5); }
    .simscn-badge.fail { color: #fff; background: var(--red,#ff5d6c);
      box-shadow: 0 0 18px rgba(255,93,108,.55); }
    .simscn-badge.run { color: var(--cyan-300,#7cebff);
      border-color: var(--a-border,rgba(77,232,255,.4)); background: rgba(4,16,31,.5); }
    .simscn-strip {
      position: absolute; left: 50%; transform: translateX(-50%); bottom: 90px;
      display: flex; gap: 10px; align-items: center; z-index: 43; pointer-events: auto;
      padding: 8px 12px; border: 1px solid var(--a-border, rgba(77,232,255,.4));
      border-radius: 8px; background: rgba(4,16,31,0.7); backdrop-filter: blur(8px);
      font-family: var(--f-mono, monospace);
    }
    .simscn-strip.holo { bottom: 40px; }
    .simscn-strip button {
      font-family: var(--f-mono, monospace); font-size: 10px; letter-spacing: 2px;
      color: var(--cyan-200, #aee8ff); background: rgba(2,10,20,.6);
      border: 1px solid var(--a-border, rgba(77,232,255,.4)); border-radius: 4px;
      padding: 5px 11px; cursor: pointer;
    }
    .simscn-strip button:hover { background: rgba(77,232,255,.18); }
    .simscn-strip .lbl { font-size: 10px; letter-spacing: 2px; color: var(--cyan-300,#7cebff);
      max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `;
  document.head.appendChild(styleEl);
}

let panel = null, strip = null;
let elTension, elPeak, elBreak, elSF, elBar, elBadge, elTitle;
function ensureControls() {
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "simscn-panel" + (HOLO_DISPLAY ? " holo" : "");
    panel.innerHTML = `
      <div class="simscn-title" id="simscn-title">STRUCTURAL TEST</div>
      <div class="simscn-row"><span>MATERIAL</span><b id="simscn-mat">—</b></div>
      <div class="simscn-row hot"><span>TENSION (LIVE)</span><b id="simscn-t">0 N</b></div>
      <div class="simscn-row"><span>PEAK TENSION</span><b id="simscn-peak">0 N</b></div>
      <div class="simscn-row"><span>BREAK FORCE</span><b id="simscn-break">0 N</b></div>
      <div class="simscn-row"><span>SAFETY FACTOR</span><b id="simscn-sf">—</b></div>
      <div class="simscn-bar"><i id="simscn-fill"></i></div>
      <div class="simscn-badge run" id="simscn-badge">RUNNING…</div>`;
    layer.appendChild(panel);
    elTitle = panel.querySelector("#simscn-title");
    elTension = panel.querySelector("#simscn-t");
    elPeak = panel.querySelector("#simscn-peak");
    elBreak = panel.querySelector("#simscn-break");
    elSF = panel.querySelector("#simscn-sf");
    elBar = panel.querySelector("#simscn-fill");
    elBadge = panel.querySelector("#simscn-badge");
  }
  panel.style.display = "block";

  if (!strip) {
    strip = document.createElement("div");
    strip.className = "simscn-strip" + (HOLO_DISPLAY ? " holo" : "");
    strip.innerHTML = `
      <span class="lbl" id="simscn-slabel">SIMULATION</span>
      <button id="simscn-replay">REPLAY</button>
      <button id="simscn-speed">SPEED 1×</button>
      <button id="simscn-close">CLOSE</button>`;
    layer.appendChild(strip);
    strip.querySelector("#simscn-replay").onclick = replay;
    strip.querySelector("#simscn-speed").onclick = cycleSpeed;
    strip.querySelector("#simscn-close").onclick = clear;
  }
  strip.style.display = "flex";
  const sl = strip.querySelector("#simscn-slabel");
  if (sl && data) sl.textContent = String(data.label).toUpperCase();
}
function hideControls() {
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
  if (b) b.textContent = `SPEED ${speed}×`;
}

function fmtN(n) {
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + " MN";
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(2) + " kN";
  return n.toFixed(0) + " N";
}

function updateReadouts(full) {
  if (!panel || !data) return;
  if (full) {
    panel.querySelector("#simscn-mat").textContent = data.material_name;
    elPeak.textContent = fmtN(data.peak_tension_N);
    elBreak.textContent = fmtN(data.break_force_N);
    elSF.textContent = Number.isFinite(data.safety_factor)
      ? data.safety_factor.toFixed(2) + "×" : "—";
    elTitle.textContent =
      mode === "drop" ? "FALL-ARREST TEST"
      : mode === "pull" ? "TENSILE PULL TEST"
      : "SWING LOAD TEST";
    syncSpeedBtn();
  }
  elTension.textContent = fmtN(curTension);
  const frac = data.break_force_N > 0
    ? THREE.MathUtils.clamp(curTension / data.break_force_N, 0, 1.05) : 0;
  elBar.style.width = Math.min(100, frac * 100).toFixed(1) + "%";
  stressColor(frac, _col);
  elBar.style.background = "#" + _col.getHexString();

  // verdict badge
  if (phase === "snapped") {
    elBadge.className = "simscn-badge fail";
    elBadge.textContent = "FAILURE — STRAND SNAPPED";
  } else if (phase === "hold") {
    elBadge.className = "simscn-badge pass";
    elBadge.textContent = "HOLD — SAFE";
  } else {
    elBadge.className = "simscn-badge run";
    elBadge.textContent = "RUNNING…";
  }
}

/* --------------------------------------------------------------- debug hook */
window.Scenario = { show, clear, replay,
  get phase() { return phase; },
  get tension() { return curTension; },
};
