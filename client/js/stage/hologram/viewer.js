// Hologram viewer (Phases 11-14) — the pedestal lives ON the stage; the
// "HOLOGRAM" panel is a compact control card. Voice: "show me a <object>"
// fires hologram.load via the server intent switchboard. Phase 14 adds the
// Tony-Stark camera work: "focus on the crankshaft" glides the part to the
// pedestal focal point, dims the rest to 30%, and lets you drag parts around
// in the camera plane (see focus-rig.js).
import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring, SpringVec3 } from "../../core/spring.js";
import { scene, camera, renderer, onFrame, raycast, lookTarget } from "../stage.js";
import { holoTime, setBoost } from "./holo-material.js";
import { Exploder } from "./explode.js";
import { FocusRig } from "./focus-rig.js";
import { setRenderMode } from "./gltf-models.js";
import { MODELS, loadAllModels, MODEL_IDS } from "./registry.js";
import * as labels from "./labels.js";

/* ---------- pedestal ---------- */
// Main screen: right-of-center beside the conversation. Projection screen
// (/hologram): dead center — the hologram IS the screen.
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
const PEDESTAL = HOLO_DISPLAY
  ? new THREE.Vector3(0, 0, 0.5)
  : new THREE.Vector3(1.75, 0, 0.2);
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings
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

// rising light motes
const MOTES = 90;
const moteGeo = new THREE.BufferGeometry();
const motePos = new Float32Array(MOTES * 3);
for (let i = 0; i < MOTES; i++) {
  const a = Math.random() * Math.PI * 2, r = Math.random() * 1.35;
  motePos.set([Math.cos(a) * r, Math.random() * 2.6, Math.sin(a) * r], i * 3);
}
moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
// The rise runs on the GPU. It used to be a CPU loop rewriting 270 floats and
// flagging the whole attribute for re-upload EVERY frame, for a decorative
// effect — pure per-frame cost that bought nothing.
const moteMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 } },
  vertexShader: /* glsl */ `
    attribute float aRate;
    uniform float uTime;
    varying float vA;
    void main() {
      vec3 p = position;
      p.y = mod(p.y + uTime * aRate, 2.7);
      vA = smoothstep(0.0, 0.4, p.y) * (1.0 - smoothstep(1.9, 2.7, p.y));
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_PointSize = 4.0 / max(-mv.z, 0.5) * 6.0;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying float vA;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      gl_FragColor = vec4(vec3(0.30, 0.91, 1.0), (1.0 - d * 2.0) * vA * 0.5);
    }`,
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
});
const moteRate = new Float32Array(MOTES);
for (let i = 0; i < MOTES; i++) moteRate[i] = 0.25 + (i % 5) * 0.06;
moteGeo.setAttribute("aRate", new THREE.BufferAttribute(moteRate, 1));
const motes = new THREE.Points(moteGeo, moteMat);
root.add(motes);

// model mount
const MOUNT_HOME = new THREE.Vector3(0, 1.3, 0); // pedestal focal point (root space)
const mount = new THREE.Group();
mount.position.copy(MOUNT_HOME);
root.add(mount);

/* ---------- solid-mode light rig (Phase 27: realistic GLB render) ----------
   Every holo material is unlit; real PBR materials need photons. Key + fill
   + cyan rim aimed at the pedestal focal point, visible ONLY while a
   solid-mode model is projected — the schematic look stays untouched. */
const lightRig = new THREE.Group();
lightRig.visible = false;
{
  const key = new THREE.DirectionalLight(0xffffff, 2.6);
  key.position.set(2.2, 3.6, 2.8);
  const fill = new THREE.DirectionalLight(0xbfe4ff, 1.1);
  fill.position.set(-2.6, 1.6, 1.2);
  const back = new THREE.DirectionalLight(0x4de8ff, 2.2);
  back.position.set(-1.2, 2.8, -2.8);
  for (const l of [key, fill, back]) {
    l.target.position.copy(MOUNT_HOME);
    lightRig.add(l, l.target);
  }
  lightRig.add(new THREE.AmbientLight(0x8fb8cc, 0.55));
}
root.add(lightRig);

// Tiny PMREM "studio" environment so metallic PBR (the Mark 85) reflects
// something instead of rendering black. Built lazily, once, only if a solid
// model ever shows; scene.environment only affects lit materials, and the
// stage has none outside solid mode.
let studioEnv = null;
function ensureStudioEnv() {
  if (studioEnv !== null) return studioEnv;
  try {
    const pm = new THREE.PMREMGenerator(renderer);
    const env = new THREE.Scene();
    const card = (hex, intensity, w, h, x, y, z) => {
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(hex).multiplyScalar(intensity),
          side: THREE.DoubleSide,
        })
      );
      mesh.position.set(x, y, z);
      mesh.lookAt(0, 0, 0);
      env.add(mesh);
    };
    card(0xffffff, 4.0, 4, 3, 3, 4, 3);    // warm key card
    card(0x9fd4ff, 1.6, 5, 3, -4, 2, 1);   // cool fill card
    card(0x4de8ff, 2.2, 4, 2, 0, 3, -4);   // cyan rim card
    card(0x0b1420, 1.0, 10, 10, 0, -5, 0); // dark floor
    studioEnv = pm.fromScene(env, 0.04).texture;
    pm.dispose();
  } catch (e) {
    console.info("[hologram] studio env unavailable", e?.message);
    studioEnv = false; // don't retry every load
  }
  return studioEnv;
}

function setSolidLighting(on) {
  lightRig.visible = !!on;
  scene.environment = on ? ensureStudioEnv() || null : null;
}

/* ---------- state ---------- */
const exploder = new Exploder();
const rig = new FocusRig({ mount, mountHome: MOUNT_HOME, exploder, camera });
const scaleSpring = new Spring(1, 60, 14);
// Snappier, and deliberately under-damped so it overshoots a touch and
// settles. At 55/13 it took ~0.6s to do nothing but scale up uniformly,
// which is what made an arrival feel sluggish rather than projected.
const appearSpring = new Spring(0, 170, 17);

