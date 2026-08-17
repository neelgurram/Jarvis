// Orb v3 — the JARVIS presence. Five layers that move as one organism:
//
//   core     dense luminous body with internal caustic veins  (bass -> swell)
//   shell    curl-noise energy filaments flowing over it      (mid  -> turbulence)
//   corona   particle cloud with differential rotation        (treble -> sparkle)
//   rings    3 gyroscopic bands with swept comet heads        (motion-blur feel)
//   ground   contact pool + bass shock rings on the plate below
//   equator  64 radial FFT bars that visibly shape to speech
//
// VOICE REACTIVITY is banded, not a single scalar. Priority for the bands:
//   1. local analyser FFT (mic while listening, or a remote TTS analyser)
//   2. server RMS from Piper (voice.level) — real amplitude, synthetic bands
//   3. word-boundary pulses from browser speechSynthesis (voice.pulse)
//   4. a state-appropriate idle envelope
//
// STATES crossfade through a weight vec4 (idle, listening, thinking, speaking)
// instead of snapping, so "he heard you" is a visible transition, not a jump.
//   idle      slow breathing, tight filaments, cyan
//   listening green-tinted attentive ripple climbing the body
//   thinking  fast inner churn, violet accent when the deep path is running
//   speaking  full reactive display, everything driven by the voice
//
// COST: all motion is in shaders. The only per-frame CPU work is 64 equator bar
// matrices and a 64-bin FFT reduction — no loops over particles, ever.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { T, onTheme } from "../../core/theme.js";
import { Quality } from "../../core/quality.js";
import { Spring } from "../../core/spring.js";
import { scene, camera, onFrame, raycast } from "../stage.js";
import { buildReactor } from "./reactor.js";
import { buildStar } from "./star.js";
import { buildAtom } from "./atom.js";
import { buildBlob } from "./blob.js";
import { setStageFloor } from "../environment.js";
import {
  CORE_VERT, CORE_FRAG, SHELL_VERT, SHELL_FRAG,
  CORONA_VERT, CORONA_FRAG, RING_VERT, RING_FRAG,
  GROUND_VERT, GROUND_FRAG, GLOW_VERT, GLOW_FRAG,
} from "./orb-shaders.js";

/* ---------- state palette ----------
   Two colours per state: the body colour and a hotter accent that lives in the
   caustic veins, the particle cores and the ground pool. The accent is what
   keeps the orb from reading as one flat hue. */
// Read through T so a theme switch takes effect immediately — capturing
// T.states once would freeze the orb on whatever palette booted.
const STATES = new Proxy({}, { get: (_t, k) => T.states[k] });
const DEEP_ACCENT = new THREE.Color(T.deepAccent);
const ORDER = ["idle", "listening", "thinking", "speaking"];

const group = new THREE.Group();
// AMBIENT is the resting state and it is the whole screen: the orb sits
// centred and close, filling the view like a sun you are floating in front of.
// It only becomes a small object in the corner once you ask for something —
// then SENTINEL takes over and the stage belongs to what you asked for.
// SPHERE is the original glowing ball and keeps its original framing: sitting
// back on the plate at its own size. The forward, oversized placement below was
// added for the ember/atom styles, which had to fill the frame to read at all.
const SPH = T.orbStyle === "sphere";
const HOME = SPH ? new THREE.Vector3(0, 2.45, -2.2)
                 : new THREE.Vector3(0, 1.45, 1.6);
const SENTINEL = new THREE.Vector3(-3.4, 2.8, -2.6);
const AMBIENT_SCALE = SPH ? 1.0 : 1.62;
const BUSY_SCALE = SPH ? 0.6 : 0.55;
group.position.copy(HOME);
scene.add(group);

