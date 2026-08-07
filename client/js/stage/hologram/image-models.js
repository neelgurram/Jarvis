// Hologramized images (Phase 25) — dropped/pasted photos become projections.
// The server writes the background-removed PNG + an entry in
// /assets/models/images/index.json; every entry registers as model "img:<slug>".
// The build is a layered plane stack: main cyan-tinted cutout, two ghost
// copies behind it for volumetric depth, a faint oversized rim, plus the
// schematic frame and a name tag. One selectable part, floats on the pedestal.
//
// Defensive like gltf-models.js: no index -> no-op, bad entry -> skipped,
// missing texture -> empty plane fades in when/if it arrives. Never throws
// out of discovery.
import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { schematicFrame, textSprite } from "./holo-material.js";
import { registerModel, MODELS, MODEL_IDS } from "./registry.js";

const BASE = "/assets/models/images/";
const INDEX_URL = BASE + "index.json";
const FIT = 2.4;          // longest plane side, world units
const FLOOR_Y = -1.2;     // pedestal ring height in mount space
const FLOAT_LIFT = 0.14;  // hover gap above the ring

const KNOWN = new Map();      // slug -> index.json entry (latest seen)
const LAST_BUILT = new Map(); // slug -> entry.v used by the most recent build
const textures = new Map();   // url -> THREE.Texture (shared across rebuilds)

/* ---------- discovery (called from registry.loadAllModels) ---------- */

export async function discoverImageModels() {
  await refreshIndex();
}

async function refreshIndex() {
  let entries = null;
  try {
    const res = await fetch(INDEX_URL, { cache: "no-store" });
    if (!res.ok) return;
    const json = await res.json();
    if (Array.isArray(json?.images)) entries = json.images;
  } catch {
    return; // no index yet — feature unused, silently nothing
  }
  if (!entries) return;
  for (const e of entries) {
    try {
      if (!e || typeof e.id !== "string" || typeof e.file !== "string") continue;
      const slug = e.id.trim();
      if (!slug || !e.file.trim()) continue;
      KNOWN.set(slug, e);
      ensureRegistered(slug);
      const def = MODELS.get("img:" + slug);
      if (def && typeof e.name === "string" && e.name.trim()) {
        def.name = e.name.trim(); // freshen the display name on re-drops
      }
    } catch {
      /* one bad entry never blocks the rest */
    }
  }
}

function ensureRegistered(slug) {
  const id = "img:" + slug;
  if (MODELS.has(id)) return;
  const name = KNOWN.get(slug)?.name || humanize(slug);
  registerModel(id, name, makeBuild(slug));
  if (!MODEL_IDS.includes(id)) MODEL_IDS.push(id);
  addDropdownOption(id, name);
}

// The HOLOGRAM panel builds its <select> once at mount — append new images
// live so a just-dropped photo is pickable without a reload. Guarded: the
// panel may not exist yet (boot order) or ever (projection screen variants).
function addDropdownOption(id, name) {
  try {
    const sel = document.getElementById("holo-select");
    if (!sel) return;
    for (const opt of sel.options) if (opt.value === id) return;
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = String(name || id).toUpperCase();
    sel.appendChild(opt);
  } catch {
    /* cosmetic only */
  }
}

/* ---------- live registration ----------
   A drop on ANY connected client makes the server broadcast hologram.load
   for an id this client may have never seen. This module is imported (via
   registry.js) before viewer.js subscribes, so this handler runs first:
   register a placeholder synchronously, then fetch the index and re-emit
   once so the viewer rebuilds with real dimensions. The v-comparison makes
   re-emission terminate: the reload sees an unchanged v and stops. */
JBus.on("hologram.load", (d) => {
  const id = typeof d?.object === "string" ? d.object : "";
  if (!id.startsWith("img:")) return;
  const slug = id.slice(4);
  if (!slug) return;
  ensureRegistered(slug); // sync — the viewer's handler runs right after this
  refreshIndex()
    .then(() => {
      const entry = KNOWN.get(slug);
      if (!entry) return;
      if (LAST_BUILT.has(slug) && LAST_BUILT.get(slug) !== entry.v) {
        JBus.emitLocal("hologram.load", { object: id });
      }
    })
    .catch(() => {});
});