// SPIN-UP. Every model animation is written as `rotation += dt * rate`, so a
// turbine was at full 6.2 rad/s on its first frame and stopped dead on close.
// Machines do not do that, and starting at line speed is most of what read as
// robotic. Scaling the dt handed to animate() ramps every rate-based motion in
// all fifteen models at once, with no model changes: they run up to speed as
// they materialise and coast down as they leave.
const spinUp = new Spring(0, 22, 8.5);
let modelClock = 0;
// verification handle, same convention as window.JBus
window.__holo = { spinUp, appearSpring, get closing() { return closing; } };
let current = null;        // { id, name, group, animate }
let spin = true;
let frozen = false;
let hovered = null;
let selected = null;
let highlighted = [];      // group-highlight set (dim-the-rest, boost these)
let focusState = null;     // { scale, spin } captured at focus time, restored on unfocus
let modelsReady = loadAllModels();

// Phase 27 state — viewport-fitting expand, selective part expand, focus zoom.
let preExplodeScale = null;          // scaleSpring.target before the expand
const partedOut = new Map();         // cluster leader mesh -> [cluster meshes]
let spinBeforePartOut = null;        // spin flag to restore when all collapse
const focusScaleSpring = new Spring(1, 55, 13); // focused part grows 1.15x
let focusScaleMesh = null;
const focusBaseScale = new THREE.Vector3(1, 1, 1);
const _tRight = new THREE.Vector3();
const _tFwd = new THREE.Vector3();
const _tDelta = new THREE.Vector3();
const _tFit = new THREE.Vector3();

/* ---------- voice-edit layers (Phase 26: natural-language editing) ----------
   Three spring-driven layers composed over the exploder/rig each frame:
   - partRots:  mesh -> { base, spring }  part rotation about its own center
   - hideStates: mesh -> { spring, records }  fade to 5% / restore (never removed)
   - modelRot:  whole-model rotation deltas applied incrementally so they
     compose with the ambient spin and pointer orbiting                       */
const partRots = new Map();
const hideStates = new Map();
const modelRot = {
  x: new Spring(0, 55, 13), y: new Spring(0, 55, 13), z: new Spring(0, 55, 13),
  last: { x: 0, y: 0, z: 0 },
};

function snapModelRot() {
  for (const a of ["x", "y", "z"]) {
    modelRot[a].snap(0);
    modelRot.last[a] = 0;
  }
}

/* ---------- load / close ---------- */
// What the user last ASKED for, set synchronously. `current` is only set after
// the model registry resolves, so anything that tested `current` to decide
// whether a projection was wanted raced a load that was already in flight and
// stamped its own default over the requested object. Ask beats arrival.
let requested = null;

// How long a manual panel open waits before falling back to a default model.
// Long enough that a load already in flight always beats it, short enough that
// an empty pedestal never looks broken.
const DEFAULT_GRACE_MS = 900;
let defaultTimer = 0;

async function load(id, opts = {}) {
  requested = id;
  clearTimeout(defaultTimer);
  await modelsReady;
  if (requested !== id) return;   // superseded while we waited

  const def = MODELS.get(id);
  if (!def) {
    window.toast?.("warn", `No hologram model for "${id}" yet.`);
    return;
  }
  clearModel();
  const built = def.build(opts);
  current = { id, name: def.name, group: built.group, animate: built.animate };
  mount.add(built.group);
  exploder.prepare(built.group);
  setSolidLighting(built.group.userData?.renderMode === "solid");
  labels.setObjectName(def.name);
  root.visible = true;
  closing = false;           // a new projection cancels a de-rez in progress
  spinUp.snap(0);
  spinUp.target = 1;
  appearSpring.snap(0);
  appearSpring.target = 1;
  scaleSpring.snap(HOLO_DISPLAY ? 1.25 : 1);
  lookTarget.set(HOLO_DISPLAY ? 0 : 0.8, 1.15, 0); // glance toward the pedestal
  window.toast?.("info", `Rendering ${def.name}`);
  // Report the live parts list so the server's LLM translator can name-match
  // ("move the helmet left" needs to know a Helmet exists).
  const parts = partMeshes().slice(0, 40).map((m) => m.userData.part.name);
  JBus.send("hologram.state", { object: id, exploded: false, parts });
  syncPanel();
}

function clearModel() {
  rig.reset();               // undim + un-drag while the materials are still alive
  clearPartedOut(false);     // parted-out bookkeeping dies with the model
  if (focusState) { spin = focusState.spin; focusState = null; }
  preExplodeScale = null;
  focusScaleMesh = null;
  focusScaleSpring.snap(1);
  setSolidLighting(false);
  partRots.clear();          // edit layers die with the model (materials are
  hideStates.clear();        // disposed below — nothing to restore)
  snapModelRot();
  labels.clearSelection();
  hovered = selected = null;
  highlighted = []; // materials are disposed below; just drop the refs
  if (current) {
    mount.remove(current.group);
    current.group.traverse((o) => {
      o.geometry?.dispose?.();
      if (o.material?.dispose) o.material.dispose();
    });
    current = null;
  }
}

// Closing used to be a single frame: clearModel() then root.visible = false, so
// the projection did not leave, it just stopped existing. An entrance with no
// matching exit is most of why this felt unfinished.
let closing = false;

function closeViewer() {
  requested = null;          // nothing is wanted now — the panel default is free again
  clearTimeout(defaultTimer);
  lookTarget.set(0, 1.15, 0);
  JBus.emitLocal("hologram.closed", {});
  JBus.send("hologram.state", { object: null }); // server tracks the live projection
  syncPanel();
  if (!current || !root.visible) { finishClose(); return; }
  closing = true;
  spinUp.target = 0;         // coast down rather than stopping mid-stroke
  appearSpring.target = 0;   // the frame loop tears it down once it has collapsed
}