/* ---------- the shared uniform block ---------- */
const U = {
  uTime:   { value: 0 },
  uLevel:  { value: 0 },
  uBass:   { value: 0 },
  uMid:    { value: 0 },
  uTre:    { value: 0 },
  uEnergy: { value: STATES.idle.energy },
  uGlow:   { value: STATES.idle.glow },
  uPulse:  { value: 0 },
  uColor:  { value: new THREE.Color(STATES.idle.color) },
  uAccent: { value: new THREE.Color(STATES.idle.accent) },
  uW:      { value: new THREE.Vector4(1, 0, 0, 0) },
  // 1 when the orb is a cloud with a star in it, 0 when it is a solid body.
  uNeb:    { value: T.orbStyle === "nebula" ? 1 : 0 },
};

/* ---------- layer 1: core ---------- */
const core = new THREE.Mesh(
  new THREE.IcosahedronGeometry(0.46, 5),
  new THREE.ShaderMaterial({
    // NORMAL blending + depthWrite = a SOLID sphere (additive can only ever make
    // a fuzzy light-blob). The glow lives in the halo layers around it.
    uniforms: U, vertexShader: CORE_VERT, fragmentShader: CORE_FRAG,
    transparent: true, blending: THREE.NormalBlending, depthWrite: true,
  })
);
// The core must be drawn BEFORE anything that should be hidden by it — a depth
// test can only occlude against depth already in the buffer. It used to render
// after the rings, so its depthWrite bought nothing.
core.renderOrder = SPH ? 2 : 0;
// NEBULA has no solid body: the object IS the ember cloud, with only a hot
// point where the nucleus sits. A full 0.46 sphere here reads as a ball with
// dust around it — which is precisely what the reference is not.
// A 0.30 nucleus occludes nothing, so the rings drew straight over the orb and
// read as hoops painted on the front of a flat disc. The core is a real body
// again — small enough that the cloud still dominates, big enough that an orbit
// visibly passes BEHIND it, which is the single strongest 3D cue here.
if (T.orbStyle === "nebula") core.scale.setScalar(0.46);
group.add(core);

/* ---------- layer 2: filament shell ----------
   DoubleSide on purpose: seeing the strands on the FAR side of the sphere
   through the near side is what gives the orb depth instead of a painted ball. */
const shell = new THREE.Mesh(
  new THREE.IcosahedronGeometry(0.56, 4),
  new THREE.ShaderMaterial({
    uniforms: U, vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    side: THREE.DoubleSide,
  })
);
shell.renderOrder = 3;
// The additive filament shell was the main "fuzz" that stopped the orb reading
// as a clean ball. Off by default — the solid core + glow halo carry the look.
shell.visible = false;
group.add(shell);

/* ---------- layer 3: particle corona ---------- */
let corona = null;
function buildCorona() {
  if (corona) {
    group.remove(corona);
    corona.geometry.dispose();
    corona.material.dispose();
  }
  const nebula = T.orbStyle === "nebula";
  const n = Math.round(Quality.params.orbParticles * (T.cloudDensity || 1));
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    // NEBULA: a filled granular ball — embers throughout the volume, densest
    // toward the middle, so it reads as a star cluster rather than a shell.
    // SPHERE: the original thin skirt hugging the surface.
    const r = nebula
      ? 0.16 + Math.pow(Math.random(), 0.62) * 0.92
      : 0.60 + Math.pow(Math.random(), 2.2) * 0.46;
    v.randomDirection().multiplyScalar(r);
    if (!nebula) v.y *= 0.82;   // equatorial bias reads as a body with an axis
    pos.set([v.x, v.y, v.z], i * 3);
    seed[i] = Math.random() * 100;
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.6);
  corona = new THREE.Points(geo, new THREE.ShaderMaterial({
    // A thin sparkle skirt only — dialled right down so it never fuzzes the
    // sphere's silhouette (that haze is what stopped it reading as a ball).
    uniforms: { ...U, uSize: { value: nebula ? 3.4 : 1.25 } },
    vertexShader: CORONA_VERT, fragmentShader: CORONA_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  corona.renderOrder = 4;
  // In NEBULA this cloud IS the object; in SPHERE it only hazed the silhouette.
  corona.visible = nebula && !["reactor", "star", "atom", "blob"].includes(T.orbStyle);
  group.add(corona);
}

/* ---------- layer 4: gyroscopic rings ---------- */
function ring(radius, tube, tiltX, tiltZ, opacity, speed, phase, heads) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...U,
      uSpeed: { value: speed }, uPhase: { value: phase },
      uHeads: { value: heads }, uOpacity: { value: opacity },
    },
    vertexShader: RING_VERT, fragmentShader: RING_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    // depthTest against the solid core: the far half of each orbit is hidden by
    // the body it orbits. Without this the three rings are just overlapping
    // ellipses and the eye has no way to order them in space.
    depthTest: true,
    side: THREE.DoubleSide,
  });
  const r = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 6, 160), mat);
  r.rotation.set(tiltX, 0, tiltZ);
  r.renderOrder = 1;
  group.add(r);
  return r;
}
// THREE INTERLOCKING ORBITALS, 60 degrees apart — the arc-reactor/atom
// silhouette. The old rings were hairlines (tube 0.004 at 40% opacity) that
// vanished against the halo; these are the strongest shape cue the orb has,
// so they are bold enough to actually read as orbits around a core.
const NEB = T.orbStyle === "nebula";
const RCT = T.orbStyle === "reactor";

