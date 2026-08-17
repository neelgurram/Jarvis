// Stage environment — the holo-table itself.
//
// Four layers, back to front:
//   1. FLOOR   one shaded disc: radial gradient plate + distance-faded polar
//              grid + a soft projection pool under the working volume. No hard
//              horizon, no line soup — the grid dissolves into the backdrop.
//   2. CONE    the projection volume rising off the plate. Bright at the base,
//              denser at the silhouette (cheap volumetric), fading upward.
//   3. DUST    depth-graded motes drifting in the beam. Animated entirely on
//              the GPU — zero per-frame CPU work, zero allocations.
//   4. VIGNETTE  a DOM gradient over the canvas. Free, works at every tier,
//              keeps the eye on the centre of frame.
//
// Everything fades with view distance using the same near/far as scene.fog, so
// nothing floats disconnected from the backdrop.

import * as THREE from "three";
import { T, onTheme } from "../core/theme.js";
import { Quality } from "../core/quality.js";
import { scene, onFrame, renderer, STAGE_FOG } from "./stage.js";

const HOLO_DISPLAY = document.body.classList.contains("holo-display");

/* Centre of the working volume. Not a spotlight for one pedestal — the pool and
   the cone are wide enough to cover the whole projection zone, so the viewer
   and molecule pedestals both sit inside the light. Consumers can nudge it. */
const FOCUS = HOLO_DISPLAY ? { x: 0.0, z: 0.45 } : { x: 0.85, z: 0.3 };

const C_GRID = new THREE.Color(T.grid);
const C_GLOW = new THREE.Color(T.glow);

/* ================= 1. floor plate ================= */
const floorUniforms = {
  uTime: { value: 0 },
  uGrid: { value: C_GRID.clone() },
  uGlow: { value: C_GLOW.clone() },
  uFocus: { value: new THREE.Vector2(FOCUS.x, -FOCUS.z) }, // local XY == world (x,-z)
  uStrength: { value: 0.55 },
  uFog: { value: new THREE.Vector2(STAGE_FOG.near + 4.0, STAGE_FOG.far + 6.0) },
};

const FLOOR_VERT = /* glsl */ `
varying vec2 vP;
varying float vDist;
void main() {
  vP = position.xy;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const FLOOR_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uGrid;
uniform vec3 uGlow;
uniform vec2 uFocus;
uniform float uStrength;
uniform vec2 uFog;
varying vec2 vP;
varying float vDist;

float lineMask(float d, float w) { return 1.0 - smoothstep(w * 0.3, w, d); }

void main() {
  float r = length(vP);
  float a = atan(vP.y, vP.x) + uTime * 0.006; // barely-there drift

  // Derivative-matched width: the line is the same thickness on screen whether
  // it is under your nose or 15 metres out, so it never fattens or aliases.
  float aa = max(fwidth(r), 1e-4);
  float w = max(aa * 1.7, 0.007);

  float rs = 0.9;
  float dRing = abs(fract(r / rs + 0.5) - 0.5) * rs;
  float grid = lineMask(dRing, w) * 0.46;

  float rm = 3.6;                                  // majors read as datum rings
  float dMaj = abs(fract(r / rm + 0.5) - 0.5) * rm;
  grid += lineMask(dMaj, w * 1.5) * 0.5;

  float ss = 6.2831853 / 24.0;                     // 24 spokes, even arc width
  float dSpoke = abs(fract(a / ss + 0.5) - 0.5) * ss * r;
  grid += lineMask(dSpoke, w) * 0.3 * smoothstep(1.2, 3.4, r);

  grid *= smoothstep(0.5, 1.4, r);                 // clear centre under the beam

  // Radial falloff + a long dissolve at the rim: no hard horizon line.
  grid *= exp(-r * 0.19) * (1.0 - smoothstep(10.5, 17.0, r));
  grid *= 0.86 + 0.14 * sin(a - uTime * 0.09 + r * 0.11); // slow living sweep

  float pd = length(vP - uFocus);
  float pool = exp(-pd * pd * 0.11) * uStrength;   // contact glow / light pool
  float haze = exp(-r * 0.15) * 0.10;              // plate ambience

  float fog = 1.0 - smoothstep(uFog.x, uFog.y, vDist);
  float energy = (grid * 0.62 + pool * 0.22 + haze) * fog;

  vec3 col = mix(uGrid, uGlow, clamp(pool * 0.85 + grid * 0.3, 0.0, 1.0));
  gl_FragColor = vec4(col * energy, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const floor = new THREE.Mesh(
  new THREE.CircleGeometry(18, 128),
  new THREE.ShaderMaterial({
    uniforms: floorUniforms,
    vertexShader: FLOOR_VERT,
    fragmentShader: FLOOR_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.02;
floor.renderOrder = -10;
scene.add(floor);

/* ================= 2. projection cone ================= */
const coneUniforms = {
  uTime: { value: 0 },
  uColor: { value: C_GLOW.clone() },
  uStrength: { value: 0.55 },
};

const CONE_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
varying float vH;
varying float vA;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  vH = uv.y;                       // 0 at the plate, 1 at the top
  vA = uv.x;
  gl_Position = projectionMatrix * mv;
}
`;

