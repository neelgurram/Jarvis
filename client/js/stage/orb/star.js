// Orb v5 — STAR. Built from the reference recording, frame by frame.
//
// The earlier attempts each guessed at a category — a fuzzy cloud, then a
// machined reactor — and both missed, because the reference is neither. Pulled
// apart, it is a SUN:
//
//   body    a burning sphere. Layered noise scrolling over the surface, dark
//           lanes cutting through it, a hot limb. It is opaque, so it occludes.
//   core    a white-hot centre showing THROUGH the surface, blooming out.
//   rings   two bright great circles hugging the sphere at its own radius —
//           NOT orbits standing off from it. At low energy these are most of
//           what you see, which is why the idle reference reads as a ring.
//   flare   a camera-facing starburst on the core, spikes driven by the voice.
//
// The single most important difference from the previous orbs: at rest this is
// a dark body with bright outlines, and it lights up from the inside as he
// speaks. The old ones were bright all the time and had nowhere to go.

import * as THREE from "three";
import { NOISE_GLSL } from "./orb-shaders.js";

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
uniform float uMid;
uniform float uGlow;
uniform float uPulse;
uniform vec4  uW;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
${NOISE_GLSL}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 2.4);
  float t = uTime;

  // Convection. Three octaves scrolling at different rates so the surface
  // churns instead of sliding — a single layer reads as a texture being
  // dragged across a ball.
  // Finer and faster than a cloud layer. At 2.6 the cells were big enough to
  // read as weather on a planet rather than convection on a star.
  vec3 q = vObj * 5.2 + vec3(0.0, t * 0.16, t * 0.09);
  float f = snoise(q) * 0.50
          + snoise(q * 2.13 - vec3(t * 0.22, 0.0, 0.0)) * 0.30
          + snoise(q * 4.41 + vec3(0.0, 0.0, t * 0.28)) * 0.20;
  f = f * 0.5 + 0.5;

  // DARK LANES. The granulation has to go genuinely dark somewhere or the
  // sphere is a flat orange disc with texture painted on it. A tight window
  // here is what separates hot cells from cold lanes instead of averaging them
  // into one mid tone.
  float lane = smoothstep(0.44, 0.70, f);

  // The IDLE FLOOR has to be near zero. uGlow sits around 1.0 at rest, so any
  // meaningful coefficient on it lights the whole sphere before he has said a
  // word — and a body that is already white has nowhere to go when he speaks.
  // Idle is a dark ember with visible granulation; the voice is what burns it.
  float heat = uGlow * 0.05 + uLevel * 0.95 + uBass * 0.40 + uPulse * 0.75;

  // The core burns THROUGH the surface: hottest facing the viewer, so the
  // middle of the disc glows and the limb stays cool and defined.
  // A TIGHT hot spot, not the whole facing hemisphere. ndv stays near 1 across
  // most of the visible disc, so at a low power this mixed white into the
  // entire face and washed the surface pale no matter how deep the base was.
  float centre = pow(ndv, 11.0);
  float through = centre * (0.02 + heat * 1.15);

  // The accent is a PALE GOLD. Reaching it on every lit granule turned the
  // whole surface cream — a lit planet, not a burning star. The body stays in
  // the deep orange of uColor and only the very hottest cells get any accent
  // at all; white is reserved for the core burning through.
  vec3 cool = uColor * 0.035;
  vec3 warm = mix(uColor * 0.45, uColor, lane);
  warm = mix(warm, uAccent, pow(lane, 3.0) * (0.18 + heat * 0.55));
  vec3 col = mix(cool, warm, lane) * (0.055 + heat * 0.62);
  col = mix(col, mix(uAccent, vec3(1.0, 0.95, 0.86), 0.72), clamp(through, 0.0, 0.88));
  col += uAccent * fres * (0.06 + heat * 0.55);          // hot limb

  // listening: a ripple crawling up the body, kept subtle
  col += uColor * uW.y * 0.10 * sin(vObj.y * 9.0 - t * 3.0);

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* A great circle sitting ON the sphere. Bright, thin, and additive, with the
   far half hidden by the body — that occlusion is what makes it read as a band
   around a solid thing rather than a circle drawn over it. */
