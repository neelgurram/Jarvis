// Shared holographic material family.
//
// DESIGN CONTRACT — a hologram is LIGHT SHAPED LIKE AN OBJECT, not a neon
// wireframe. Every surface therefore layers three things, in this order:
//   1. a readable translucent CORE   (facing-ratio density, so volume reads)
//   2. a smooth FRESNEL RIM          (silhouette, so form reads)
//   3. a whisper of PROJECTOR NOISE  (slow sweep + fine scan, so it reads live)
// Rule: it must look correct with bloom OFF and gorgeous with bloom ON. Nothing
// here relies on post to be legible.
//
// Colour pipeline: these are ShaderMaterials, so they must encode themselves
// when drawing straight to the canvas (MED/LOW). Every fragment shader ends
// with <tonemapping_fragment> + <colorspace_fragment>; three only injects the
// tone curve for canvas draws, so the exact same shader stays correct through
// the HIGH-tier composer. See stage.js for the full explanation.

import * as THREE from "three";

export const holoTime = { value: 0 }; // advanced by viewer.js each frame

/* Depth falloff shared by every holo shader, matched to scene.fog so a holo
   part 20m out recedes exactly like the grid behind it. */
export const HOLO_FADE = { value: new THREE.Vector2(15.0, 32.0) };

/** Reusable GLSL for other projectors (molecule.js, sim/*) — vertex payload. */
export const HOLO_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
varying float vDepth;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldY = (modelMatrix * vec4(position, 1.0)).y;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

/** Reusable GLSL helpers: smooth fresnel, projector noise, depth fade. */
export const HOLO_LIB = /* glsl */ `
uniform vec2 uFade;

// Soft-shouldered fresnel. A raw pow() gives a hard neon ring; blending a
// smoothstep body with a tight pow tail gives a rim that has a falloff you can
// actually see through, which is what makes it read as glass-and-light.
float holoFresnel(vec3 n, vec3 v, float tighten) {
  float f = 1.0 - abs(dot(normalize(n), normalize(v)));
  float soft = f * f * (3.0 - 2.0 * f);
  return mix(soft, pow(f, 4.0), tighten);
}

// One slow band travelling up the model + a very faint fine scan. Both are
// deliberately low-amplitude: a strobe is what cheap holograms do.
float holoScan(float worldY, float t, float depth) {
  float band = fract(worldY * 0.2 - t * 0.055);
  float sweep = exp(-pow((band - 0.5) * 6.5, 2.0));
  float fine = 0.5 + 0.5 * sin(worldY * 34.0 - t * 0.7);
  float fineFade = 1.0 - smoothstep(6.0, 16.0, depth); // no shimmer at distance
  return sweep * 0.75 + fine * 0.25 * fineFade;
}

// Guarded: if a consumer reuses HOLO_LIB but forgets to bind uFade, the
// uniform arrives as (0,0) and an unguarded smoothstep would erase the whole
// material. Fail open — full opacity, no fade.
float holoDepthFade(float depth) {
  if (uFade.y <= uFade.x) return 1.0;
  return 1.0 - smoothstep(uFade.x, uFade.y, depth);
}
`;