const CONE_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uStrength;
varying vec3 vNormal;
varying vec3 vView;
varying float vH;
varying float vA;
void main() {
  float ndv = abs(dot(normalize(vNormal), normalize(vView)));

  // Grazing angles look through more of the shell, so density peaks in a band
  // just INSIDE the silhouette; feather then drives it back to zero exactly at
  // the silhouette itself. Without the feather an open cone draws its own edge
  // and the beam reads as a solid trapezoid instead of light.
  float graze = pow(1.0 - ndv, 1.7);
  float feather = smoothstep(0.0, 0.38, ndv);
  float density = (0.28 + graze * 0.85) * feather;

  float vert = pow(1.0 - clamp(vH, 0.0, 1.0), 2.6);   // dense at the plate
  vert *= smoothstep(0.0, 0.06, vH);                  // no hard rim on the floor
  float striate = 0.86 + 0.14 * sin(vA * 50.2655 + uTime * 0.22);
  float breathe = 0.92 + 0.08 * sin(uTime * 0.31);

  float energy = vert * density * striate * breathe * uStrength * 0.05;
  gl_FragColor = vec4(uColor * energy, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const cone = new THREE.Mesh(
  new THREE.CylinderGeometry(3.5, 2.25, 4.2, 56, 1, true),
  new THREE.ShaderMaterial({
    uniforms: coneUniforms,
    vertexShader: CONE_VERT,
    fragmentShader: CONE_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
);
cone.position.set(FOCUS.x, 2.1, FOCUS.z);
cone.renderOrder = -9;
scene.add(cone);

/* ================= 3. dust motes (GPU-animated) ================= */
const dustUniforms = {
  uTime: { value: 0 },
  uPix: { value: 600 },
  uColor: { value: C_GLOW.clone() },
  uFog: { value: new THREE.Vector2(STAGE_FOG.near + 2.0, STAGE_FOG.far) },
};

const DUST_VERT = /* glsl */ `
attribute vec3 aSeed;   // x phase, y rise speed, z world size
uniform float uTime;
uniform float uPix;
uniform vec2 uFog;
varying float vAlpha;
void main() {
  vec3 p = position;
  p.y = mod(p.y + uTime * aSeed.y, 7.4);
  p.x += sin(uTime * 0.11 + aSeed.x) * 0.45;
  p.z += cos(uTime * 0.09 + aSeed.x * 1.7) * 0.45;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = max(-mv.z, 0.6);

  gl_PointSize = clamp(aSeed.z * uPix / dist, 1.0, 8.0);

  float nearFade = smoothstep(0.9, 2.6, dist);              // no giant blobs
  float farFade = 1.0 - smoothstep(uFog.x, uFog.y, dist);   // recede into fog
  float band = smoothstep(0.0, 0.9, p.y) * (1.0 - smoothstep(5.2, 7.4, p.y));
  vAlpha = nearFade * farFade * band * (0.18 + aSeed.z * 6.0);

  gl_Position = projectionMatrix * mv;
}
`;

const DUST_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float soft = smoothstep(0.5, 0.06, d);          // round, no square sprites
  float core = smoothstep(0.16, 0.0, d) * 0.55;
  float e = (soft * 0.55 + core) * vAlpha;
  if (e <= 0.001) discard;
  gl_FragColor = vec4(uColor * e, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

let dust = null;
function buildDust() {
  if (dust) {
    scene.remove(dust);
    dust.geometry.dispose();
    dust.material.dispose();
    dust = null;
  }
  const count = Math.max(60, Quality.params.particles | 0);
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Cluster toward the working volume, sparse out at the rim.
    const a = Math.random() * Math.PI * 2;
    const r = Math.pow(Math.random(), 0.65) * 9.5;
    pos[i * 3] = FOCUS.x + Math.cos(a) * r;
    pos[i * 3 + 1] = Math.random() * 7.4;
    pos[i * 3 + 2] = FOCUS.z + Math.sin(a) * r * 0.85 - 1.0;
    seed[i * 3] = Math.random() * Math.PI * 2;
    seed[i * 3 + 1] = 0.05 + Math.random() * 0.11;          // rise speed
    seed[i * 3 + 2] = 0.006 + Math.pow(Math.random(), 2) * 0.026; // world size
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 3));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(FOCUS.x, 3.7, FOCUS.z), 16);
  dust = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms: dustUniforms,
    vertexShader: DUST_VERT,
    fragmentShader: DUST_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }));
  dust.frustumCulled = false; // positions move in the shader
  dust.renderOrder = -8;
  scene.add(dust);
}
buildDust();

