// Custom GLB pipeline (Phase 13) — drop-in 3D assets for the hologram viewer.
// Any .glb placed in client/assets/models/custom/ and listed in index.json is
// discovered at boot, lazy-loaded on first view, and "hologramized": every
// mesh is rebuilt with the shared holo shader (part()), sized to the pedestal,
// framed with the schematic layer, and wired for explode/part-select.
//
// Everything here is defensive by design: no index.json -> silent no-op,
// loader missing -> silent skip, corrupt GLB -> toast + skip. A bad asset
// must never take the stage down.
import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { part, holoSurface, holoRim, schematicFrame, textSprite } from "./holo-material.js";
import { planExplode, fitDistScale } from "./explode-plan.js";
import { registerModel, MODELS, MODEL_IDS } from "./registry.js";

const BASE = "/assets/models/custom/";
const INDEX_URL = BASE + "index.json";
const PALETTE = [0x4de8ff, 0x7cebff, 0x1fa8c9]; // cycled per part for depth
const MAX_SELECTABLE_PARTS = 40;   // biggest N meshes become selectable parts
const TINY_VOLUME_FRACTION = 0.01; // below 1% of model volume -> decorative
const EDGE_TRI_LIMIT = 20000;      // skip EdgesGeometry on very dense meshes

/* ---------- render modes (Phase 27) ----------
   "solid": keep each mesh's ORIGINAL PBR material (cloned, slightly
   translucent, cyan fresnel rim shell on top) — a real object projected in
   light. "holo": the classic cyan schematic shader. GLB models with textures
   default to solid; procedural models never register here (holo-only). */
const RENDER_MODE = new Map(); // id -> "solid" | "holo"
const MODE_CAPS = new Map();   // id -> true once the source proved lit-capable

export function renderModeCapable(id) { return !!MODE_CAPS.get(id); }
export function getRenderMode(id) { return RENDER_MODE.get(id) || "holo"; }

/** Set a GLB model's render mode. Returns false for unknown/holo-only ids
 *  (procedural + image models) so the viewer can toast instead of rebuild. */
export function setRenderMode(id, mode) {
  if (mode !== "solid" && mode !== "holo") return false;
  if (!MODE_CAPS.get(id)) return false;
  RENDER_MODE.set(id, mode);
  return true;
}

/* ---------- discovery (called from registry.loadAllModels) ---------- */

/**
 * Read /assets/models/custom/index.json and register one hologram model per
 * entry: {"models":[{"id":"katana","name":"Katana","file":"katana.glb","scale":1}]}.
 * Missing or malformed index -> silently nothing (custom models are optional).
 * An entry whose id matches a built-in (e.g. "ironman") REPLACES the
 * procedural build — index.json is user-controlled, so a dropped-in real
 * asset intentionally wins over the generated stand-in.
 */
export async function discoverGltfModels() {
  let entries = null;
  try {
    // no-store: the server caches /assets/ for a week, but editing this file
    // must take effect on the very next refresh.
    const res = await fetch(INDEX_URL, { cache: "no-store" });
    if (!res.ok) return;
    const json = await res.json();
    if (Array.isArray(json?.models)) entries = json.models;
  } catch {
    return; // no index, unreachable server path, invalid JSON — all fine
  }
  if (!entries) return;

  const claimed = new Set(); // first index entry per id wins; later dupes skip
  for (const e of entries) {
    try {
      if (!e || typeof e.id !== "string" || typeof e.file !== "string") continue;
      const id = e.id.trim();
      const file = e.file.trim();
      if (!id || !file || claimed.has(id)) continue;
      claimed.add(id);
      // registerModel overwrites any same-id built-in: a real .glb dropped in
      // by the user deliberately replaces the procedural version of that model.
      const name =
        (typeof e.name === "string" && e.name.trim()) || humanize(id, 0);
      const scale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
      registerModel(id, name, makeBuild({ id, file, scale }, name));
      if (!MODEL_IDS.includes(id)) MODEL_IDS.push(id); // panel dropdown + cycle
    } catch {
      /* one bad entry never blocks the rest */
    }
  }
}

/* ---------- lazy GLB loading ---------- */

let loaderPromise = null;
function getLoader() {
  // Dynamic import so the 100 KB loader costs nothing until a custom model
  // is actually viewed. Resolves null (silent skip) if the vendored file is
  // missing or fails to parse.
  if (!loaderPromise) {
    loaderPromise = import("three/addons/loaders/GLTFLoader.js")
      .then((m) => m.GLTFLoader)
      .catch(() => null);
  }
  return loaderPromise;
}

