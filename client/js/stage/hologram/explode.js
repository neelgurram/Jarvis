// Explode/reassemble (Phase 12, reworked Phase 27) — one spring-driven
// explodeAmount 0..1. Open palm scrubs it, fist snaps home.
//
// Two flavours of part motion:
//   - LEGACY (procedural + image models): radial dir from the part hint or
//     the assembly center, dist from the part's own size. Unchanged.
//   - PLANNED (GLB models): gltf-models bakes userData.part.explode =
//     { dir, dist, stage, leader } via explode-plan.js. Motion is STAGED —
//     surface parts (stage→1) start first; inner parts wait. Followers share
//     their leader's vector so proximity clusters travel rigidly.
// The planned dists arrive pre-clamped by the fit guarantee (exploded sphere
// <= 1.9x assembled); the radii ride along on group.userData.explodeRadii so
// the viewer can auto-fit the scale to the viewport.
import * as THREE from "three";
import { Spring } from "../../core/spring.js";
import { STAGGER } from "./explode-plan.js";

const _size = new THREE.Vector3();

export class Exploder {
  constructor() {
    this.spring = new Spring(0, 70, 15);
    this.parts = []; // { mesh, home, dir, dist, stage|null, leader: mesh|null }
    this.staggered = false;
    this.assembledRadius = null; // group-local units (GLB models only)
    this.expandedRadius = null;
  }

  prepare(group) {
    this.parts = [];
    this.spring.snap(0);
    this.staggered = false;
    const radii = group.userData?.explodeRadii;
    this.assembledRadius = Number.isFinite(radii?.r0) && radii.r0 > 0 ? radii.r0 : null;
    this.expandedRadius = Number.isFinite(radii?.r1) && radii.r1 > 0 ? radii.r1 : null;
    group.updateMatrixWorld(true);

    // Everything in GROUP-LOCAL space — immune to the materialize scale.
    const entries = [];
    const center = new THREE.Vector3();
    group.traverse((obj) => {
      if (!obj.userData?.part || !obj.isMesh) return;
      const local = group.worldToLocal(obj.getWorldPosition(new THREE.Vector3()));
      entries.push({ obj, local });
      center.add(local);
    });
    if (!entries.length) return;
    center.divideScalar(entries.length);

    const byId = new Map();
    for (const { obj, local } of entries) {
      const spec = obj.userData.part.explode;
      let p;
      if (spec && Array.isArray(spec.dir) && spec.dir.length === 3) {
        const dir = new THREE.Vector3(...spec.dir);
        if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
        dir.normalize();
        p = {
          mesh: obj,
          home: obj.position.clone(),
          dir,
          dist: Number.isFinite(spec.dist) && spec.dist >= 0 ? spec.dist : 0.5,
          stage: THREE.MathUtils.clamp(
            Number.isFinite(spec.stage) ? spec.stage : 1, 0, 1),
          leaderId: typeof spec.leader === "string" ? spec.leader : null,
          leader: null,
        };
        this.staggered = true;
      } else {
        // Legacy path — identical to the original behaviour.
        let dir = obj.userData.part.dir
          ? new THREE.Vector3(...[].concat(obj.userData.part.dir)).normalize()
          : local.clone().sub(center);
        if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
        dir.normalize();
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        obj.geometry.boundingBox.getSize(_size);
        const dist = 0.45 + Math.max(_size.x, _size.y, _size.z) * 0.8;
        p = {
          mesh: obj, home: obj.position.clone(), dir, dist,
          stage: null, leaderId: null, leader: null,
        };
      }
      byId.set(obj.userData.part.id, p);
      this.parts.push(p);
    }
    // Resolve follower -> leader mesh links (clusters for selective expand).
    for (const p of this.parts) {
      if (p.leaderId && byId.has(p.leaderId)) {
        const l = byId.get(p.leaderId);
        if (l !== p) p.leader = l.mesh;
      }
    }
  }

