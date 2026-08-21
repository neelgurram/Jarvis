// DESIGN HOLOGRAM RENDERER — JARVIS projects a DESIGN SPEC as an interactive
// hologram: the designed device floats on the pedestal, every part is
// selectable + labeled with its FUNCTION, explodable, with a DOWNLOAD STL
// button. This is Jarvis showing you the thing he designed.
//
//   JBus.on("design.model", { spec })  where spec =
//     { name,
//       parts: [{ id, name, function, shape, size, pos, rot, color, group }],
//       summary }
//
//   shape ∈ box|cylinder|cone|sphere|torus|tube|capsule
//   size  : per-primitive dims in CENTIMETRES (see SHAPES below)
//   pos   : [x,y,z] cm (device space, origin ~centre) ; rot : [x,y,z] radians
//
//   JBus.on("design.result", { stl_url })  → reveals a DOWNLOAD STL button
//     that fetches the engine-built mesh. If no url ever arrives, the button
//     still exports an ASCII STL assembled from the primitives we rendered.
//
// HONESTY: this renders the DESIGN the engine handed us. A shape that reads as
// engineering-sound and prints is NOT a guaranteed working physical device —
// the STL is the geometry we drew, nothing here validates that it functions.
//
// Standalone projector: owns its own root group, reuses the shared camera /
// raycast / frame loop (mirrors molecule.js). One thing on the pedestal at a
// time — showing a design clears the molecule + scenario, and they clear us.
// Fully defensive: unknown shape → skip that part; empty spec → toast; never
// throws. Exposes window.DesignView = { show, clear, explode }.

import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, camera, onFrame, raycast, lookTarget } from "../stage.js";
import { holoEdges, holoTime } from "./holo-material.js";
import { setSentinel } from "../orb/orb.js";

/* ---------- engineered-part material ----------------------------------------
   Design parts must read as MACHINED COMPONENTS, not neon wireframe: a
   translucent solid core (depth-writing, so parts occlude each other), a
   studio key/fill rig, a crisp bevel band just inside the silhouette, and a
   tight specular. Same uniform contract as holo-material (uColor/uTime/uBoost)
   so any external highlight code keeps working. */
const PART_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying float vDepth;
void main() {
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewDir = normalize(-mv.xyz);
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const PART_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uBoost;
uniform float uAlpha;
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vWorldPos;
varying float vDepth;

const vec3 KEY_DIR  = vec3(-0.42, 0.80, 0.44);
const vec3 FILL_DIR = vec3( 0.72,-0.16, 0.38);
const vec3 SPEC_TINT = vec3(0.94, 0.99, 1.00);
const vec3 RIM_TINT  = vec3(0.36, 0.90, 1.00);

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vViewDir);
  vec3 L = normalize(KEY_DIR);
  vec3 F = normalize(FILL_DIR);

  float diff = max(dot(N, L), 0.0);
  float fill = max(dot(N, F), 0.0);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 2.6);
  float spec = pow(max(dot(N, normalize(L + V)), 0.0), 44.0);
  // machined bevel: a bright band just inside the silhouette
  float bevel = smoothstep(0.52, 0.94, fres);

  // slow build-line sweep — a projection tell, kept almost subliminal
  float scan = (0.5 + 0.5 * sin(vWorldPos.y * 9.0 - uTime * 0.9)) * 0.045;

  // ambient floor: a machined part in a hologram still emits its own light,
  // but stay under 1.0 on the lit side so nothing bleaches to white
  vec3 body = uColor * (0.26 + diff * 0.58 + fill * 0.16 + scan);
  vec3 rim  = mix(uColor, RIM_TINT, 0.62) * fres * 0.72;
  vec3 col  = body + rim + SPEC_TINT * spec * 0.62 + RIM_TINT * bevel * 0.38;

  // depth recession keeps far internals from crowding the read
  col *= 1.0 - smoothstep(6.4, 9.8, vDepth) * 0.45;
  col += mix(uColor, RIM_TINT, 0.5) * uBoost * (0.16 + fres * 0.85);

  float a = clamp(uAlpha + fres * 0.26 + spec * 0.35 + uBoost * 0.14, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function partMaterial(colorHex, alpha) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uTime: holoTime,
      uBoost: { value: 0 },
      uAlpha: { value: alpha },
    },
    vertexShader: PART_VERT,
    fragmentShader: PART_FRAG,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}

function setBoost(mesh, boost) {
  if (mesh?.material?.uniforms?.uBoost) mesh.material.uniforms.uBoost.value = boost;
  const line = mesh?.children.find((c) => c.isLineSegments);
  if (line) line.material.opacity = (line.userData.baseOpacity ?? 0.4) + boost * 0.5;
}

/* ---------- materials palette: what KIND of part is this? -------------------
   Cyan family carries structure / motion / signal; amber is reserved for
   energy + heat, never decoration. */
const ROLES = [
  { id: "thermal", color: 0xffb84d, edge: 0xffd48a, alpha: 0.46, label: "ENERGY / HEAT",
    re: /thermal|energy|heat|fuel|combust|burner|ignit|coolant|radiator|exhaust|turbine|nozzle|reactor|battery|\bcell\b|capacit|power|magnet|coil|\barc\b|laser|plasma/i },
  { id: "moving", color: 0x7cebff, edge: 0xbff4ff, alpha: 0.62, label: "MOVING",
    re: /moving|motion|rotor|shaft|gear|bearing|blade|piston|\bcam\b|linkage|hinge|joint|wheel|prop|impeller|actuator|servo|motor|spring|axle|screw|drive/i },
  { id: "fluid", color: 0xa5eeff, edge: 0xeafcff, alpha: 0.30, label: "FLUID / FLOW",
    re: /fluid|flow|duct|pipe|hose|tube|manifold|intake|plenum|valve|pump|tank|reservoir|channel|hydraulic|coolant/i },
  { id: "signal", color: 0x4de8ff, edge: 0x9cf0ff, alpha: 0.58, label: "CONTROL",
    re: /signal|control|board|pcb|chip|sensor|circuit|wire|cable|processor|antenna|electron|logic|display|\bled\b/i },
  { id: "structure", color: 0x2596b6, edge: 0x6fd6ee, alpha: 0.52, label: "STRUCTURE",
    re: /struct|frame|chassis|housing|shell|case|mount|bracket|plate|body|base|rail|support|panel|cover|enclosure|flange|\bhub\b|wall|deck/i },
];
const DEFAULT_ROLE = { id: "structure", color: 0x2596b6, edge: 0x6fd6ee, alpha: 0.52, label: "STRUCTURE" };

/** Classify a part. The designer's `group` is authoritative, then the part
 *  NAME; the prose function text is only a last resort — matching on prose
 *  mislabels things like "Housing Shell — carries bearing loads" as MOVING. */
function roleFor(spec) {
  for (const field of [spec?.group, spec?.name, spec?.function || spec?.blurb]) {
    const hay = String(field || "");
    if (!hay) continue;
    for (const r of ROLES) if (r.re.test(hay)) return r;
  }
  return DEFAULT_ROLE;
}

/* ---------- stage placement (mirrors molecule.js pedestal) ---------- */
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
const PEDESTAL = HOLO_DISPLAY
  ? new THREE.Vector3(0, 0, 0.5)
  : new THREE.Vector3(0.1, 0, 0.4);
const MOUNT_HOME = new THREE.Vector3(0, 1.3, 0);
const ENVELOPE = 2.6; // longest device dimension → world units (design centred)