const sceneCache = new Map(); // file -> Promise<THREE.Group> (source, never mounted)
function loadScene(file) {
  if (!sceneCache.has(file)) {
    const p = (async () => {
      const Loader = await getLoader();
      if (!Loader) {
        const err = new Error("GLTFLoader unavailable");
        err.silent = true;
        throw err;
      }
      const gltf = await new Loader().loadAsync(BASE + file);
      const scene = gltf.scene || gltf.scenes?.[0];
      let meshCount = 0;
      scene?.traverse((o) => { if (o.isMesh) meshCount++; });
      if (!scene || !meshCount) throw new Error("GLB contains no meshes");
      return scene;
    })();
    p.catch(() => sceneCache.delete(file)); // failed loads may retry later
    sceneCache.set(file, p);
  }
  return sceneCache.get(file);
}

/* ---------- build ---------- */

function makeBuild(entry, displayName) {
  let source = null; // parsed GLB scene, cached across builds (never disposed)

  return function build() {
    const g = new THREE.Group();

    if (source) {
      // Synchronous path: geometry clones are fresh each build because the
      // viewer disposes everything on clearModel().
      try {
        hologramize(g, source, entry, displayName);
      } catch (err) {
        console.warn(`[hologram] custom model "${entry.id}" failed`, err);
        window.toast?.("warn", `Couldn't build hologram for ${displayName}.`);
      }
      return { group: g };
    }

    // First view: show a schematic placeholder immediately, stream the GLB in,
    // then ask the viewer to rebuild so the Exploder and part registry see the
    // real parts. The reload is local-only and happens at most once per build
    // (the cached path above never re-emits), so no loops are possible.
    g.add(schematicFrame(1.0, 2.4));
    const tag = textSprite(`${displayName.toUpperCase()} — RESOLVING`, 0.22);
    tag.position.set(0, 0, 0);
    g.add(tag);

    loadScene(entry.file)
      .then((scene) => {
        source = scene;
        if (g.parent) JBus.emitLocal("hologram.load", { object: entry.id });
      })
      .catch((err) => {
        if (err?.silent) {
          console.info("[hologram] GLTFLoader not vendored; custom models off");
          return;
        }
        console.warn(`[hologram] failed to load ${entry.file}`, err);
        window.toast?.("warn", `Couldn't load ${displayName} (${entry.file}).`);
      });

    return { group: g };
  };
}

/**
 * Rebuild a GLB scene as a hologram inside `g`:
 * - normalize: fit into a 2.6-unit sphere, feet at y=-1.2, centered on the axis
 * - big meshes -> selectable parts: holo shader ("holo" mode) or the mesh's
 *   ORIGINAL PBR material + cyan fresnel rim shell ("solid" mode)
 * - tiny meshes -> decorative children riding their nearest part
 * - planned explode vectors (explode-plan.js) with the 1.9x fit guarantee
 * - schematic frame + name tag
 */
