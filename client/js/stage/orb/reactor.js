// Orb v4 — REACTOR. A machined presence instead of a cloud.
//
// The previous orbs were built out of gradients: a fuzzy body, a fuzzy halo,
// fuzzy hoops. Everything was additive and continuous, so there was no edge
// anywhere in the image and no part could hide another — which is why it read
// as a smudge no matter how the colours were tuned. This is the opposite
// construction: DISCRETE PARTS with HARD EDGES that occlude each other.
//
//   face      the iconic plate, always turned to the viewer:
//               · a white-hot lens at the centre
//               · a hexagonal stator ring
//               · 8 coil blocks with dark gaps between them
//               · 2 hairline datum rings
//               · 48 tick marks on the outer ring
//   armature  3 partial gimbal arcs tumbling on different axes in real 3D.
//             They pass IN FRONT OF and BEHIND the face, which is what puts
//             the whole assembly in space rather than on the screen.
//
// The face is billboarded because an arc reactor seen edge-on is a line. The
// armature deliberately is NOT — its job is to be seen at an angle.
//
// Voice reactivity is free: it shares the orb's uniform block, so uLevel/uBass/
// uTre and the state weights already carry the current voice envelope.

import * as THREE from "three";

/* Hard-surface shading. No scene lights (the studio rig is refcounted off by
   default), so the material shades itself: a facing term for curvature, a rim
   for the silhouette, and a genuinely dark base so the GAPS between parts read
   as gaps. That darkness is the whole trick — an emissive-only material has no
   shadow side and flattens straight back into a glow. */
const PART_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
void main() {
  vObj = position;

  // INSTANCING IS NOT FREE ON A RAW ShaderMaterial. three.js injects the
  // per-instance transform for its own materials, but a hand-written vertex
  // shader has to apply instanceMatrix itself. Without this every coil and
  // every tick drew at the origin, stacked on top of each other — which looks
  // like a single stray box in the middle of the assembly, not like a missing
  // ring, so it reads as a modelling mistake rather than a shader one.
  vec3 pos = position;
  vec3 nrm = normal;
  #ifdef USE_INSTANCING
    pos = (instanceMatrix * vec4(pos, 1.0)).xyz;
    nrm = mat3(instanceMatrix) * nrm;
  #endif

  vNormal = normalize(normalMatrix * nrm);
  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const PART_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
uniform float uEmit;    // 0 = machined shell, 1 = lit element
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float rim = pow(1.0 - ndv, 2.0);

  // Machined body: near-black GRAPHITE, not a tinted version of the theme
  // colour. Tinting the metal with the accent made every part glow, the dark
  // gaps between the coils vanished, and the assembly collapsed back into the
  // single gold smudge this design exists to replace. Metal is dark; only its
  // edge catches the core.
  const vec3 GRAPHITE = vec3(0.052, 0.047, 0.043);
  // The edge light is what MAKES a dark part visible. At 0.22 the coils and the
  // tick bezel were graphite on black and simply disappeared; the gaps read but
  // the parts did not, which is only half a machine.
  // Tonal RANGE is what sells machined parts: a dark face, a bright edge. Lift
  // the ambient term and every surface converges on the same cream and the
  // assembly flattens again, just with more shapes in it.
  vec3 metal = GRAPHITE * (0.25 + ndv * 0.85)
             + uAccent * rim * 0.62
             + uAccent * 0.018;

  // Lit element: driven by the voice, but kept well under clip. A part that
  // saturates loses its edges and turns back into a blob — and bloom finds
  // anything bright long before it reaches 1.0.
  // The lens is the power source and must be the brightest thing in the frame.
  // Pulled too far down it went dark red and the armature became the hero,
  // which reads as a cage around nothing.
  float heat = 0.34 + uGlow * 0.20 + uLevel * 0.42 + uPulse * 0.40;
  vec3 lit = mix(uAccent, vec3(1.0, 0.96, 0.88), 0.55) * (0.46 + heat * 0.78);

  vec3 col = mix(metal, lit, uEmit);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function partMaterial(U, emit) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: U.uColor, uAccent: U.uAccent, uLevel: U.uLevel,
      uGlow: U.uGlow, uPulse: U.uPulse,
      uEmit: { value: emit },
    },
    vertexShader: PART_VERT,
    fragmentShader: PART_FRAG,
    // OPAQUE and depth-writing, every part. This is the point of the whole
    // design: parts occlude parts, so the assembly has a front and a back.
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });
}

const COILS = 8;
const TICKS = 48;

/**
 * Build the reactor. Shares the orb's uniform block `U`, so it inherits the
 * live voice envelope and the state colours without any extra wiring.
 *
 * @returns {{group: THREE.Group, update: (dt:number, t:number, camera:THREE.Camera) => void}}
 */
