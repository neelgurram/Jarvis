// Model registry — the 14 hologram objects (ids frozen in server/intent.py).
// Each model file calls registerModel(id, displayName, build) where
//   build() -> { group: THREE.Group of part() meshes, animate?(dt, t) }
// Missing model files skip cleanly; the viewer lists whatever registered.

import { discoverGltfModels } from "./gltf-models.js";
import { discoverImageModels } from "./image-models.js";

export const MODELS = new Map();

export function registerModel(id, name, build) {
  MODELS.set(id, { id, name, build });
}

export const MODEL_IDS = [
  "ironman", "pc", "gpu", "cpu", "engine", "rocket", "solar_system", "heart",
  "brain", "molecule", "dna", "atom", "drone", "arc_reactor", "turbine",
];

export async function loadAllModels() {
  await Promise.all(
    MODEL_IDS.map((id) =>
      import(`./models/${id}.js`).catch(() =>
        console.info(`[hologram] model ${id} not present yet`)
      )
    )
  );
  await discoverGltfModels().catch(() => {}); // drop-in .glb assets (Phase 13)
  await discoverImageModels().catch(() => {}); // dropped/pasted images (Phase 25)
  return MODELS;
}