function hologramize(g, source, entry, displayName) {
  source.updateMatrixWorld(true);

  const meshes = [];
  source.traverse((o) => {
    // Effect meshes (repulsor beams, muzzle flashes) baked into posed models
    // read as mid-combat — never hologramize them.
    if (/beam|muzzle|blast|effect|fx\b/i.test(o.name || "")) return;
    if (o.isMesh && o.geometry?.attributes?.position) meshes.push(o);
  });
  if (!meshes.length) throw new Error("no meshes");

  // ---- measure the KEPT meshes (drives both framing and ranking) ----
  const ranked = meshes.map((mesh) => {
    const b = new THREE.Box3().setFromObject(mesh);
    const sz = b.getSize(new THREE.Vector3());
    return {
      mesh,
      box: b,
      center: b.getCenter(new THREE.Vector3()),
      volume: Math.max(1e-12, sz.x * sz.y * sz.z),
    };
  });

  // ---- normalization from the kept meshes' union Box3 ----
  // Not setFromObject(source): a mesh skipped above (e.g. a long repulsor
  // beam) must not inflate the frame and shrink the actual model.
  const box = new THREE.Box3();
  for (const r of ranked) box.union(r.box);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  let s = sphere.radius > 1e-6 ? 1.3 / sphere.radius : 1;
  s *= entry.scale; // user fine-tune multiplies the auto fit
  const center = box.getCenter(new THREE.Vector3());
  const anchor = new THREE.Vector3(center.x, box.min.y, center.z);
  const yOff = -1.2; // feet on the pedestal ring
  const sizeN = box.getSize(new THREE.Vector3()).multiplyScalar(s);

  ranked.sort((a, b) => b.volume - a.volume);

  // "Tiny" is judged against the LARGEST mesh, not the whole-model bbox: a
  // spread pose (arms out) inflates the model bbox and would wrongly demote
  // real parts like a helmet or hand to decoration.
  const largestVol = ranked[0]?.volume || 1e-12;
  let majors = ranked.filter(
    (r, i) => i < MAX_SELECTABLE_PARTS && r.volume >= largestVol * TINY_VOLUME_FRACTION
  );
  if (!majors.length) majors = ranked.slice(0, MAX_SELECTABLE_PARTS);
  const majorSet = new Set(majors.map((r) => r.mesh));

  // ---- render mode: capability + default from the source materials ----
  const caps = materialCaps(meshes);
  MODE_CAPS.set(entry.id, caps.capable);
  if (!RENDER_MODE.has(entry.id)) {
    RENDER_MODE.set(entry.id, caps.capable && caps.textured ? "solid" : "holo");
  }
  const mode = caps.capable ? RENDER_MODE.get(entry.id) : "holo";
  g.userData.renderMode = mode;

  // Explode radiates from the normalized assembly center.
  const asmCenter = new THREE.Vector3(0, (center.y - anchor.y) * s + yOff, 0);

  const usedIds = new Set();
  const built = []; // { partMesh, worldCenter } for attaching tiny meshes

  // ---- first pass: placements + ids so the explode planner sees all parts ----
  const majorInfo = majors.map((r, i) => {
    const c = r.center;
    const szN = r.box.getSize(new THREE.Vector3()).multiplyScalar(s);
    return {
      r,
      id: uniqueId(r.mesh.name || `part${i + 1}`, usedIds),
      name: humanize(r.mesh.name, i),
      pos: [
        (c.x - anchor.x) * s,
        (c.y - anchor.y) * s + yOff,
        (c.z - anchor.z) * s,
      ],
      size: [szN.x, szN.y, szN.z],
      volume: r.volume,
    };
  });
  const planIn = majorInfo.map((m) => ({
    id: m.id, pos: m.pos, size: m.size, volume: m.volume,
  }));
  const plan = planExplode(planIn);
  const fit = fitDistScale(planIn, plan); // exploded sphere <= 1.9x assembled
  g.userData.explodeRadii = { r0: fit.r0, r1: fit.r1 };

  majorInfo.forEach((info, i) => {
    const geo = bakeGeometry(info.r.mesh, info.r.center, s);
    const dir = new THREE.Vector3(...info.pos).sub(asmCenter);
    const opts = {
      id: info.id,
      name: info.name,
      blurb: `Component of ${displayName}.`,
      color: PALETTE[i % PALETTE.length],
      pos: info.pos,
      dir: dir.lengthSq() > 1e-6 ? dir.normalize().toArray() : null,
    };
    const partMesh =
      mode === "solid" ? solidPart(geo, info.r.mesh, opts) : holoPart(geo, opts);
    partMesh.userData.part.explode = {
      dir: plan[i].dir,
      dist: plan[i].dist * fit.f,
      stage: plan[i].stage,
      leader: plan[i].leader,
    };
    g.add(partMesh);
    built.push({ partMesh, worldCenter: info.r.center });
  });

  // ---- tiny meshes ride along as decoration on their nearest part ----
  for (const r of ranked) {
    if (majorSet.has(r.mesh)) continue;
    let host = built[0], best = Infinity;
    for (const b of built) {
      const d = b.worldCenter.distanceToSquared(r.center);
      if (d < best) { best = d; host = b; }
    }
    // Bake relative to the host's center: the child sits at the host's origin,
    // so it explodes and boosts with its part. Holo mode shares the host's
    // material; solid mode keeps the tiny mesh's own (cloned) PBR materials.
    const geo = bakeGeometry(r.mesh, host.worldCenter, s);
    const mat = mode === "solid"
      ? cloneSolidMaterials(r.mesh.material)
      : host.partMesh.material;
    host.partMesh.add(new THREE.Mesh(geo, mat));
  }

  // ---- schematic layer sized from the normalized bbox ----
  const frameR = Math.max(sizeN.x, sizeN.z) * 0.5 + 0.25;
  g.add(schematicFrame(frameR, 2.4));
  const tagName = textSprite(displayName.toUpperCase(), 0.26);
  tagName.position.set(0, yOff + sizeN.y + 0.3, 0);
  g.add(tagName);
  const tagInfo = textSprite(
    `${built.length} PARTS · ${mode === "solid" ? "SOLID LIGHT" : "CUSTOM ASSET"}`,
    0.15
  );
  tagInfo.position.set(frameR * 0.7, yOff + 0.15, 0);
  g.add(tagInfo);
}

