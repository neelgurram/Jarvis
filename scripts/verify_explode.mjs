// Headless verification of the Phase 27 explode rework, run against the
// VENDORED three (no network, no browser):
//   1. explode-plan.js — sensible directions, proximity clusters, and the
//      1.9x fit guarantee (independently re-checked with three's Vector3)
//   2. explode.js Exploder — staged motion (outer parts first), rigid
//      clusters, full extension at amount 1, legacy path unchanged
// Usage: node scripts/verify_explode.mjs
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const url = (p) => pathToFileURL(resolve(ROOT, p)).href;

const THREE = await import(url("client/vendor/three/three.module.js"));
const { planExplode, fitDistScale, MAX_EXPAND_RATIO, STAGGER } = await import(
  url("client/js/stage/hologram/explode-plan.js")
);

// Exploder imports bare "three" + relative modules — rewrite specifiers to
// absolute file URLs and import the rewritten copy from a temp dir.
const tmp = mkdtempSync(join(tmpdir(), "jarvis-explode-"));
const exSrc = readFileSync(resolve(ROOT, "client/js/stage/hologram/explode.js"), "utf8")
  .replace('from "three"', `from "${url("client/vendor/three/three.module.js")}"`)
  .replace('from "../../core/spring.js"', `from "${url("client/js/core/spring.js")}"`)
  .replace('from "./explode-plan.js"', `from "${url("client/js/stage/hologram/explode-plan.js")}"`);
const exPath = join(tmp, "explode.mjs");
writeFileSync(exPath, exSrc);
const { Exploder } = await import(pathToFileURL(exPath).href);

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

/* ---------- synthetic humanoid (normalized-model-like units) ---------- */
const parts = [
  { id: "torso",  pos: [0, 0.1, 0],       size: [0.8, 1.0, 0.5], volume: 0.40 },
  { id: "helmet", pos: [0, 0.95, 0],      size: [0.35, 0.35, 0.4], volume: 0.049 },
  { id: "arm_l",  pos: [-0.55, 0.2, 0],   size: [0.25, 0.9, 0.25], volume: 0.056 },
  { id: "arm_r",  pos: [0.55, 0.2, 0],    size: [0.25, 0.9, 0.25], volume: 0.056 },
  { id: "leg_l",  pos: [-0.2, -0.85, 0],  size: [0.3, 0.9, 0.3], volume: 0.081 },
  { id: "leg_r",  pos: [0.2, -0.85, 0],   size: [0.3, 0.9, 0.3], volume: 0.081 },
  // tiny bits: must cluster with the nearest big part, not scatter
  { id: "gem",    pos: [0.02, 0.25, 0.2], size: [0.06, 0.06, 0.03], volume: 0.00001 },
  { id: "finger", pos: [-0.6, -0.15, 0.04], size: [0.05, 0.1, 0.05], volume: 0.00002 },
];
const plan = planExplode(parts);
const byId = Object.fromEntries(plan.map((p) => [p.id, p]));

/* ---- cluster assignment ---- */
check("gem clusters with torso", byId.gem.leader === "torso",
  `leader=${byId.gem.leader}`);
check("finger clusters with left arm", byId.finger.leader === "arm_l",
  `leader=${byId.finger.leader}`);
check("big parts lead themselves",
  ["torso", "helmet", "arm_l", "arm_r", "leg_l", "leg_r"]
    .every((id) => byId[id].leader === null));
check("follower inherits leader vector (rigid cluster)",
  byId.finger.dir.every((c, i) => c === byId.arm_l.dir[i]) &&
  byId.finger.dist === byId.arm_l.dist);

/* ---- sensible directions ---- */
check("left arm goes left, horizontal-dominant",
  byId.arm_l.dir[0] < -0.6 && Math.abs(byId.arm_l.dir[0]) > Math.abs(byId.arm_l.dir[1]),
  `dir=${byId.arm_l.dir.map((v) => v.toFixed(2))}`);
check("right arm goes right", byId.arm_r.dir[0] > 0.6);
check("helmet (on-axis, top band) drifts up", byId.helmet.dir[1] > 0.6,
  `dir=${byId.helmet.dir.map((v) => v.toFixed(2))}`);
check("legs drift down", byId.leg_l.dir[1] < -0.05 && byId.leg_r.dir[1] < -0.05,
  `dyL=${byId.leg_l.dir[1].toFixed(2)}`);
check("all dirs unit length",
  plan.every((p) => Math.abs(Math.hypot(...p.dir) - 1) < 1e-6));
check("outer parts staged before inner",
  byId.arm_l.stage > byId.helmet.stage,
  `arm=${byId.arm_l.stage.toFixed(2)} helmet=${byId.helmet.stage.toFixed(2)}`);

/* ---- fit guarantee, re-checked independently with three ---- */
function sphereRatio(parts, plan, f) {
  const c = new THREE.Vector3();
  const mins = new THREE.Vector3(Infinity, Infinity, Infinity);
  const maxs = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (const p of parts) {
    mins.min(new THREE.Vector3(...p.pos));
    maxs.max(new THREE.Vector3(...p.pos));
  }
  c.addVectors(mins, maxs).multiplyScalar(0.5);
  let r0 = 0, r1 = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], q = plan[i];
    const pr = 0.5 * Math.hypot(...p.size);
    const home = new THREE.Vector3(...p.pos);
    r0 = Math.max(r0, home.distanceTo(c) + pr);
    const ex = home.clone().addScaledVector(new THREE.Vector3(...q.dir), q.dist * f);
    r1 = Math.max(r1, ex.distanceTo(c) + pr);
  }
  return { r0, r1, ratio: r1 / r0 };
}