function finishClose() {
  closing = false;
  clearModel();
  root.visible = false;
  appearSpring.snap(0);
}

/* ---------- expand: viewport fit + selective part expand (Phase 27) ---------- */

/** Max mount scale that keeps the model (at explode amount `amount`) inside
 *  the viewport, from the camera fov/aspect + pedestal distance. Null for
 *  models without explode radii (procedural/images keep their look). */
function expandFitScale(amount) {
  const r = exploder.radiusAt(amount);
  if (!r) return null;
  _tFit.copy(MOUNT_HOME).add(root.position); // pedestal focal point, world
  const dist = camera.position.distanceTo(_tFit);
  const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist;
  const halfW = halfH * camera.aspect;
  const fit = (Math.min(halfH, halfW) * 0.84) / r;
  return THREE.MathUtils.clamp(fit, 0.3, 2.4);
}

/** One entry point for every global expand change (voice, panel, gestures):
 *  scrubs the exploder AND auto-fits the scale so the expanded state is
 *  always fully on screen, restoring the previous scale on reassembly. */
function setExplode(amount) {
  amount = THREE.MathUtils.clamp(Number.isFinite(amount) ? amount : 1, 0, 1);
  exploder.amount = amount;
  if (amount > 0.001) {
    if (preExplodeScale == null) preExplodeScale = scaleSpring.target;
    const fit = expandFitScale(amount);
    if (fit != null) scaleSpring.target = Math.min(preExplodeScale, fit);
  } else if (preExplodeScale != null) {
    scaleSpring.target = preExplodeScale;
    preExplodeScale = null;
  }
}

function clearPartedOut(release = true) {
  if (release) {
    for (const cluster of partedOut.values()) {
      for (const m of cluster) rig.releasePart(m);
    }
  }
  partedOut.clear();
  if (spinBeforePartOut != null) {
    spin = spinBeforePartOut;
    spinBeforePartOut = null;
  }
}

/** "Pull out the helmet": float ONE part (plus its proximity cluster) to the
 *  clear space camera-left of the pedestal; everything else stays assembled.
 *  Stacks — each additional part takes the next slot down the column. */
function expandPartCmd(d) {
  if (!current) return;
  const mesh = resolvePart(d.query);
  if (!mesh) return toastNoPart(d.query || "?");
  const cluster = exploder.clusterOf(mesh);
  const leader = cluster[0] || mesh;
  if (partedOut.has(leader)) { selectPart(mesh); return; } // already out
  if (spinBeforePartOut == null) { spinBeforePartOut = spin; spin = false; }
  const slot = partedOut.size;
  partedOut.set(leader, cluster);

  const mountScale = Math.max(0.001, mount.scale.x || scaleSpring.value || 1);
  const clearance = (exploder.assembledRadius || 1.3) * mountScale;
  // amount (0.1..1.5, default 0.6) scales the margin PAST the body — the
  // clearance itself is guaranteed so the part never overlaps the assembly.
  const k = THREE.MathUtils.clamp(Number.isFinite(d.amount) ? d.amount : 0.6, 0.1, 1.5);
  _tRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  camera.getWorldDirection(_tFwd);
  const col = Math.floor(slot / 3), row = slot % 3;
  _tDelta.set(0, 0, 0)
    .addScaledVector(_tRight, -(clearance + 0.2 + 0.6 * k + col * 0.75)) // camera-left
    .addScaledVector(_tFwd, -0.35);                                      // toward viewer
  _tDelta.y += 0.35 - row * 0.45;                                        // stack column
  for (const m of cluster) rig.holdPartOffset(m, _tDelta);
  selectPart(mesh);
}

/** "Put the helmet back": spring that part's cluster home; when the last one
 *  returns, the ambient spin resumes. */
function collapsePartCmd(d) {
  if (!current) return;
  const mesh = resolvePart(d.query);
  if (!mesh) return toastNoPart(d.query || "?");
  const cluster = exploder.clusterOf(mesh);
  const leader = cluster[0] || mesh;
  const held = partedOut.get(leader);
  if (!held) return;
  for (const m of held) rig.releasePart(m);
  partedOut.delete(leader);
  if (!partedOut.size && spinBeforePartOut != null) {
    spin = spinBeforePartOut;
    spinBeforePartOut = null;
  }
}

/* ---------- bus ---------- */
JBus.on("hologram.load", (d) => {
  if (d?.object) {
    window.Panels?.open("hologram");
    load(d.object, { element: d.element });
    hintHandControl();
  }
});
JBus.on("hologram.explode", () => { setExplode(1); syncPanel(); });
JBus.on("hologram.reassemble", () => {
  setExplode(0);
  rig.releaseDrags(); // dragged parts spring home with the assembly
  clearPartedOut();
  syncPanel();
});

// Voice control of the live projection ("zoom in", "focus on the crankshaft").
JBus.on("hologram.command", (d) => {
  if (!d?.action) return;
  switch (d.action) {
    case "zoom":
      scaleSpring.target = THREE.MathUtils.clamp(
        scaleSpring.target * (d.factor || 1.2), 0.45, 2.4);
      break;
    case "spin_toggle": spin = !spin; break;
    case "spin_on": spin = true; break;
    case "cycle": cycle(d.dirn || 1); break;
    case "close": window.Panels?.close("hologram"); break;
    case "highlight": highlightByName(d.query || ""); break;
    case "focus": focusByName(d.query || ""); break;
    case "unfocus": unfocusView(); break;
    case "expand": setExplode(Number.isFinite(d.amount) ? d.amount : 1); break;
    case "expand_part": expandPartCmd(d); break;
    case "collapse_part": collapsePartCmd(d); break;
    case "render_mode": renderModeCmd(d); break;
    case "move_part": movePartCmd(d); break;
    case "rotate_part": rotatePartCmd(d); break;
    case "hide_part": hidePartCmd(d); break;
    case "show_all_parts": showAllParts(); break;
    case "rotate_model": rotateModelCmd(d); break;
    case "reset_layout": resetLayout(); break;
  }
  syncPanel();
});