/* ---------- solid render mode (Phase 27) ---------- */

const SOLID_OPACITY = 0.92; // slight translucency = holographic presence

function materialCaps(meshes) {
  let capable = false, textured = false;
  for (const mesh of meshes) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      if (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial ||
          m.isMeshPhongMaterial || m.isMeshLambertMaterial) capable = true;
      if (m.map || m.normalMap || m.roughnessMap || m.metalnessMap ||
          m.emissiveMap || m.aoMap) textured = true;
    }
  }
  return { capable, textured };
}

function cloneSolidMaterial(src) {
  if (!src || typeof src.clone !== "function") {
    return new THREE.MeshStandardMaterial({
      color: 0x8fa8b8, roughness: 0.55, metalness: 0.35,
      transparent: true, opacity: SOLID_OPACITY,
    });
  }
  const m = src.clone();
  m.transparent = true;
  m.opacity = SOLID_OPACITY;
  m.depthWrite = true; // mostly-opaque look: without depth, parts x-ray
  if ("envMapIntensity" in m) m.envMapIntensity = 1.0;
  return m;
}

function cloneSolidMaterials(mat) {
  return Array.isArray(mat) ? mat.map(cloneSolidMaterial) : cloneSolidMaterial(mat);
}

/** A selectable part that keeps its ORIGINAL (cloned) PBR materials, wearing
 *  a cyan fresnel rim shell so it still reads as a light projection. Same
 *  userData contract as holoPart — picking/explode/focus all Just Work. */
function solidPart(geo, srcMesh, opts) {
  const mesh = new THREE.Mesh(geo, cloneSolidMaterials(srcMesh.material));
  mesh.position.set(...opts.pos);
  mesh.userData.part = {
    id: opts.id,
    name: opts.name,
    blurb: opts.blurb,
    dir: opts.dir || null,
  };
  const rim = new THREE.Mesh(geo, holoRim());
  rim.scale.setScalar(1.012); // pop the shell just off the surface
  rim.renderOrder = 2;        // draw after the base so the additive rim shows
  rim.userData.holoRim = true;
  mesh.add(rim);
  return mesh;
}

/** Clone a mesh's geometry with its full world transform baked in, re-origined
 *  at `origin` (its part center) and scaled by the normalization factor. */
function bakeGeometry(mesh, origin, s) {
  const m = new THREE.Matrix4()
    .makeScale(s, s, s)
    .multiply(new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z))
    .multiply(mesh.matrixWorld);
  return mesh.geometry.clone().applyMatrix4(m);
}

/** part() from holo-material, but skip the EdgesGeometry overlay on meshes too
 *  dense to edge-extract without a frame hitch. Same look, same userData. */
function holoPart(geo, opts) {
  const tris =
    (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
  if (tris <= EDGE_TRI_LIMIT) return part(geo, opts);
  const mesh = new THREE.Mesh(geo, holoSurface(opts.color));
  mesh.position.set(...opts.pos);
  mesh.userData.part = {
    id: opts.id,
    name: opts.name,
    blurb: opts.blurb,
    dir: opts.dir || null,
  };
  return mesh;
}

/* ---------- naming ---------- */

function humanize(raw, i) {
  const t = String(raw || "")
    .replace(/\.\d+$/, "") // Blender duplicate suffixes: "Wheel.001"
    .replace(/[_\-.]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return `Part ${i + 1}`;
  return t
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");
}

function uniqueId(raw, used) {
  const base =
    String(raw).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") ||
    "part";
  let id = base, n = 2;
  while (used.has(id)) id = `${base}_${n++}`;
  used.add(id);
  return id;
}