const SURF_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
varying vec3 vNormal;
varying vec3 vViewDir;
varying float vWorldY;
varying float vDepth;
${HOLO_LIB}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  float ndv = abs(dot(N, V));

  float fres = holoFresnel(N, V, 0.32);
  float core = ndv * ndv;                       // denser where it faces us
  float scan = holoScan(vWorldY, uTime, vDepth);

  // Projected from the plate below: denser low, airier as it climbs.
  float grad = 0.82 + 0.34 * smoothstep(2.7, 0.5, vWorldY);

  // Additive shells stack: a part is typically 4-6 surfaces deep at its
  // silhouette. Keep any single layer well under 1.0 so the sum lands on the
  // shoulder of the tone curve instead of clipping the whole part to white.
  float a = (0.032 + core * 0.072 + fres * 0.33 + scan * 0.028) * grad;
  a *= holoDepthFade(vDepth);

  vec3 col = uColor * (0.38 + core * 0.26 + fres * 1.00 + scan * 0.24);
  col += vec3(0.06, 0.18, 0.22) * fres * fres;  // cool rim lift, stays in family

  gl_FragColor = vec4(col * (1.0 + uBoost), clamp(a * (1.0 + uBoost * 1.2), 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function holoUniforms(colorHex) {
  return {
    uColor: { value: new THREE.Color(colorHex) },
    uTime: holoTime,
    uBoost: { value: 0 },
    uFade: HOLO_FADE,
  };
}

export function holoSurface(colorHex = 0x4de8ff) {
  return new THREE.ShaderMaterial({
    uniforms: holoUniforms(colorHex),
    vertexShader: HOLO_VERT,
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
varying float vDepth;
${HOLO_LIB}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  float fres = holoFresnel(N, V, 0.55);         // tighter: this rides a solid
  float scan = holoScan(vWorldY, uTime, vDepth);

  float a = (fres * 0.32 + scan * 0.016) * holoDepthFade(vDepth);
  vec3 col = uColor * (0.45 + fres * 1.15) + vec3(0.05, 0.15, 0.20) * fres * fres;

  gl_FragColor = vec4(col * (1.0 + uBoost), clamp(a * (1.0 + uBoost * 1.2), 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function holoRim(colorHex = 0x4de8ff) {
  return new THREE.ShaderMaterial({
    uniforms: holoUniforms(colorHex),
    vertexShader: HOLO_VERT,
    fragmentShader: RIM_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.FrontSide,
  });
}

/* Edge overlay. LineBasicMaterial is always exactly one device pixel wide, so
   the wire stays hairline at any zoom — that is the point. fog:true lets the
   stage fog dissolve edges at distance so a dense model does not turn into a
   ball of wire. `.opacity` stays a plain material property because setBoost
   and design.js write to it directly. */
export function holoEdges(geometry, colorHex = 0x7cebff, opacity = 0.5) {
  const line = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 18),
    new THREE.LineBasicMaterial({
      color: colorHex, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
    })
  );
  line.userData.baseOpacity = opacity;
  return line;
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
    // Space-separated group tags (plural), e.g. "protons nucleus" — lets a
    // single request ("show the protons") light up every matching part at once.
    group: opts.group || "",
    dir: opts.dir || null,
  };
  return mesh;
}

export function setBoost(mesh, boost) {
  if (mesh.material?.uniforms?.uBoost) mesh.material.uniforms.uBoost.value = boost;
  const line = mesh.children.find((c) => c.isLineSegments);
  if (line) {
    const base = line.userData.baseOpacity ?? 0.5;
    line.material.opacity = base + boost * (1 - base);
  }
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
   dim cyan, never louder than the parts themselves. fog:true so the far side
   of a datum ring sits behind the model instead of cutting across it. */

const lineMat = (color = 0x1fa8c9, opacity = 0.36) =>
  new THREE.LineBasicMaterial({
    color, transparent: true, opacity, fog: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

const dashMat = (color = 0x1fa8c9, opacity = 0.3) =>
  new THREE.LineDashedMaterial({
    color, transparent: true, opacity, dashSize: 0.09, gapSize: 0.06, fog: true,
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
  return new THREE.LineSegments(geo, lineMat(color, 0.45));
}

/** Monospace text tag rendered to a sprite ("Ø 120mm", "INTAKE", "A-A").
    Drawn at device resolution so the glyphs stay crisp under bloom instead of
    turning into a smear — the label is information, not decoration. */
export function textSprite(text, size = 0.28, color = "#7cebff") {
  const dpr = Math.min(Math.max(globalThis.devicePixelRatio || 1, 1), 2);
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  const px = 28;
  g.font = `${px}px 'Share Tech Mono', monospace`;
  const w = Math.ceil(g.measureText(text).width) + 16;
  const h = 44;
  c.width = Math.ceil(w * dpr);
  c.height = Math.ceil(h * dpr);
  g.scale(dpr, dpr);
  g.font = `${px}px 'Share Tech Mono', monospace`;
  g.textBaseline = "middle";
  // Soft halo underneath keeps small type legible over bright geometry without
  // the fat outer glow that made tags look like they were melting.
  g.shadowColor = "rgba(30,150,190,0.55)";
  g.shadowBlur = 5;
  g.fillStyle = color;
  g.fillText(text, 8, h / 2);
  g.shadowBlur = 0;
  g.fillText(text, 8, h / 2); // second pass: crisp core over the halo
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.anisotropy = 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, transparent: true, fog: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  sprite.scale.set((w / h) * size, size, 1);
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
    dashMat(0x0e5f7a, 0.26)
  );
  axis.computeLineDistances();
  g.add(axis);
  return g;
}