/* ---------- part matching / selection ---------- */
function findPart(query) {
  const q = (query || "").toLowerCase().trim();
  if (!current || !q) return null;
  let best = null, bestScore = 0;
  for (const mesh of partMeshes()) {
    const name = mesh.userData.part.name.toLowerCase();
    const id = mesh.userData.part.id.toLowerCase();
    let score = 0;
    if (name === q || id === q) score = 3;
    else if (name.includes(q) || q.includes(name)) score = 2;
    else if (q.split(/\s+/).some((w) => w.length > 2 && name.includes(w))) score = 1;
    if (score > bestScore) { bestScore = score; best = mesh; }
  }
  return best;
}

const singular = (w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w);

/** ALL parts a query names — matched by group tag, name, or id. Splits a
 *  compound query ("protons and electrons") and unions the matches, so a
 *  single request can light up a whole class of parts at once. */
function findParts(query) {
  const q = (query || "").toLowerCase().trim();
  if (!current || !q) return [];
  const terms = q.split(/\s*(?:,|&|\band\b|\bplus\b)\s*/).map((s) => s.trim()).filter(Boolean);
  const out = new Set();
  for (const term of terms.length ? terms : [q]) {
    const ts = singular(term);
    const words = term.split(/\s+/).filter(Boolean);
    for (const mesh of partMeshes()) {
      const part = mesh.userData.part;
      const name = (part.name || "").toLowerCase();
      const id = (part.id || "").toLowerCase();
      const tags = (part.group || "").toLowerCase().split(/\s+/).filter(Boolean);
      let hit = false;
      if (tags.includes(term) || tags.some((t) => singular(t) === ts)) hit = true;
      else if (name === term || id === term) hit = true;
      else if (name.includes(term) || term.includes(name)) hit = true;
      else if (words.some((w) => w.length > 2 &&
        (name.includes(w) || tags.some((t) => singular(t) === singular(w))))) hit = true;
      if (hit) out.add(mesh);
    }
  }
  return [...out];
}

/* ---------- position lexicon (GLB models with junky mesh names) ----------
   When the name match fails ("helmet" vs "Object12"), score parts by where
   their HOME centers sit in the model's bounding box: helmet -> highest
   centered cluster, chest -> upper-center largest, left/right arm -> extreme
   ±x at mid height, legs/boots -> lowest clusters.                          */
const POS_KINDS = [
  [/\b(helmet|head|face\s?plate|visor|mask|skull|crown)\b/, "head"],
  [/\b(chest\s?plate|chest|torso|breast\s?plate|body|core|reactor|rib)\b/, "chest"],
  [/\b(arm|hand|shoulder|gauntlet|fist|elbow|wrist)\b/, "arm"],
  [/\b(legs?|boots?|foot|feet|thigh|knee|shin|ankle)\b/, "legs"],
  [/\b(back|spine|rear)\b/, "back"],
];

function findPartByPosition(query) {
  const q = (query || "").toLowerCase();
  if (!current || !q) return null;
  const side = /\bleft\b/.test(q) ? -1 : /\bright\b/.test(q) ? 1 : 0;
  let kind = null;
  for (const [re, k] of POS_KINDS) if (re.test(q)) { kind = k; break; }
  if (!kind && !side) return null;

  // Home (pre-explode, pre-drag) part centers in group-local space.
  const entries = [];
  for (const mesh of partMeshes()) {
    const rec = exploder.parts.find((p) => p.mesh === mesh);
    const c = rec ? rec.home : mesh.position;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const sz = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
    entries.push({ mesh, c, vol: Math.max(1e-9, sz.x * sz.y * sz.z) });
  }
  if (!entries.length) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity,
      minZ = Infinity, maxZ = -Infinity, maxVol = 0;
  for (const e of entries) {
    minX = Math.min(minX, e.c.x); maxX = Math.max(maxX, e.c.x);
    minY = Math.min(minY, e.c.y); maxY = Math.max(maxY, e.c.y);
    minZ = Math.min(minZ, e.c.z); maxZ = Math.max(maxZ, e.c.z);
    maxVol = Math.max(maxVol, e.vol);
  }
  const spanY = Math.max(1e-6, maxY - minY);
  const midX = (minX + maxX) / 2, halfX = Math.max(1e-6, (maxX - minX) / 2);
  const midZ = (minZ + maxZ) / 2, halfZ = Math.max(1e-6, (maxZ - minZ) / 2);

  let best = null, bestScore = -Infinity;
  for (const e of entries) {
    const ny = (e.c.y - minY) / spanY;          // 0 bottom .. 1 top
    const cx = (e.c.x - midX) / halfX;          // -1 left .. +1 right
    const cz = (e.c.z - midZ) / halfZ;          // -1 back .. +1 front
    const v = e.vol / maxVol;                   // 0 .. 1 volume rank
    let score;
    switch (kind) {
      case "head":  score = ny * 2.5 + (1 - Math.abs(cx)) * 0.8 + v * 0.3; break;
      case "chest": score = v * 2 + (1 - Math.abs(cx)) * 1.2
                          + (1 - Math.abs(ny - 0.62)) * 1.5; break;
      case "arm":   score = (side ? cx * side : Math.abs(cx)) * 2.5
                          + (1 - Math.abs(ny - 0.55)); break;
      case "legs":  score = (1 - ny) * 2.5 + (1 - Math.abs(cx)) * 0.4 + v * 0.3; break;
      case "back":  score = -cz * 2 + v * 0.3; break;
      default:      score = 0; break;           // side word only ("the left one")
    }
    if (side && kind !== "arm") score += cx * side * 1.5;
    if (score > bestScore) { bestScore = score; best = e.mesh; }
  }
  return best;
}

