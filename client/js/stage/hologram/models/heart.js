// Human Heart — four chambers, great vessels, coronary tree and conduction
// system, beating at ~69 bpm with a proper atrial-then-ventricular squeeze.
// Schematic layer: datum frame, valve-plane ring, chamber tags, dimensions.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_STRUCT = 0x4de8ff;
const C_SECOND = 0x1fa8c9;
const C_HILITE = 0x7cebff;
const C_AMBER = 0xffb84d; // arterial flow / energy only

function chamberGeo(r, sx, sy, sz, w = 22, h = 16) {
  const geo = new THREE.SphereGeometry(r, w, h);
  geo.scale(sx, sy, sz);
  return geo;
}

function vesselGeo(pts, radius, seg = 32, rad = 10) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, seg, radius, rad, false);
}

function boostMat(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

registerModel("heart", "Human Heart", () => {
  const g = new THREE.Group();
  const core = new THREE.Group(); // everything that beats
  g.add(core);

  /* ---------------- chambers (heart's right = -x here) ---------------- */
  const ra = part(chamberGeo(0.30, 1.05, 0.95, 0.9), {
    id: "right_atrium", name: "Right Atrium", color: C_SECOND,
    blurb: "Collects oxygen-poor blood returning from the whole body through both venae cavae. Its wall houses the SA node, so every heartbeat starts here.",
    pos: [-0.46, 0.34, 0.06], dir: [-0.8, 0.8, 0.2],
  });
  const la = part(chamberGeo(0.28, 1.0, 0.9, 0.95), {
    id: "left_atrium", name: "Left Atrium", color: C_SECOND,
    blurb: "Receives freshly oxygenated blood from the lungs through four pulmonary veins, then tops off the left ventricle with a final 'atrial kick'.",
    pos: [0.40, 0.38, -0.08], dir: [0.8, 0.8, -0.2],
  });
  const rv = part(chamberGeo(0.38, 0.95, 1.15, 0.9, 24, 18), {
    id: "right_ventricle", name: "Right Ventricle", color: C_STRUCT,
    blurb: "Pumps oxygen-poor blood into the pulmonary circuit. Its wall is thin — the lungs sit centimeters away and need only a quarter of the left side's pressure.",
    pos: [-0.26, -0.28, 0.10], dir: [-0.9, -0.6, 0.3],
  });
  const lv = part(chamberGeo(0.42, 0.92, 1.3, 0.9, 24, 18), {
    id: "left_ventricle", name: "Left Ventricle", color: C_STRUCT,
    blurb: "The powerhouse chamber, its wall three times thicker than the right's. Ejects blood at ~120 mmHg — enough pressure to reach your toes and return.",
    pos: [0.20, -0.32, -0.02], rot: [0, 0, 0.15], dir: [0.9, -0.6, 0],
  });
  core.add(ra, la, rv, lv);

  core.add(part(chamberGeo(0.30, 0.22, 1.05, 0.8, 18, 14), {
    id: "septum", name: "Interventricular Septum", color: C_SECOND,
    blurb: "Muscular wall keeping oxygen-rich and oxygen-poor blood strictly apart. The bundle branches of the conduction system run down inside it.",
    pos: [-0.03, -0.30, 0.04], dir: [0, -0.3, 1],
  }));

  /* ---------------- valves — small rings between chambers ---------------- */
  const valve = (id, name, blurb, r, pos, rot, dir) =>
    part(new THREE.TorusGeometry(r, 0.02, 8, 36), {
      id, name, blurb, color: C_HILITE, pos, rot, dir,
    });
  core.add(valve("tricuspid_valve", "Tricuspid Valve",
    "Three-leaflet gate between right atrium and ventricle. Slams shut as the ventricle contracts — half of the 'lub' you hear in a stethoscope.",
    0.14, [-0.36, 0.03, 0.09], [Math.PI / 2, 0, 0], [-0.5, 0.5, 1]));
  core.add(valve("mitral_valve", "Mitral Valve",
    "Two-leaflet valve guarding the left atrium-to-ventricle passage. Cord-like chordae tendineae anchor it against 120 mmHg of back-pressure.",
    0.13, [0.30, 0.03, -0.04], [Math.PI / 2, 0, 0], [0.5, 0.5, 1]));
  core.add(valve("pulmonary_valve", "Pulmonary Valve",
    "One-way outlet from the right ventricle into the pulmonary trunk. Stops ejected blood from falling back in between beats.",
    0.085, [-0.20, 0.40, 0.16], [Math.PI / 2 - 0.25, 0, 0.15], [-0.2, 1, 0.6]));
  core.add(valve("aortic_valve", "Aortic Valve",
    "Three-cusp outlet of the left ventricle. The coronary arteries branch off just above its cusps, so the heart feeds itself first.",
    0.085, [0.15, 0.46, -0.06], [Math.PI / 2, 0.1, -0.1], [0.3, 1, -0.2]));

  /* ---------------- great vessels ---------------- */
  const aorta = part(vesselGeo([
    [0.15, 0.48, -0.06], [0.16, 0.74, -0.08], [0.04, 1.00, -0.12],
    [-0.20, 1.02, -0.18], [-0.33, 0.82, -0.24], [-0.36, 0.35, -0.28],
    [-0.33, -0.45, -0.30], [-0.29, -0.85, -0.27],
  ], 0.085, 48), {
    id: "aorta", name: "Aorta", color: C_STRUCT,
    blurb: "The body's largest artery, about 2.5 cm across. Its elastic arch stores the energy of each pulse and smooths it into continuous flow downstream.",
    dir: [0, 1, -0.4],
  });
  core.add(aorta);

  const branch = (id, name, blurb, r, h, pos, rot, dir) =>
    part(new THREE.CylinderGeometry(r, r, h, 12), { id, name, blurb, color: C_SECOND, pos, rot, dir });
  core.add(branch("brachiocephalic", "Brachiocephalic Artery",
    "First branch off the arch. Splits almost immediately to feed the right arm and the right side of the head and brain.",
    0.032, 0.28, [0.02, 1.16, -0.13], [0, 0, -0.12], [0.2, 1, -0.1]));
  core.add(branch("l_carotid", "Left Common Carotid",
    "Second arch branch, running straight up the neck to supply the left half of the brain. The pulse you feel at your throat.",
    0.028, 0.28, [-0.09, 1.19, -0.15], [0, 0, 0], [0, 1, -0.1]));
  core.add(branch("l_subclavian", "Left Subclavian Artery",
    "Third arch branch, feeding the left arm and, via the vertebral artery, the back of the brain.",
    0.028, 0.28, [-0.20, 1.16, -0.17], [0, 0, 0.18], [-0.2, 1, -0.1]));

  core.add(part(vesselGeo([
    [-0.20, 0.42, 0.16], [-0.15, 0.62, 0.15], [-0.06, 0.80, 0.08],
  ], 0.075, 24), {
    id: "pulmonary_trunk", name: "Pulmonary Trunk", color: C_STRUCT,
    blurb: "Carries oxygen-poor blood out of the right ventricle — the only artery in the body transporting deoxygenated blood.",
    dir: [0, 1, 0.5],
  }));
  core.add(part(vesselGeo([
    [-0.06, 0.80, 0.06], [-0.30, 0.88, -0.04], [-0.56, 0.85, 0.0],
  ], 0.055, 24), {
    id: "r_pulmonary_a", name: "Right Pulmonary Artery", color: C_SECOND,
    blurb: "Ducks behind the ascending aorta on its way to the right lung, where CO2 is swapped for fresh oxygen.",
    dir: [-1, 0.4, 0],
  }));
  core.add(part(vesselGeo([
    [-0.06, 0.80, 0.06], [0.16, 0.88, 0.0], [0.40, 0.84, 0.06],
  ], 0.055, 24), {
    id: "l_pulmonary_a", name: "Left Pulmonary Artery", color: C_SECOND,
    blurb: "Short branch to the left lung — slightly smaller than its twin because the heart itself occupies part of that lung's space.",
    dir: [1, 0.4, 0],
  }));

  // pulmonary veins (2 selectable + 2 decorative twins = the 4 real ones)
  const lpv = part(new THREE.CylinderGeometry(0.038, 0.038, 0.3, 10), {
    id: "l_pulm_veins", name: "Left Pulmonary Veins", color: C_SECOND,
    blurb: "Return oxygen-rich blood from the left lung into the left atrium — among the only veins in the body carrying oxygenated blood.",
    pos: [0.66, 0.44, -0.10], rot: [0, 0, Math.PI / 2 - 0.35], dir: [1, 0.4, -0.3],
  });
  core.add(lpv);
  const lpv2 = new THREE.Mesh(lpv.geometry, lpv.material);
  lpv2.position.set(0.62, 0.30, -0.16);
  lpv2.rotation.set(0, 0.3, Math.PI / 2 - 0.15);
  core.add(lpv2);

  const rpv = part(new THREE.CylinderGeometry(0.038, 0.038, 0.3, 10), {
    id: "r_pulm_veins", name: "Right Pulmonary Veins", color: C_SECOND,
    blurb: "Cross behind the right atrium to deliver oxygenated blood from the right lung into the left atrium.",
    pos: [0.20, 0.52, -0.28], rot: [0.9, 0, 1.2], dir: [-0.3, 0.5, -1],
  });
  core.add(rpv);
  const rpv2 = new THREE.Mesh(rpv.geometry, rpv.material);
  rpv2.position.set(0.30, 0.44, -0.34);
  rpv2.rotation.set(1.1, 0, 1.3);
  core.add(rpv2);

  core.add(part(new THREE.CylinderGeometry(0.07, 0.07, 0.55, 14), {
    id: "svc", name: "Superior Vena Cava", color: C_SECOND,
    blurb: "Drains oxygen-poor blood from the head and arms into the right atrium. It has no valve — flow is driven by pressure gradient alone.",
    pos: [-0.50, 0.78, 0.02], rot: [0, 0, 0.08], dir: [-0.3, 1, 0.1],
  }));
  core.add(part(new THREE.CylinderGeometry(0.075, 0.075, 0.6, 14), {
    id: "ivc", name: "Inferior Vena Cava", color: C_SECOND,
    blurb: "The body's widest vein, returning blood from everything below the diaphragm. Abdominal muscles and breathing help push its column of blood uphill.",
    pos: [-0.60, -0.22, 0.14], rot: [0, 0, -0.18], dir: [-0.4, -1, 0.2],
  }));

  /* -------- coronary arteries — amber, thin tubes hugging the surface -------- */
  core.add(part(vesselGeo([
    [0.12, 0.44, 0.10], [0.05, 0.20, 0.30], [0.00, -0.15, 0.38],
    [0.05, -0.55, 0.32], [0.12, -0.80, 0.20],
  ], 0.02, 40, 7), {
    id: "lad", name: "Left Anterior Descending Artery", color: C_AMBER,
    blurb: "The 'widow-maker', running down the front groove to feed the septum and front wall. A blockage here causes the most dangerous heart attacks.",
    dir: [0, -0.3, 1],
  }));
  core.add(part(vesselGeo([
    [0.18, 0.44, 0.08], [0.42, 0.32, 0.12], [0.55, 0.05, -0.02],
    [0.45, -0.25, -0.18],
  ], 0.02, 40, 7), {
    id: "circumflex", name: "Circumflex Artery", color: C_AMBER,
    blurb: "Curls around the left side of the heart to perfuse the lateral and rear wall of the left ventricle.",
    dir: [1, -0.2, 0],
  }));
  core.add(part(vesselGeo([
    [0.08, 0.42, 0.12], [-0.15, 0.30, 0.28], [-0.40, 0.05, 0.30],
    [-0.55, -0.30, 0.15], [-0.40, -0.60, 0.10],
  ], 0.02, 40, 7), {
    id: "rca", name: "Right Coronary Artery", color: C_AMBER,
    blurb: "Supplies the right ventricle and, in most people, the SA and AV nodes — so a blockage here can scramble the heart's rhythm itself.",
    dir: [-1, -0.3, 0.5],
  }));

  /* ---------------- conduction system ---------------- */
  core.add(part(new THREE.SphereGeometry(0.045, 12, 10), {
    id: "sa_node", name: "SA Node", color: C_HILITE,
    blurb: "The natural pacemaker. Fires 60-100 times a minute without any command from the brain, setting the rhythm every other cardiac cell follows.",
    pos: [-0.56, 0.52, 0.10], dir: [-0.6, 1, 0.4],
  }));
  core.add(part(new THREE.SphereGeometry(0.04, 12, 10), {
    id: "av_node", name: "AV Node", color: C_HILITE,
    blurb: "The relay station between atria and ventricles. It delays each impulse ~120 ms so the atria finish filling the ventricles before they fire.",
    pos: [-0.16, 0.06, 0.10], dir: [0, 0.5, 1],
  }));

  // decorative conduction halos — pulse with the beat, never fight hover boost
  const saHalo = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), holoSurface(C_HILITE));
  saHalo.position.set(-0.56, 0.52, 0.10);
  const avHalo = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), holoSurface(C_HILITE));
  avHalo.position.set(-0.16, 0.06, 0.10);
  core.add(saHalo, avHalo);

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.05, 2.3));
  g.add(schematicRing(0.85, 0.03)); // valve-plane datum
  g.add(dimensionLine([0.92, 0.64, 0], [0.92, -0.9, 0]));      // base -> apex
  g.add(dimensionLine([-0.78, -1.02, 0.2], [0.75, -1.02, 0.2])); // width
  g.add(dimensionLine([0.16, 1.32, -0.15], [-0.33, 1.32, -0.2])); // arch span

  const tag = (txt, size, pos) => {
    const s = textSprite(txt, size);
    s.position.set(...pos);
    return s;
  };
  g.add(tag("RA", 0.22, [-0.88, 0.52, 0.10]));
  g.add(tag("LA", 0.22, [0.82, 0.66, -0.05]));
  g.add(tag("RV", 0.22, [-0.80, -0.60, 0.15]));
  g.add(tag("LV", 0.22, [0.72, -0.76, 0]));
  g.add(tag("AORTIC ARCH", 0.17, [-0.05, 1.45, -0.15]));

  g.scale.setScalar(0.95);

  /* ---------------- heartbeat ---------------- */
  const bell = (x, c, w) => Math.exp(-((x - c) * (x - c)) / (2 * w * w));
  let clock = 0;

  return {
    group: g,
    animate(dt, t) {
      const step = typeof dt === "number" && isFinite(dt) ? Math.min(dt, 0.1) : 0.016;
      clock = typeof t === "number" && isFinite(t) ? t : clock + step;
      const ph = (clock * 1.15) % 1; // ~69 bpm
      const lub = bell(ph, 0.14, 0.05);
      const dub = bell(ph, 0.36, 0.04);
      core.scale.setScalar(1 + 0.04 * lub + 0.018 * dub);
      const aSq = 1 - 0.07 * bell(ph, 0.06, 0.045); // atria squeeze first
      ra.scale.setScalar(aSq);
      la.scale.setScalar(aSq);
      const vSq = 1 - 0.08 * bell(ph, 0.24, 0.07); // then the ventricles
      rv.scale.setScalar(vSq);
      lv.scale.setScalar(vSq);
      boostMat(saHalo, 0.1 + 2.4 * bell(ph, 0.02, 0.03)); // impulse: SA fires...
      boostMat(avHalo, 0.1 + 2.2 * bell(ph, 0.12, 0.03)); // ...AV relays 120ms later
    },
  };
});