const fit = fitDistScale(parts, plan);
const indep = sphereRatio(parts, plan, fit.f);
check("fit radii match independent three computation",
  Math.abs(indep.r0 - fit.r0) < 1e-9 && Math.abs(indep.r1 - fit.r1) < 1e-9,
  `r0=${fit.r0.toFixed(3)} r1=${fit.r1.toFixed(3)}`);
check(`normal model fit ratio <= ${MAX_EXPAND_RATIO}`,
  indep.ratio <= MAX_EXPAND_RATIO + 1e-6, `ratio=${indep.ratio.toFixed(3)}`);

// Extreme case: blow the dists up 20x — the clamp must bite at exactly 1.9x.
const wildPlan = plan.map((p) => ({ ...p, dist: p.dist * 20 }));
const unclamped = sphereRatio(parts, wildPlan, 1);
const wildFit = fitDistScale(parts, wildPlan);
const clamped = sphereRatio(parts, wildPlan, wildFit.f);
check("wild dists overflow without the guarantee", unclamped.ratio > MAX_EXPAND_RATIO,
  `raw=${unclamped.ratio.toFixed(2)}`);
check("fit guarantee clamps to exactly the cap",
  wildFit.f < 1 && Math.abs(clamped.ratio - MAX_EXPAND_RATIO) < 1e-6,
  `f=${wildFit.f.toFixed(3)} ratio=${clamped.ratio.toFixed(4)}`);

/* ---------- Exploder: staged motion + clusters on real meshes ---------- */
const group = new THREE.Group();
const meshById = {};
for (let i = 0; i < parts.length; i++) {
  const p = parts[i], q = plan[i];
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...p.size));
  mesh.position.set(...p.pos);
  mesh.userData.part = {
    id: p.id, name: p.id, blurb: "",
    dir: null,
    explode: { dir: q.dir, dist: q.dist * fit.f, stage: q.stage, leader: q.leader },
  };
  group.add(mesh);
  meshById[p.id] = mesh;
}
group.userData.explodeRadii = { r0: fit.r0, r1: fit.r1 };

const ex = new Exploder();
ex.prepare(group);
check("Exploder reads planned parts", ex.parts.length === parts.length && ex.staggered);
check("Exploder radii exposed",
  ex.assembledRadius === fit.r0 && ex.expandedRadius === fit.r1);

const cluster = ex.clusterOf(meshById.finger);
check("clusterOf(finger) -> [arm_l, finger]",
  cluster[0] === meshById.arm_l && cluster.includes(meshById.finger) &&
  cluster.length === 2);
check("clusterOf(torso) -> [torso, gem]",
  ex.clusterOf(meshById.torso)[0] === meshById.torso &&
  ex.clusterOf(meshById.torso).includes(meshById.gem));

const offsetAt = (id, a) => {
  const p = ex.parts.find((q) => q.mesh === meshById[id]);
  return ex.offsetOf(p, a, new THREE.Vector3()).length();
};
check("amount 1 = full planned extension",
  ["torso", "helmet", "arm_l"].every((id) => {
    const p = ex.parts.find((q) => q.mesh === meshById[id]);
    return Math.abs(offsetAt(id, 1) - p.dist) < 1e-9;
  }));
check("amount 0 = assembled", plan.every((_, i) => offsetAt(parts[i].id, 0) === 0));
const armMid = offsetAt("arm_l", 0.35);
const helmetMid = offsetAt("helmet", 0.35);
const armFrac = armMid / ex.parts.find((q) => q.mesh === meshById.arm_l).dist;
const helmFrac = helmetMid / ex.parts.find((q) => q.mesh === meshById.helmet).dist;
check("staged: outer (arm) travels before inner (helmet)", armFrac > helmFrac + 0.05,
  `arm=${(armFrac * 100).toFixed(0)}% helmet=${(helmFrac * 100).toFixed(0)}% at a=0.35`);

// update() writes home + offset
ex.spring.snap(1);
ex.update(0);
const armPos = meshById.arm_l.position;
const armEntry = ex.parts.find((q) => q.mesh === meshById.arm_l);
const expect = armEntry.home.clone().addScaledVector(armEntry.dir, armEntry.dist);
check("update() writes staged positions", armPos.distanceTo(expect) < 1e-9);

/* ---- legacy path (procedural models): untouched behaviour ---- */
const legacyGroup = new THREE.Group();
const lm = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.2));
lm.position.set(0.6, 0, 0);
lm.userData.part = { id: "legacy", name: "Legacy", dir: [1, 0, 0] };
legacyGroup.add(lm);
const ex2 = new Exploder();
ex2.prepare(legacyGroup);
const lp = ex2.parts[0];
check("legacy dist formula preserved (0.45 + maxDim*0.8)",
  Math.abs(lp.dist - (0.45 + 0.4 * 0.8)) < 1e-6 && lp.stage === null &&
  !ex2.staggered && ex2.assembledRadius === null,
  `dist=${lp.dist}`);
const lOff = ex2.offsetOf(lp, 1.1, new THREE.Vector3()); // spring overshoot passes through
check("legacy overshoot uncl amped", Math.abs(lOff.x - lp.dist * 1.1) < 1e-9);

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