/** Name match first, spatial lexicon as fallback — never silently null-toast. */
function resolvePart(query) {
  return findPart(query) || findPartByPosition(query);
}

function toastNoPart(query) {
  window.toast?.("warn", `No part matching "${query}" in this projection.`);
}

function selectPart(mesh) {
  if (selected && selected !== mesh) {
    setBoost(selected, 0);
    rig.redim(selected); // if it belongs to the dimmed crowd, keep it dim
  }
  selected = mesh;
  labels.select(mesh);
  if (mesh) setBoost(mesh, 1);
}

function clearHighlight() {
  if (!highlighted.length) return;
  for (const m of highlighted) setBoost(m, 0);
  highlighted = [];
  if (rig.active) rig.unfocus(); // lift the "dim the rest" veil
}

/** "Show me the protons and electrons" — light up EVERY matching part, dim the
 *  rest so they pop, and open a callout on a representative. Falls back to a
 *  single select when the query names just one part. */
function highlightByName(query) {
  if (!current || !query) return;
  let meshes = findParts(query);
  if (!meshes.length) {
    // GLB models with junk mesh names: fall back to the spatial lexicon (one part).
    const one = findPartByPosition(query);
    if (!one) { toastNoPart(query); return; }
    meshes = [one];
  }
  clearHighlight();
  if (meshes.length === 1) { selectPart(meshes[0]); return; }
  if (selected) { setBoost(selected, 0); selected = null; }
  rig.isolate(new Set(meshes), current.group); // dim everything else
  for (const m of meshes) setBoost(m, 1);
  highlighted = meshes;
  labels.select(meshes[0]);
  window.toast?.("info", `Highlighting ${meshes.length} parts.`);
}

/* ---------- hand control discoverability ---------- */
let handHintShown = false;
function hintHandControl() {
  if (handHintShown) return;
  handHintShown = true;
  // Don't auto-start the webcam (privacy + browsers block camera without a
  // gesture); make it one obvious step instead. "use my hands" (voice) or the
  // G key / GESTURES button turns on hand tracking to sculpt what's on screen.
  if (window.Gestures?.active) return;
  setTimeout(() => {
    if (!window.Gestures?.active)
      window.toast?.("info", 'Say "use my hands" or press G to control this with hand tracking.');
  }, 900);
}

/* ---------- render mode (Phase 27: realistic <-> schematic) ---------- */
function renderModeCmd(d) {
  const mode = d.mode === "solid" || d.mode === "holo" ? d.mode : null;
  if (!mode || !current) return;
  if (setRenderMode(current.id, mode)) {
    load(current.id); // rebuild with the new materials (source is cached)
    window.toast?.("info", mode === "solid"
      ? "Rendering with real materials."
      : "Back to the schematic view.");
  } else {
    window.toast?.("warn", "This projection is schematic-only — no source materials.");
  }
}

/* ---------- focus (Tony-Stark push-in) ---------- */
function focusByName(query) {
  if (!current) return;
  const mesh = resolvePart(query);
  if (!mesh) {
    toastNoPart(query);
    return;
  }
  focusPart(mesh);
}

function focusPart(mesh) {
  if (!current || !mesh) return;
  clearHighlight(); // a single-part focus supersedes any group highlight
  if (!focusState) focusState = { scale: scaleSpring.target, spin };
  spin = false; // hold the model steady while we push in
  scaleSpring.target = THREE.MathUtils.clamp(focusState.scale * 1.8, 0.45, 2.4);
  // Reset the old selection's boost BEFORE the dim snapshot so a stale
  // boost value never gets baked into the restore state.
  if (selected && selected !== mesh) setBoost(selected, 0);
  rig.focus(mesh, current.group);
  // "Full focus" feel: the focused part itself grows 1.15x on a spring.
  if (focusScaleMesh && focusScaleMesh !== mesh) {
    focusScaleMesh.scale.copy(focusBaseScale);
  }
  if (focusScaleMesh !== mesh) {
    focusScaleMesh = mesh;
    focusBaseScale.copy(mesh.scale);
    focusScaleSpring.snap(1);
  }
  focusScaleSpring.target = 1.15;
  selectPart(mesh);
  syncPanel();
}

function unfocusView() {
  if (highlighted.length) { clearHighlight(); syncPanel(); return; }
  focusScaleSpring.target = 1; // focused part shrinks back to its base size
  if (rig.active) {
    rig.unfocus();
    if (focusState) {
      scaleSpring.target = focusState.scale;
      spin = focusState.spin;
      focusState = null;
    }
    if (selected) setBoost(selected, 1); // survive the dim restore
  } else if (current) {
    // No focus in effect: "zoom out" / "show me everything" just scales down.
    scaleSpring.target = THREE.MathUtils.clamp(scaleSpring.target / 1.35, 0.45, 2.4);
  }
  syncPanel();
}

/* ---------- natural-language editing verbs (Phase 26) ---------- */
function movePartCmd(d) {
  const mesh = resolvePart(d.query);
  if (!mesh) return toastNoPart(d.query || "?");
  const dir = Array.isArray(d.dir) ? d.dir : [0, 0, 0];
  const amount = Number.isFinite(d.amount) ? d.amount : 0.4;
  rig.moveView(mesh, dir, amount);
}

function rotatePartCmd(d) {
  const mesh = resolvePart(d.query);
  if (!mesh) return toastNoPart(d.query || "?");
  const axis = ["x", "y", "z"].includes(d.axis) ? d.axis : "y";
  const deg = Number.isFinite(d.degrees) ? d.degrees : 90;
  let r = partRots.get(mesh);
  if (!r) {
    r = {
      base: { x: mesh.rotation.x, y: mesh.rotation.y, z: mesh.rotation.z },
      spring: new SpringVec3(0, 0, 0, 55, 13),
    };
    partRots.set(mesh, r);
  }
  r.spring[axis].target += THREE.MathUtils.degToRad(deg);
}

