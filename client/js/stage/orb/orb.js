// Orb v2 — the JARVIS presence. Shader-displaced core, particle halo, three
// gyroscopic rings, and the voice equator: 56 radial FFT bars that visibly
// shape to his speech. States: idle / listening / thinking / speaking.
// Voice level priority: local FFT (client audio) > server RMS (Piper on the
// host) > pseudo-envelope over browser speechSynthesis (salvaged from v1).

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Quality } from "../../core/quality.js";
import { Spring } from "../../core/spring.js";
import { scene, onFrame, raycast } from "../stage.js";
import { CORE_VERT, CORE_FRAG, HALO_VERT, HALO_FRAG } from "./orb-shaders.js";

const COLORS = {
  idle: new THREE.Color(0x4de8ff),
  listening: new THREE.Color(0x58ffb1),
  thinking: new THREE.Color(0x4de8ff),
  thinkingDeep: new THREE.Color(0x9d7cff),
  speaking: new THREE.Color(0x7cebff),
};
const ENERGY = { idle: 0.15, listening: 0.4, thinking: 0.95, speaking: 0.65 };
const GLOW = { idle: 0.4, listening: 0.65, thinking: 0.8, speaking: 1.0 };
const RING_SPEED = { idle: 1.0, listening: 1.6, thinking: 3.4, speaking: 2.1 };

const group = new THREE.Group();
const HOME = new THREE.Vector3(0, 2.45, -2.2);
const SENTINEL = new THREE.Vector3(-3.4, 2.8, -2.6);
group.position.copy(HOME);
scene.add(group);

/* ---------- core ---------- */
const uniforms = {
  uTime: { value: 0 },
  uLevel: { value: 0 },
  uEnergy: { value: ENERGY.idle },
  uGlow: { value: GLOW.idle },
  uColor: { value: COLORS.idle.clone() },
};
const coreGeo = new THREE.IcosahedronGeometry(0.52, 4);
const core = new THREE.Mesh(
  coreGeo,
  new THREE.ShaderMaterial({
    uniforms, vertexShader: CORE_VERT, fragmentShader: CORE_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
);
group.add(core);

// wireframe pass over the same displaced surface — the visible structure
const wire = new THREE.Mesh(
  coreGeo,
  new THREE.ShaderMaterial({
    uniforms, vertexShader: CORE_VERT, fragmentShader: CORE_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    wireframe: true,
  })
);
wire.scale.setScalar(1.004);
group.add(wire);

// inner glow sprite (cheap bloom-independent halo)
function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(191,244,255,0.5)");
  grad.addColorStop(0.3, "rgba(77,232,255,0.16)");
  grad.addColorStop(1, "rgba(77,232,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const glowSprite = new THREE.Sprite(new THREE.SpriteMaterial({
  map: glowTexture(), transparent: true, blending: THREE.AdditiveBlending,
  depthWrite: false, opacity: 0.32,
}));
glowSprite.scale.setScalar(1.35);
group.add(glowSprite);

/* ---------- particle halo ---------- */
let halo = null;
function buildHalo() {
  if (halo) { group.remove(halo); halo.geometry.dispose(); halo.material.dispose(); }
  const n = Quality.params.orbParticles;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.randomDirection().multiplyScalar(0.6 + Math.pow(Math.random(), 2) * 0.32);
    pos.set([v.x, v.y, v.z], i * 3);
    seed[i] = Math.random() * 100;
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  halo = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime, uLevel: uniforms.uLevel,
      uColor: { value: uniforms.uColor.value }, uSize: { value: 2.0 },
    },
    vertexShader: HALO_VERT, fragmentShader: HALO_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  group.add(halo);
}
buildHalo();
Quality.onChange(buildHalo);