/* ---------- build ---------- */

const texLoader = new THREE.TextureLoader();

function getTexture(url) {
  if (!textures.has(url)) {
    const tex = texLoader.load(url, undefined, undefined, () => {
      textures.delete(url); // failed fetch may retry on a later build
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    textures.set(url, tex);
  }
  return textures.get(url);
}

function layerMaterial(tex, colorHex, opacity) {
  return new THREE.MeshBasicMaterial({
    map: tex,
    color: colorHex,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function makeBuild(slug) {
  return function build() {
    const g = new THREE.Group();
    const entry = KNOWN.get(slug) || null;
    LAST_BUILT.set(slug, entry ? entry.v : null);

    if (!entry) {
      // Placeholder while refreshIndex() races the projection request; the
      // bus handler above re-emits hologram.load once the entry lands.
      g.add(schematicFrame(1.0, FIT));
      const tag = textSprite(`${humanize(slug).toUpperCase()} — RESOLVING`, 0.22);
      tag.position.set(0, 0, 0);
      g.add(tag);
      return { group: g };
    }

    const name = entry.name || humanize(slug);
    const aspect =
      Number.isFinite(entry.width) && Number.isFinite(entry.height) &&
      entry.width > 0 && entry.height > 0
        ? entry.width / entry.height
        : 1;
    const w = aspect >= 1 ? FIT : FIT * aspect;
    const h = aspect >= 1 ? FIT / aspect : FIT;
    const centerY = FLOOR_Y + FLOAT_LIFT + h / 2;
    const tex = getTexture(`${BASE}${entry.file}?v=${entry.v || 0}`);

    // Floating wrapper: animate() bobs this, the Exploder owns the part
    // mesh's own position — no fight over the same transform.
    const float = new THREE.Group();
    g.add(float);

    const plane = new THREE.PlaneGeometry(w, h);
    const main = new THREE.Mesh(plane, layerMaterial(tex, 0xaee8ff, 0.92));
    main.position.set(0, centerY, 0);
    main.userData.part = {
      id: slug,
      name,
      blurb: "Hologramized image.",
      dir: [0, 1, 0],
    };
    float.add(main);

    // Volumetric depth: two ghost copies behind the cutout...
    const decorations = [
      { z: -0.06, color: 0x4de8ff, opacity: 0.4, scale: 1 },
      { z: -0.12, color: 0x1fa8c9, opacity: 0.18, scale: 1 },
      // ...and a faint oversized rim halo bleeding past the silhouette.
      { z: -0.02, color: 0x4de8ff, opacity: 0.2, scale: 1.03 },
    ].map((spec) => {
      const mesh = new THREE.Mesh(plane, layerMaterial(tex, spec.color, spec.opacity));
      mesh.position.z = spec.z;
      mesh.scale.setScalar(spec.scale);
      mesh.raycast = () => {}; // picking always resolves to the main part
      main.add(mesh);
      return mesh;
    });
    const rim = decorations[2];

    // Schematic layer + name tag, matching the built-in blueprints.
    const frameR = Math.max(w * 0.5 + 0.3, 0.9);
    g.add(schematicFrame(frameR, FIT));
    const tag = textSprite(name.toUpperCase(), 0.24);
    tag.position.set(0, centerY + h / 2 + 0.28, 0);
    g.add(tag);
    const info = textSprite(
      entry.bg_removed === false ? "IMAGE · RAW" : "IMAGE · CUTOUT", 0.13
    );
    info.position.set(frameR * 0.7, FLOOR_Y + 0.14, 0);
    g.add(info);

    function animate(dt, t) {
      float.position.y = Math.sin(t * 1.15) * 0.035;
      rim.material.opacity = 0.14 + (Math.sin(t * 2.3) + 1) * 0.05;
    }

    return { group: g, animate };
  };
}

/* ---------- naming ---------- */

function humanize(slug) {
  const t = String(slug || "")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return "Image";
  return t
    .split(" ")
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}