const RING_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uMid;
uniform float uPulse;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
${NOISE_GLSL}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float ndv = abs(dot(N, V));
  float rim = pow(1.0 - ndv, 1.3);
  float t = uTime;

  // MOLTEN, not a wire. This is the brightest object in the frame and the one
  // that carries the silhouette — the reference is a thick burning torus with a
  // dark body inside it, and a thin bright hoop reads as tape by comparison.
  vec3 q = vObj * 7.0 + vec3(t * 0.35, t * 0.2, 0.0);
  float f = snoise(q) * 0.55 + snoise(q * 2.4 - vec3(0.0, t * 0.5, 0.0)) * 0.45;
  float churn = smoothstep(-0.5, 0.7, f);

  float heat = 0.42 + uGlow * 0.10 + uLevel * 0.70 + uPulse * 0.55;

  // hot white through the middle of the tube, deep orange at its edges
  vec3 mol = mix(uColor, uAccent, churn);
  mol = mix(mol, vec3(1.0, 0.95, 0.86), pow(ndv, 2.0) * (0.30 + heat * 0.55));
  vec3 col = mol * (0.55 + heat * 0.95) + uAccent * rim * 0.55;

  gl_FragColor = vec4(col, clamp(0.70 + heat * 0.30, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* The starburst on the core: a camera-facing quad with procedural spikes.
   Cheaper and sharper than a sprite texture, and the spike length can ride the
   voice, which is the thing that makes him look like he is speaking. */
const FLARE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv - 0.5;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FLARE_FRAG = /* glsl */ `
uniform vec3  uAccent;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
uniform float uTime;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0;
  float r = length(p);
  if (r > 1.0) discard;

  float heat = 0.02 + uGlow * 0.03 + uLevel * 1.05 + uPulse * 0.95;

  float bloom = pow(max(0.0, 1.0 - r), 4.4) * 0.85;

  // Four spikes plus a slowly turning secondary pair — a fixed cross reads as
  // a rendering artifact, an animated one reads as light.
  float a = atan(p.y, p.x);
  float s1 = pow(abs(cos(a * 2.0)), 60.0);
  float s2 = pow(abs(cos(a * 2.0 + uTime * 0.22 + 0.785)), 80.0) * 0.45;
  float spikes = (s1 + s2) * pow(max(0.0, 1.0 - r), 1.7) * (0.30 + heat * 1.1);

  float e = (bloom + spikes) * (0.16 + heat);
  vec3 col = mix(uAccent, vec3(1.0, 0.97, 0.9), clamp(e * 0.7, 0.0, 1.0));
  gl_FragColor = vec4(col * e, clamp(e, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const R = 0.78;   // body radius. The rings sit a hair proud of it.

/**
 * Build the star. Shares the orb's uniform block, so the voice envelope and
 * state colours drive it with no extra wiring.
 */
export function buildStar(U) {
  const group = new THREE.Group();

  const body = new THREE.Mesh(
    new THREE.IcosahedronGeometry(R, 6),
    new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: BODY_VERT,
      fragmentShader: BODY_FRAG,
      // Opaque and depth-writing: the rings and the far side of the flare have
      // to be able to go behind it.
      transparent: false, depthWrite: true, depthTest: true,
    }),
  );
  body.renderOrder = 0;
  group.add(body);

  // two great circles, crossed. In the reference these carry the whole shape at
  // rest, so they are proud of the surface rather than orbiting out in space.
  // ONE dominant circle facing the viewer, plus a fainter equator. Two equal
  // crossed bands read as tape wrapped round a ball; the reference is a bright
  // near-face-on ring with the body sitting inside it.
  const rings = [];
  for (const [tiltX, tiltZ, tube] of [[0.26, 0, 0.062],
                                      [Math.PI / 2.05, 0.30, 0.006]]) {
    const r = new THREE.Mesh(
      new THREE.TorusGeometry(R * 1.02, tube, 14, 220),
      new THREE.ShaderMaterial({
        uniforms: U,
        vertexShader: BODY_VERT, fragmentShader: RING_FRAG,
        transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, depthTest: true, side: THREE.DoubleSide,
      }),
    );
    r.rotation.set(tiltX, 0, tiltZ);
    r.renderOrder = 1;
    rings.push(r);
    group.add(r);
  }

  const flare = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 2.6),
    new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: FLARE_VERT, fragmentShader: FLARE_FRAG,
      transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, depthTest: false,
    }),
  );
  flare.renderOrder = 6;
  group.add(flare);

  const dir = new THREE.Vector3();
  function update(dt, t, camera) {
    if (camera) {
      camera.getWorldPosition(dir);
      flare.lookAt(dir);
    }
    // The body turns slowly; the rings counter-turn a touch so the crossing
    // point travels and the shape never looks like a still image.
    body.rotation.y += dt * (0.045 + U.uMid.value * 0.22);
    rings[0].rotation.y += dt * 0.05;   // the face-on ring precesses
    rings[1].rotation.x += dt * 0.028;
    const s = 1 + U.uBass.value * 0.09 + U.uPulse.value * 0.13;
    body.scale.setScalar(s);
    rings[0].scale.setScalar(s);
    rings[1].scale.setScalar(s);
  }

  group.userData.parts = { body, rings, flare };
  return { group, update };
}