/* ---------- REACTOR style ----------
   A machined assembly replaces the cloud entirely: discrete parts with hard
   edges that occlude each other, instead of a sum of gradients that cannot.
   It shares the uniform block, so the voice envelope and state colours below
   drive it with no extra wiring. */
const reactor = RCT ? buildReactor(U) : null;
if (reactor) {
  group.add(reactor.group);
  window.__reactor = reactor;   // verification handle
  core.visible = false;      // the reactor has its own lens
}

/* ---------- STAR style ----------
   Built from the reference recording: a burning sphere with a hot core, two
   bright great circles on its surface, and a starburst on the middle. It owns
   the whole presence, so every cloud-era layer stands down. */
/* ---------- ATOM style — the reference build ----------
   Three thick interlocking orbits around a bright nucleus on a soft plasma
   glow, and NO holo-table: the reference is an object in space. */
const ATM = T.orbStyle === "atom";
const atom = ATM ? buildAtom(U) : null;
if (atom) {
  group.add(atom.group);
  window.__atom = atom;
  core.visible = false;
  setStageFloor(false);
}

/* ---------- BLOB style ----------
   One good-looking body in the middle of the screen: morphing on noise,
   drifting through colour, reacting to his voice. Every other layer stands
   down, including the holo-table, so nothing competes with it. */
const BLB = T.orbStyle === "blob";
const blob = BLB ? buildBlob(U) : null;
if (blob) {
  group.add(blob.group);
  window.__blob = blob;
  core.visible = false;
  setStageFloor(false);
}

const STR = T.orbStyle === "star";
const star = STR ? buildStar(U) : null;
if (star) {
  group.add(star.group);
  window.__star = star;      // verification handle
  core.visible = false;
}
// The original three: different radii, different tilts, different sweep speeds
// and one double-headed. The single-radius trio that replaced them was tuned
// for the ember cloud and reads as a birdcage around a solid ball.
const RING_R = NEB ? 1.22 : 1.06;
const RING_T = NEB ? 0.011 : 0.016;
const RING_O = NEB ? 0.50 : 0.85;
const rings = SPH ? [
  ring(1.00, 0.0065, Math.PI / 2.2,  0.30,          0.55,  0.28, 0.00, 1),
  ring(1.14, 0.0045, Math.PI / 1.7, -0.50,          0.40, -0.19, 0.37, 2),
  ring(0.88, 0.0040, 0.40,           Math.PI / 2.6, 0.44,  0.24, 0.71, 1),
] : [
  ring(RING_R, RING_T,        Math.PI / 2, 0,                 RING_O,        0.26, 0.00, 1),
  ring(RING_R, RING_T * 0.9,  Math.PI / 2, Math.PI / 3,       RING_O * 0.9, -0.21, 0.37, 1),
  ring(RING_R, RING_T * 0.9,  Math.PI / 2, (2 * Math.PI) / 3, RING_O * 0.9,  0.23, 0.71, 1),
];
// The reactor brings its own gimbal armature; the glowing hoops are cloud-era.
if (RCT || STR || ATM || BLB) for (const r of rings) r.visible = false;