const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings — same pedestal signature as viewer.js / molecule.js
for (const [r, op, w] of [[1.5, 0.42, 0.014], [1.28, 0.2, 0.010], [1.05, 0.12, 0.008]]) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(r - w, r, 96),
    new THREE.MeshBasicMaterial({
      color: 0x4de8ff, transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  ring.renderOrder = -4;
  root.add(ring);
}

/* ---------- contact shadow + light pool (gives the device weight) ---------- */
function radialTexture(stops) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [t, col] of stops) grd.addColorStop(t, col);
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function discMesh(tex, size, opacity, blending, renderOrder, y) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity, blending,
      depthWrite: false, side: THREE.DoubleSide,
    })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = y;
  m.scale.setScalar(size);
  m.renderOrder = renderOrder;
  return m;
}
const contactShadow = discMesh(
  radialTexture([[0, "rgba(1,4,10,0.92)"], [0.45, "rgba(1,4,10,0.5)"], [1, "rgba(1,4,10,0)"]]),
  2.0, 0.82, THREE.NormalBlending, -3, 0.014);
const contactGlow = discMesh(
  radialTexture([
    [0, "rgba(150,240,255,0.95)"], [0.28, "rgba(77,232,255,0.42)"],
    [0.62, "rgba(31,168,201,0.13)"], [1, "rgba(0,0,0,0)"],
  ]),
  2.6, 0.8, THREE.AdditiveBlending, -2, 0.016);
root.add(contactShadow, contactGlow);

const mount = new THREE.Group();      // the whole device; spins + scales
mount.position.copy(MOUNT_HOME);
root.add(mount);

const partGroup = new THREE.Group();  // every part lives here
mount.add(partGroup);

/* ---------- state ---------- */
const appearSpring = new Spring(0, 55, 13);
const scaleSpring = new Spring(1, 60, 14);
const explodeSpring = new Spring(0, 45, 12); // 0 assembled … 1 exploded
let spin = true;
let hovered = null;
let selected = null;
let modelName = "Design";
let stlUrl = null;               // set by design.result
let lastSpec = null;             // for replay

// current parts: [{ mesh, part, home:Vector3, dir:Vector3 }]
let parts = [];

const _v = new THREE.Vector3();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

/* ---------- primitive builders (all dims in CENTIMETRES) ------------------
   size shapes:
     box:      [w, h, d]
     cylinder: [radius, height]   or [rTop, rBottom, height]
     cone:     [radius, height]
     sphere:   [radius]
     torus:    [radius, tube]
     capsule:  [radius, length]
     tube:     [radius, length]   (rendered as a short swept curve)          */
const num = (v, d = 1) => (Number.isFinite(Number(v)) ? Number(v) : d);
const arr = (v) => (Array.isArray(v) ? v : []);

function makeGeometry(shape, size) {
  const s = arr(size);
  switch (String(shape || "").toLowerCase()) {
    case "box":
    case "cube":
    case "block":
      return new THREE.BoxGeometry(num(s[0], 1), num(s[1], 1), num(s[2], 1));
    case "cylinder":
    case "tube_solid": {
      if (s.length >= 3)
        return new THREE.CylinderGeometry(num(s[0], 0.5), num(s[1], 0.5), num(s[2], 1), 40);
      return new THREE.CylinderGeometry(num(s[0], 0.5), num(s[0], 0.5), num(s[1], 1), 40);
    }
    case "cone":
      return new THREE.ConeGeometry(num(s[0], 0.5), num(s[1], 1), 40);
    case "sphere":
    case "ball":
      return new THREE.SphereGeometry(num(s[0], 0.5), 32, 24);
    case "torus":
    case "ring":
      return new THREE.TorusGeometry(num(s[0], 0.6), num(s[1], 0.18), 20, 48);
    case "capsule":
    case "pill":
      return new THREE.CapsuleGeometry(num(s[0], 0.3), num(s[1], 1), 12, 24);
    case "tube":
    case "pipe":
    case "hose": {
      // a short swept curve so a "tube" reads as a bent conduit, not a rod
      const r = num(s[0], 0.15), len = num(s[1], 1.2);
      const h = len * 0.5;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-h, 0, 0),
        new THREE.Vector3(-h * 0.3, h * 0.35, 0),
        new THREE.Vector3(h * 0.3, -h * 0.35, 0),
        new THREE.Vector3(h, 0, 0),
      ]);
      return new THREE.TubeGeometry(curve, 40, r, 16, false);
    }
    // ---- shape-making primitives -------------------------------------
    // Everything above is a BLOCK. Stacking blocks is why generated models
    // read as schematic rather than like the object: a bottle, a dome, a
    // blade, a horn, a hull are all defined by a PROFILE, not by cuboids.
    // These three cover most real silhouettes with the same spec format.
    case "revolve":
    case "lathe": {
      // size = [[r0,y0], [r1,y1], ...] — a profile spun around Y.
      // Any bottle, vase, nozzle, dome, goblet, turbine hub.
      const pts = s
        .map((p) => new THREE.Vector2(Math.max(0, num(arr(p)[0], 0.1)), num(arr(p)[1], 0)))
        .filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y));
      if (pts.length < 2) return null;
      return new THREE.LatheGeometry(pts, 48);
    }
    case "extrude":
    case "profile": {
      // size = [depth, [x0,y0], [x1,y1], ...] — a closed outline given
      // thickness. Blades, brackets, letters, plates, any flat silhouette.
      const depth = num(s[0], 0.4);
      const pts = s.slice(1)
        .map((p) => arr(p))
        .filter((p) => p.length >= 2)
        .map((p) => new THREE.Vector2(num(p[0], 0), num(p[1], 0)));
      if (pts.length < 3) return null;
      const shapeObj = new THREE.Shape(pts);
      const g = new THREE.ExtrudeGeometry(shapeObj, {
        depth, bevelEnabled: true, bevelSize: Math.min(0.08, depth * 0.2),
        bevelThickness: Math.min(0.08, depth * 0.2), bevelSegments: 2, curveSegments: 24,
      });
      g.center();
      return g;
    }
    case "taper":
    case "horn": {
      // size = [rBase, rTip, length, curve] — a smoothly tapering sweep.
      // Horns, fangs, spikes, nozzles, tails: things a cone gets wrong
      // because a cone is straight and these are not.
      const r0 = num(s[0], 0.4), r1 = Math.max(0.001, num(s[1], 0.05));
      const len = num(s[2], 2), bend = num(s[3], 0.3);
      const prof = [];
      for (let i = 0; i <= 16; i++) {
        const t = i / 16;
        const r = r0 + (r1 - r0) * Math.pow(t, 1 + bend * 2);
        prof.push(new THREE.Vector2(Math.max(0.001, r), t * len - len / 2));
      }
      return new THREE.LatheGeometry(prof, 40);
    }
    default:
      return null; // unknown → caller skips
  }
}

/* ---------- part colour: role palette, nudged by any designer hint -------
   A designer-supplied colour is respected but pulled into the role's family so
   the assembly never turns into a rainbow. */
function partColor(role, hex) {
  const base = new THREE.Color(role.color);
  if (hex == null) return base;
  try {
    return new THREE.Color(hex).lerp(base, 0.62);
  } catch {
    return base;
  }
}

/* ---------- build one part (solid material + edge overlay + metadata) ----- */
function buildPart(spec, index) {
  const geo = makeGeometry(spec.shape, spec.size);
  if (!geo) {
    console.info(`[design] skipping part "${spec?.name || spec?.id || index}" — unknown shape "${spec?.shape}"`);
    return null;
  }
  const role = roleFor(spec);
  const color = partColor(role, spec.color);
  const mesh = new THREE.Mesh(geo, partMaterial(color, role.alpha));

  // crisp machined edges — hard creases only, so curved parts stay clean
  const edges = holoEdges(geo, role.edge, 0.4);
  edges.userData.baseOpacity = 0.4;
  edges.renderOrder = 1;
  mesh.add(edges);

  const p = arr(spec.pos);
  mesh.position.set(num(p[0], 0), num(p[1], 0), num(p[2], 0));
  const r = arr(spec.rot);
  mesh.rotation.set(num(r[0], 0), num(r[1], 0), num(r[2], 0));

  mesh.userData.part = {
    id: spec.id || spec.name || `part_${index}`,
    name: spec.name || `Component ${index + 1}`,
    blurb: spec.function || spec.blurb || "No function on file.",
    group: spec.group || null,
    role: role.id,
    roleLabel: role.label,
    swatch: "#" + color.getHexString(),
  };
  return mesh;
}

