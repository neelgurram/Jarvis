// Orb v6 — ATOM. Traced off the reference recording at full zoom.
//
// Five designs were rejected before anyone actually looked at the video at a
// zoom where the object resolves. It is not a cloud, a reactor, a planet or a
// sun. It is the Rutherford ATOM SYMBOL:
//
//   rings    THREE thick interlocking ellipses, 60 degrees apart, bright
//            yellow-gold and molten. They are the hero — the brightest thing
//            in the frame and the entire silhouette.
//   nucleus  a small, intense white core at the centre.
//   plasma   a soft orange-red glow filling the space inside the rings. Soft,
//            not granulated: the reference interior has no surface detail at
//            all, which is why every textured sphere read as a planet.
//
// What made the earlier attempts look fake was as much the STAGE as the orb:
// a bright orange floor grid under a space object. The reference has no floor.
// See `hideStageFloor` in orb.js — this style turns it off.

import * as THREE from "three";
import { NOISE_GLSL } from "./orb-shaders.js";

/* ---- ring: a molten torus, hot in the middle of the tube ---- */
const RING_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
varying vec2 vUv;
void main() {
  vObj = position;
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const RING_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
uniform float uMid;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
varying vec2 vUv;
${NOISE_GLSL}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float ndv = abs(dot(N, V));
  float t = uTime;

  // Energy travelling along the ring. vUv.x runs around the circumference, so
  // this is a current in the orbit rather than noise smeared over a tube.
  float flow = snoise(vec3(vUv.x * 26.0 - t * 0.9, vUv.y * 3.0, t * 0.25));
  float shimmer = 0.72 + 0.28 * (flow * 0.5 + 0.5);

  float heat = 0.30 + uGlow * 0.06 + uLevel * 0.50 + uPulse * 0.42;

  // Hot core down the middle of the tube, deeper orange at its edges: that
  // cross-section gradient is what makes a torus read as molten rather than as
  // a plastic hoop with a highlight.
  float mid = pow(ndv, 1.6);
  vec3 col = mix(uColor, uAccent, 0.62 + mid * 0.38);
  col = mix(col, vec3(1.0, 0.92, 0.62), mid * 0.22);
  col *= shimmer * (0.34 + heat * 0.62);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* ---- body: a churning magma sphere. The reference interior is not empty and
   it is not a soft haze — it is a dense fiery mass filling everything inside
   the rings, which is why an open wireframe of three ellipses read as a logo
   rather than as an object. ---- */
const BODY_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
void main() {
  vObj = position;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const BODY_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uGlow;
uniform float uPulse;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
${NOISE_GLSL}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float t = uTime;

  vec3 q = vObj * 3.4 + vec3(0.0, t * 0.13, t * 0.07);
  float f = snoise(q) * 0.52
          + snoise(q * 2.2 - vec3(t * 0.18, 0.0, 0.0)) * 0.30
          + snoise(q * 4.6 + vec3(0.0, 0.0, t * 0.24)) * 0.18;
  f = f * 0.5 + 0.5;

  float heat = 0.34 + uGlow * 0.10 + uLevel * 0.70 + uBass * 0.35 + uPulse * 0.55;

  // MAGMA, not cream: a dark red base with brighter orange cells. The pale
  // gold accent is reserved for the hottest fraction, or the whole surface
  // converges on it and the ball goes white.
  vec3 dark = uColor * 0.10;
  vec3 mid  = uColor * 0.62;
  vec3 col = mix(dark, mid, smoothstep(0.34, 0.74, f));
  col = mix(col, uAccent, pow(smoothstep(0.70, 0.97, f), 2.5) * (0.16 + heat * 0.35));
  col *= 0.26 + heat * 0.52;

  // limb darkening keeps it a sphere rather than a flat disc of texture
  col *= 0.55 + 0.45 * pow(ndv, 0.6);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* ---- nucleus: a small camera-facing highlight ---- */
const CORE_VERT = /* glsl */ `
varying vec2 vP;
void main() {
  vP = uv - 0.5;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const CORE_FRAG = /* glsl */ `
uniform vec3  uAccent;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
varying vec2 vP;
void main() {
  float r = length(vP) * 2.0;
  if (r > 1.0) discard;
  float heat = 0.30 + uGlow * 0.08 + uLevel * 0.85 + uPulse * 0.75;
  float e = pow(1.0 - r, 2.6) * (0.55 + heat);
  vec3 col = mix(uAccent, vec3(1.0, 0.97, 0.90), clamp(e, 0.0, 1.0));
  gl_FragColor = vec4(col * e, clamp(e, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const BODY_R = 0.76;     // the fiery mass
// The orbits STAND OFF the ball — they arc outside its silhouette and back
// behind it. Hugging the surface at 5% proud made them read as bands taped
// round a sphere; the atom shape only appears when the ellipses escape the
// body's outline.
const R = 0.98;
const TUBE = 0.022;      // ribbons, not a cage
const TILT = 1.34;

export function buildAtom(U) {
  const group = new THREE.Group();

  // The fiery mass. Opaque and depth-writing, and drawn FIRST, so the orbits
  // that pass behind it are genuinely hidden — that wrap is what turns three
  // ellipses and a ball into one object instead of two.
  const plasma = new THREE.Mesh(
    new THREE.IcosahedronGeometry(BODY_R, 5),
    new THREE.ShaderMaterial({
      uniforms: U, vertexShader: BODY_VERT, fragmentShader: BODY_FRAG,
      transparent: false, depthWrite: true, depthTest: true,
    }),
  );
  plasma.renderOrder = 0;
  group.add(plasma);

  // THREE ORBITS, 60 degrees apart. Each lives in its own carrier group so the
  // spin axis and the tilt cannot fight each other the way stacked Euler
  // angles on one mesh do.
  const orbits = [];
  const N_ORBIT = 4;
  for (let i = 0; i < N_ORBIT; i++) {
    const carrier = new THREE.Group();
    carrier.rotation.z = (i * Math.PI) / N_ORBIT;
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(R, TUBE, 16, 240),
      new THREE.ShaderMaterial({
        uniforms: U, vertexShader: RING_VERT, fragmentShader: RING_FRAG,
        transparent: false, depthWrite: true, depthTest: true,
      }),
    );
    // varied tilts: identical angles on every ring made a birdcage
    ring.rotation.x = TILT - 0.10 + (i % 3) * 0.13;
    carrier.add(ring);
    carrier.userData.ring = ring;
    orbits.push(carrier);
    group.add(carrier);
  }

  // The nucleus. Small and intense — it is a highlight, not a body.
  const nucleus = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.46),
    new THREE.ShaderMaterial({
      uniforms: U, vertexShader: CORE_VERT, fragmentShader: CORE_FRAG,
      transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, depthTest: false,
    }),
  );
  nucleus.renderOrder = 8;
  group.add(nucleus);

  const dir = new THREE.Vector3();
  function update(dt, t, camera) {
    if (camera) {
      camera.getWorldPosition(dir);
      plasma.lookAt(dir);
      nucleus.lookAt(dir);
    }
    // Each orbit turns about its own axis at its own rate, so the crossings
    // travel and the symbol never freezes into a logo.
    const rate = 0.20 + U.uMid.value * 0.55 + U.uW.value.z * 1.1;
    for (let i = 0; i < orbits.length; i++) {
      const s = (i % 2 ? -1 : 1) * (0.55 - i * 0.06);
      orbits[i].userData.ring.rotation.y += dt * rate * s;
    }
    plasma.rotation.y += dt * 0.06;
    group.rotation.z += dt * 0.035;

    const s = 1 + U.uBass.value * 0.10 + U.uPulse.value * 0.14;
    nucleus.scale.setScalar(s * (1 + U.uLevel.value * 0.35));
  }

  group.userData.parts = { plasma, orbits, nucleus };
  return { group, update };
}
