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
  // Saturated gold-yellow, and BRIGHT: in the reference the orbits are the
  // lightest thing in the frame after the nucleus, and the body sits well
  // below them. Washing them toward white lost the gold entirely.
  // Under the clip point. At 0.85 + heat * 0.75 every orbit saturated and the
  // gold became white wire; the reference lines are unmistakably yellow.
  // Straight gold. Every previous mix toward white survived tone mapping and
  // bloom as a pale wire; the reference orbits never leave yellow.
  vec3 col = mix(uColor, uAccent, 0.40 + mid * 0.30);
  col *= shimmer * (0.34 + heat * 0.34);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* ---- body: a SWARM. At full zoom the reference body resolves into thousands
   of discrete golden specks of varying size and brightness — a dense cluster,
   not a lit surface. Every version that used a shaded sphere was solving the
   wrong problem: no amount of noise on a solid ball produces separate points
   of light with black between them. ---- */
const SWARM_VERT = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uMid;
uniform float uPulse;
uniform float uSize;
attribute float aSeed;
attribute float aScale;
varying float vTw;
varying float vDepth;
${NOISE_GLSL}
void main() {
  vec3 p = position;

  // differential rotation — the cluster shears instead of turning as a lump
  float r = length(p);
  float sp = (0.09 + uMid * 0.30) * (1.30 - r * 0.45);
  float a = uTime * sp + aSeed * 0.5;
  p = vec3(p.x * cos(a) - p.z * sin(a), p.y, p.x * sin(a) + p.z * cos(a));

  p += vec3(
    snoise(p * 1.4 + vec3(uTime * 0.15, aSeed, 0.0)),
    snoise(p * 1.4 + vec3(0.0, uTime * 0.17, aSeed)),
    snoise(p * 1.4 + vec3(aSeed, 0.0, uTime * 0.13))
  ) * 0.05;
  p *= 1.0 + uBass * 0.13 + uPulse * 0.20;

  // Each speck twinkles on its own clock; a uniform brightness reads as fog.
  float tw = 0.5 + 0.5 * sin(uTime * (1.3 + fract(aSeed) * 4.0) + aSeed * 9.0);
  vTw = (0.45 + tw * 0.55) * (0.55 + uLevel * 0.9 + uPulse * 0.8);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec4 c = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vDepth = clamp((mv.z - c.z) / max(0.001, r) * 0.5 + 0.5, 0.0, 1.0);

  gl_PointSize = uSize * aScale * (24.0 / -mv.z) * (0.75 + vDepth * 0.45);
  gl_Position = projectionMatrix * mv;
}`;

const SWARM_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
varying float vTw;
varying float vDepth;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  // a soft core with a long skirt: hard dots look like noise, this looks lit
  float fall = pow(1.0 - d * 2.0, 2.2);
  // ADDITIVE STACKING is what blows the middle to white, not the brightness of
  // any one speck: four thousand points overlap densest at the centre, so a
  // per-particle value that looks right in isolation clips once summed. The
  // colour therefore stays well inside the orange, and only the accumulation
  // is allowed to carry it up to gold and finally to white at the very core.
  // DIM AND DUSTY. In the reference the mass inside the orbits is a muted
  // brown-orange haze, several stops below the lines crossing it. Every version
  // that made it glow put the body in front of the structure and drowned it.
  // Dusty and salmon, but PRESENT: at a third of this it became a few motes in
  // an empty cage. It has to read as a filled disc that the orbits cross.
  // Salmon, not yellow — the reference mass is pinker than its orbits.
  vec3 warm = mix(uColor, vec3(1.0, 0.52, 0.36), 0.35);
  vec3 col = mix(warm * 0.85, uAccent * 0.75, clamp(vTw * 0.30, 0.0, 1.0));
  float a = fall * vTw * 0.42 * mix(0.40, 1.0, vDepth);
  gl_FragColor = vec4(col * (0.26 + vTw * 0.34), clamp(a, 0.0, 1.0));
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
  // White with a faintly COOL cast — the reference nucleus reads almost blue
  // against all that orange, which is what makes it pop instead of dissolving.
  float e = pow(1.0 - r, 3.2) * (0.75 + heat);
  vec3 col = mix(uAccent, vec3(0.94, 0.97, 1.0), clamp(e * 1.15, 0.0, 1.0));
  gl_FragColor = vec4(col * e, clamp(e, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const BODY_R = 0.86;     // the mass fills the emblem the orbits describe
// The orbits STAND OFF the ball — they arc outside its silhouette and back
// behind it. Hugging the surface at 5% proud made them read as bands taped
// round a sphere; the atom shape only appears when the ellipses escape the
// body's outline.
const R = 1.02;
// THIN. The reference orbits are sharp bright LINES, not tubes — at 0.022
// they were pale ribbons and the object read as a wire ball.
const TUBE = 0.0105;
// Rounder than a sliver. At 0.34 the three orbits were needles and the
// rosette had no lobes; the reference ellipses are a good half as wide as
// they are tall, which is what gives the emblem its flower shape.
const ELLIPSE = 0.56;

export function buildAtom(U) {
  const group = new THREE.Group();

  // The swarm.
  const N = 13000;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3);
  const seed = new Float32Array(N);
  const scale = new Float32Array(N);
  const v = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    // Denser toward the middle, but filling the volume — a shell would leave a
    // hollow that the core glow shines straight through.
    // Near-uniform through the volume (cube root) so the mass reaches the
    // rim and the disc has an EDGE. A strong centre bias left a bright core
    // fading raggedly outward — a dandelion, not the reference's disc.
    const rr = BODY_R * Math.pow(Math.random(), 0.38);
    v.randomDirection().multiplyScalar(rr);
    pos.set([v.x, v.y, v.z], i * 3);
    seed[i] = Math.random() * 100;
    // A few much larger specks carry the eye; a uniform size reads as grain.
    scale[i] = 0.55 + Math.pow(Math.random(), 3.0) * 2.6;
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  geo.setAttribute("aScale", new THREE.BufferAttribute(scale, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), BODY_R * 1.6);

  const plasma = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms: { ...U, uSize: { value: 2.1 } },
    vertexShader: SWARM_VERT, fragmentShader: SWARM_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  plasma.renderOrder = 2;
  group.add(plasma);

  // THREE ORBITS, 60 degrees apart. Each lives in its own carrier group so the
  // spin axis and the tilt cannot fight each other the way stacked Euler
  // angles on one mesh do.
  // THREE orbits at 60 degrees, each steeply tilted so it projects as a narrow
  // UPRIGHT ellipse. That is the atom emblem: three ovals crossing at the top
  // and bottom in a rosette. Spinning each ring on its own axis, as before,
  // walked them out of that arrangement within seconds and left a spirograph —
  // so the emblem is fixed and only the whole assembly drifts.
  const orbits = [];
  const N_ORBIT = 3;
  for (let i = 0; i < N_ORBIT; i++) {
    const carrier = new THREE.Group();
    carrier.rotation.z = (i * Math.PI) / N_ORBIT;
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(R, TUBE, 12, 260),
      new THREE.ShaderMaterial({
        uniforms: U, vertexShader: RING_VERT, fragmentShader: RING_FRAG,
        transparent: false, depthWrite: true, depthTest: true,
      }),
    );
    // SQUASH, then fan. Deriving the ellipse from an Euler tilt kept producing
    // near-circles or an equatorial globe depending on which axis it went on,
    // because the apparent squash depends on the camera as well as the tilt.
    // Scaling Y is unambiguous: the ellipse is exactly this narrow from THIS
    // camera, every time. A small Y rotation then gives it real depth, so each
    // orbit still passes in front of the ball on one side and behind it on the
    // other rather than sitting on the glass like a decal.
    // Squash X, not Y: the reference ellipses are TALL and cross near the
    // top and bottom of the disc. Squashing Y made them wide and the fan
    // read as a scribble instead of a rosette.
    ring.scale.set(ELLIPSE, 1, 1);
    // No Y rotation at all. Any of it narrows the ellipse further in X and the
    // union of the three goes egg-shaped; the reference emblem sits in a
    // circular envelope. Depth still reads because the ball is opaque and
    // depth-tested, so the far half of every orbit is genuinely hidden.
    carrier.add(ring);
    carrier.userData.ring = ring;
    orbits.push(carrier);
    group.add(carrier);
  }

  // The nucleus. Small and intense — it is a highlight, not a body.
  const nucleus = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.34),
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
      // Spin the CARRIER about the view axis, which slides each ellipse around
      // the emblem without changing how flat it is.
      orbits[i].rotation.z += dt * rate * 0.10 * (i % 2 ? -1 : 1);
    }

    group.rotation.z += dt * 0.016;

    const s = 1 + U.uBass.value * 0.10 + U.uPulse.value * 0.14;
    nucleus.scale.setScalar(s * (1 + U.uLevel.value * 0.35));
  }

  group.userData.parts = { plasma, orbits, nucleus };
  return { group, update };
}