/* ---------- layer 5: ground contact pool ----------
   Lives in world space (NOT parented to the orb) so it stays welded to the
   plate while the orb levitates above it. */
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.ShaderMaterial({
    uniforms: U, vertexShader: GROUND_VERT, fragmentShader: GROUND_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    side: THREE.DoubleSide,
  })
);
ground.rotation.x = -Math.PI / 2;
ground.position.set(HOME.x, 0.015, HOME.z);
ground.renderOrder = -1;
scene.add(ground);

/* ---------- glow halo: the orb reads as an ACTUAL LIGHT SOURCE ----------
   Two camera-facing radial-gradient billboards in WORLD space (the orb group
   tumbles, so these can't be parented to it). This is what makes it glow even
   when the bloom post-pass is off (MED/LOW hardware). Wide soft atmosphere +
   tight bright core-glow; both share the live colour/level uniforms. */
function glowLayer(size, width, gain, order) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: U.uColor, uAccent: U.uAccent, uGlow: U.uGlow,
      uLevel: U.uLevel, uPulse: U.uPulse, uTime: U.uTime,
      uWidth: { value: width }, uGain: { value: gain },
    },
    vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
    transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, depthTest: false,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  m.renderOrder = order;
  m.frustumCulled = false;
  scene.add(m);
  return m;
}
// atmosphere (wide, soft) behind everything; core-glow (tight, bright) under the body
// Tightened deliberately. At 6.4 the atmosphere was a wash that swallowed the
// orbital rings entirely — the orb read as a featureless bright ball. Pulling
// it in lets the core stay hot while the structure around it survives.
// NEBULA keeps only a tight bloom on the nucleus: a wide halo would flatten
// the ember cloud into a smooth blob, which is the exact failure mode here.
// REACTOR: the halo is sized and weighted for a cloud. Left as-is it dumps a
// wide gold fog over the assembly, filling the dark gaps between the parts and
// undoing the hard edges the design is built on. It stays only as a faint bloom
// seat behind the lens.
// STAR carries its own limb and flare; the sphere-tier halo washed a pale
// cream veil over the whole body and buried the granulation under it.
const glowAtmos = glowLayer(
  RCT ? 1.9 : STR ? 2.4 : ATM ? 3.0 : BLB ? 2.2 : SPH ? 6.4 : (NEB ? 2.6 : 3.6),
  RCT ? 3.2 : STR ? 2.6 : ATM ? 2.4 : SPH ? 1.7 : (NEB ? 2.6 : 2.1),
  RCT ? 0.07 : STR ? 0.10 : ATM ? 0.16 : BLB ? 0.05 : SPH ? 0.60 : (NEB ? 0.24 : 0.42), -3);
const glowCore = glowLayer(
  RCT ? 0.55 : STR ? 1.05 : ATM ? 0.8 : BLB ? 0.9 : SPH ? 2.6 : (NEB ? 0.9 : 1.9), SPH ? 2.9 : 3.0,
  RCT ? 0.34 : STR ? 0.16 : ATM ? 0.10 : BLB ? 0.06 : SPH ? 1.00 : (NEB ? 0.80 : 0.90), -2);

