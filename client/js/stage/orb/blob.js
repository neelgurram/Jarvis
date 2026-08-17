// Orb v7 — BLOB. One good-looking thing in the middle of the screen that
// reacts to his voice and drifts through colour. No emblem, no rings, no
// particles, no floor: after six attempts at reproducing a reference, the brief
// is simply "a blob that looks cool", and everything not serving that is gone.
//
//   shape   an organic body morphing on layered noise. Low frequency dominates
//           so it stays a smooth mass and never turns into a spiky ball.
//   colour  a cosine palette walked slowly by time, shifted locally by the
//           surface displacement — so it is iridescent across the body rather
//           than one flat tint that fades to the next.
//   voice   bass swells it, mids ripple across it, level and pulse brighten it.
//
// VOICE MAPPING is deliberately on SHAPE as well as brightness. A blob that
// only gets brighter when he speaks reads as a lamp on a dimmer; one that
// visibly swells and ripples reads as something alive that is talking.

import * as THREE from "three";
import { NOISE_GLSL } from "./orb-shaders.js";

const BLOB_VERT = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uMid;
uniform float uTre;
uniform float uPulse;
uniform float uEnergy;
uniform vec4  uW;
varying vec3  vNormal;
varying vec3  vView;
varying vec3  vObj;
varying float vDisp;
${NOISE_GLSL}

// How far the surface pushes out at a given direction on the unit sphere.
// Factored out because the NORMAL has to be derived from it too.
float disp(vec3 sp) {
  float t = uTime;
  float churn = 0.55 + uEnergy * 0.55 + uW.z * 0.9;
  float n1 = snoise(sp * 1.05 + vec3(0.0, t * 0.20 * churn, 0.0));
  float n2 = snoise(sp * 2.30 + vec3(t * 0.17 * churn, 0.0, t * 0.12 * churn));
  float n3 = snoise(sp * 4.70 - vec3(0.0, t * 0.28 * churn, 0.0));

  // Capped. At full pulse this reached ~45% of the radius and the body tore
  // into spikes; it should swell and churn, never shatter.
  float amp = min(0.20, 0.085 + uBass * 0.15 + uPulse * 0.10 + uLevel * 0.05);
  float d = n1 * amp + n2 * amp * 0.26 + n3 * amp * 0.07;
  d += sin(sp.y * 6.5 - t * 4.0) * uMid * 0.028;      // mids ripple across it
  d += uW.y * 0.022 * sin(sp.y * 3.5 - t * 2.2);      // listening swell
  return d;
}

void main() {
  vec3 n = normalize(position);
  float R = length(position);
  float d0 = disp(n);

  // THE NORMAL MUST COME FROM THE DISPLACED SURFACE. Shading with the original
  // sphere normal means the bumps catch no light at all: the body renders as a
  // flat radial gradient with a rim, which is why it read as a 2D disc rather
  // than a mass with form. Two tangent samples give the real one.
  vec3 up = abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(up, n));
  vec3 t2 = cross(n, t1);
  float e = 0.062;   // wider sample = smoother normal, less stepping
  vec3 na = normalize(n + t1 * e);
  vec3 nb = normalize(n + t2 * e);

  vec3 P0 = n  * (R + d0);
  vec3 PA = na * (R + disp(na));
  vec3 PB = nb * (R + disp(nb));
  vec3 nrm = normalize(cross(PA - P0, PB - P0));
  if (dot(nrm, n) < 0.0) nrm = -nrm;   // keep it pointing outward

  vec3 p = P0 * (1.0 + uBass * 0.07 + uPulse * 0.06);

  vDisp = d0 / max(min(0.20, 0.085 + uBass * 0.15 + uPulse * 0.10 + uLevel * 0.05), 1e-4);
  vObj = n;
  vNormal = normalize(normalMatrix * nrm);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const BLOB_FRAG = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
uniform float uTre;
uniform float uHue;
uniform vec4  uW;
varying vec3  vNormal;
varying vec3  vView;
varying vec3  vObj;
varying float vDisp;