export function buildReactor(U) {
  const group = new THREE.Group();

  /* ---------------- the face: always turned to the viewer ---------------- */
  const face = new THREE.Group();
  group.add(face);

  // central lens — the only genuinely bright thing in the assembly
  const lens = new THREE.Mesh(
    new THREE.CircleGeometry(0.17, 48),
    partMaterial(U, 1),
  );
  lens.renderOrder = 2;
  face.add(lens);

  // hexagonal stator ring around the lens
  const stator = new THREE.Mesh(
    new THREE.RingGeometry(0.21, 0.30, 6, 1),
    partMaterial(U, 0.32),   // a lit housing, midway between metal and lens
  );
  face.add(stator);

  // 8 coil blocks. The DARK GAPS between them are what make the ring read as
  // built out of parts rather than drawn as a circle.
  const coilGeo = new THREE.BoxGeometry(0.072, 0.155, 0.040);
  const coils = new THREE.InstancedMesh(coilGeo, partMaterial(U, 0), COILS);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < COILS; i++) {
    const a = (i / COILS) * Math.PI * 2;
    v.set(Math.cos(a) * 0.415, Math.sin(a) * 0.415, 0);
    q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a - Math.PI / 2);
    coils.setMatrixAt(i, m.compose(v, q, one));
  }
  coils.instanceMatrix.needsUpdate = true;
  face.add(coils);

  // two hairline datum rings — thin, continuous, technical
  for (const [r, w] of [[0.56, 0.006], [0.62, 0.003]]) {
    face.add(new THREE.Mesh(
      new THREE.RingGeometry(r, r + w, 96, 1),
      partMaterial(U, 0),
    ));
  }

  // 48 tick marks on the outer bezel
  const tickGeo = new THREE.BoxGeometry(0.014, 0.05, 0.014);
  const ticks = new THREE.InstancedMesh(tickGeo, partMaterial(U, 0), TICKS);
  for (let i = 0; i < TICKS; i++) {
    const a = (i / TICKS) * Math.PI * 2;
    // every 6th tick is a long one, so the bezel has a readable rhythm
    const long = i % 6 === 0 ? 1.9 : 1.0;
    v.set(Math.cos(a) * 0.84, Math.sin(a) * 0.84, 0);
    q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a);
    ticks.setMatrixAt(i, m.compose(v, q, new THREE.Vector3(1, long, 1)));
  }
  ticks.instanceMatrix.needsUpdate = true;
  face.add(ticks);

  /* ---------------- the armature: real 3D, deliberately not billboarded ----
     Partial arcs, not closed rings: the gap is what makes them read as a
     machined cage rather than as drawn circles. They tumble through the face,
     so on any given frame some of the assembly is in front of the plate and
     some is behind it. */
  const arcs = [];
  const ARC = [
    { r: 0.98, len: Math.PI * 1.45, tilt: [0, 0, 0], spin: [0.00, 0.34, 0.06] },
    { r: 1.06, len: Math.PI * 1.15, tilt: [Math.PI / 2.4, 0, 0.5], spin: [0.21, 0.00, -0.17] },
    { r: 0.90, len: Math.PI * 1.70, tilt: [0.9, 0.4, 0], spin: [-0.13, 0.19, 0.00] },
  ];
  for (const a of ARC) {
    const mesh = new THREE.Mesh(
      new THREE.TorusGeometry(a.r, 0.014, 5, 128, a.len),
      partMaterial(U, 0),
    );
    mesh.rotation.set(...a.tilt);
    mesh.userData.spin = a.spin;
    arcs.push(mesh);
    group.add(mesh);
  }

  /* ---------------- frame ---------------- */
  const dir = new THREE.Vector3();
  function update(dt, t, camera) {
    // Face the viewer. Edge-on, this whole assembly is a line.
    if (camera) {
      camera.getWorldPosition(dir);
      face.lookAt(dir);
    }
    // The bezel counter-rotates against the coils: two rates read as mechanism.
    const rate = 0.10 + U.uLevel.value * 0.55 + U.uW.value.z * 0.9;
    ticks.rotation.z += dt * rate * 0.5;
    coils.rotation.z -= dt * rate * 0.22;
    // The lens is the one thing that breathes with the voice.
    const s = 1 + U.uBass.value * 0.24 + U.uPulse.value * 0.30;
    lens.scale.setScalar(s);
    for (const a of arcs) {
      const [sx, sy, sz] = a.userData.spin;
      a.rotation.x += dt * sx * (1 + U.uMid.value);
      a.rotation.y += dt * sy * (1 + U.uMid.value);
      a.rotation.z += dt * sz * (1 + U.uMid.value);
    }
  }

  // A handle for verification: instanced parts are easy to build wrong and
  // impossible to inspect from a screenshot alone.
  group.userData.parts = { lens, stator, coils, ticks, arcs };
  return { group, update };
}