/* ---------- equator: 64 radial FFT bars ---------- */
const BAR_COUNT = 64;
const barGeo = new THREE.BoxGeometry(0.013, 0.09, 0.013);
barGeo.translate(0, 0.045, 0); // grow outward from the base
const barMat = new THREE.MeshBasicMaterial({
  color: 0x7cebff, transparent: true, opacity: 0.62,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const bars = new THREE.InstancedMesh(barGeo, barMat, BAR_COUNT);
bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
bars.frustumCulled = false;
// The FFT equator reads as a jagged band slicing the cloud in half at ambient
// scale — the reference has no such ring, only the cloud and the orbitals.
bars.visible = !NEB && !RCT && !STR && !ATM && !BLB;
group.add(bars);
{
  // static per-bar tint: warm at the bass end, cool at the treble end. Set once
  // — material.color still multiplies it, so state colour still comes through.
  const warm = new THREE.Color(0xfff0c8), cool = new THREE.Color(0xbff4ff);
  const c = new THREE.Color();
  for (let i = 0; i < BAR_COUNT; i++) {
    const f = Math.abs(((i / BAR_COUNT) * 2) % 2 - 1); // mirrored around the ring
    bars.setColorAt(i, c.copy(warm).lerp(cool, f));
  }
  bars.instanceColor.needsUpdate = true;
}
const barDummy = new THREE.Object3D();
const barHeights = new Float32Array(BAR_COUNT).fill(0.08);

function rebuildForQuality() {
  buildCorona();
  const detail = Quality.tier === "LOW" ? 3 : 4;
  for (const [mesh, radius] of [[core, 0.40], [shell, 0.56]]) {
    if (mesh.geometry.parameters?.detail === detail) continue;
    mesh.geometry.dispose();
    mesh.geometry = new THREE.IcosahedronGeometry(radius, detail);
  }
}
Quality.onChange(rebuildForQuality);
rebuildForQuality();

/* ---------- state machine ---------- */
let state = "idle";
let deepThinking = false;

const sLevel = new Spring(0.05, 90, 16);
const sBass = new Spring(0, 150, 20);
const sMid = new Spring(0, 150, 20);
const sTre = new Spring(0, 190, 22);
const sEnergy = new Spring(STATES.idle.energy, 40, 12);
const sGlow = new Spring(STATES.idle.glow, 40, 12);
const sRing = new Spring(STATES.idle.ring, 40, 12);
const sScale = new Spring(AMBIENT_SCALE, 60, 14);
const sWeight = ORDER.map((s, i) => new Spring(i === 0 ? 1 : 0, 55, 14));
const posSpring = {
  x: new Spring(HOME.x, 40, 12), y: new Spring(HOME.y, 40, 12), z: new Spring(HOME.z, 40, 12),
};

const colorCurrent = new THREE.Color(STATES.idle.color);
const accentCurrent = new THREE.Color(STATES.idle.accent);
let colorTarget = new THREE.Color(STATES.idle.color);
let accentTarget = new THREE.Color(STATES.idle.accent);

let impulse = 0;            // decaying transient from pulse()/word boundaries
let serverLevel = 0, serverLevelAt = 0, serverBands = null;
let fft = null, fftFresh = 0;
let envT = 0;

export function setState(s) {
  if (!STATES[s]) return;
  state = s;
  const def = STATES[s];
  sEnergy.target = def.energy;
  sGlow.target = def.glow;
  sRing.target = def.ring;
  colorTarget.set(def.color);
  accentTarget.set(s === "thinking" && deepThinking ? DEEP_ACCENT : new THREE.Color(def.accent));
  ORDER.forEach((name, i) => { sWeight[i].target = name === s ? 1 : 0; });
}
export function getState() { return state; }

// Repaint on a theme switch. DEEP_ACCENT is a captured colour and the springs
// still hold the old palette's targets, so re-apply the current state rather
// than leaving the orb the old hue until the next voice event.
onTheme(() => {
  DEEP_ACCENT.set(T.deepAccent);
  const s = state;
  state = null;
  setState(s);
});

/** Transient kick: a word landing, a barge-in, a manual poke. 0..1-ish. */
export function pulse(strength = 1) {
  impulse = Math.min(1.4, Math.max(impulse, Number(strength) || 0));
}

/* ---------- level + band sources ---------- */
JBus.on("voice.level", (d) => {
  serverLevel = Math.max(0, Math.min(1, d?.level || 0));
  serverLevelAt = performance.now();
  // Piper now ships a real 3-band split alongside the RMS (server/voice/speaker.py).
  serverBands = Array.isArray(d?.bands) && d.bands.length === 3 ? d.bands : null;
});
JBus.on("voice.fft", (d) => {
  if (d?.bins?.length) { fft = d.bins; fftFresh = performance.now(); }
});
JBus.on("voice.pulse", (d) => pulse(d?.strength ?? 0.8));
JBus.on("voice.listening", (d) => setState(d?.on ? "listening" : "idle"));
JBus.on("voice.speaking_start", () => setState("speaking"));
JBus.on("voice.speaking_end", () => { if (state === "speaking") setState("idle"); });
JBus.on("chat.thinking", (d) => {
  deepThinking = d?.path === "deep";
  setState("thinking");
});
JBus.on("chat.reply", () => { if (state === "thinking") setState("idle"); });

// Browser-TTS safety net: the utterance events in audio-out.js are the real
// signal, this only catches speech started by some other path.
setInterval(() => {
  if (window.speechSynthesis?.speaking && state !== "speaking") setState("speaking");
  else if (!window.speechSynthesis?.speaking && state === "speaking" &&
           performance.now() - serverLevelAt > 500) setState("idle");
}, 150);

/** Reduce a live FFT into bass/mid/treble. 64 bins over ~11 kHz (Piper) or
 *  ~24 kHz (mic): the splits below land roughly on voice fundamentals,
 *  formants, and sibilance. One pass, no allocation. */
const band = { bass: 0, mid: 0, tre: 0, all: 0 };
function readBands(bins) {
  const n = bins.length;
  const b1 = Math.max(2, Math.round(n * 0.09));
  const b2 = Math.max(b1 + 2, Math.round(n * 0.30));
  const b3 = Math.max(b2 + 2, Math.round(n * 0.72));
  let s0 = 0, s1 = 0, s2 = 0, sa = 0;
  for (let i = 0; i < n; i++) {
    const v = bins[i];
    sa += v;
    if (i < b1) s0 += v;
    else if (i < b2) s1 += v;
    else if (i < b3) s2 += v;
  }
  band.bass = Math.min(1, (s0 / b1 / 255) * 1.5);
  band.mid = Math.min(1, (s1 / (b2 - b1) / 255) * 2.2);
  band.tre = Math.min(1, (s2 / (b3 - b2) / 255) * 3.2);
  band.all = Math.min(1, (sa / n / 255) * 1.9);
  return band;
}

/** No analyser: build plausible bands from whatever scalar we do have, so the
 *  orb still behaves like it is hearing something rather than flatlining. */
function synthBands(level, t) {
  band.all = level;
  band.bass = level * (0.72 + 0.28 * Math.sin(t * 3.1));
  band.mid = level * (0.44 + 0.36 * Math.sin(t * 7.3 + 1.2));
  band.tre = level * (0.22 + 0.30 * Math.abs(Math.sin(t * 13.7)));
  return band;
}

function speechEnvelope(dt) { // cadence for browser TTS (no PCM to analyse)
  envT += dt;
  const cadence = 0.55 + 0.45 * Math.sin(envT * 9.1) * Math.sin(envT * 3.7 + 1.3);
  const pause = Math.sin(envT * 0.9) > 0.92 ? 0.15 : 1;
  return Math.max(0.08, cadence * pause);
}

/* ---------- sentinel post (hologram active -> orb steps aside) ---------- */
let sentinel = false;
export function setSentinel(on) {
  sentinel = on;
  const p = on ? SENTINEL : HOME;
  posSpring.x.target = p.x;
  posSpring.y.target = p.y;
  posSpring.z.target = p.z;
  sScale.target = on ? BUSY_SCALE : AMBIENT_SCALE;
}
// ANYTHING taking the stage sends the orb aside — a hologram, a generated
// model, a molecule, a simulation, a panel. Previously only hologram.load did,
// so asking for a design or a physics run left a giant orb sitting on top of
// the thing you actually wanted to look at.
for (const t of ["hologram.load", "design.model", "molsim.show", "sim.impact",
                 "sim.scenario", "scenario.result", "ui.open"]) {
  JBus.on(t, () => setSentinel(true));
}
JBus.on("hologram.closed", () => setSentinel(false));
// "Clear the screen" / everything closed -> the universe comes back.
JBus.on("ui.ambient", () => setSentinel(false));

/* ---------- interactions ---------- */
addEventListener("click", (e) => {
  if (e.target !== document.getElementById("stage-canvas")) return;
  if (raycast(e.clientX, e.clientY, [core, shell]).length) {
    pulse(1);
    document.getElementById("cmd-input")?.focus();
  }
});
addEventListener("dblclick", (e) => {
  if (e.target !== document.getElementById("stage-canvas")) return;
  if (raycast(e.clientX, e.clientY, [core, shell]).length) setSentinel(!sentinel);
});

/* ---------- frame ---------- */
const _drift = new THREE.Euler();
onFrame((dt, t) => {
  U.uTime.value = t;
  const now = performance.now();

  // ---- level + bands, in priority order
  let b;
  if (fft && now - fftFresh < 200) {
    b = readBands(fft);
  } else if (now - serverLevelAt < 300) {
    if (serverBands) {
      band.all = serverLevel;
      band.bass = serverBands[0]; band.mid = serverBands[1]; band.tre = serverBands[2];
      b = band;
    } else {
      b = synthBands(serverLevel, t);
    }
  } else if (state === "speaking") {
    b = synthBands(speechEnvelope(dt), t);
  } else if (state === "listening") {
    b = synthBands(0.16 + 0.06 * Math.sin(t * 2.2), t);
  } else if (state === "thinking") {
    b = synthBands(0.30 + 0.12 * Math.sin(t * 12), t);
  } else {
    b = synthBands(0.05 + 0.03 * Math.sin(t * 1.1), t);
  }

  impulse = Math.max(0, impulse - dt * 2.6);
  sLevel.target = Math.min(1, b.all + impulse * 0.35);
  sBass.target = Math.min(1, b.bass + impulse * 0.45);
  sMid.target = Math.min(1, b.mid + impulse * 0.25);
  sTre.target = Math.min(1, b.tre + impulse * 0.30);

  sLevel.update(dt); sBass.update(dt); sMid.update(dt); sTre.update(dt);
  sEnergy.update(dt); sGlow.update(dt); sRing.update(dt); sScale.update(dt);
  posSpring.x.update(dt); posSpring.y.update(dt); posSpring.z.update(dt);

  U.uLevel.value = sLevel.value;
  U.uBass.value = sBass.value;
  U.uMid.value = sMid.value;
  U.uTre.value = sTre.value;
  U.uEnergy.value = sEnergy.value;
  U.uGlow.value = sGlow.value;
  U.uPulse.value = impulse;

  // state weights crossfade -> shader behaviour crossfades
  const w = U.uW.value;
  w.set(
    sWeight[0].update(dt), sWeight[1].update(dt),
    sWeight[2].update(dt), sWeight[3].update(dt)
  );

  colorCurrent.lerp(colorTarget, Math.min(1, dt * 5));
  accentCurrent.lerp(accentTarget, Math.min(1, dt * 5));
  U.uColor.value.copy(colorCurrent);
  U.uAccent.value.copy(accentCurrent);
  barMat.color.copy(colorCurrent);
  barMat.opacity = 0.42 + sLevel.value * 0.35;

  // ---- position: levitation + a slow figure-drift so it never sits still
  const gx = posSpring.x.value + Math.sin(t * 0.31) * 0.035;
  const gy = posSpring.y.value + Math.sin(t * 0.9) * 0.06 + Math.sin(t * 0.23) * 0.03;
  const gz = posSpring.z.value + Math.cos(t * 0.27) * 0.03;
  group.position.set(gx, gy, gz);
  group.scale.setScalar(sScale.value);
  reactor?.update(dt, t, camera);
  star?.update(dt, t, camera);
  atom?.update(dt, t, camera);
  blob?.update(dt, t, camera);

  // ---- glow halos: follow the orb in world space, always face the camera.
  // Scale breathes with voice level so the light visibly swells when he speaks.
  const halo = sScale.value * (1.0 + sLevel.value * 0.28 + impulse * 0.35);
  glowAtmos.position.set(gx, gy, gz);
  glowAtmos.quaternion.copy(camera.quaternion);
  glowAtmos.scale.setScalar(halo);
  glowCore.position.set(gx, gy, gz);
  glowCore.quaternion.copy(camera.quaternion);
  glowCore.scale.setScalar(halo);

  // Drifting rotation on all three axes — an orb that only spins on Y is a ball.
  // NOT for ATOM. Its orbits are a flat emblem in the XY plane, so a continuous
  // Y spin turns that plane edge-on and all three ellipses collapse onto each
  // other into a single vertical line — which looked like the fan was never
  // applied at all, when in fact the carriers were correctly at 0/60/120 the
  // whole time. This also stomped the atom's own z drift every frame.
  if (!ATM) {
    group.rotation.y += dt * (0.16 + sEnergy.value * 0.22);
    _drift.set(
      Math.sin(t * 0.17) * 0.16,
      group.rotation.y,
      Math.sin(t * 0.13 + 1.7) * 0.12
    );
    group.rotation.x = _drift.x;
    group.rotation.z = _drift.z;
  }

  // ---- ground pool tracks the orb in world space
  const gs = sScale.value;
  ground.position.set(gx, 0.015, gz);
  ground.scale.setScalar((3.0 + sLevel.value * 0.9 + impulse * 0.6) * gs);

  // ---- rings: real mechanical tumble on top of the shader sweep
  const rs = sRing.value;
  rings[0].rotation.y += dt * 0.42 * rs;
  rings[0].rotation.x += dt * 0.09 * rs;
  rings[1].rotation.y -= dt * 0.28 * rs;
  rings[1].rotation.z += dt * 0.17 * rs;
  rings[2].rotation.x += dt * 0.35 * rs;
  rings[2].rotation.y += dt * 0.06 * rs;

  // ---- equator bars: the literal readout of his voice
  const live = fft && now - fftFresh < 200;
  const level = sLevel.value;
  for (let i = 0; i < BAR_COUNT; i++) {
    const a = (i / BAR_COUNT) * Math.PI * 2;
    let h;
    if (live) {
      // mirror the spectrum across the ring so both sides read symmetrically
      const k = i < BAR_COUNT / 2 ? i : BAR_COUNT - 1 - i;
      const bin = Math.min(fft.length - 1, Math.floor((k / (BAR_COUNT / 2)) * fft.length * 0.75));
      h = 0.05 + (fft[bin] / 255) * 0.52;
    } else {
      h = 0.05 + level * 0.46 *
        Math.abs(Math.sin(a * 3 + t * (state === "speaking" ? 10 : 2.4) + Math.sin(i)));
    }
    barHeights[i] += (h - barHeights[i]) * Math.min(1, dt * 18);
    barDummy.position.set(Math.cos(a) * 0.70, Math.sin(t * 0.8 + a * 2) * 0.012, Math.sin(a) * 0.70);
    // yaw -a then roll -90°: the bar's growth axis (+Y) points radially outward
    barDummy.rotation.set(0, -a, -Math.PI / 2);
    barDummy.scale.set(1, barHeights[i] / 0.09, 1);
    barDummy.updateMatrix();
    bars.setMatrixAt(i, barDummy.matrix);
  }
  bars.instanceMatrix.needsUpdate = true;
});

window.JarvisOrb = { setState, getState, setSentinel, pulse };
