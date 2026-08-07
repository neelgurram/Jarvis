// JARVIS Orb — the floating 3D holographic presence of JARVIS himself.
// A particle-shell icosahedron core with gyroscopic rings that levitates over
// the workspace and reacts to JARVIS's voice: it pulses and deforms while he
// speaks, ripples softly while listening, spins hot while thinking.
//
// Voice reactivity sources (best available wins):
//   1. JBus local event 'voice.level' {level: 0..1}  — real amplitude (Piper/audio path)
//   2. speechSynthesis.speaking poll — smoothed pseudo-envelope (browser TTS today)
// States: idle | listening | thinking | speaking   (window.JarvisOrb.setState)

import * as THREE from "three";

const { JBus } = window;

const SIZE = 240;

/* ---------- DOM host: floating, draggable, above panels ---------- */
const host = document.createElement("div");
host.id = "jarvis-orb";
host.style.cssText = `
  position: fixed; top: 64px; left: calc(50% - ${SIZE / 2}px);
  width: ${SIZE}px; height: ${SIZE}px; z-index: 28;
  cursor: grab; touch-action: none;`;
const label = document.createElement("div");
label.style.cssText = `
  position: absolute; bottom: -2px; left: 50%; transform: translateX(-50%);
  font-family: var(--font-mono); font-size: 9px; letter-spacing: 3px;
  color: var(--text-dim); text-align: center; pointer-events: none;
  text-shadow: 0 0 8px rgba(77,232,255,.4); transition: color .4s;`;
label.textContent = "IDLE";
host.appendChild(label);
document.body.appendChild(host);

/* ---------- Three.js micro-scene ---------- */
const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
renderer.setSize(SIZE, SIZE);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
host.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 50);
camera.position.set(0, 0, 6.2);

const CYAN = new THREE.Color(0x4de8ff);
const group = new THREE.Group();
scene.add(group);

// Core: glowing inner sphere + wireframe icosahedron whose vertices breathe.
const coreGlow = new THREE.Mesh(
  new THREE.SphereGeometry(0.62, 24, 24),
  new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.85,
    blending: THREE.AdditiveBlending, depthWrite: false })
);
group.add(coreGlow);

const icoGeo = new THREE.IcosahedronGeometry(1.25, 2);
const icoBase = icoGeo.attributes.position.array.slice(); // rest positions
const ico = new THREE.Mesh(
  icoGeo,
  new THREE.MeshBasicMaterial({ color: CYAN, wireframe: true, transparent: true,
    opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false })
);
group.add(ico);

// Particle shell.
const P_COUNT = 420;
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(P_COUNT * 3);
const pSeed = new Float32Array(P_COUNT);
for (let i = 0; i < P_COUNT; i++) {
  const v = new THREE.Vector3().randomDirection().multiplyScalar(1.65);
  pPos.set([v.x, v.y, v.z], i * 3);
  pSeed[i] = Math.random() * Math.PI * 2;
}
pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
const particles = new THREE.Points(
  pGeo,
  new THREE.PointsMaterial({ color: CYAN, size: 0.035, transparent: true,
    opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false })
);
group.add(particles);

// Gyroscopic rings.
function ring(radius, tube, tiltX, tiltZ) {
  const r = new THREE.Mesh(
    new THREE.TorusGeometry(radius, tube, 8, 90),
    new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.32,
      blending: THREE.AdditiveBlending, depthWrite: false })
  );
  r.rotation.set(tiltX, 0, tiltZ);
  group.add(r);
  return r;
}
const ringA = ring(1.95, 0.012, Math.PI / 2.2, 0.3);
const ringB = ring(2.2, 0.008, Math.PI / 1.7, -0.5);
const ringC = ring(1.75, 0.008, 0.4, Math.PI / 2.6);

/* ---------- State + voice envelope ---------- */
let state = "idle";
let level = 0;        // smoothed 0..1 voice level driving deformation
let targetLevel = 0;
let externalLevel = null; // real amplitude when provided
let lastExternal = 0;

const STATE_STYLE = {
  idle:      { label: "IDLE",      glow: 0.55, ringSpeed: 1.0, color: 0x4de8ff },
  listening: { label: "LISTENING", glow: 0.8,  ringSpeed: 1.6, color: 0x58ffb1 },
  thinking:  { label: "PROCESSING",glow: 0.9,  ringSpeed: 3.2, color: 0x4de8ff },
  speaking:  { label: "SPEAKING",  glow: 1.0,  ringSpeed: 2.0, color: 0x4de8ff },
};

function setState(s) {
  if (!STATE_STYLE[s] || state === s) return;
  state = s;
  const st = STATE_STYLE[s];
  label.textContent = st.label;
  label.style.color = s === "listening" ? "var(--green)" : "var(--text-dim)";
  const c = new THREE.Color(st.color);
  [coreGlow, ico, particles, ringA, ringB, ringC].forEach((m) => m.material.color.copy(c));
}

// Pseudo-envelope while browser TTS speaks (speechSynthesis audio can't be
// tapped by WebAudio, so we synthesize a natural speech-cadence envelope).
let envT = 0;
function speechEnvelope(dt) {
  envT += dt;
  // syllable-ish cadence: layered sines + occasional pauses
  const cadence =
    0.55 + 0.45 * Math.sin(envT * 9.1) * Math.sin(envT * 3.7 + 1.3);
  const pause = Math.sin(envT * 0.9) > 0.92 ? 0.15 : 1;
  return Math.max(0.08, cadence * pause);
}