/* ---------- fit the whole device into the stage envelope, centred -------- */
function fitAndCenter() {
  partGroup.position.set(0, 0, 0);
  partGroup.scale.setScalar(1);
  partGroup.updateMatrixWorld(true);
  _box.setFromObject(partGroup);
  if (_box.isEmpty()) return;
  _box.getSize(_size);
  _box.getCenter(_center);
  const span = Math.max(_size.x, _size.y, _size.z, 0.001);
  const scale = ENVELOPE / span;
  // centre the parts about the group origin, then uniformly scale the group
  for (const pt of parts) {
    pt.mesh.position.sub(_center);
    pt.home.copy(pt.mesh.position);
  }
  partGroup.scale.setScalar(scale);
  // explode distances live in the device's own units, so a 4 cm bracket and a
  // 4 m fuselage both fan out by the same amount on screen
  explodeUnit = span * 0.22;
  computeExplodeDirs();

  // footprint in world units → drives the contact shadow / light pool
  footprint = 0.4;
  for (const pt of parts) {
    footprint = Math.max(footprint, Math.hypot(pt.home.x, pt.home.z) * scale);
  }
  footprint = Math.max(footprint, Math.max(_size.x, _size.z) * scale * 0.5);
}
let footprint = 1.1;

/* ---------- explode: fan out along CLEAN AXES, not a radial starburst -----
   Each part escapes along the world axis it already leans toward, and parts
   sharing an axis are ranked so they lay out as an evenly-spaced row. That is
   what makes an exploded view readable instead of a cloud. */
const AXES = [
  new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
];
function computeExplodeDirs() {
  const lanes = new Map(); // axis index -> [part]
  for (const pt of parts) {
    const h = pt.home;
    const ax = Math.abs(h.x), ay = Math.abs(h.y), az = Math.abs(h.z);
    let k;
    if (ax < 1e-4 && ay < 1e-4 && az < 1e-4) k = 2;               // dead centre → up
    else if (ay >= ax && ay >= az) k = h.y >= 0 ? 2 : 3;
    else if (ax >= az) k = h.x >= 0 ? 0 : 1;
    else k = h.z >= 0 ? 4 : 5;
    pt.dir.copy(AXES[k]);
    pt.axis = k;
    if (!lanes.has(k)) lanes.set(k, []);
    lanes.get(k).push(pt);
  }
  // rank within a lane by how far out the part already sits → even spacing
  for (const lane of lanes.values()) {
    lane.sort((a, b) => a.home.dot(a.dir) - b.home.dot(b.dir));
    lane.forEach((pt, i) => { pt.rank = i; pt.laneSize = lane.length; });
  }
  for (const pt of parts) {
    // travel: a base clearance plus a per-rank step, so nothing overlaps
    pt.travel = explodeUnit * (1 + (pt.rank || 0) * 0.75);
    rebuildTrail(pt);
  }
}
let explodeUnit = 0.6;

