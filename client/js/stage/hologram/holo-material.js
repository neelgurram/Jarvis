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

/* Fresnel-only rim shell — layered OVER real PBR materials in the solid
   render mode so a textured part still reads as light projection. Same
   uBoost alpha contract as holoSurface (alpha x (1 + uBoost*1.2)) so the
   focus-rig dim and hide fades treat it exactly like any holo material. */
const RIM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
void main() {
  float fresnel = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 3.0);
  float scan = smoothstep(0.0, 0.12, 0.12 - abs(fract(vWorldY * 0.5 - uTime * 0.12) - 0.5) * 0.24);
  float a = fresnel * 0.42 + scan * 0.025;
  vec3 col = uColor * (0.55 + fresnel * 1.6);
  gl_FragColor = vec4(col * (1.0 + uBoost), clamp(a * (1.0 + uBoost * 1.2), 0.0, 1.0));
}
`;

export function holoRim(colorHex = 0x4de8ff) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: holoTime,
      uBoost: { value: 0 },
    },
    vertexShader: SURF_VERT,
    fragmentShader: RIM_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.FrontSide,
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
  // Solid-mode parts carry the highlight on their fresnel rim shell.
  for (const c of mesh.children) {
    if (c.userData?.holoRim && c.material?.uniforms?.uBoost) {
      c.material.uniforms.uBoost.value = boost;
    }
  }
}

/* ================= schematic layer — 3D blueprint annotations =============
   Makes every model read as a technical schematic: dashed reference rings,
   axis datums, dimension lines with end ticks, and text tags. All additive,
   dim cyan, never louder than the parts themselves. */

const lineMat = (color = 0x1fa8c9, opacity = 0.4) =>
  new THREE.LineBasicMaterial({
    color, transparent: true, opacity,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

const dashMat = (color = 0x1fa8c9, opacity = 0.35) =>
  new THREE.LineDashedMaterial({
    color, transparent: true, opacity, dashSize: 0.09, gapSize: 0.06,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

/** Dashed reference ring in the XZ plane (blueprint datum circle). */
export function schematicRing(radius, y = 0, color = 0x1fa8c9) {
  const pts = [];
  for (let i = 0; i <= 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, y, Math.sin(a) * radius));
  }
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), dashMat(color));
  line.computeLineDistances();
  return line;
}

/** Dimension line between two points with perpendicular end ticks. */
export function dimensionLine(from, to, color = 0x1fa8c9) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const dir = b.clone().sub(a).normalize();
  const tick = new THREE.Vector3(0, 1, 0).cross(dir);
  if (tick.lengthSq() < 1e-4) tick.set(1, 0, 0);
  tick.normalize().multiplyScalar(0.06);
  const pts = [
    a.clone().add(tick), a.clone().sub(tick), a, b,
    b.clone().add(tick), b.clone().sub(tick),
  ];
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  return new THREE.LineSegments(geo, lineMat(color, 0.5));
}

/** Monospace text tag rendered to a sprite ("Ø 120mm", "INTAKE", "A-A"). */
export function textSprite(text, size = 0.28, color = "#7cebff") {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  const font = "28px 'Share Tech Mono', monospace";
  g.font = font;
  const w = Math.ceil(g.measureText(text).width) + 16;
  c.width = w; c.height = 44;
  g.font = font;
  g.fillStyle = color;
  g.shadowColor = "rgba(77,232,255,0.8)";
  g.shadowBlur = 8;
  g.textBaseline = "middle";
  g.fillText(text, 8, 24);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(c), transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  sprite.scale.set((w / 44) * size, size, 1);
  return sprite;
}

/** Full schematic frame: datum ring under the model + vertical axis + tags. */
export function schematicFrame(radius = 1.5, height = 2.4) {
  const g = new THREE.Group();
  g.add(schematicRing(radius, -height / 2 + 0.02));
  g.add(schematicRing(radius * 0.55, -height / 2 + 0.02, 0x0e5f7a));
  const axis = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -height / 2, 0), new THREE.Vector3(0, height / 2 + 0.25, 0),
    ]),
    dashMat(0x0e5f7a, 0.3)
  );
  axis.computeLineDistances();
  g.add(axis);
  return g;
}