  set amount(v) { this.spring.target = Math.max(0, Math.min(1, v)); }
  get amount() { return this.spring.target; }
  toggle() { this.amount = this.amount > 0.5 ? 0 : 1; }

  /** Explode offset for one part entry at global amount `a`, written to `out`.
   *  Staged parts get a per-part delayed, smoothstepped progress; legacy parts
   *  use `a` raw (spring overshoot preserved — the original bounce). */
  offsetOf(p, a, out) {
    let k = a;
    if (p.stage != null) {
      const delay = (1 - p.stage) * STAGGER;
      k = (a - delay) / (1 - STAGGER);
      k = k < 0 ? 0 : k > 1 ? 1 : k;
      k = k * k * (3 - 2 * k); // smooth staged glide
    }
    return out.set(p.dir.x * p.dist * k, p.dir.y * p.dist * k, p.dir.z * p.dist * k);
  }

  /** Approximate group-local bounding radius at amount `a` (GLB models only,
   *  null otherwise) — drives the viewer's viewport auto-fit. */
  radiusAt(a) {
    if (this.assembledRadius == null || this.expandedRadius == null) return null;
    const t = Math.max(0, Math.min(1, a));
    return this.assembledRadius + (this.expandedRadius - this.assembledRadius) * t;
  }

  /** All meshes in `mesh`'s proximity cluster, leader first. A part with no
   *  cluster info is its own cluster. */
  clusterOf(mesh) {
    const p = this.parts.find((q) => q.mesh === mesh);
    if (!p) return [mesh];
    const leaderMesh = p.leader || p.mesh;
    const out = [leaderMesh];
    for (const q of this.parts) {
      const l = q.leader || q.mesh;
      if (l === leaderMesh && q.mesh !== leaderMesh) out.push(q.mesh);
    }
    return out;
  }

  /* ---------- edit-layer hooks (client/js/ui/edit-mode.js) ----------------
     The exploder rewrites every registered part's position EVERY frame from
     `home` + offset, so an edit that moves a part must re-baseline `home` or
     the next frame snaps it back. These three keep that bookkeeping honest. */

  /** Re-baseline a part's home from its CURRENT position, subtracting the
   *  live explode offset so the assembled pose matches what you see. */
  commitHome(mesh) {
    const p = this.parts.find((q) => q.mesh === mesh);
    if (!p) return false;
    this.offsetOf(p, this.spring.value, _off);
    p.home.set(
      mesh.position.x - _off.x,
      mesh.position.y - _off.y,
      mesh.position.z - _off.z
    );
    return true;
  }

  /** Register a mesh added after prepare() (legacy radial motion). */
  addPart(mesh, center = null) {
    if (!mesh || this.parts.some((p) => p.mesh === mesh)) return;
    const dir = mesh.position.clone().sub(center || _zero);
    if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
    dir.normalize();
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    mesh.geometry.boundingBox.getSize(_size);
    const dist = 0.45 + Math.max(_size.x, _size.y, _size.z) * 0.8;
    this.parts.push({
      mesh, home: mesh.position.clone(), dir, dist,
      stage: null, leaderId: null, leader: null,
    });
  }

  /** Forget a mesh the edit layer deleted (its position is no longer ours). */
  removePart(mesh) {
    const i = this.parts.findIndex((p) => p.mesh === mesh);
    if (i >= 0) this.parts.splice(i, 1);
    for (const p of this.parts) if (p.leader === mesh) p.leader = null;
  }

  update(dt) {
    this.spring.update(dt);
    const a = this.spring.value;
    for (const p of this.parts) {
      this.offsetOf(p, a, _off);
      p.mesh.position.set(
        p.home.x + _off.x,
        p.home.y + _off.y,
        p.home.z + _off.z
      );
    }
    return a;
  }
}

const _off = new THREE.Vector3();
const _zero = new THREE.Vector3();
