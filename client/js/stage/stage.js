// The Stage — ONE WebGL renderer for everything volumetric (orb, holograms,
// environment). DOM glass panels float above it; head parallax moves both.
// Budget: <300k tris, <150 draw calls, zero per-frame allocations.

import * as THREE from "three";
import { Quality } from "../core/quality.js";

const canvas = document.getElementById("stage-canvas");

export const renderer = new THREE.WebGLRenderer({
  canvas, alpha: true, antialias: true, powerPreference: "high-performance",
});
renderer.setClearColor(0x000000, 0);

export const scene = new THREE.Scene();
export const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(0, 1.5, 7.2);
export const cameraBase = camera.position.clone();
export const lookTarget = new THREE.Vector3(0, 1.15, 0);

const frameHooks = [];
export function onFrame(fn) { frameHooks.push(fn); }

/* ---------- resize + quality ---------- */
function applySize() {
  const dpr = Math.min(devicePixelRatio || 1, Quality.params.dpr);
  renderer.setPixelRatio(dpr);
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  postfx?.resize?.(innerWidth, innerHeight, dpr);
}
addEventListener("resize", applySize);
Quality.onChange(() => applySize());

/* ---------- optional post-processing (set by postfx.js) ---------- */
let postfx = null;
export function setPostFx(fx) { postfx = fx; applySize(); }

/* ---------- raycast helper ---------- */
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
export function raycast(clientX, clientY, objects) {
  ndc.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return raycaster.intersectObjects(objects, true);
}

/* ---------- render loop ---------- */
const clock = new THREE.Clock();
let visible = true;
document.addEventListener("visibilitychange", () => {
  visible = !document.hidden;
  if (visible) clock.getDelta(); // don't integrate the hidden gap
});

function loop() {
  requestAnimationFrame(loop);
  if (!visible) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  for (const fn of frameHooks) {
    try { fn(dt, t); } catch (e) { console.error("[stage] frame hook", e); }
  }
  camera.lookAt(lookTarget);
  if (postfx?.enabled?.()) postfx.render(dt);
  else renderer.render(scene, camera);
  Quality.frame(dt * 1000);
}

applySize();
loop();

/* ---------- assemble the stage ---------- */
import("./environment.js").catch((e) => console.error("[stage] environment", e));
import("./postfx.js").catch((e) => console.info("[stage] postfx skipped", e?.message));
import("./parallax.js").catch((e) => console.error("[stage] parallax", e));
import("./orb/orb.js").catch((e) => console.error("[stage] orb", e));
