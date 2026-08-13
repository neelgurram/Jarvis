// IMPACT VISUALISER — a simulation you can SEE.
//
// "Simulate someone punching someone" produced correct numbers and NOTHING on
// screen: the server published sim.impact and no renderer listened. Asking for
// a simulation means asking to watch the thing happen and then be told the
// result — numbers alone are a calculation, not a simulation.
//
// So this plays the event out on the pedestal — a striker driving into a
// target, two bodies converging, or a body falling — freezing at contact with
// a flash whose size is driven by the REAL computed energy, then holding a
// readout of the actual figures.
//
// HONESTY: the motion is schematic, not a solved rigid-body animation. What is
// real is the DATA driving it — peak force, energy and deceleration come from
// server/impact_sim.py. Timing/impact scale are mapped from those numbers, so a
// harder hit visibly is a harder hit; nothing is invented for drama.
//
// Exposes window.ImpactView = { show, clear, replay } and the standard __manip
// surface, so hands drive it like every other projection.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, onFrame, lookTarget } from "../stage.js";
import { holoEdges, textSprite, schematicRing } from "../hologram/holo-material.js";

const CYAN = 0x4de8ff;
const HOT = 0xffb84d;
const PEDESTAL = new THREE.Vector3(0, 1.15, 0);

/* ---------------- stage plumbing ---------------- */
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

const line = new THREE.Group();   // content; rotated/scaled by hands
root.add(line);

let data = null;
let t = 0;              // seconds since the run started
let playing = false;
let labels = [];
const appear = new Spring(0, 55, 13);

/* ---------------- builders ---------------- */
function bodyMesh(h, color, opacity = 0.5) {
  const g = new THREE.Group();
  const torso = new THREE.Mesh(
    new THREE.CapsuleGeometry(h * 0.16, h * 0.5, 4, 10),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false }));
  torso.position.y = h * 0.42;
  torso.add(holoEdges(torso.geometry, color, 0.55));
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(h * 0.12, 12, 10),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacity + 0.1,
      blending: THREE.AdditiveBlending, depthWrite: false }));
  head.position.y = h * 0.82;
  g.add(torso, head);
  return g;
}

function flash() {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshBasicMaterial({ color: HOT, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false }));
  return m;
}

function clearLabels() {
  for (const l of labels) l.parent?.remove(l);
  labels = [];
}

function addLabel(text, y, size = 0.13) {
  const s = textSprite(text, size);
  s.position.set(0, y, 0);
  line.add(s);
  labels.push(s);
  return s;
}

/* ---------------- scene assembly per event kind ---------------- */
let striker = null, target = null, burst = null, ground = null;

function disposeScene() {
  for (const o of [striker, target, burst, ground]) {
    if (o) { o.parent?.remove(o); }
  }
  striker = target = burst = ground = null;
  clearLabels();
}

function build(d) {
  disposeScene();
  const kind = d.kind || "strike";

  ground = schematicRing(1.5, -0.02);
  line.add(ground);

  burst = flash();
  line.add(burst);

  if (kind === "fall") {
    striker = bodyMesh(0.9, CYAN, 0.5);
    line.add(striker);
    burst.position.set(0, 0.05, 0);
  } else if (kind === "collision") {
    striker = bodyMesh(0.85, CYAN, 0.5);
    target = bodyMesh(0.85, 0x7cebff, 0.45);
    line.add(striker, target);
    burst.position.set(0, 0.55, 0);
  } else {
    striker = bodyMesh(0.95, CYAN, 0.5);
    target = bodyMesh(0.95, 0x7cebff, 0.42);
    line.add(striker, target);
    burst.position.set(0, 0.78, 0);
  }
  layoutLabels(d);
}

function fmtRange(v, unit) {
  if (Array.isArray(v)) {
    const [a, b] = v;
    return a === b ? `${Math.round(a)} ${unit}` : `${Math.round(a)}–${Math.round(b)} ${unit}`;
  }
  return `${Math.round(v)} ${unit}`;
}

function layoutLabels(d) {
  const title = d.kind === "collision" ? "COLLISION"
    : d.kind === "fall" ? "FALL" : String(d.event || "IMPACT").toUpperCase();
  addLabel(title, 1.35, 0.17);
  const rows = [];
  if (d.energy_J != null) rows.push(`ENERGY  ${fmtRange(d.energy_J, "J")}`);
  if (d.peak_force_N != null) rows.push(`PEAK    ${fmtRange(d.peak_force_N, "N")}`);
  else if (d.avg_force_N != null) rows.push(`FORCE   ${fmtRange(d.avg_force_N, "N")}`);
  if (d.target_accel_g != null) rows.push(`TARGET  ${fmtRange(d.target_accel_g, "g")}`);
  else if (d.decel_g != null) rows.push(`DECEL   ${fmtRange(d.decel_g, "g")}`);
  if (d.impact_speed_ms != null) rows.push(`SPEED   ${d.impact_speed_ms} m/s`);
  if (d.energy_absorbed_J != null) rows.push(`ABSORB  ${Math.round(d.energy_absorbed_J)} J`);
  rows.forEach((r, i) => addLabel(r, -0.35 - i * 0.19, 0.105));
}

