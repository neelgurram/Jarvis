// Shared holographic material family — fresnel edge glow + vertical scanline
// sweep + faint interior fill, with a bright edge-line overlay per part.
// Every material must look correct with bloom OFF (design rule).

import * as THREE from "three";

export const holoTime = { value: 0 }; // advanced by viewer.js each frame

const SURF_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldY = (modelMatrix * vec4(position, 1.0)).y;
  gl_Position = projectionMatrix * mv;
}
`;

const SURF_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  float fresnel = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 2.4);
  float scan = smoothstep(0.0, 0.12, 0.12 - abs(fract(vWorldY * 0.5 - uTime * 0.12) - 0.5) * 0.24);
  float a = 0.055 + fresnel * 0.4 + scan * 0.05;
  vec3 col = uColor * (0.5 + fresnel * 1.5 + scan * 0.6);
  gl_FragColor = vec4(col * (1.0 + uBoost), clamp(a * (1.0 + uBoost * 1.2), 0.0, 1.0));
}
`;

export function holoSurface(colorHex = 0x4de8ff) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: holoTime,
      uBoost: { value: 0 },
    },
    vertexShader: SURF_VERT,
    fragmentShader: SURF_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

export function holoEdges(geometry, colorHex = 0x7cebff, opacity = 0.55) {
  return new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 18),
    new THREE.LineBasicMaterial({
      color: colorHex, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
}

/**
 * Build one selectable hologram part: surface + edge overlay + metadata.
 * part(geometry, { id, name, blurb, color?, pos?, rot?, dir? })
 *   dir: optional explode direction override (THREE.Vector3-like)
 */
export function part(geometry, opts = {}) {
  const mesh = new THREE.Mesh(geometry, holoSurface(opts.color ?? 0x4de8ff));
  mesh.add(holoEdges(geometry));
  if (opts.pos) mesh.position.set(...opts.pos);
  if (opts.rot) mesh.rotation.set(...opts.rot);
  mesh.userData.part = {
    id: opts.id || opts.name || "part",
    name: opts.name || "Component",
    blurb: opts.blurb || "",
    dir: opts.dir || null,
  };
  return mesh;
}

export function setBoost(mesh, boost) {
  if (mesh.material?.uniforms?.uBoost) mesh.material.uniforms.uBoost.value = boost;
  const line = mesh.children.find((c) => c.isLineSegments);
  if (line) line.material.opacity = 0.55 + boost * 0.45;
}
