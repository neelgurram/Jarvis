// Stage environment — circular holo grid floor + drifting dust motes.
import * as THREE from "three";
import { Quality } from "../core/quality.js";
import { scene, onFrame } from "./stage.js";

/* ---------- polar grid floor ---------- */
const grid = new THREE.Group();
const ringMat = new THREE.LineBasicMaterial({
  color: 0x0e5f7a, transparent: true, opacity: 0.55,
});
const spokeMat = new THREE.LineBasicMaterial({
  color: 0x0a3a52, transparent: true, opacity: 0.4,
});

for (let r = 1; r <= 6; r++) {
  const pts = [];
  for (let i = 0; i <= 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * r * 1.4, 0, Math.sin(a) * r * 1.4));
  }
  grid.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ringMat));
}
for (let s = 0; s < 24; s++) {
  const a = (s / 24) * Math.PI * 2;
  const pts = [
    new THREE.Vector3(Math.cos(a) * 1.4, 0, Math.sin(a) * 1.4),
    new THREE.Vector3(Math.cos(a) * 8.4, 0, Math.sin(a) * 8.4),
  ];
  grid.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), spokeMat));
}
grid.position.y = -0.02;
scene.add(grid);

/* ---------- dust motes ---------- */
let dust = null;

function buildDust() {
  if (dust) { scene.remove(dust); dust.geometry.dispose(); dust.material.dispose(); }
  const count = Quality.params.particles;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 18;
    pos[i * 3 + 1] = Math.random() * 6;
    pos[i * 3 + 2] = (Math.random() - 0.5) * 14 - 2;
    seed[i] = Math.random() * Math.PI * 2;
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.userData.seed = seed;
  dust = new THREE.Points(geo, new THREE.PointsMaterial({
    color: 0x4de8ff, size: 0.02, transparent: true, opacity: 0.35,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  scene.add(dust);
}
buildDust();
Quality.onChange(buildDust);

onFrame((dt, t) => {
  grid.rotation.y = t * 0.006;
  if (dust) {
    const pos = dust.geometry.attributes.position;
    const seed = dust.geometry.userData.seed;
    for (let i = 0; i < pos.count; i++) {
      pos.array[i * 3 + 1] += Math.sin(t * 0.4 + seed[i]) * 0.0008 + 0.0011;
      if (pos.array[i * 3 + 1] > 6) pos.array[i * 3 + 1] = 0;
    }
    pos.needsUpdate = true;
  }
});