function hidePartCmd(d) {
  const mesh = resolvePart(d.query);
  if (!mesh) return toastNoPart(d.query || "?");
  let h = hideStates.get(mesh);
  if (!h) {
    // Snapshot every material's real value once; the fade multiplies it so a
    // dimmed part hides FROM its dim level and restores to it exactly.
    const records = [];
    mesh.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        if (m.uniforms?.uBoost) {
          records.push({ mat: m, kind: "boost", prev: m.uniforms.uBoost.value });
        } else if (typeof m.opacity === "number") {
          records.push({ mat: m, kind: "opacity", prev: m.opacity });
        }
      }
    });
    h = { spring: new Spring(1, 55, 13), records };
    hideStates.set(mesh, h);
  }
  h.spring.target = 0.05; // fade, never remove — the mesh stays pickable
  if (selected === mesh) selectPart(null);
  if (hovered === mesh) hovered = null;
}

function showAllParts() {
  for (const h of hideStates.values()) h.spring.target = 1;
}

function rotateModelCmd(d) {
  if (d.face) {
    // "Face me": hold the spin and spring the mount rotation back to zero —
    // via the SHORTEST arc (a long ambient spin leaves y many turns deep).
    spin = false;
    for (const a of ["x", "y", "z"]) {
      const norm = THREE.MathUtils.euclideanModulo(
        mount.rotation[a] + Math.PI, Math.PI * 2) - Math.PI;
      modelRot[a].target = modelRot[a].value - norm;
    }
    return;
  }
  const axis = ["x", "y", "z"].includes(d.axis) ? d.axis : "y";
  const deg = Number.isFinite(d.degrees) ? d.degrees : 45;
  modelRot[axis].target += THREE.MathUtils.degToRad(deg);
}

/** One command back to pristine: moves, rotations, hides, explode, focus. */
function resetLayout() {
  setExplode(0);
  rig.releaseDrags();
  clearPartedOut();
  unfocusView();
  selectPart(null);
  for (const r of partRots.values()) r.spring.setTarget(0, 0, 0);
  for (const h of hideStates.values()) h.spring.target = 1;
  // Level the model (keep y — the ambient spin owns it).
  for (const a of ["x", "z"]) {
    modelRot[a].target = modelRot[a].value - mount.rotation[a];
  }
}

/** Per-frame edit-layer springs — runs AFTER exploder + rig so part rotation
 *  and hide fades compose over their absolute position writes. */
function updateEditLayers(dt) {
  for (const a of ["x", "y", "z"]) {
    const s = modelRot[a];
    s.update(dt);
    const delta = s.value - modelRot.last[a];
    modelRot.last[a] = s.value;
    if (delta) mount.rotation[a] += delta;
  }
  for (const [mesh, r] of partRots) {
    r.spring.update(dt);
    mesh.rotation.set(
      r.base.x + r.spring.x.value,
      r.base.y + r.spring.y.value,
      r.base.z + r.spring.z.value
    );
    const sp = r.spring;
    if (sp.x.settled && sp.y.settled && sp.z.settled &&
        !sp.x.target && !sp.y.target && !sp.z.target) {
      partRots.delete(mesh); // back at base — hand rotation back to animate()
    }
  }
  for (const [mesh, h] of hideStates) {
    h.spring.update(dt);
    const vis = THREE.MathUtils.clamp(h.spring.value, 0.03, 1);
    for (const rec of h.records) {
      if (rec.kind === "boost") {
        // shader alpha multiplier is (1 + uBoost*1.2): scale it by vis.
        rec.mat.uniforms.uBoost.value = ((1 + rec.prev * 1.2) * vis - 1) / 1.2;
      } else {
        rec.mat.opacity = rec.prev * vis;
      }
    }
    if (h.spring.target === 1 && h.spring.settled) {
      for (const rec of h.records) {
        if (rec.kind === "boost") rec.mat.uniforms.uBoost.value = rec.prev;
        else rec.mat.opacity = rec.prev;
      }
      hideStates.delete(mesh); // fully restored — stop overwriting materials
    }
  }
}

/* ---------- gestures ----------------------------------------------------
   Handled centrally by gestures/holo-control.js via the __manip API below,
   so hands drive EVERY renderer (generated models, molecules, physics rigs),
   not just this one. Destructive actions remain impossible by gesture.      */

function cycle(dirn) {
  const ids = [...MODELS.keys()];
  if (!ids.length) return;
  const i = Math.max(0, ids.indexOf(current?.id));
  load(ids[(i + dirn + ids.length) % ids.length]);
}

/* ---------- picking ---------- */
function partMeshes() {
  const out = [];
  current?.group.traverse((o) => { if (o.userData?.part && o.isMesh) out.push(o); });
  return out;
}

/** Climb from any raycast hit (edge lines included) to its part mesh. */
function partOf(obj) {
  for (let o = obj; o; o = o.parent) {
    if (o.isMesh && o.userData?.part) return o;
  }
  return null;
}

/** First part under the pointer: { mesh, point } | null. */
function pickPart(clientX, clientY) {
  if (!current) return null;
  const hits = raycast(clientX, clientY, partMeshes());
  for (const h of hits) {
    const mesh = partOf(h.object);
    if (mesh) return { mesh, point: h.point };
  }
  return null;
}

function pickAt(clientX, clientY, isSelect) {
  if (!current) return;
  const mesh = pickPart(clientX, clientY)?.mesh || null;
  if (isSelect) {
    if (mesh) clearHighlight(); // a deliberate pick drops the group highlight
    selectPart(mesh);
  } else {
    if (hovered && hovered !== selected) {
      setBoost(hovered, 0);
      rig.redim(hovered); // dimmed parts return to dim, not to full
    }
    hovered = mesh;
    if (mesh && mesh !== selected && !rig.isDimmed(mesh)) setBoost(mesh, 0.5);
    labels.showHover(mesh, clientX, clientY - 14);
  }
}

const canvas = document.getElementById("stage-canvas");