// Cosine gradient palette. Cheaper and far prettier than an HSV sweep: the
// channels peak at different phases, so it moves through teal, violet, rose
// and amber instead of marching around a flat rainbow.
vec3 pal(float t) {
  // A HAND-PICKED RAMP, not a cosine sweep. A full-spectrum palette walks
  // through lime and mustard on its way round, and those phases looked sick
  // next to the magentas. This loops indigo -> cyan -> violet -> rose -> amber
  // and never visits green at all.
  t = fract(t) * 5.0;
  vec3 c = vec3(0.11, 0.18, 0.62);                        // indigo
  c = mix(c, vec3(0.16, 0.80, 0.92), clamp(t,       0.0, 1.0));  // cyan
  c = mix(c, vec3(0.54, 0.36, 0.96), clamp(t - 1.0, 0.0, 1.0));  // violet
  c = mix(c, vec3(0.94, 0.27, 0.61), clamp(t - 2.0, 0.0, 1.0));  // rose
  c = mix(c, vec3(1.00, 0.58, 0.24), clamp(t - 3.0, 0.0, 1.0));  // amber
  c = mix(c, vec3(0.11, 0.18, 0.62), clamp(t - 4.0, 0.0, 1.0));  // back round
  return c;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 2.3);

  // The hue walks with time, and the DISPLACEMENT shifts it locally — peaks
  // and troughs land on different parts of the ramp, which is what makes the
  // body iridescent rather than one flat colour changing all at once.
  float h = uHue + vDisp * 0.055 + vObj.y * 0.035;
  vec3 body = pal(h);
  // A rim from ACROSS the ramp is roughly complementary, and adding it to the
  // body neutralises both toward white — which is where the pastel came
  // from. A near neighbour enriches the edge instead of bleaching it.
  vec3 edge = pal(h + 0.11);

  float lit = 0.30 + uGlow * 0.10 + uLevel * 0.55 + uPulse * 0.50;

  // A dark unlit side is what lets the lit side read as saturated colour;
  // lifting the ambient floods every pixel and everything goes chalky.
  vec3 col = body * (0.02 + pow(ndv, 1.5) * 0.62) * (0.38 + lit * 0.85);
  col += edge * fres * (0.16 + lit * 0.40);            // luminous rim, not a halo

  // A key light gives the form somewhere to catch: with the displaced normals
  // this is what turns the bumps into visible relief rather than noise.
  vec3 L = normalize(vec3(-0.45, 0.72, 0.53));
  float diff = max(dot(N, L), 0.0);
  col += body * pow(diff, 1.6) * (0.30 + lit * 0.22);
  // Tight and restrained. A broad, strong highlight on a bumpy surface covers
  // a large patch, saturates, and bloom turns it into an angular white blotch —
  // it has to stay a glint.
  float spec = pow(max(dot(reflect(-V, N), L), 0.0), 64.0);
  col += mix(vec3(1.0, 0.96, 0.92), edge, 0.45) * spec * (0.06 + lit * 0.10);

  // treble sparkles across the high points without changing the silhouette
  col += edge * max(0.0, vDisp) * uTre * 0.22;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* A soft halo so the blob sits in light rather than being pasted on black. */
const GLOW_VERT = /* glsl */ `
varying vec2 vP;
void main() {
  vP = uv - 0.5;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const GLOW_FRAG = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
uniform float uHue;
varying vec2 vP;
vec3 pal(float t) {
  // A HAND-PICKED RAMP, not a cosine sweep. A full-spectrum palette walks
  // through lime and mustard on its way round, and those phases looked sick
  // next to the magentas. This loops indigo -> cyan -> violet -> rose -> amber
  // and never visits green at all.
  t = fract(t) * 5.0;
  vec3 c = vec3(0.11, 0.18, 0.62);                        // indigo
  c = mix(c, vec3(0.16, 0.80, 0.92), clamp(t,       0.0, 1.0));  // cyan
  c = mix(c, vec3(0.54, 0.36, 0.96), clamp(t - 1.0, 0.0, 1.0));  // violet
  c = mix(c, vec3(0.94, 0.27, 0.61), clamp(t - 2.0, 0.0, 1.0));  // rose
  c = mix(c, vec3(1.00, 0.58, 0.24), clamp(t - 3.0, 0.0, 1.0));  // amber
  c = mix(c, vec3(0.11, 0.18, 0.62), clamp(t - 4.0, 0.0, 1.0));  // back round
  return c;
}
void main() {
  float r = length(vP) * 2.0;
  if (r > 1.0) discard;
  float e = pow(1.0 - r, 3.0) * (0.16 + uGlow * 0.06 + uLevel * 0.42 + uPulse * 0.40);
  gl_FragColor = vec4(pal(uHue + 0.2) * e, clamp(e, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function buildBlob(U) {
  const group = new THREE.Group();

  // Its own hue uniform: the shared block carries the STATE colours, and this
  // style wants a continuous drift on top of them.
  const uHue = { value: 0 };

  const body = new THREE.Mesh(
    // detail 6. The normal costs three noise evaluations per vertex, but the
    // silhouette shows straight segments below this and the whole point of
    // the shape is that it has no hard edges anywhere.
    new THREE.IcosahedronGeometry(0.82, 6),
    new THREE.ShaderMaterial({
      uniforms: { ...U, uHue },
      vertexShader: BLOB_VERT, fragmentShader: BLOB_FRAG,
      transparent: false, depthWrite: true, depthTest: true,
    }),
  );
  body.renderOrder = 0;
  group.add(body);

  const halo = new THREE.Mesh(
    new THREE.PlaneGeometry(4.6, 4.6),
    new THREE.ShaderMaterial({
      uniforms: { ...U, uHue },
      vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
      transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, depthTest: false,
    }),
  );
  halo.renderOrder = -5;
  group.add(halo);

  const dir = new THREE.Vector3();
  function update(dt, t, camera) {
    if (camera) {
      camera.getWorldPosition(dir);
      halo.lookAt(dir);
    }
    // Colour drifts slowly at rest and moves faster while he is talking, so the
    // shift is part of the reaction rather than a screensaver running behind it.
    uHue.value += dt * (0.020 + U.uLevel.value * 0.10 + U.uW.value.z * 0.06);
    body.rotation.y += dt * 0.10;
    body.rotation.x = Math.sin(t * 0.13) * 0.12;
  }

  group.userData.parts = { body, halo, uHue };
  return { group, update };
}
