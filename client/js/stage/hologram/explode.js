// Explode/reassemble (Phase 12) — per-part radial vectors, one spring-driven
// explodeAmount 0..1. Open palm scrubs it, fist snaps home.
import * as THREE from "three";
import { Spring } from "../../core/spring.js";

const _center = new THREE.Vector3();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();

export class Exploder {
  constructor() {
    this.spring = new Spring(0, 70, 15);
    this.parts = []; // { mesh, home: Vector3, dir: Vector3, dist: number }
  }

  prepare(group) {
    this.parts = [];
    this.spring.snap(0);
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

    for (const { obj, local } of entries) {
      let dir = obj.userData.part.dir
        ? new THREE.Vector3(...[].concat(obj.userData.part.dir)).normalize()
        : local.clone().sub(center);
      if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0);
      dir.normalize();
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      obj.geometry.boundingBox.getSize(_size);
      const dist = 0.45 + Math.max(_size.x, _size.y, _size.z) * 0.8;
      this.parts.push({ mesh: obj, home: obj.position.clone(), dir, dist });
    }
  }

  set amount(v) { this.spring.target = Math.max(0, Math.min(1, v)); }
  get amount() { return this.spring.target; }
  toggle() { this.amount = this.amount > 0.5 ? 0 : 1; }

  update(dt) {
    this.spring.update(dt);
    const a = this.spring.value;
    for (const p of this.parts) {
      p.mesh.position.set(
        p.home.x + p.dir.x * p.dist * a,
        p.home.y + p.dir.y * p.dist * a,
        p.home.z + p.dir.z * p.dist * a
      );
    }
    return a;
  }
}