// Pointer-drag state: grabbing the SELECTED part moves it in the camera
// plane; anywhere else orbit-rotates the model as before.
let dragging = false, lastX = 0, lastY = 0, dragTravel = 0, suppressClick = false;

canvas.addEventListener("pointermove", (e) => {
  if (root.visible) pickAt(e.clientX, e.clientY, false);
});
canvas.addEventListener("click", (e) => {
  if (suppressClick) { suppressClick = false; return; }
  if (root.visible) pickAt(e.clientX, e.clientY, true);
});
canvas.addEventListener("dblclick", (e) => {
  if (!root.visible || !current) return;
  const hit = pickPart(e.clientX, e.clientY);
  if (hit) focusPart(hit.mesh);          // double-click a part: focus it
  else if (rig.active) unfocusView();    // double-click empty space: widen out
});
canvas.addEventListener("wheel", (e) => {
  if (!root.visible || !current) return;
  scaleSpring.target = THREE.MathUtils.clamp(
    scaleSpring.target * (e.deltaY > 0 ? 0.92 : 1.08), 0.45, 2.4);
}, { passive: true });

canvas.addEventListener("pointerdown", (e) => {
  if (!root.visible || !current) return;
  const hit = selected ? pickPart(e.clientX, e.clientY) : null;
  if (hit && hit.mesh === selected) {
    rig.beginDrag(hit.mesh, e.clientX, e.clientY);
    dragTravel = 0;
  } else {
    dragging = true;
  }
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointermove", (e) => {
  if (rig.draggingMesh) {
    dragTravel += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
    lastX = e.clientX; lastY = e.clientY;
    rig.moveDrag(e.clientX, e.clientY);
    return;
  }
  if (!dragging) return;
  mount.rotation.y += (e.clientX - lastX) * 0.008;
  mount.rotation.x = THREE.MathUtils.clamp(
    mount.rotation.x + (e.clientY - lastY) * 0.005, -0.7, 0.7);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointerup", () => {
  dragging = false;
  if (rig.draggingMesh) {
    rig.endDrag();
    if (dragTravel > 4) suppressClick = true; // a drag is not a click
  }
});

/* ---------- frame ---------- */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appearSpring.update(dt);
  scaleSpring.update(dt);
  if (closing && appearSpring.value < 0.02) { finishClose(); return; }
  const s = appearSpring.value * scaleSpring.value;
  mount.scale.setScalar(Math.max(0.001, s));
  // A de-rez reads as the projection LOSING COHERENCE, not shrinking: the
  // material's boost is driven up as it collapses so it flares and washes out
  // on the way rather than quietly getting smaller.
  if (closing && current?.group) setBoost(current.group, 1 - appearSpring.value);
  if (!frozen) {
    spinUp.update(dt);
    // The model's own clock, which only advances as fast as the machine is
    // running. Passing the raw `t` here would leave every sin()-driven glow at
    // full tempo while the mechanism was still spinning up.
    const mdt = dt * spinUp.value;
    modelClock += mdt;

    // The ambient turntable is HALF what it was and eases in with everything
    // else. At a constant 0.25 rad/s it fought the model's own motion — a
    // turbine spinning inside a model that was itself orbiting is the "too
    // much happening at once" problem, not the turbine.
    if (spin && !dragging) mount.rotation.y += dt * 0.12 * spinUp.value;
    exploder.update(dt);
    current?.animate?.(mdt, modelClock);
    moteMat.uniforms.uTime.value = t;   // the rise happens in the shader
  }
  rig.update(dt); // AFTER the exploder: drags compose, focus glide tracks
  // Focused-part scale-up (composes over everything positional).
  if (focusScaleMesh) {
    focusScaleSpring.update(dt);
    const fs = focusScaleSpring.value;
    focusScaleMesh.scale.set(
      focusBaseScale.x * fs, focusBaseScale.y * fs, focusBaseScale.z * fs);
    if (focusScaleSpring.settled && focusScaleSpring.target === 1) {
      focusScaleMesh.scale.copy(focusBaseScale); // exact restore, hand back
      focusScaleMesh = null;
    }
  }
  updateEditLayers(dt); // voice edits last — they win over dim/boost writes
  labels.update();
});

/* ---------- control panel ---------- */
let panelBody = null;
window.Panels?.register({
  id: "hologram",
  title: "HOLOGRAM",
  icon: "⬡",
  order: 1,
  size: [300, 284],
  mount(body) {
    panelBody = body;
    body.innerHTML = `
      <div style="padding:12px;display:flex;flex-direction:column;gap:10px;">
        <select id="holo-select" style="height:32px;background:rgba(2,10,20,.7);
          border:1px solid var(--a-border);color:var(--text);border-radius:4px;
          font-family:var(--f-ui);font-size:14px;padding:0 8px;"></select>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="holo-btn" id="holo-explode">EXPAND</button>
          <button class="holo-btn" id="holo-spin">SPIN</button>
          <button class="holo-btn" id="holo-gestures">GESTURES</button>
          ${HOLO_DISPLAY ? "" : '<button class="holo-btn" id="holo-window" title="Open the dedicated projection screen (drag to a second monitor)">DISPLAY ⧉</button>'}
        </div>
        <div class="mono" style="font-size:10px;color:var(--text-dim);letter-spacing:1px;line-height:1.7;">
          DRAG rotate · WHEEL scale · CLICK part info<br>
          2×CLICK part focus · drag selected part to move<br>
          Voice: "focus on the crankshaft"
        </div>
        <button class="holo-btn danger" id="holo-close">CLOSE PROJECTION</button>
      </div>`;
    const sel = body.querySelector("#holo-select");
    modelsReady.then(() => {
      sel.innerHTML = MODEL_IDS
        .filter((id) => MODELS.has(id))
        .map((id) => `<option value="${id}">${MODELS.get(id).name.toUpperCase()}</option>`)
        .join("");
      if (current) sel.value = current.id;
    });
    sel.onchange = () => load(sel.value);
    body.querySelector("#holo-explode").onclick = () => {
      setExplode(exploder.amount > 0.5 ? 0 : 1);
      syncPanel();
    };
    body.querySelector("#holo-spin").onclick = () => { spin = !spin; syncPanel(); };
    body.querySelector("#holo-gestures").onclick = () => window.Gestures?.toggle();
    body.querySelector("#holo-window")?.addEventListener("click", () =>
      window.open("/hologram", "jarvis-projection",
        "width=1280,height=800,menubar=no,toolbar=no"));
    body.querySelector("#holo-close").onclick = () => window.Panels.close("hologram");
  },
  onOpen(ctx) {
    // NEVER guess an object on a request-driven open. The server publishes
    // ui.open for the panel and THEN hologram.load with the real object — and
    // when the object has to come from the agent that gap is seconds. This
    // branch fired in between, so asking for anything projected a PC first,
    // sat there, then swapped to what you actually wanted.
    //
    // A dock click arrives with no context and genuinely wants something on the
    // pedestal; even then the default waits, so a request that lands during the
    // grace period wins instead of racing.
    if (ctx || requested) return;
    clearTimeout(defaultTimer);
    defaultTimer = setTimeout(() => {
      if (requested || !MODELS.size) return;
      load(MODELS.has("pc") ? "pc" : [...MODELS.keys()][0]);
    }, DEFAULT_GRACE_MS);
  },
  onClose: closeViewer,
});

