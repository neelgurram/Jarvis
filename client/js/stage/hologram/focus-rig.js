// Focus rig — Tony-Stark camera work for the hologram viewer. Owns three
// cinematic behaviours, all spring-driven (design rule: springs only):
//   1. FOCUS GLIDE: a mount-offset spring that translates the whole model so
//      the focused part's world position settles on the pedestal focal point
//      (the mount's home origin). Re-targeted every frame, so it tracks
//      explode animation and manual rotation.
//   2. DIMMING: every non-focused material drops to ~30% visibility. The holo
//      surface shader has no .opacity — its alpha is a * (1 + uBoost * 1.2),
//      so uBoost = -0.7/1.2 multiplies alpha by exactly 0.3. Line/sprite
//      materials use their real .opacity. Originals are stored and restored;
//      nothing is ever hidden or deleted.
//   3. PART DRAGGING: per-part offset springs composed ON TOP of the
//      exploder's spring-written positions (absolute rewrite each frame, so
//      it is idempotent whether or not the exploder ran — e.g. frozen mode).
//      Drags happen in the camera-parallel plane through the grabbed part.
// The camera is injected (not imported from stage.js) so this module stays
// headless-testable.

import * as THREE from "three";
import { SpringVec3 } from "../../core/spring.js";

export const DIM_BOOST = -(0.7 / 1.2); // shader alpha × 0.30 exactly
export const DIM_OPACITY = 0.3;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _pt = new THREE.Vector3();
const _off = new THREE.Vector3();
const _m3 = new THREE.Matrix3();

function materialsOf(obj) {
  if (!obj.material) return [];
  return Array.isArray(obj.material) ? obj.material : [obj.material];
}

export class FocusRig {
  constructor({ mount, mountHome, exploder, camera }) {
    this.mount = mount;
    this.mountHome = mountHome.clone();
    this.exploder = exploder;
    this.camera = camera;

    this.offset = new SpringVec3(0, 0, 0, 55, 13); // mount glide
    this.focusMesh = null;
    this.isolated = false; // group highlight active (dim all but a KEEP set)
    this.pinned = false; // true once the focused part is dragged elsewhere

    this.drags = new Map(); // mesh -> { entry, spring: SpringVec3 }
    this.draggingMesh = null;
    this.dragPlane = null; // camera-parallel plane through the grabbed part
    this.grabOffset = new THREE.Vector3();
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();

    this.dimRecords = []; // [{ mat, kind: "boost"|"opacity", prev }]
    this.dimByMat = new Map(); // mat -> record (guards shared materials too)
    this.dimmedParts = new Set(); // top-level part meshes currently dimmed
  }

  get active() { return !!this.focusMesh || this.isolated; }

  /* ---------- focus / dim ---------- */

  focus(mesh, group) {
    if (!mesh || !group) return;
    if (this.active) this._undim(); // re-focus: restore before re-snapshot
    this.focusMesh = mesh;
    this.isolated = false;
    this.pinned = false;
    this._dim(new Set([mesh]), group);
  }

  /** Group highlight: dim every part NOT in keepSet (no camera glide). */
  isolate(keepSet, group) {
    if (!keepSet || !group) return;
    if (this.active) this._undim();
    this.focusMesh = null;
    this.isolated = true;
    this.pinned = false;
    this._dim(keepSet, group);
  }

  unfocus() {
    this._undim();
    this.focusMesh = null;
    this.isolated = false;
    this.pinned = false; // offset springs back to 0 in update()
  }

  isDimmed(mesh) { return this.dimmedParts.has(mesh); }

  /** Re-apply the stored dim to one part's subtree (after hover/select boosted it). */
  redim(mesh) {
    if (!mesh || !this.dimmedParts.has(mesh)) return;
    mesh.traverse((o) => {
      for (const m of materialsOf(o)) {
        const rec = this.dimByMat.get(m);
        if (!rec) continue;
        if (rec.kind === "boost") m.uniforms.uBoost.value = DIM_BOOST;
        else m.opacity = rec.prev * DIM_OPACITY;
      }
    });
  }

  _dim(keepMeshes, group) {
    const keep = new Set();
    for (const km of keepMeshes) km.traverse((o) => keep.add(o));
    group.traverse((o) => {
      if (keep.has(o)) return;
      if (o.isMesh && o.userData?.part) this.dimmedParts.add(o);
      for (const m of materialsOf(o)) {
        if (this.dimByMat.has(m)) continue;
        let rec = null;
        if (m.uniforms?.uBoost) {
          rec = { mat: m, kind: "boost", prev: m.uniforms.uBoost.value };
          m.uniforms.uBoost.value = DIM_BOOST;
        } else if (typeof m.opacity === "number") {
          rec = { mat: m, kind: "opacity", prev: m.opacity };
          m.opacity = m.opacity * DIM_OPACITY;
        }
        if (rec) { this.dimRecords.push(rec); this.dimByMat.set(m, rec); }
      }
    });
  }