/* ---------- gyroscopic rings ---------- */
function ring(radius, tube, tiltX, tiltZ, opacity) {
  const r = new THREE.Mesh(
    new THREE.TorusGeometry(radius, tube, 6, 80),
    new THREE.MeshBasicMaterial({
      color: 0x4de8ff, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  r.rotation.set(tiltX, 0, tiltZ);
  group.add(r);
  return r;
}
const rings = [
  ring(1.0, 0.004, Math.PI / 2.2, 0.3, 0.28),
  ring(1.12, 0.003, Math.PI / 1.7, -0.5, 0.2),
  ring(0.9, 0.003, 0.4, Math.PI / 2.6, 0.22),
];

/* ---------- voice equator: 56 FFT bars ---------- */
const BAR_COUNT = 56;
const barGeo = new THREE.BoxGeometry(0.018, 0.09, 0.018);
barGeo.translate(0, 0.045, 0); // grow outward from base
const barMat = new THREE.MeshBasicMaterial({
  color: 0x7cebff, transparent: true, opacity: 0.6,
  blending: THREE.AdditiveBlending, depthWrite: false,
});
const bars = new THREE.InstancedMesh(barGeo, barMat, BAR_COUNT);
bars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
group.add(bars);
const barDummy = new THREE.Object3D();
const barHeights = new Float32Array(BAR_COUNT).fill(0.1);
let fft = null;          // Uint8Array when a local analyser is live
let fftFresh = 0;

/* ---------- state machine + level sources ---------- */
let state = "idle";
let deepThinking = false;
const sLevel = new Spring(0.05, 90, 16);
const sEnergy = new Spring(ENERGY.idle, 40, 12);
const sGlow = new Spring(GLOW.idle, 40, 12);
const sScale = new Spring(1, 60, 14);
const posSpring = { // spring toward home/sentinel
  x: new Spring(HOME.x, 40, 12), y: new Spring(HOME.y, 40, 12), z: new Spring(HOME.z, 40, 12),
};
const colorCurrent = COLORS.idle.clone();
let colorTarget = COLORS.idle;

let serverLevel = 0, serverLevelAt = 0;
let envT = 0;

export function setState(s) {
  if (!ENERGY[s] || s === state) return;
  state = s;
  sEnergy.target = ENERGY[s];
  sGlow.target = GLOW[s];
  colorTarget = s === "thinking" && deepThinking ? COLORS.thinkingDeep : COLORS[s];
}

function speechEnvelope(dt) { // salvaged v1 cadence for browser TTS
  envT += dt;
  const cadence = 0.55 + 0.45 * Math.sin(envT * 9.1) * Math.sin(envT * 3.7 + 1.3);
  const pause = Math.sin(envT * 0.9) > 0.92 ? 0.15 : 1;
  return Math.max(0.08, cadence * pause);
}

JBus.on("voice.level", (d) => {
  serverLevel = Math.max(0, Math.min(1, d.level || 0));
  serverLevelAt = performance.now();
});
JBus.on("voice.fft", (d) => { fft = d.bins; fftFresh = performance.now(); });
JBus.on("voice.listening", (d) => setState(d.on ? "listening" : "idle"));
JBus.on("voice.speaking_start", () => setState("speaking"));
JBus.on("voice.speaking_end", () => { if (state === "speaking") setState("idle"); });
JBus.on("chat.thinking", (d) => {
  deepThinking = d?.path === "deep";
  setState("thinking");
});
JBus.on("chat.reply", () => { if (state === "thinking") setState("idle"); });

// Browser-TTS fallback: poll speechSynthesis (no other signal exists for it).
setInterval(() => {
  if (window.speechSynthesis?.speaking && state !== "speaking") setState("speaking");
  else if (!window.speechSynthesis?.speaking && state === "speaking" &&
           performance.now() - serverLevelAt > 400) setState("idle");
}, 150);

/* ---------- sentinel post (hologram active -> orb steps aside) ---------- */
let sentinel = false;
export function setSentinel(on) {
  sentinel = on;
  const p = on ? SENTINEL : HOME;
  posSpring.x.target = p.x;
  posSpring.y.target = p.y;
  posSpring.z.target = p.z;
  sScale.target = on ? 0.55 : 1;
}
JBus.on("hologram.load", () => setSentinel(true));
JBus.on("hologram.closed", () => setSentinel(false));

/* ---------- interactions ---------- */
addEventListener("click", (e) => {
  if (e.target !== document.getElementById("stage-canvas")) return;
  const hits = raycast(e.clientX, e.clientY, [core]);
  if (hits.length) document.getElementById("cmd-input")?.focus();
});
addEventListener("dblclick", (e) => {
  if (e.target !== document.getElementById("stage-canvas")) return;
  if (raycast(e.clientX, e.clientY, [core]).length) setSentinel(!sentinel);
});

/* ---------- frame ---------- */
onFrame((dt, t) => {
  uniforms.uTime.value = t;

  // level priority: fresh FFT > fresh server RMS > envelope/idle
  const now = performance.now();
  let target;
  if (fft && now - fftFresh < 200) {
    let sum = 0;
    for (let i = 0; i < fft.length; i++) sum += fft[i];
    target = Math.min(1, (sum / fft.length / 255) * 1.8);
  } else if (now - serverLevelAt < 300) {
    target = serverLevel;
  } else if (state === "speaking") {
    target = speechEnvelope(dt);
  } else if (state === "listening") {
    target = 0.16 + 0.06 * Math.sin(t * 2.2);
  } else if (state === "thinking") {
    target = 0.3 + 0.12 * Math.sin(t * 12);
  } else {
    target = 0.05 + 0.03 * Math.sin(t * 1.1);
  }
  sLevel.target = target;

  sLevel.update(dt); sEnergy.update(dt); sGlow.update(dt); sScale.update(dt);
  posSpring.x.update(dt); posSpring.y.update(dt); posSpring.z.update(dt);
  uniforms.uLevel.value = sLevel.value;
  uniforms.uEnergy.value = sEnergy.value;
  uniforms.uGlow.value = sGlow.value;
  colorCurrent.lerp(colorTarget, Math.min(1, dt * 5));
  uniforms.uColor.value.copy(colorCurrent);
  barMat.color.copy(colorCurrent);
  rings.forEach((r) => r.material.color.copy(colorCurrent));
  glowSprite.material.opacity = 0.12 + sGlow.value * 0.12 + sLevel.value * 0.1;
  glowSprite.scale.setScalar(1.2 + sLevel.value * 0.45);

  // position + levitation + scale
  group.position.set(
    posSpring.x.value,
    posSpring.y.value + 0.07 * Math.sin(t * 0.9),
    posSpring.z.value
  );
  group.scale.setScalar(sScale.value);
  group.rotation.y += dt * 0.25;

  // rings
  const rs = RING_SPEED[state] || 1;
  rings[0].rotation.y += dt * 0.5 * rs;
  rings[0].rotation.x += dt * 0.11 * rs;
  rings[1].rotation.y -= dt * 0.34 * rs;
  rings[1].rotation.z += dt * 0.2 * rs;
  rings[2].rotation.x += dt * 0.42 * rs;

  // voice equator bars
  const level = sLevel.value;
  for (let i = 0; i < BAR_COUNT; i++) {
    const a = (i / BAR_COUNT) * Math.PI * 2;
    let h;
    if (fft && now - fftFresh < 200) {
      const bin = Math.floor((i / BAR_COUNT) * fft.length);
      h = 0.06 + (fft[bin] / 255) * 0.55;
    } else {
      h = 0.06 + level * 0.5 *
        Math.abs(Math.sin(a * 3 + t * (state === "speaking" ? 10 : 2.4) + Math.sin(i)));
    }
    barHeights[i] += (h - barHeights[i]) * Math.min(1, dt * 18);
    barDummy.position.set(Math.cos(a) * 0.72, 0, Math.sin(a) * 0.72);
    // yaw -a then roll -90°: the bar's growth axis (+Y) points radially outward
    barDummy.rotation.set(0, -a, -Math.PI / 2);
    barDummy.scale.set(1, barHeights[i] / 0.09, 1);
    barDummy.updateMatrix();
    bars.setMatrixAt(i, barDummy.matrix);
  }
  bars.instanceMatrix.needsUpdate = true;
});

window.JarvisOrb = { setState, setSentinel };