/* ================= 3b. nebula skydome (SOLAR only) =================
   A starfield over black leaves the corners dead — the frame reads as an orb
   on an empty page rather than a window onto a galaxy. This is the dust the
   stars sit in: three octaves of value noise on the inside of a big sphere,
   drifting slowly, warm toward the middle of the frame and cold at the edges.

   It is one draw call with no lighting and no depth write, rendered first, so
   everything else lands on top of it unchanged.                             */
const NEBULA_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const NEBULA_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3  uWarm;
uniform vec3  uCool;
uniform float uGain;
varying vec3 vDir;

float hash(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
}
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
        mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
        mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
void main() {
  vec3 d = vDir;
  float t = uTime * 0.012;
  // Three octaves is the floor for something that reads as cloud rather than
  // as noise; a fourth costs more than it shows at this brightness.
  float n = vnoise(d * 2.1 + vec3(t, 0.0, 0.0)) * 0.55
          + vnoise(d * 4.7 - vec3(0.0, t, 0.0)) * 0.30
          + vnoise(d * 9.3 + vec3(0.0, 0.0, t)) * 0.15;
  n = smoothstep(0.44, 0.95, n);

  // DUST LANES. A purely additive nebula has no darks, and a field with no
  // darks has no depth — every part of it is "in front", so it reads as one
  // flat sheet of haze. This is the cold foreground dust: a second, coarser
  // noise field that CUTS the glow where it sits, putting some of the cloud
  // visibly nearer than the rest.
  float dust = vnoise(d * 1.35 - vec3(t * 0.6, t * 0.35, 0.0)) * 0.65
             + vnoise(d * 3.1 + vec3(0.0, t * 0.4, t * 0.2)) * 0.35;
  n *= mix(0.28, 1.0, smoothstep(0.34, 0.66, dust));

  // Warm core, cold rim — the same falloff the vignette used to fake, but as
  // light rather than as darkness, so the corners still carry colour.
  float centre = pow(max(0.0, d.z * -1.0) * 0.5 + 0.5, 1.4);
  vec3 col = mix(uCool, uWarm, centre * 0.85);

  gl_FragColor = vec4(col * n * uGain, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const nebulaUniforms = {
  uTime: { value: 0 },
  // Back to theme-derived. These were pinned to a blue-purple for the atom
  // build; left hardcoded they would put a cold field behind SOLAR's amber.
  // (ICE disables the skydome outright — its starCount is below the gate.)
  uWarm: { value: new THREE.Color(T.glow) },
  uCool: { value: new THREE.Color(T.grid) },
  uGain: { value: T.starCount > 3000 ? 0.26 : 0.0 },
};
const nebula = new THREE.Mesh(
  new THREE.SphereGeometry(90, 32, 24),
  new THREE.ShaderMaterial({
    uniforms: nebulaUniforms,
    vertexShader: NEBULA_VERT, fragmentShader: NEBULA_FRAG,
    side: THREE.BackSide, depthWrite: false, depthTest: false,
    blending: THREE.AdditiveBlending, transparent: true,
  }),
);
nebula.renderOrder = -100;
nebula.frustumCulled = false;
nebula.visible = nebulaUniforms.uGain.value > 0;
scene.add(nebula);

/* ================= 4. vignette (DOM, every tier) ================= */
(function vignette() {
  if (document.getElementById("stage-vignette")) return;
  const el = document.createElement("div");
  el.id = "stage-vignette";
  // z-index 2 == above the canvas (0) and the scanline film (1), below every
  // glass panel (10+), so it darkens the stage without touching the UI.
  el.style.cssText = "position:fixed;inset:0;z-index:2;pointer-events:none";
  el.style.background =
    "radial-gradient(ellipse 78% 68% at 50% 44%, rgba(1,4,10,0) 0%," +
    "rgba(1,4,10,0.06) 62%, rgba(1,4,10,0.22) 86%, rgba(1,4,10,0.38) 100%)";
  document.body.appendChild(el);
})();

/* ================= public knobs ================= */
// SOLAR wants deep space, not a lit studio: the floor is a faint suggestion
// under the orb rather than a bright instrument plate competing with the stars.
const BASE_STRENGTH = T.floor ?? 0.55;
let strengthTarget = BASE_STRENGTH;
let strength = BASE_STRENGTH;
const focusTarget = new THREE.Vector2(FOCUS.x, FOCUS.z);

/** Move the projection pool + cone (world XZ). Eased, never snaps. */
export function setStageFocus(x, z) { focusTarget.set(x, z); }

/** 0..1.4 — how hot the plate glows. Raise while a hologram is projecting. */
export function setEmitterStrength(v) {
  strengthTarget = Math.max(0, Math.min(1.4, v || 0));
}

/** Hide the holo-table entirely. The reference is an object in SPACE — a
    bright orange floor grid under it is what made every orb read as a
    videogame prop rather than something floating in the dark. */
export function setStageFloor(on) {
  floor.visible = on;
  cone.visible = on;
  if (dust) dust.visible = on;
}

export const stageEnvironment = { setStageFocus, setEmitterStrength, setStageFloor };

/* The plate reacts to whichever projector is live: the pool slides under the
   subject and the beam comes up. Wired on the bus rather than by importing the
   projectors, so environment.js stays a leaf and nothing has to call us. Pedestal
   coordinates mirror the ones each projector declares. */
const PROJECTORS = HOLO_DISPLAY
  ? { "hologram.load": [0, 0.5], "molsim.show": [0, 0.5], "design.model": [0, 0.5],
      "sim.scenario": [0, 0.3], "sim.process": [0, 0.3] }
  : { "hologram.load": [1.75, 0.2], "molsim.show": [0.1, 0.4], "design.model": [0.1, 0.4],
      "sim.scenario": [0.1, 0.3], "sim.process": [0.1, 0.3] };
const IDLE_TOPICS = ["hologram.close", "hologram.closed", "molsim.close",
  "design.clear", "sim.clear", "sim.process.clear"];

import("../core/bus.js").then(({ JBus }) => {
  for (const [topic, xz] of Object.entries(PROJECTORS)) {
    JBus.on(topic, () => { setStageFocus(xz[0], xz[1]); setEmitterStrength(1.0); });
  }
  for (const topic of IDLE_TOPICS) {
    JBus.on(topic, () => { setStageFocus(FOCUS.x, FOCUS.z); setEmitterStrength(0.55); });
  }
}).catch(() => { /* stage still works standalone */ });

/* ================= frame ================= */
let lastPixH = -1;
const FOV_K = 1 / (2 * Math.tan((50 * Math.PI) / 360)); // matches camera fov 50

onFrame((dt, t) => {
  floorUniforms.uTime.value = t;
  coneUniforms.uTime.value = t;
  dustUniforms.uTime.value = t;
  nebulaUniforms.uTime.value = t;

  // gl_PointSize is in device pixels — keep motes the same apparent size at any
  // DPR / window height. Only recomputed when the buffer actually changes.
  const h = renderer.domElement.height;
  if (h !== lastPixH) {
    lastPixH = h;
    dustUniforms.uPix.value = h * FOV_K;
  }

  const k = Math.min(1, dt * 3.2); // critically-damped-feeling ease, no pops
  strength += (strengthTarget - strength) * k;
  floorUniforms.uStrength.value = strength;
  coneUniforms.uStrength.value = strength;

  const fx = floorUniforms.uFocus.value;
  fx.x += (focusTarget.x - fx.x) * k;
  fx.y += (-focusTarget.y - fx.y) * k;
  cone.position.x += (focusTarget.x - cone.position.x) * k;
  cone.position.z += (focusTarget.y - cone.position.z) * k;
});

Quality.onChange(() => {
  buildDust();
  lastPixH = -1;
});

/* ================= 4. starfield =================
   A deep field behind everything on a large shell, so the orb reads as
   suspended in space rather than parked in a lit studio — the single biggest
   difference between the two looks. Points rather than a texture: no asset to
   ship, and every star twinkles on the GPU for free. */
let starField = null;

function buildStars() {
  if (starField) {
    scene.remove(starField);
    starField.geometry.dispose();
    starField.material.dispose();
    starField = null;
  }
  const n = Math.round((T.starCount || 900) * (Quality.tier === "LOW" ? 0.45 : 1));
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  const size = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * 2 - 1;
    const th = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - u * u));
    // Several depths, and much closer than before: one distant shell reads as
    // a flat backdrop, whereas layered stars give the screen actual depth and
    // sell "you are inside this" rather than "there is a picture behind it".
    const R = 14 + Math.pow(Math.random(), 0.7) * 44;
    pos[i * 3] = Math.cos(th) * r * R;
    pos[i * 3 + 1] = u * R * 0.85;                 // all around, not just above
    pos[i * 3 + 2] = Math.sin(th) * r * R;
    seed[i] = Math.random() * 6.283;
    size[i] = 0.7 + Math.random() * Math.random() * 3.4; // mostly small, a few bright
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(T.star) },
      uPix: { value: 900 },
    },
    vertexShader: `
      attribute float aSeed;
      attribute float aSize;
      uniform float uTime;
      uniform float uPix;
      varying float vTw;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vTw = 0.55 + 0.45 * sin(uTime * 0.6 + aSeed * 3.1);
        gl_PointSize = aSize * uPix * 0.0016;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vTw;
      void main() {
        vec2 d = gl_PointCoord - 0.5;
        float r = length(d);
        if (r > 0.5) discard;
        float a = smoothstep(0.5, 0.0, r);
        a *= a * vTw;
        gl_FragColor = vec4(uColor * (0.7 + vTw * 0.6), a);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,          // stars are infinitely far: fog must not eat them
  });

  starField = new THREE.Points(geo, mat);
  starField.frustumCulled = false;
  starField.renderOrder = -10;
  scene.add(starField);
}

buildStars();

onFrame((dt, t) => {
  if (!starField) return;
  starField.material.uniforms.uTime.value = t;
  starField.material.uniforms.uPix.value = renderer.domElement.height;
  starField.rotation.y = t * 0.004;   // barely-there drift
});

onTheme((th) => {
  C_GRID.set(th.grid);
  C_GLOW.set(th.glow);
  floorUniforms.uGrid.value.set(th.grid);
  floorUniforms.uGlow.value.set(th.glow);
  coneUniforms.uColor.value.set(th.glow);
  scene.fog?.color.set(th.fog);
  buildStars();
});