/* ---------- UNIVERSAL EDIT LAYER hooks (client/js/ui/edit-mode.js) ---------
   The viewer already owns move/rotate/hide/expand for library models; the edit
   layer adds the direct-manipulation gizmo, colour, delete, duplicate and add.
   Every positional write must go through exploder.commitHome() or the next
   frame snaps the part back to its baked home. */
window.HoloView = {
  get id() { return current?.id || null; },
  get name() { return current?.name || null; },
  get hasModel() { return !!current && root.visible; },
  // Lets the other projectors enforce one-thing-on-the-pedestal.
  close: () => closeViewer(),

  // Uniform hand-control surface. The library viewer used to own the ONLY
  // gesture handler, which is why hands worked here and nowhere else — a
  // generated model, a molecule or a physics rig could not be touched at all.
  // The handler now lives in gestures/holo-control.js and drives whichever
  // renderer holds the pedestal through this same API.
  __manip: {
    kind: "model",
    get active() { return root.visible && !!current; },
    rotate(dx, dy) {
      mount.rotation.y += dx;
      mount.rotation.x = THREE.MathUtils.clamp(mount.rotation.x + dy, -0.7, 0.7);
    },
    scaleBy(f) {
      scaleSpring.target = THREE.MathUtils.clamp(scaleSpring.target * f, 0.45, 2.4);
    },
    setExplode(amount) { setExplode(amount); syncPanel(); },
    reset() {
      setExplode(0);
      rig.releaseDrags();
      clearPartedOut();
      clearHighlight();
      syncPanel();
    },
    setSpin(v) { spin = !!v; },
    get spin() { return spin; },
    selectAt(x, y) { pickAt(x, y, true); return selected; },
    // Only the library viewer can do these two — the router feature-detects.
    nudgeSelected(dx, dy) {
      if (!selected) return false;
      rig.nudgeScreen(selected, dx, dy);
      return true;
    },
    cycle(dirn) { cycle(dirn); },
    freezeToggle() { frozen = !frozen; return frozen; },
  },

  __edit: {
    kind: "model",
    get visible() { return root.visible && !!current; },
    get name() { return current?.name || "Model"; },
    get group() { return current?.group || null; },
    get spin() { return spin; },
    setSpin(v) { spin = !!v; },
    meshes: () => partMeshes(),
    labelOf: (m) => m?.userData?.part?.name || "Part",
    setLabel(m, text) { if (m?.userData?.part) m.userData.part.name = String(text || "Part"); },
    select: (m) => selectPart(m || null),
    boost: (m, v) => setBoost(m, v),
    commitTransform: (m) => exploder.commitHome(m),
    settle() {
      const parts = partMeshes().slice(0, 40).map((m) => m.userData.part.name);
      JBus.send("hologram.state", { object: current?.id || null, parts });
    },
    refreshUi() {},
    detach(mesh) {
      if (!mesh?.parent) return null;
      const token = { mesh, parent: mesh.parent };
      exploder.removePart(mesh);
      mesh.parent.remove(mesh);
      if (selected === mesh) selectPart(null);
      if (hovered === mesh) hovered = null;
      return token;
    },
    attach(token) {
      if (!token?.mesh || !token.parent) return null;
      token.parent.add(token.mesh);
      exploder.addPart(token.mesh);
      return token.mesh;
    },
    addMesh(mesh) {
      if (!current?.group || !mesh) return null;
      current.group.add(mesh);
      exploder.addPart(mesh);
      return mesh;
    },
    /** Rough model extent in group-local units — sizes new primitives. */
    deviceSpan() {
      const ms = partMeshes();
      if (!ms.length) return 1;
      const box = new THREE.Box3();
      for (const m of ms) box.expandByObject(m);
      if (box.isEmpty()) return 1;
      const size = box.getSize(new THREE.Vector3());
      return Math.max(size.x, size.y, size.z, 0.2);
    },
    spec: () => ({ object: current?.id || null, name: current?.name || "" }),
    slug: () => String(current?.id || "model"),
  },
};

function syncPanel() {
  if (!panelBody) return;
  const ex = panelBody.querySelector("#holo-explode");
  const sp = panelBody.querySelector("#holo-spin");
  if (ex) { ex.textContent = exploder.amount > 0.5 ? "ASSEMBLE" : "EXPAND"; }
  if (sp) sp.classList.toggle("active", spin);
  const sel = panelBody.querySelector("#holo-select");
  if (sel && current) sel.value = current.id;
}