/* ---------- thin dashed trail from each part back to its home position ---- */
function rebuildTrail(pt) {
  if (!pt.trail) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
    const line = new THREE.Line(geo, new THREE.LineDashedMaterial({
      color: 0x4de8ff, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    line.frustumCulled = false;
    line.renderOrder = 2;
    partGroup.add(line);
    pt.trail = line;
  }
  // dashes live in device units — keep them a constant size on screen
  pt.trail.material.dashSize = explodeUnit * 0.14;
  pt.trail.material.gapSize = explodeUnit * 0.10;
}

const _tp = new THREE.Vector3();
function updateTrails(ex) {
  const showing = ex > 0.02;
  for (const pt of parts) {
    const line = pt.trail;
    if (!line) continue;
    line.visible = showing;
    if (!showing) continue;
    const a = line.geometry.attributes.position;
    _tp.copy(pt.mesh.position);
    a.setXYZ(0, pt.home.x, pt.home.y, pt.home.z);
    a.setXYZ(1, _tp.x, _tp.y, _tp.z);
    a.needsUpdate = true;
    line.computeLineDistances();
    line.material.opacity = 0.34 * Math.min(1, ex * 1.6);
  }
}

/* ---------- dispose current device ---------- */
function disposeDevice() {
  for (const pt of parts) {
    pt.mesh.geometry?.dispose?.();
    pt.mesh.material?.dispose?.();
    const line = pt.mesh.children.find((c) => c.isLineSegments);
    line?.geometry?.dispose?.();
    line?.material?.dispose?.();
    pt.trail?.geometry?.dispose?.();
    pt.trail?.material?.dispose?.();
  }
  while (partGroup.children.length) partGroup.remove(partGroup.children[0]);
  parts = [];
  hovered = selected = null;
  clearCallouts();
}

/* ---------- entry point: the bus command ---------- */
function show(payload) {
  const spec = payload && payload.spec ? payload.spec
             : (payload && Array.isArray(payload.parts) ? payload : null);
  if (!spec || typeof spec !== "object") {
    window.toast?.("warn", "Empty design payload — nothing to project.");
    return;
  }
  if (!Array.isArray(spec.parts) || spec.parts.length === 0) {
    window.toast?.("warn", "Design spec had no parts to project.");
    return;
  }

  // One thing on the pedestal at a time — clear the other projectors. The
  // library viewer was missing here, so a generated model could appear on top
  // of a library one, leaving two holograms live and hand control ambiguous.
  try { window.MolSim?.close?.(); } catch {}
  try { window.Scenario?.clear?.(); } catch {}
  try { window.HoloView?.close?.(); } catch {}

  disposeDevice();
  lastSpec = spec;
  stlUrl = null;

  spec.parts.forEach((ps, i) => {
    const mesh = buildPart(ps || {}, i);
    if (!mesh) return;
    partGroup.add(mesh);
    parts.push({
      mesh,
      part: mesh.userData.part,
      spec: ps || {},                 // keep the source spec for re-serialisation
      home: mesh.position.clone(),
      homeRot: mesh.rotation.clone(),
      homeScale: mesh.scale.clone(),
      motion: normMotion(ps?.motion),
      phase: Math.random() * Math.PI * 2,   // desynchronise identical parts
      dir: new THREE.Vector3(),
      trail: null, axis: 2, rank: 0, laneSize: 1, travel: 0.7,
    });
  });

  if (!parts.length) {
    window.toast?.("warn", "No usable parts in this design — all shapes unknown.");
    return;
  }

  fitAndCenter();

  modelName = typeof spec.name === "string" && spec.name.trim()
    ? spec.name.trim() : "Design";

  root.visible = true;
  appearSpring.snap(0); appearSpring.target = 1;
  scaleSpring.snap(HOLO_DISPLAY ? 1.1 : 1.0);
  explodeSpring.snap(0);
  spin = true;
  mount.rotation.set(0, 0, 0);
  lookTarget.set(HOLO_DISPLAY ? 0 : 0.1, 1.15, 0);
  // the orb steps aside — the device owns the pedestal, with breathing room
  try { setSentinel(true); } catch {}

  ensureControls();
  setLabel(modelName);
  buildPartList();
  updateStlButton();
  showcaseLayout(); // holograms get visual priority — dock work panels aside
  window.toast?.("info", `Projecting design: ${modelName}`);
  JBus.emitLocal("design.rendered", {
    name: modelName, parts: parts.length, summary: spec.summary || "",
  });
}

/* ---------- coexistence: dock work panels aside (mirrors molecule.js) ----- */
function showcaseLayout() {
  const P = window.Panels;
  if (!P) return;
  const w = innerWidth, h = innerHeight;
  const colW = Math.min(430, Math.max(340, w * 0.30));
  const colX = w - colW - 14;
  let y = 62;
  for (const id of ["whiteboard", "rnd", "research", "tutor"]) {
    const el = P.isOpen?.(id) ? P.el?.(id) : null;
    if (!el) continue;
    el.classList.remove("fullscreen");
    el.style.left = colX + "px";
    el.style.top = y + "px";
    el.style.width = colW + "px";
    el.style.height = Math.min(360, h - y - 90) + "px";
    try { P.el(id).__def?.onResize?.(); } catch {}
    y += Math.min(360, h - y - 90) + 12;
  }
}

// When ANOTHER subject takes the pedestal we still tear down, but the orb must
// stay in its sentinel post — otherwise it swings back into the new subject.
let handingOver = false;
function clear() {
  disposeDevice();
  root.visible = false;
  hideControls();
  lookTarget.set(0, 1.15, 0);
  if (!handingOver) { try { setSentinel(false); } catch {} }
}
function yieldStage() {
  if (!root.visible) return;
  handingOver = true;
  try { clear(); } finally { handingOver = false; }
}

/* ---------- bus wiring ---------- */
JBus.on("design.model", show);
JBus.on("design.clear", clear);
JBus.on("design.result", (d) => {
  if (d && typeof d.stl_url === "string" && d.stl_url) {
    stlUrl = d.stl_url;
    updateStlButton();
  }
});
// A molecule / scenario taking the stage clears us (don't fight for the pedestal).
JBus.on("molsim.show", yieldStage);
JBus.on("sim.scenario", yieldStage);
JBus.on("hologram.load", yieldStage);
JBus.on("design.command", (d) => {
  if (!d?.action) return;
  if (d.action === "replay") replay();
  else if (d.action === "spin_toggle") spin = !spin;
  else if (d.action === "explode") explode(true);
  else if (d.action === "assemble") explode(false);
  else if (d.action === "close" || d.action === "clear") clear();
});

function replay() {
  if (lastSpec) show({ spec: lastSpec });
}

/* ---------- explode / assemble ---------- */
function explode(on) {
  explodeSpring.target = on ? 1 : 0;
  syncControls();
}
function isExploded() { return explodeSpring.target > 0.5; }

/* ---------- picking (own lightweight picker, mirrors molecule.js) ---------- */
const canvas = document.getElementById("stage-canvas");

function partMeshes() { return parts.map((p) => p.mesh); }

function partOf(obj) {
  for (let o = obj; o; o = o.parent) {
    if (o.isMesh && o.userData?.part) return o;
  }
  return null;
}

function pickPart(clientX, clientY) {
  if (!root.visible || !parts.length) return null;
  const hits = raycast(clientX, clientY, partMeshes());
  for (const h of hits) {
    const mesh = partOf(h.object);
    if (mesh) return mesh;
  }
  return null;
}

function selectMesh(mesh) {
  if (selected && selected !== mesh) setBoost(selected, 0);
  selected = mesh;
  if (mesh) setBoost(mesh, 0.9);
  refreshCallouts();
  syncPartList();
}

function onHover(e) {
  if (!root.visible || !parts.length || dragging) return;
  const mesh = pickPart(e.clientX, e.clientY);
  if (hovered && hovered !== mesh && hovered !== selected) setBoost(hovered, 0);
  hovered = mesh;
  if (mesh) {
    if (mesh !== selected) setBoost(mesh, 0.4);
    canvas.style.cursor = "pointer";
  } else {
    canvas.style.cursor = "";
  }
}

function onClick(e) {
  if (!root.visible || !parts.length) return;
  if (suppressClick) { suppressClick = false; return; }
  selectMesh(pickPart(e.clientX, e.clientY));
}

canvas?.addEventListener("pointermove", onHover);
canvas?.addEventListener("click", onClick);
canvas?.addEventListener("wheel", (e) => {
  if (!root.visible || !parts.length) return;
  scaleSpring.target = THREE.MathUtils.clamp(
    scaleSpring.target * (e.deltaY > 0 ? 0.92 : 1.08), 0.4, 2.6);
}, { passive: true });

// drag to orbit (only when a design is showing)
let dragging = false, lastX = 0, lastY = 0, dragTravel = 0, suppressClick = false;
canvas?.addEventListener("pointerdown", (e) => {
  if (!root.visible || !parts.length) return;
  dragging = true; dragTravel = 0; lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointermove", (e) => {
  if (!dragging) return;
  dragTravel += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
  mount.rotation.y += (e.clientX - lastX) * 0.008;
  mount.rotation.x = THREE.MathUtils.clamp(
    mount.rotation.x + (e.clientY - lastY) * 0.005, -0.7, 0.7);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointerup", () => {
  if (dragging && dragTravel > 4) suppressClick = true; // a drag is not a click
  dragging = false;
});

/* ---------- DOM: control strip + part list + callout ---------------------
   Hologram chrome lives in its own top layer: #callout-layer sits at z-index 20,
   which put the strip and callouts UNDER the transcript column. */
function chromeHost() {
  let h = document.getElementById("holo-chrome");
  if (!h) {
    h = document.createElement("div");
    h.id = "holo-chrome";
    h.style.cssText = "position:fixed;inset:0;z-index:45;pointer-events:none;";
    document.body.appendChild(h);
  }
  return h;
}
const calloutLayer = chromeHost();

let styleEl = document.getElementById("design-style");
if (!styleEl) {
  styleEl = document.createElement("style");
  styleEl.id = "design-style";
  styleEl.textContent = `
    .design-strip {
      position: absolute; left: 50%; transform: translateX(-50%);
      bottom: 90px; display: flex; align-items: center; gap: 8px;
      padding: 9px 13px; border: 1px solid rgba(77,232,255,.28); border-radius: 10px;
      background: linear-gradient(180deg, rgba(9,26,44,.80), rgba(3,12,24,.86));
      backdrop-filter: blur(14px) saturate(1.2); -webkit-backdrop-filter: blur(14px) saturate(1.2);
      box-shadow: 0 10px 34px rgba(0,0,0,.55), inset 0 1px 0 rgba(124,235,255,.14);
      z-index: 41; pointer-events: auto;
      font-family: var(--f-mono, monospace); max-width: 92vw; flex-wrap: wrap;
      justify-content: center;
    }
    .design-strip.holo { bottom: 40px; }
    .design-strip .design-sep { width: 1px; height: 16px; background: rgba(77,232,255,.2); }
    .design-strip button, .design-strip a.design-dl {
      font-family: var(--f-mono, monospace); font-size: 10px; letter-spacing: 2px;
      color: var(--cyan-200, #bff4ff); background: rgba(77,232,255,.05);
      border: 1px solid rgba(77,232,255,.26); border-radius: 5px;
      padding: 5px 11px; cursor: pointer; text-decoration: none; display: inline-block;
      transition: background .18s ease, border-color .18s ease, color .18s ease, box-shadow .18s ease;
    }
    .design-strip button:hover, .design-strip a.design-dl:hover {
      background: rgba(77,232,255,.14); border-color: rgba(77,232,255,.55);
      color: var(--cyan-100, #eafcff); box-shadow: 0 0 14px rgba(77,232,255,.18);
    }
    .design-strip button:active, .design-strip a.design-dl:active { transform: translateY(1px); }
    .design-strip button.active {
      background: rgba(77,232,255,.2); border-color: var(--cyan-400, #4de8ff);
      color: #eafcff; box-shadow: inset 0 0 12px rgba(77,232,255,.18);
    }
    .design-strip a.design-dl { color: #c6ffe2; border-color: rgba(88,255,177,.34); background: rgba(88,255,177,.06); }
    .design-strip a.design-dl:hover { background: rgba(88,255,177,.14); border-color: rgba(88,255,177,.6); box-shadow: 0 0 14px rgba(88,255,177,.16); }
    .design-label {
      color: var(--cyan-300, #7cebff); font-size: 10.5px; letter-spacing: 3.4px;
      max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      text-shadow: 0 0 12px rgba(77,232,255,.35);
    }

    .design-list {
      position: absolute; left: 82px; top: 50%; transform: translateY(-50%);   /* clears the dock */
      width: 218px; max-height: 66vh; overflow-y: auto; z-index: 40;
      padding: 11px 10px 10px; border: 1px solid rgba(77,232,255,.22); border-radius: 10px;
      background: linear-gradient(180deg, rgba(9,26,44,.78), rgba(3,12,24,.84));
      backdrop-filter: blur(14px) saturate(1.2); -webkit-backdrop-filter: blur(14px) saturate(1.2);
      box-shadow: 0 12px 36px rgba(0,0,0,.5), inset 0 1px 0 rgba(124,235,255,.12);
      font-family: var(--f-mono, monospace); pointer-events: auto;
      scrollbar-width: thin; scrollbar-color: rgba(77,232,255,.28) transparent;
    }
    .design-list.holo { left: 20px; }
    /* narrow frames: shrink the index so it never sits on top of the device */
    @media (max-width: 980px) {
      .design-list { width: 164px; padding: 9px 8px 8px; max-height: 46vh; left: 78px;
        top: calc(var(--statusbar-h, 50px) + 18px); transform: none; }
      .design-list .dl-item { font-size: 10px; padding: 4px 6px; }
    }
    .design-list::-webkit-scrollbar { width: 6px; }
    .design-list::-webkit-scrollbar-thumb { background: rgba(77,232,255,.24); border-radius: 3px; }
    .design-list .dl-head {
      font-family: var(--f-display, sans-serif); font-size: 9.5px; letter-spacing: 3.4px;
      color: var(--cyan-300, #7cebff); margin-bottom: 9px; padding-bottom: 7px;
      border-bottom: 1px solid rgba(77,232,255,.18);
    }
    .design-list .dl-item {
      display: flex; align-items: center; gap: 8px; padding: 6px 7px; cursor: pointer;
      font-size: 11px; color: var(--cyan-200, #bff4ff); border-radius: 5px;
      letter-spacing: .8px; line-height: 1.35; border: 1px solid transparent;
      transition: background .16s ease, border-color .16s ease, color .16s ease;
    }
    .design-list .dl-item + .dl-item { margin-top: 2px; }
    .design-list .dl-item:hover { background: rgba(77,232,255,.10); border-color: rgba(77,232,255,.2); }
    .design-list .dl-item.sel {
      background: rgba(77,232,255,.16); border-color: rgba(77,232,255,.5); color: var(--cyan-100, #eafcff);
    }
    .design-list .dl-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .design-list .dl-dot {
      width: 8px; height: 8px; border-radius: 2px; flex: 0 0 auto;
      box-shadow: 0 0 7px var(--c), inset 0 0 2px rgba(255,255,255,.5); background: var(--c);
    }

    .design-callout {
      position: absolute; width: 198px; pointer-events: auto; z-index: 42;
      left: 0; top: 0; will-change: transform;
      background: linear-gradient(180deg, rgba(9,26,44,.82), rgba(3,12,24,.88));
      border: 1px solid rgba(77,232,255,.30); border-left: 2px solid var(--cyan-400, #4de8ff);
      border-radius: 7px; padding: 8px 10px 9px;
      backdrop-filter: blur(12px) saturate(1.2); -webkit-backdrop-filter: blur(12px) saturate(1.2);
      box-shadow: 0 8px 26px rgba(0,0,0,.55);
      font-family: var(--f-ui, sans-serif);
      opacity: 0; animation: dc-in .22s var(--ease-holo, ease-out) forwards;
      /* NO transform transition — layout writes transform every frame and a
         transition would fight it (the card never reaches its target). The
         easing already lives in the 3D springs driving the anchor. */
    }
    /* No filter property here: this card carries backdrop-filter, and animating both
       on one element makes Chromium rebuild the backdrop root and paint an
       opaque black rectangle for a frame. Fade and lift instead. */
    @keyframes dc-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
    .design-callout.flip { border-left: 1px solid rgba(77,232,255,.30); border-right: 2px solid var(--cyan-400, #4de8ff); text-align: right; }
    .design-callout.primary { border-color: rgba(124,235,255,.5); box-shadow: 0 8px 30px rgba(0,0,0,.6), 0 0 22px rgba(77,232,255,.14); }
    .design-callout .dc-role {
      font-family: var(--f-mono, monospace); font-size: 8px; letter-spacing: 2.4px;
      color: var(--c, #4de8ff); opacity: .85; margin-bottom: 3px;
    }
    .design-callout .dc-name {
      font-family: var(--f-display, sans-serif); font-size: 10px; letter-spacing: 2.4px;
      color: var(--cyan-100, #eafcff); margin-bottom: 4px; line-height: 1.3;
    }
    .design-callout .dc-fn {
      font-size: 11.5px; line-height: 1.45; color: var(--text-dim, #9fc8d8);
      display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
    }
    .design-callout.primary .dc-fn { -webkit-line-clamp: 5; color: var(--text, #d8f4ff); }
    .design-leader {
      position: absolute; pointer-events: none; height: 1px; z-index: 41;
      left: 0; top: 0; transform-origin: 0 50%;
      background: linear-gradient(90deg, rgba(77,232,255,.85), rgba(77,232,255,.18));
      opacity: .75;
    }
    .design-leader::after {
      content: ""; position: absolute; left: -2px; top: -2px; width: 5px; height: 5px;
      border-radius: 50%; background: var(--cyan-300, #7cebff);
      box-shadow: 0 0 8px var(--a-glow, rgba(77,232,255,.6));
    }
  `;
  document.head.appendChild(styleEl);
}

let strip = null, spinBtn = null, explodeBtn = null, labelEl = null, dlLink = null;
let listEl = null, listItemsEl = null;

function ensureControls() {
  if (strip) { strip.style.display = "flex"; if (listEl) listEl.style.display = "block"; return; }
  strip = document.createElement("div");
  strip.className = "design-strip" + (HOLO_DISPLAY ? " holo" : "");
  strip.innerHTML = `
    <span class="design-label" id="design-label">DESIGN</span>
    <span class="design-sep"></span>
    <button id="design-explode">EXPLODE</button>
    <button id="design-spin" class="active">SPIN</button>
    <button id="design-replay">REPLAY</button>
    <span class="design-sep"></span>
    <a class="design-dl" id="design-dl" style="display:none">DOWNLOAD STL</a>
    <button id="design-close">CLOSE</button>`;
  calloutLayer.appendChild(strip);
  labelEl = strip.querySelector("#design-label");
  spinBtn = strip.querySelector("#design-spin");
  explodeBtn = strip.querySelector("#design-explode");
  dlLink = strip.querySelector("#design-dl");
  spinBtn.onclick = () => { spin = !spin; syncControls(); };
  explodeBtn.onclick = () => { explode(!isExploded()); };
  strip.querySelector("#design-replay").onclick = replay;
  strip.querySelector("#design-close").onclick = clear;
  dlLink.onclick = onDownloadClick;

  listEl = document.createElement("div");
  listEl.className = "design-list" + (HOLO_DISPLAY ? " holo" : "");
  listEl.innerHTML = `<div class="dl-head" id="design-list-head">PARTS</div><div id="design-list-items"></div>`;
  calloutLayer.appendChild(listEl);
  listItemsEl = listEl.querySelector("#design-list-items");

  syncControls();
}

function hideControls() {
  if (strip) strip.style.display = "none";
  if (listEl) listEl.style.display = "none";
  clearCallouts();
}

function setLabel(text) { if (labelEl) labelEl.textContent = String(text).toUpperCase(); }

function syncControls() {
  if (spinBtn) spinBtn.classList.toggle("active", spin);
  if (explodeBtn) {
    explodeBtn.textContent = isExploded() ? "ASSEMBLE" : "EXPLODE";
    explodeBtn.classList.toggle("active", isExploded());
  }
  refreshCallouts();
}

function buildPartList() {
  if (!listItemsEl) return;
  listItemsEl.innerHTML = "";
  const head = listEl.querySelector("#design-list-head");
  if (head) head.textContent = `PARTS · ${parts.length}`;
  parts.forEach((pt) => {
    const item = document.createElement("div");
    item.className = "dl-item";
    item.dataset.id = pt.part.id;
    const col = pt.part.swatch || "#4de8ff";
    item.style.setProperty("--c", col);
    item.title = `${pt.part.name} — ${pt.part.blurb || ""}`.trim();
    item.innerHTML = `<span class="dl-dot"></span><span class="dl-name">${escapeHtml(pt.part.name)}</span>`;
    item.onclick = () => focusPart(pt.mesh);
    listItemsEl.appendChild(item);
  });
  syncPartList();
}

function syncPartList() {
  if (!listItemsEl) return;
  const selId = selected?.userData?.part?.id;
  for (const item of listItemsEl.children) {
    item.classList.toggle("sel", item.dataset.id === selId);
  }
}

// Click a part name → select + gently zoom toward it.
function focusPart(mesh) {
  selectMesh(mesh);
  scaleSpring.target = THREE.MathUtils.clamp(Math.max(scaleSpring.target, 1.25), 0.4, 2.6);
}

/* ---------- callouts: small NAME + FUNCTION cards on thin leaders ---------
   Assembled  → just the selected part is annotated.
   Exploded   → the whole assembly is annotated (capped), which is exactly when
                you need collision avoidance: cards are pushed to whichever side
                of the frame their part sits on, clamped inside the viewport,
                then de-overlapped vertically lane by lane. */
const CARD_W = 198;
const CARD_GAP = 8;
const CALLOUT_MAX = 8;
const EDGE_PAD = 14;

let callouts = [];  // [{ mesh, el, leader, side, y, h }]

function clearCallouts() {
  for (const c of callouts) { c.el.remove(); c.leader.remove(); }
  callouts = [];
}

function makeCallout(mesh, primary) {
  const p = mesh.userData.part;
  const el = document.createElement("div");
  el.className = "design-callout" + (primary ? " primary" : "");
  el.style.setProperty("--c", p.swatch || "#4de8ff");
  el.innerHTML = `
    <div class="dc-role">${escapeHtml(p.roleLabel || "COMPONENT")}</div>
    <div class="dc-name">${escapeHtml(p.name).toUpperCase()}</div>
    <div class="dc-fn">${escapeHtml(p.blurb || "No function on file.")}</div>`;
  el.onclick = () => focusPart(mesh);
  const leader = document.createElement("div");
  leader.className = "design-leader";
  calloutLayer.appendChild(leader);
  calloutLayer.appendChild(el);
  return { mesh, el, leader, side: 1, y: 0, h: 60 };
}

/** Decide WHICH parts get a card right now, reusing existing DOM where we can. */
function refreshCallouts() {
  if (!root.visible || !parts.length) { clearCallouts(); return; }
  const wanted = [];
  if (selected) wanted.push(selected);
  if (isExploded()) {
    // biggest parts first — the ones a viewer actually asks about
    const rest = parts
      .filter((pt) => pt.mesh !== selected)
      .sort((a, b) => b.home.lengthSq() - a.home.lengthSq())
      .slice(0, CALLOUT_MAX - wanted.length);
    for (const pt of rest) wanted.push(pt.mesh);
  }
  const keep = new Set(wanted);
  callouts = callouts.filter((c) => {
    if (keep.has(c.mesh)) return true;
    c.el.remove(); c.leader.remove(); return false;
  });
  for (const mesh of wanted) {
    const existing = callouts.find((c) => c.mesh === mesh);
    const primary = mesh === selected;
    if (existing) {
      existing.el.classList.toggle("primary", primary);
      continue;
    }
    callouts.push(makeCallout(mesh, primary));
  }
  // place immediately so a new card never flashes at the top-left corner
  layoutCallouts();
}

/** Project, place, de-overlap, then draw the leader for every live card.
 *  Cards live in two tidy columns at the frame edges (the way a real technical
 *  plate is annotated) and are de-overlapped inside their column. */
function layoutCallouts() {
  if (!callouts.length) return;
  const W = innerWidth, H = innerHeight;
  const topLimit = 62;
  const bottomLimit = H - (HOLO_DISPLAY ? 96 : 148);   // clear the control strip
  const available = bottomLimit - topLimit;
  const listRight = listEl && listEl.style.display !== "none"
    ? listEl.getBoundingClientRect().right + 14 : EDGE_PAD;
  const colX = { "1": W - CARD_W - EDGE_PAD, "-1": Math.max(EDGE_PAD, listRight) };
  // in a narrow window the two columns would collide — fall back to one column
  const single = colX["-1"] + CARD_W + 30 > colX["1"];

  const lanes = { "-1": [], "1": [] };
  for (const c of callouts) {
    c.mesh.getWorldPosition(_v).project(camera);
    if (_v.z > 1) { c.el.style.display = "none"; c.leader.style.display = "none"; continue; }
    c.el.style.display = ""; c.leader.style.display = "";
    c.ax = (_v.x * 0.5 + 0.5) * W;
    c.ay = (-_v.y * 0.5 + 0.5) * H;
    c.h = c.el.offsetHeight || 60;
    c.side = single ? 1 : (c.ax >= W * 0.5 ? 1 : -1);  // card flies out to its own side
    c.want = c.ay - c.h * 0.5;
    lanes[c.side].push(c);
  }

  for (const key of ["-1", "1"]) {
    const lane = lanes[key];
    if (!lane.length) continue;
    lane.sort((a, b) => a.want - b.want);

    // capacity: if the column physically cannot hold them all, drop the least
    // important cards (never the selected one) rather than stacking them.
    const needed = () => lane.reduce((s, c) => s + c.h, 0) + CARD_GAP * (lane.length - 1);
    while (lane.length > 1 && needed() > available) {
      let drop = -1;
      for (let i = lane.length - 1; i >= 0; i--) if (lane[i].mesh !== selected) { drop = i; break; }
      if (drop < 0) break;
      const [gone] = lane.splice(drop, 1);
      gone.el.style.display = "none";
      gone.leader.style.display = "none";
    }

    // pass 1: push each card down until it clears the one above it
    let cursor = topLimit;
    for (const c of lane) {
      c.y = Math.max(c.want, cursor);
      cursor = c.y + c.h + CARD_GAP;
    }
    // pass 2: if the stack ran past the bottom, slide it back up as one block;
    // if that still isn't enough, pack strictly from the top (fits by capacity)
    const overflow = cursor - CARD_GAP - bottomLimit;
    if (overflow > 0) {
      const up = Math.min(overflow, lane[0].y - topLimit);
      for (const c of lane) c.y -= up;
      if (overflow - up > 0.5) {
        let cur = topLimit;
        for (const c of lane) { c.y = cur; cur += c.h + CARD_GAP; }
      }
    }
  }

  for (const c of callouts) {
    if (c.el.style.display === "none") continue;
    const x = colX[String(c.side)];
    c.el.classList.toggle("flip", c.side === -1);
    c.el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(c.y)}px, 0)`;

    // leader: anchor point → the card edge that faces it
    const px = c.side === 1 ? x : x + CARD_W;
    const py = c.y + Math.min(c.h * 0.5, 22);
    const dx = px - c.ax, dy = py - c.ay;
    c.leader.style.width = Math.hypot(dx, dy) + "px";
    c.leader.style.transform =
      `translate3d(${Math.round(c.ax)}px, ${Math.round(c.ay)}px, 0) rotate(${Math.atan2(dy, dx)}rad)`;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- DOWNLOAD STL ---------- */
function updateStlButton() {
  if (!dlLink) return;
  // The button always appears once a design is up — it can export locally even
  // without an engine URL. When design.result gives a url, prefer it.
  dlLink.style.display = "inline-block";
  if (stlUrl) {
    dlLink.href = stlUrl;
    dlLink.setAttribute("download", `${slug(modelName)}.stl`);
    dlLink.textContent = "DOWNLOAD STL";
  } else {
    dlLink.removeAttribute("href");
    dlLink.textContent = "DOWNLOAD STL";
  }
}

function onDownloadClick(e) {
  if (stlUrl) return; // real anchor download — let the browser handle it
  e.preventDefault();
  const blob = exportAsciiStl();
  if (!blob) { window.toast?.("warn", "Nothing to export."); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug(modelName)}.stl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  window.toast?.("info", `Exported ${modelName} as STL`);
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "design";
}

// Assemble one ASCII STL from every part's world-space triangles (assembled
// pose, not exploded). This is the geometry we drew — engineering geometry, not
// a validated device.
const _wp = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _n = new THREE.Vector3();

function exportAsciiStl() {
  if (!parts.length) return null;
  // export from HOME (assembled) positions, current fit scale, no orbit spin
  partGroup.updateMatrixWorld(true);
  const savedExplode = explodeSpring.value;
  const lines = [`solid ${slug(modelName)}`];
  let tris = 0;
  for (const pt of parts) {
    const mesh = pt.mesh;
    // assembled world matrix: use home position (ignore explode offset)
    const savedPos = mesh.position.clone();
    mesh.position.copy(pt.home);
    mesh.updateMatrixWorld(true);
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) { mesh.position.copy(savedPos); continue; }
    const idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      _a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      _b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      _c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
      _n.copy(_c).sub(_b).cross(_wp.copy(_a).sub(_b)).normalize();
      lines.push(`facet normal ${f(_n.x)} ${f(_n.y)} ${f(_n.z)}`);
      lines.push("  outer loop");
      lines.push(`    vertex ${f(_a.x)} ${f(_a.y)} ${f(_a.z)}`);
      lines.push(`    vertex ${f(_b.x)} ${f(_b.y)} ${f(_b.z)}`);
      lines.push(`    vertex ${f(_c.x)} ${f(_c.y)} ${f(_c.z)}`);
      lines.push("  endloop");
      lines.push("endfacet");
      tris++;
    }
    mesh.position.copy(savedPos);
  }
  lines.push(`endsolid ${slug(modelName)}`);
  // restore worldMatrix for the live (possibly exploded) pose
  explodeSpring.value = savedExplode;
  partGroup.updateMatrixWorld(true);
  if (!tris) return null;
  return new Blob([lines.join("\n")], { type: "model/stl" });
}
function f(x) { return (Number.isFinite(x) ? x : 0).toFixed(4); }

/* ---------- frame loop ---------- */
/* ---------- MOTION ------------------------------------------------------
   A static model of an engine is a diagram; a model whose pistons actually
   pump is the thing itself. Each part may carry a `motion` clause and the
   generator picks the one the real object does. Motion is applied ON TOP of
   the explode offset (never instead of it), so a moving assembly can still be
   taken apart, and it pauses while exploded so you can read the parts.

     spin    {axis, rpm}                 wheels, rotors, turbines, drills
     orbit   {axis, rpm, radius}         moons, electrons, planetary gears
     oscillate {axis, hz, amp}           pistons, pumps, needles, wipers
     swing   {axis, hz, deg}             pendulums, legs, hinged doors, wings
     pulse   {hz, amp}                   hearts, reactors, glowing cores
     flow    {axis, hz, amp}             fluid/belt travel along a path
     open    {axis, deg, hz}             hatches, canopies, jaws            */
const MOTION_AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const MOTION_KINDS = ["spin", "orbit", "oscillate", "swing", "pulse", "flow", "open"];

/** Sanitise a motion clause; unknown or malformed -> null (the part stays put).
 *  Rates are capped: a model that strobes is worse than one that sits still. */
function normMotion(m) {
  if (!m || typeof m !== "object") return null;
  const kind = String(m.kind || m.type || "").toLowerCase();
  if (!MOTION_KINDS.includes(kind)) return null;
  return {
    kind,
    axis: String(m.axis || "y").toLowerCase(),
    rpm: Math.min(600, Math.abs(num(m.rpm, 60))),
    hz: Math.min(6, Math.abs(num(m.hz, 1))),
    amp: Math.min(8, Math.abs(num(m.amp, 1))),
    deg: Math.min(180, Math.abs(num(m.deg, 25))),
    radius: Math.min(20, Math.abs(num(m.radius, 2))),
  };
}

function axisOf(m) {
  const a = MOTION_AXES[String(m?.axis || "y").toLowerCase()] || MOTION_AXES.y;
  return a;
}

const _mv = new THREE.Vector3();

/** Where a part sits with NO motion applied: home plus the explode offset.
 *  Positional motion must be written ABSOLUTELY from this each frame — adding
 *  to mesh.position accumulates, and a piston with 1.6 cm of travel wandered
 *  to y=11 within a second. */
function basePos(pt, exploded, out) {
  return out.copy(pt.home).addScaledVector(pt.dir, exploded * pt.travel);
}

function animateParts(t, exploded) {
  // While exploded the user is inspecting: hold everything still.
  const gate = 1 - Math.min(1, Math.max(0, exploded));
  if (gate < 0.01) return;
  for (const pt of parts) {
    const m = pt.motion;
    if (!m) continue;
    const mesh = pt.mesh;
    const [ax, ay, az] = axisOf(m);
    switch (m.kind) {
      case "spin": {
        const w = (num(m.rpm, 60) / 60) * Math.PI * 2 * gate;
        mesh.rotation.x = pt.homeRot.x + ax * w * t;
        mesh.rotation.y = pt.homeRot.y + ay * w * t;
        mesh.rotation.z = pt.homeRot.z + az * w * t;
        break;
      }
      case "orbit": {
        const w = (num(m.rpm, 20) / 60) * Math.PI * 2 * t + (pt.phase || 0);
        const r = num(m.radius, 2) * gate;
        // circle in the plane perpendicular to the axis
        const u = ay ? [1, 0, 0] : [0, 1, 0];
        const v = [ay * u[2] - az * u[1], az * u[0] - ax * u[2], ax * u[1] - ay * u[0]];
        basePos(pt, exploded, _mv);
        mesh.position.set(
          _mv.x + (u[0] * Math.cos(w) + v[0] * Math.sin(w)) * r,
          _mv.y + (u[1] * Math.cos(w) + v[1] * Math.sin(w)) * r,
          _mv.z + (u[2] * Math.cos(w) + v[2] * Math.sin(w)) * r,
        );
        break;
      }
      case "oscillate":
      case "flow": {
        const d = Math.sin(t * num(m.hz, 1) * Math.PI * 2 + (pt.phase || 0))
                  * num(m.amp, 1) * gate;
        basePos(pt, exploded, _mv);
        mesh.position.set(_mv.x + ax * d, _mv.y + ay * d, _mv.z + az * d);
        break;
      }
      case "swing":
      case "open": {
        const deg = num(m.deg, 25) * Math.PI / 180;
        const s = m.kind === "open"
          ? (0.5 + 0.5 * Math.sin(t * num(m.hz, 0.25) * Math.PI * 2 - Math.PI / 2))
          : Math.sin(t * num(m.hz, 0.5) * Math.PI * 2 + (pt.phase || 0));
        const a = deg * s * gate;
        mesh.rotation.x = pt.homeRot.x + ax * a;
        mesh.rotation.y = pt.homeRot.y + ay * a;
        mesh.rotation.z = pt.homeRot.z + az * a;
        break;
      }
      case "pulse": {
        const k = 1 + Math.sin(t * num(m.hz, 1) * Math.PI * 2 + (pt.phase || 0))
                      * num(m.amp, 0.08) * gate;
        mesh.scale.set(pt.homeScale.x * k, pt.homeScale.y * k, pt.homeScale.z * k);
        if (mesh.material?.uniforms?.uBoost) {
          mesh.material.uniforms.uBoost.value = 0.25 + 0.25 * (k - 1) * 10;
        }
        break;
      }
      default:
        break;
    }
  }
}

onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appearSpring.update(dt);
  scaleSpring.update(dt);
  explodeSpring.update(dt);
  // an exploded assembly is ~2x the envelope — pull the whole rig back so the
  // fanned parts stay inside the frame instead of running off the top
  const s = appearSpring.value * scaleSpring.value / (1 + explodeSpring.value * 0.62);
  mount.scale.setScalar(Math.max(0.001, s));
  if (spin && !dragging) mount.rotation.y += dt * 0.2;

  // ground the device on the plinth
  const foot = Math.max(0.35, footprint * s * (1 + explodeSpring.value * 0.25));
  const breathe = 1 + Math.sin(t * 0.7) * 0.02;
  contactShadow.scale.setScalar(foot * 1.7);
  contactGlow.scale.setScalar(foot * 2.4 * breathe);
  contactShadow.material.opacity = 0.78 * appearSpring.value;
  contactGlow.material.opacity = (0.52 + Math.sin(t * 0.7) * 0.05) * appearSpring.value;

  // explode: spring each part out along its snapped axis, ranked for spacing
  const ex = explodeSpring.value;
  if (Math.abs(ex) > 1e-4 || explodeSpring.velocity !== 0) {
    for (const pt of parts) {
      pt.mesh.position.copy(pt.home).addScaledVector(pt.dir, ex * pt.travel);
    }
    updateTrails(ex);
  }

  animateParts(t, ex);
  layoutCallouts();
});

/* ---------- UNIVERSAL EDIT LAYER hooks (client/js/ui/edit-mode.js) ---------
   The edit layer owns the gizmo, inspector and history; this module owns the
   bookkeeping that only IT knows about — the explode homes/lanes, the part
   index list, the STL serialiser. Everything here is a small, honest verb. */

/** `size` arrays are per-primitive; scale them component-wise so a spec
 *  round-trips through a gizmo scale without changing shape semantics. */
function scaledSize(shape, size, sc) {
  const s = arr(size).map(Number);
  const sx = Math.abs(sc.x) || 1, sy = Math.abs(sc.y) || 1, sz = Math.abs(sc.z) || 1;
  const iso = (sx + sy + sz) / 3;
  switch (String(shape || "").toLowerCase()) {
    case "box": case "cube": case "block":
      return [num(s[0], 1) * sx, num(s[1], 1) * sy, num(s[2], 1) * sz];
    case "cylinder": case "tube_solid":
      return s.length >= 3
        ? [num(s[0], .5) * sx, num(s[1], .5) * sx, num(s[2], 1) * sy]
        : [num(s[0], .5) * sx, num(s[1], 1) * sy];
    case "cone": case "capsule": case "pill": case "tube": case "pipe": case "hose":
      return [num(s[0], .5) * sx, num(s[1], 1) * sy];
    case "sphere": case "ball":
      return [num(s[0], .5) * iso];
    case "torus": case "ring":
      return [num(s[0], .6) * iso, num(s[1], .18) * iso];
    default:
      return s.map((v) => num(v, 1) * iso);
  }
}

/** The device span in DEVICE units (cm) — the edit layer sizes new primitives
 *  relative to it so an added box is never a speck or a wall. */
function deviceSpan() {
  const k = partGroup.scale.x || 1;
  return ENVELOPE / k;
}

/** Live spec rebuilt from what is actually on the pedestal right now. */
function currentSpec() {
  return {
    name: modelName,
    summary: (lastSpec && lastSpec.summary) || "",
    materials_note: (lastSpec && lastSpec.materials_note) || "",
    params: (lastSpec && lastSpec.params) || {},
    parts: parts.map((pt, i) => {
      const src = pt.spec || {};
      const m = pt.mesh;
      return {
        id: pt.part.id || src.id || `part_${i}`,
        name: pt.part.name,
        function: pt.part.blurb || src.function || "",
        group: pt.part.group || src.group || "",
        shape: src.shape || "box",
        size: scaledSize(src.shape, src.size, m.scale),
        pos: [pt.home.x, pt.home.y, pt.home.z],
        rot: [m.rotation.x, m.rotation.y, m.rotation.z],
        color: pt.part.swatch || src.color || "#4de8ff",
      };
    }),
  };
}

function editAddPart(partSpec) {
  const mesh = buildPart(partSpec || {}, parts.length);
  if (!mesh) return null;
  partGroup.add(mesh);
  parts.push({
    mesh, part: mesh.userData.part, spec: partSpec || {},
    home: mesh.position.clone(),
    homeRot: mesh.rotation.clone(), homeScale: mesh.scale.clone(),
    motion: normMotion(partSpec?.motion), phase: Math.random() * Math.PI * 2,
    dir: new THREE.Vector3(),
    trail: null, axis: 2, rank: 0, laneSize: 1, travel: 0.7,
  });
  return mesh;
}

/** Remove a part WITHOUT disposing it — the edit layer's undo/reset re-attach
 *  the very same mesh, so the geometry must stay alive. */
function editDetach(mesh) {
  const i = parts.findIndex((p) => p.mesh === mesh);
  if (i < 0) return null;
  const rec = parts[i];
  parts.splice(i, 1);
  partGroup.remove(mesh);
  if (rec.trail) rec.trail.visible = false;
  if (selected === mesh) selected = null;
  if (hovered === mesh) hovered = null;
  return { rec, index: i };
}

function editAttach(token) {
  if (!token || !token.rec) return null;
  if (parts.includes(token.rec)) return token.rec.mesh;
  parts.splice(Math.min(token.index, parts.length), 0, token.rec);
  partGroup.add(token.rec.mesh);
  return token.rec.mesh;
}

/** Re-baseline home from the live position, minus the explode offset. */
function editCommit(mesh) {
  const pt = parts.find((p) => p.mesh === mesh);
  if (!pt) return false;
  pt.home.copy(mesh.position).addScaledVector(pt.dir, -explodeSpring.value * pt.travel);
  return true;
}

/* ---------- debug/verification hook ---------- */
window.DesignView = {
  show, clear,
  explode: (on = true) => explode(!!on),
  get parts() { return parts.length; },
  get exploded() { return isExploded(); },

  // Uniform hand-control surface (see gestures/holo-control.js). Every
  // renderer that can own the pedestal exposes this, so ONE gesture router
  // drives all of them instead of each growing its own copy of the handler.
  __manip: {
    kind: "design",
    get active() { return root.visible && parts.length > 0; },
    rotate(dx, dy) {
      mount.rotation.y += dx;
      mount.rotation.x = THREE.MathUtils.clamp(mount.rotation.x + dy, -0.7, 0.7);
    },
    scaleBy(f) {
      scaleSpring.target = THREE.MathUtils.clamp(scaleSpring.target * f, 0.4, 2.6);
    },
    setExplode(amount) { explode(amount > 0.5); },
    reset() { explode(false); selectMesh(null); },
    setSpin(v) { spin = !!v; },
    get spin() { return spin; },
    selectAt(x, y) {
      const mesh = pickPart(x, y);
      selectMesh(mesh);
      return mesh;
    },
  },

  __edit: {
    kind: "design",
    get visible() { return root.visible && parts.length > 0; },
    get name() { return modelName; },
    get group() { return partGroup; },
    get spin() { return spin; },
    setSpin(v) { spin = !!v; },
    meshes: () => parts.map((p) => p.mesh),
    labelOf: (m) => m?.userData?.part?.name || "Part",
    setLabel(m, text) {
      if (!m?.userData?.part) return;
      m.userData.part.name = String(text || "Part");
      const pt = parts.find((p) => p.mesh === m);
      if (pt) pt.part = m.userData.part;
    },
    select: (m) => selectMesh(m || null),
    boost: (m, v) => setBoost(m, v),
    commitTransform: editCommit,
    settle() { computeExplodeDirs(); buildPartList(); refreshCallouts(); syncPartList(); },
    refreshUi() { buildPartList(); syncPartList(); refreshCallouts(); },
    detach: editDetach,
    attach: editAttach,
    addPart: editAddPart,
    deviceSpan,
    spec: currentSpec,
    stlBlob: exportAsciiStl,
    slug: () => slug(modelName),
  },
};
