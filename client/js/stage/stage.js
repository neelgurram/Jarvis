// The Stage — ONE WebGL renderer for everything volumetric (orb, holograms,
// environment). DOM glass panels float above it; head parallax moves both.
// Budget: <300k tris, <150 draw calls, zero per-frame allocations.
//
// COLOR PIPELINE (read this before touching a shader):
//   working space = linear-sRGB, display = sRGB, tone curve = ACES filmic.
//   * HIGH tier renders through EffectComposer -> OutputPass applies the tone
//     curve + sRGB encode once, at the end, on the composited image.
//   * MED/LOW render straight to the canvas, so every material must encode
//     itself. Built-in three materials do this already; CUSTOM ShaderMaterials
//     must end their fragment shader with:
//         #include <tonemapping_fragment>
//         #include <colorspace_fragment>
//     three only injects the tone curve when drawing to the canvas, so the same
//     shader stays correct in both paths. Skipping it makes MED/LOW render
//     un-encoded (crushed, dirty) while HIGH looks right — that mismatch is why
//     the stage used to look flat.
//   ACES also gives us a highlight shoulder: additive glow can push past 1.0
//   and roll off to a hot white core instead of clipping into neon mush.

import * as THREE from "three";
import { T } from "../core/theme.js";
import { Quality } from "../core/quality.js";

const canvas = document.getElementById("stage-canvas");

export const renderer = new THREE.WebGLRenderer({
  canvas, alpha: true, antialias: true, powerPreference: "high-performance",
  stencil: false, preserveDrawingBuffer: true,
});
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

export const scene = new THREE.Scene();

/* Distance fog matched to the CSS backdrop (--bg-1 #04101f). Far geometry —
   grid, schematic lines, dust, background parts — dissolves into the backdrop
   instead of hanging in the void. On ADDITIVE materials three's fog multiplies
   the glow down toward this (near-black) colour, so additive layers fade out
   rather than washing out. Custom shaders replicate it via stageDepthFade(). */
export const STAGE_FOG = { color: T.fog, near: 9.5, far: 34.0 };
scene.fog = new THREE.Fog(STAGE_FOG.color, STAGE_FOG.near, STAGE_FOG.far);

export const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 120);
camera.position.set(0, 1.5, 7.2);
export const cameraBase = camera.position.clone();
export const lookTarget = new THREE.Vector3(0, 1.15, 0);

const frameHooks = [];
export function onFrame(fn) { frameHooks.push(fn); }

/* ---------- three-point studio rig (for SOLID / PBR models) ----------------
   Holo materials are unlit by design. Anything real — a GLB, a MeshStandard
   part, an imported scan — needs photons or it reads as a flat silhouette.
   Key (warm, high 3/4) + fill (cool, opposite, soft) + rim (cyan, behind) +
   a low hemisphere so shadow sides keep a hint of the room. The rig aims at
   studioTarget, which consumers move to their pedestal focal point.

   Refcounted: setStudioLighting(true, "hologram") / (false, "hologram"). The
   rig stays on while ANY consumer wants it, so two projectors can't fight. */
export const studioTarget = new THREE.Object3D();
studioTarget.position.set(0, 1.3, 0);
scene.add(studioTarget);

const studioRig = new THREE.Group();
studioRig.visible = false;
{
  const key = new THREE.DirectionalLight(0xfff2e2, 2.9);
  key.position.set(3.0, 4.4, 3.4);
  const fill = new THREE.DirectionalLight(0xa8d8ff, 0.95);
  fill.position.set(-3.4, 1.5, 2.2);
  const rim = new THREE.DirectionalLight(0x4de8ff, 2.6);
  rim.position.set(-1.6, 3.2, -3.6);
  const kicker = new THREE.DirectionalLight(0x1fa8c9, 1.1); // uplight from the plate
  kicker.position.set(0.4, -2.4, 1.4);
  for (const l of [key, fill, rim, kicker]) {
    l.target = studioTarget;
    studioRig.add(l);
  }
  studioRig.add(new THREE.HemisphereLight(0x9fd8ff, 0x061421, 0.65));
}
scene.add(studioRig);

const studioTags = new Set();
export function setStudioLighting(on, tag = "default") {
  if (on) studioTags.add(tag); else studioTags.delete(tag);
  studioRig.visible = studioTags.size > 0;
  return studioRig.visible;
}
export function setStudioTarget(x, y, z) { studioTarget.position.set(x, y, z); }

/* Lazy PMREM "studio" so metallic PBR reflects a room instead of rendering
   black. Built once, on first request; returns null if PMREM is unavailable. */
let studioEnv;
export function studioEnvironment() {
  if (studioEnv !== undefined) return studioEnv;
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
    card(0xfff4e6, 4.2, 4, 3, 3, 4, 3);    // warm key card
    card(0x9fd4ff, 1.7, 5, 3, -4, 2, 1);   // cool fill card
    card(0x4de8ff, 2.4, 4, 2, 0, 3, -4);   // cyan rim card
    card(0x08131f, 1.0, 12, 12, 0, -5, 0); // dark plate
    studioEnv = pm.fromScene(env, 0.04).texture;
    pm.dispose();
  } catch (e) {
    console.info("[stage] studio env unavailable", e?.message);
    studioEnv = null;
  }
  return studioEnv;
}

/* ---------- resize + quality ---------- */
const MAX_DPR = 2; // hard cap: the Victus is not rendering a 4x buffer for us
function applySize() {
  const dpr = Math.min(devicePixelRatio || 1, Quality.params.dpr, MAX_DPR);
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

// Debug capture: force N rendered frames even when the tab is hidden, so an
// offscreen preview can be screenshotted via stage-canvas.toDataURL(). Advances
// time so animated layers (orb glow, motion) show real motion, not frame 0.
window.__renderOnce = (frames = 30) => {
  for (let i = 0; i < frames; i++) {
    const dt = 0.016, t = clock.elapsedTime + dt;
    clock.elapsedTime = t;
    for (const fn of frameHooks) { try { fn(dt, t); } catch (e) {} }
    camera.lookAt(lookTarget);
    if (postfx?.enabled?.()) postfx.render(dt); else renderer.render(scene, camera);
  }
};

/* ---------- assemble the stage ---------- */
import("./environment.js").catch((e) => console.error("[stage] environment", e));
import("./postfx.js").catch((e) => console.info("[stage] postfx skipped", e?.message));
import("./parallax.js").catch((e) => console.error("[stage] parallax", e));
import("./orb/orb.js").catch((e) => console.error("[stage] orb", e));