  _undim() {
    for (let i = this.dimRecords.length - 1; i >= 0; i--) {
      const rec = this.dimRecords[i];
      if (rec.kind === "boost") {
        if (rec.mat.uniforms?.uBoost) rec.mat.uniforms.uBoost.value = rec.prev;
      } else {
        rec.mat.opacity = rec.prev;
      }
    }
    this.dimRecords = [];
    this.dimByMat.clear();
    this.dimmedParts.clear();
  }

  /* ---------- part dragging (camera-parallel plane) ---------- */

  beginDrag(mesh, clientX, clientY) {
    if (!mesh || !mesh.parent) return false;
    this._ensureDrag(mesh);
    mesh.getWorldPosition(_v1);
    this.camera.getWorldDirection(_dir);
    this.dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(_dir, _v1);
    this._setRay(clientX, clientY);
    if (this.raycaster.ray.intersectPlane(this.dragPlane, _pt)) {
      this.grabOffset.copy(_v1).sub(_pt); // no jump at grab time
    } else {
      this.grabOffset.set(0, 0, 0);
    }
    this.draggingMesh = mesh;
    if (mesh === this.focusMesh) this.pinned = true;
    return true;
  }

  moveDrag(clientX, clientY) {
    const mesh = this.draggingMesh;
    if (!mesh || !this.dragPlane) return;
    this._setRay(clientX, clientY);
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, _pt)) return;
    _pt.add(this.grabOffset);
    this._targetWorld(mesh, _pt);
  }

  endDrag() {
    this.draggingMesh = null;
    this.dragPlane = null;
  }

  /** Gesture nudge: move a part in the camera plane by normalized screen deltas. */
  nudgeScreen(mesh, dx, dy) {
    if (!mesh || !mesh.parent || (!dx && !dy)) return;
    this._ensureDrag(mesh);
    mesh.getWorldPosition(_v1);
    const dist = Math.max(1, _v1.distanceTo(this.camera.position));
    _right.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    _up.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    _v2.set(0, 0, 0)
      .addScaledVector(_right, dx * dist * 1.15)
      .addScaledVector(_up, -dy * dist * 1.15);
    this._nudgeWorld(mesh, _v2);
    if (mesh === this.focusMesh) this.pinned = true;
  }

  /** Voice edit: displace a part along a VIEW-space direction (x = screen
   *  right, y = up, z = toward the camera), composed on top of any explode or
   *  drag offsets via the same drag-spring system — the part stays where put. */
  moveView(mesh, dir = [0, 0, 0], amount = 0.4) {
    if (!mesh || !mesh.parent) return;
    const dx = Number(dir[0]) || 0;
    const dy = Number(dir[1]) || 0;
    const dz = Number(dir[2]) || 0;
    if (!dx && !dy && !dz) return;
    _right.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    _up.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    _dir.setFromMatrixColumn(this.camera.matrixWorld, 2).normalize(); // toward viewer
    _v2.set(0, 0, 0)
      .addScaledVector(_right, dx)
      .addScaledVector(_up, dy)
      .addScaledVector(_dir, dz);
    if (_v2.lengthSq() < 1e-9) return;
    _v2.normalize().multiplyScalar(amount);
    this._nudgeWorld(mesh, _v2);
    if (mesh === this.focusMesh) this.pinned = true; // don't re-center against it
  }

  /** Selective expand (Phase 27): hold a part at an ABSOLUTE world-space
   *  delta from its explode-composed position. The same drag-spring system
   *  as pointer drags, so it stacks with explode and springs home cleanly. */
  holdPartOffset(mesh, worldDelta) {
    if (!mesh || !mesh.parent) return;
    const d = this._ensureDrag(mesh);
    const parent = mesh.parent;
    parent.updateWorldMatrix(true, false);
    _m3.setFromMatrix4(parent.matrixWorld).invert();
    _v2.copy(worldDelta).applyMatrix3(_m3); // world delta -> parent-local delta
    d.spring.setTarget(_v2.x, _v2.y, _v2.z);
  }

  /** Spring ONE part's drag/hold offset back to zero (collapse_part). */
  releasePart(mesh) {
    const d = this.drags.get(mesh);
    if (d) d.spring.setTarget(0, 0, 0);
  }

  /** Spring every dragged part back home (fist / reassemble). */
  releaseDrags() {
    for (const d of this.drags.values()) d.spring.setTarget(0, 0, 0);
    this.draggingMesh = null;
    this.dragPlane = null;
    this.pinned = false; // parts head home — resume centering the focus
  }

  /* ---------- per-frame ---------- */

  update(dt) {
    // 1. Drag offsets — absolute rewrite: home + explode + drag. The explode
    //    term goes through Exploder.offsetOf so staged GLB motion stays in
    //    sync with what the exploder itself writes.
    const a = this.exploder.spring.value;
    for (const [mesh, d] of this.drags) {
      d.spring.update(dt);
      const e = d.entry;
      this.exploder.offsetOf(e, a, _off);
      mesh.position.set(
        e.home.x + _off.x + d.spring.x.value,
        e.home.y + _off.y + d.spring.y.value,
        e.home.z + _off.z + d.spring.z.value
      );
      if (mesh !== this.draggingMesh && this._sprungHome(d.spring)) {
        this.drags.delete(mesh); // settled at zero — hand back to the exploder
      }
    }

    // 2. Focus glide — chase the focal point unless the user pinned the part
    //    elsewhere by dragging it.
    if (this.focusMesh && !this.pinned && this.focusMesh !== this.draggingMesh) {
      this.focusMesh.getWorldPosition(_v1);
      const parent = this.mount.parent;
      if (parent) {
        parent.updateWorldMatrix(true, false);
        _v2.copy(this.mountHome).applyMatrix4(parent.matrixWorld);
      } else {
        _v2.copy(this.mountHome);
      }
      // The pedestal root is unrotated and unscaled, so a world-space error
      // is a valid mount-local correction.
      this.offset.setTarget(
        this.offset.x.value + (_v2.x - _v1.x),
        this.offset.y.value + (_v2.y - _v1.y),
        this.offset.z.value + (_v2.z - _v1.z)
      );
    } else if (!this.focusMesh) {
      this.offset.setTarget(0, 0, 0);
    }
    this.offset.update(dt);
    this.mount.position.set(
      this.mountHome.x + this.offset.x.value,
      this.mountHome.y + this.offset.y.value,
      this.mountHome.z + this.offset.z.value
    );
  }

  /** Full teardown on model change/close — restore everything instantly. */
  reset() {
    this._undim();
    this.focusMesh = null;
    this.isolated = false;
    this.pinned = false;
    this.drags.clear();
    this.draggingMesh = null;
    this.dragPlane = null;
    for (const s of [this.offset.x, this.offset.y, this.offset.z]) s.snap(0);
    this.mount.position.copy(this.mountHome);
  }

  /* ---------- internals ---------- */

  _ensureDrag(mesh) {
    let d = this.drags.get(mesh);
    if (!d) {
      const entry =
        this.exploder.parts.find((p) => p.mesh === mesh) ||
        { mesh, home: mesh.position.clone(), dir: new THREE.Vector3(0, 1, 0), dist: 0 };
      d = { entry, spring: new SpringVec3(0, 0, 0, 90, 16) };
      this.drags.set(mesh, d);
    }
    return d;
  }

  _setRay(clientX, clientY) {
    this.ndc.set(
      (clientX / innerWidth) * 2 - 1,
      -(clientY / innerHeight) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  /** Aim a part's drag spring so its world position becomes `world`. */
  _targetWorld(mesh, world) {
    const d = this._ensureDrag(mesh);
    const parent = mesh.parent;
    if (!parent) return;
    parent.updateWorldMatrix(true, false);
    _v2.copy(world);
    parent.worldToLocal(_v2);
    const a = this.exploder.spring.value;
    const e = d.entry;
    this.exploder.offsetOf(e, a, _off);
    d.spring.setTarget(
      _v2.x - (e.home.x + _off.x),
      _v2.y - (e.home.y + _off.y),
      _v2.z - (e.home.z + _off.z)
    );
  }

  /** Shift a part's drag target by a world-space delta (gesture path). */
  _nudgeWorld(mesh, worldDelta) {
    const d = this._ensureDrag(mesh);
    const parent = mesh.parent;
    if (!parent) return;
    parent.updateWorldMatrix(true, false);
    mesh.getWorldPosition(_v1);
    _pt.copy(_v1).add(worldDelta);
    parent.worldToLocal(_v1);
    parent.worldToLocal(_pt);
    d.spring.setTarget(
      d.spring.x.target + (_pt.x - _v1.x),
      d.spring.y.target + (_pt.y - _v1.y),
      d.spring.z.target + (_pt.z - _v1.z)
    );
  }

  _sprungHome(s) {
    return (
      s.x.settled && s.y.settled && s.z.settled &&
      Math.abs(s.x.target) < 1e-3 &&
      Math.abs(s.y.target) < 1e-3 &&
      Math.abs(s.z.target) < 1e-3
    );
  }
}