// Poll browser TTS + drive state transitions not covered by bus events.
setInterval(() => {
  const speaking = window.speechSynthesis?.speaking;
  const now = performance.now();
  const externalFresh = externalLevel !== null && now - lastExternal < 300;
  if (speaking || externalFresh) setState("speaking");
  else if (state === "speaking") setState("idle");
}, 120);

/* ---------- Bus wiring ---------- */
JBus.on("chat.thinking", () => setState("thinking"));
JBus.on("chat.reply", () => { /* speaking state picked up by poll */ });
JBus.on("voice.level", (d) => {
  externalLevel = Math.max(0, Math.min(1, d.level ?? 0));
  lastExternal = performance.now();
});
JBus.on("orb.listening", (d) => setState(d?.on ? "listening" : "idle"));

/* ---------- Animation ---------- */
const clock = new THREE.Clock();
let visible = true;

function frame() {
  requestAnimationFrame(frame);
  if (!visible) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  const st = STATE_STYLE[state];

  // Voice level target
  if (state === "speaking") {
    const fresh = externalLevel !== null && performance.now() - lastExternal < 300;
    targetLevel = fresh ? externalLevel : speechEnvelope(dt);
  } else if (state === "listening") targetLevel = 0.18 + 0.06 * Math.sin(t * 2.2);
  else if (state === "thinking") targetLevel = 0.3 + 0.1 * Math.sin(t * 12);
  else targetLevel = 0.06 + 0.04 * Math.sin(t * 1.1);
  level += (targetLevel - level) * Math.min(1, dt * 14);

  // Core breathing + glow
  const pulse = 1 + level * 0.55;
  coreGlow.scale.setScalar(pulse * (0.95 + 0.05 * Math.sin(t * 2)));
  coreGlow.material.opacity = 0.35 + st.glow * 0.45 + level * 0.25;

  // Icosahedron vertex deformation — the "voice" of the orb
  const pos = icoGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const ix = i * 3;
    const bx = icoBase[ix], by = icoBase[ix + 1], bz = icoBase[ix + 2];
    const n = Math.sin(bx * 3.1 + t * 4.5) * Math.sin(by * 2.7 + t * 3.8) *
              Math.sin(bz * 3.7 + t * 5.1);
    const d = 1 + n * (0.04 + level * 0.34);
    pos.array[ix] = bx * d;
    pos.array[ix + 1] = by * d;
    pos.array[ix + 2] = bz * d;
  }
  pos.needsUpdate = true;
  ico.material.opacity = 0.32 + level * 0.5;

  // Particle shimmer drifting outward with voice
  const pp = pGeo.attributes.position;
  for (let i = 0; i < P_COUNT; i++) {
    const ix = i * 3;
    const s = 1 + 0.05 * Math.sin(t * 2.4 + pSeed[i]) + level * 0.22 * Math.sin(t * 8 + pSeed[i]);
    const inv = s / Math.hypot(pp.array[ix], pp.array[ix + 1], pp.array[ix + 2]) * 1.65;
    pp.array[ix] *= inv; pp.array[ix + 1] *= inv; pp.array[ix + 2] *= inv;
  }
  pp.needsUpdate = true;

  // Rings + slow levitation
  const rs = st.ringSpeed;
  ringA.rotation.y += dt * 0.5 * rs; ringA.rotation.x += dt * 0.11 * rs;
  ringB.rotation.y -= dt * 0.34 * rs; ringB.rotation.z += dt * 0.2 * rs;
  ringC.rotation.x += dt * 0.42 * rs;
  group.rotation.y += dt * 0.22;
  group.position.y = 0.1 * Math.sin(t * 0.9);
  host.style.transform = `translateY(${4 * Math.sin(t * 0.7)}px)`;

  renderer.render(scene, camera);
}
frame();

/* ---------- Dragging + interactions ---------- */
let drag = null;
host.addEventListener("pointerdown", (e) => {
  drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop, moved: false };
  host.setPointerCapture(e.pointerId);
  host.style.cursor = "grabbing";
});
host.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const nx = e.clientX - drag.x, ny = e.clientY - drag.y;
  if (Math.abs(nx - host.offsetLeft) + Math.abs(ny - host.offsetTop) > 3) drag.moved = true;
  host.style.left = Math.max(-40, Math.min(innerWidth - SIZE + 40, nx)) + "px";
  host.style.top = Math.max(30, Math.min(innerHeight - SIZE, ny)) + "px";
});
host.addEventListener("pointerup", () => {
  if (drag && !drag.moved) document.getElementById("chat-input")?.focus();
  drag = null;
  host.style.cursor = "grab";
});
host.addEventListener("dblclick", () => {
  // Double-click the orb: collapse/expand
  const small = host.dataset.small === "1";
  host.dataset.small = small ? "0" : "1";
  host.style.width = host.style.height = (small ? SIZE : 96) + "px";
  renderer.setSize(small ? SIZE : 96, small ? SIZE : 96);
});

// Save GPU when tab hidden.
document.addEventListener("visibilitychange", () => (visible = !document.hidden));

window.JarvisOrb = { setState, pulse: (l) => { externalLevel = l; lastExternal = performance.now(); } };