/* ---------------- animation ---------------- */
const CYCLE = 3.2;        // seconds per replay
const CONTACT_AT = 1.15;  // when the hit lands

/** Impact scale from the REAL energy — a harder hit looks harder. */
function energyScale(d) {
  const e = Array.isArray(d.energy_J) ? d.energy_J[1] : (d.energy_J || 100);
  return THREE.MathUtils.clamp(Math.log10(Math.max(10, e)) / 3, 0.25, 1.4);
}

function frame(dt) {
  if (!root.visible) return;
  appear.update(dt);
  line.scale.setScalar(Math.max(0.001, appear.value) * (line.userData.userScale || 1));
  if (!playing || !data) return;

  t += dt;
  if (t > CYCLE) t = 0;                      // loop the event
  const k = energyScale(data);
  const kind = data.kind || "strike";
  const hit = t >= CONTACT_AT;
  const since = t - CONTACT_AT;

  if (kind === "fall") {
    const h = 1.25;
    const fallT = Math.min(1, t / CONTACT_AT);
    striker.position.y = hit ? 0 : h * (1 - fallT * fallT);   // accelerating
    striker.scale.y = hit ? Math.max(0.55, 1 - Math.exp(-since * 6) * 0.45) : 1;
  } else if (kind === "collision") {
    const app = Math.min(1, t / CONTACT_AT);
    const sep = 1.15 * (1 - app);
    striker.position.x = -sep;
    target.position.x = sep;
    if (hit) {
      const drift = Math.min(0.5, since * 0.45);
      striker.position.x = -0.06 - drift * 0.4;
      target.position.x = 0.06 + drift;
    }
  } else {
    const app = Math.min(1, t / CONTACT_AT);
    striker.position.x = -0.95 + 0.45 * app * app;   // drive in
    target.position.x = 0.55;
    if (hit) {
      const rec = Math.exp(-since * 4);
      target.position.x = 0.55 + 0.28 * rec * k;      // knocked back
      target.rotation.z = -0.35 * rec * k;
      striker.position.x = -0.5 - 0.15 * (1 - rec);   // retract
    } else {
      target.rotation.z = 0;
    }
  }

  // contact flash, sized by real energy
  const f = hit ? Math.exp(-since * 7) : 0;
  burst.material.opacity = f * 0.75;
  burst.scale.setScalar(0.05 + f * 0.55 * k);
}
onFrame(frame);

/* ---------------- api ---------------- */
function show(payload) {
  if (!payload || typeof payload !== "object") return;
  // One thing on the pedestal at a time.
  try { window.HoloView?.close?.(); } catch {}
  try { window.DesignView?.clear?.(); } catch {}
  try { window.MolSim?.close?.(); } catch {}

  data = payload;
  build(payload);
  root.visible = true;
  line.userData.userScale = 1;
  line.rotation.set(0, 0, 0);
  appear.snap(0.01);
  appear.target = 1;
  t = 0;
  playing = true;
  lookTarget.set(0, 1.15, 0);
  // Deliberately NOT opening the hologram panel: doing so makes the library
  // viewer load its default model, which then takes the pedestal back and
  // steals hand control from the simulation the user just asked to watch.
  window.toast?.("info", "Running the simulation.");
}

function clear() {
  playing = false;
  root.visible = false;
  disposeScene();
  data = null;
}

function replay() { t = 0; playing = true; }

JBus.on("sim.impact", show);

window.ImpactView = {
  show, clear, replay,
  get visible() { return root.visible; },
  get data() { return data; },

  // Standard hand-control surface — see gestures/holo-control.js.
  __manip: {
    kind: "impact",
    get active() { return root.visible && !!data; },
    rotate(dx, dy) {
      line.rotation.y += dx;
      line.rotation.x = THREE.MathUtils.clamp(line.rotation.x + dy, -0.7, 0.7);
    },
    scaleBy(f) {
      const s = THREE.MathUtils.clamp((line.userData.userScale || 1) * f, 0.4, 2.6);
      line.userData.userScale = s;
    },
    reset() {
      line.rotation.set(0, 0, 0);
      line.userData.userScale = 1;
      replay();
    },
    setSpin(v) { playing = !!v; },
    get spin() { return playing; },
  },
};
