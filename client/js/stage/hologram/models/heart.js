// Human Heart — anatomically-shaped four-chamber build. Chambers are lathe
// bodies (teardrop ventricle profiles, bulb atria) scaled non-circular so
// nothing reads as a balloon; great vessels are tubes on authored curves
// (full aortic arch with three branch stubs, pulmonary bifurcation, both
// venae cavae); a seven-branch amber coronary tree is authored to hug the
// ventricular shell; valve rings sit between every chamber pair. Beats at
// ~69 bpm with a true two-phase squeeze — atrial kick first, ventricular
// systole ~200 ms later while the atria re-expand to refill.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_STRUCT = 0x4de8ff;
const C_SECOND = 0x1fa8c9;
const C_HILITE = 0x7cebff;
const C_AMBER = 0xffb84d; // arterial flow / energy only

/* Lathe body from an [r, y] profile, then squashed non-circular. */
function latheGeo(profile, sx = 1, sz = 1, seg = 26) {
  const geo = new THREE.LatheGeometry(
    profile.map((p) => new THREE.Vector2(p[0], p[1])), seg);
  if (sx !== 1 || sz !== 1) geo.scale(sx, 1, sz);
  return geo;
}

function vesselGeo(pts, radius, seg = 32, rad = 9) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, seg, radius, rad, false);
}

/* Ventricle teardrop: apex closed at the bottom, valve mouth at the top. */
const LV_PROFILE = [
  [0.0, -0.62], [0.09, -0.60], [0.20, -0.50], [0.30, -0.34],
  [0.365, -0.12], [0.375, 0.10], [0.33, 0.27], [0.22, 0.37],
  [0.10, 0.415], [0.0, 0.42],
];
const RV_PROFILE = [
  [0.0, -0.50], [0.10, -0.47], [0.22, -0.36], [0.31, -0.18],
  [0.345, 0.02], [0.31, 0.20], [0.20, 0.31], [0.09, 0.355], [0.0, 0.36],
];
/* Atrium bulb: open neck at the bottom (faces the valve plane), domed top. */
const ATRIUM_PROFILE = [
  [0.055, -0.26], [0.14, -0.21], [0.225, -0.11], [0.27, 0.02],
  [0.255, 0.14], [0.19, 0.235], [0.10, 0.285], [0.0, 0.30],
];

/* Ventricular-mass shell the coronaries crawl over: an ellipsoid wrapping
   both ventricles. az = azimuth (0 faces +z / front), vy = height fraction. */
const VM_C = [-0.03, -0.26, 0.03];
const VM_R = [0.62, 0.55, 0.42];
function shell(az, vy, lift = 1.04) {
  const hr = Math.sqrt(Math.max(0, 1 - vy * vy));
  return [
    VM_C[0] + Math.sin(az) * VM_R[0] * hr * lift,
    VM_C[1] + vy * VM_R[1] * lift,
    VM_C[2] + Math.cos(az) * VM_R[2] * hr * lift,
  ];
}
const coronaryGeo = (path) =>
  vesselGeo(path.map(([az, vy]) => shell(az, vy)), 0.019, 28, 6);

function boostMat(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

registerModel("heart", "Human Heart", () => {
  const g = new THREE.Group();
  const core = new THREE.Group(); // everything that beats
  g.add(core);

  /* ------------- chambers (heart's right = -x here) ------------- */
  const ra = part(latheGeo(ATRIUM_PROFILE, 1.1, 0.95), {
    id: "right_atrium", name: "Right Atrium", color: C_SECOND,
    blurb: "Collects oxygen-poor blood returning from the whole body through both venae cavae. Its wall houses the SA node, so every heartbeat starts here.",
    pos: [-0.46, 0.34, 0.06], rot: [0.05, 0, -0.1], dir: [-0.8, 0.8, 0.2],
  });
  const la = part(latheGeo(ATRIUM_PROFILE, 0.95, 1.0), {
    id: "left_atrium", name: "Left Atrium", color: C_SECOND,
    blurb: "Receives freshly oxygenated blood from the lungs through four pulmonary veins, then tops off the left ventricle with a final 'atrial kick'.",
    pos: [0.40, 0.38, -0.10], rot: [-0.05, 0, 0.08], dir: [0.8, 0.8, -0.2],
  });
  const rv = part(latheGeo(RV_PROFILE, 1.12, 0.72), {
    id: "right_ventricle", name: "Right Ventricle", color: C_STRUCT,
    blurb: "Pumps oxygen-poor blood into the pulmonary circuit. Its wall is thin — the lungs sit centimeters away and need only a quarter of the left side's pressure.",
    pos: [-0.30, -0.24, 0.10], rot: [0.08, 0, 0.1], dir: [-0.9, -0.6, 0.3],
  });
  const lv = part(latheGeo(LV_PROFILE, 0.95, 0.82), {
    id: "left_ventricle", name: "Left Ventricle", color: C_STRUCT,
    blurb: "The powerhouse chamber, its wall three times thicker than the right's. Ejects blood at ~120 mmHg — enough pressure to reach your toes and return.",
    pos: [0.22, -0.30, -0.02], rot: [0.05, 0, 0.16], dir: [0.9, -0.6, 0],
  });
  core.add(ra, la, rv, lv);

  // atrial appendages — the little ear-shaped pouches, decorative
  const raa = new THREE.Mesh(vesselGeo([
    [-0.62, 0.36, 0.18], [-0.55, 0.46, 0.30], [-0.44, 0.44, 0.34],
  ], 0.05, 16, 7), ra.material);
  const laa = new THREE.Mesh(vesselGeo([
    [0.55, 0.42, 0.02], [0.61, 0.52, 0.10], [0.55, 0.57, 0.18],
  ], 0.04, 16, 7), la.material);
  core.add(raa, laa);

  const septumGeo = new THREE.SphereGeometry(0.3, 18, 14);
  septumGeo.scale(0.2, 1.05, 0.8);
  core.add(part(septumGeo, {
    id: "septum", name: "Interventricular Septum", color: C_SECOND,
    blurb: "Muscular wall keeping oxygen-rich and oxygen-poor blood strictly apart. The bundle branches of the conduction system run down inside it.",
    pos: [-0.04, -0.28, 0.04], dir: [0, -0.3, 1],
  }));

  /* ------------- valve rings between the chambers ------------- */
  const valve = (id, name, blurb, r, pos, rot, dir) =>
    part(new THREE.TorusGeometry(r, 0.02, 8, 36), {
      id, name, blurb, color: C_HILITE, pos, rot, dir,
    });
  core.add(valve("tricuspid_valve", "Tricuspid Valve",
    "Three-leaflet gate between right atrium and ventricle. Slams shut as the ventricle contracts — half of the 'lub' you hear in a stethoscope.",
    0.13, [-0.42, 0.03, 0.08], [Math.PI / 2, 0, 0.2], [-0.5, 0.5, 1]));
  core.add(valve("mitral_valve", "Mitral Valve",
    "Two-leaflet valve guarding the left atrium-to-ventricle passage. Cord-like chordae tendineae anchor it against 120 mmHg of back-pressure.",
    0.12, [0.31, 0.06, -0.06], [Math.PI / 2, 0, -0.15], [0.5, 0.5, 1]));
  core.add(valve("pulmonary_valve", "Pulmonary Valve",
    "One-way outlet from the right ventricle into the pulmonary trunk. Stops ejected blood from falling back in between beats.",
    0.08, [-0.20, 0.34, 0.18], [Math.PI / 2 - 0.25, 0, 0.15], [-0.2, 1, 0.6]));
  core.add(valve("aortic_valve", "Aortic Valve",
    "Three-cusp outlet of the left ventricle. The coronary arteries branch off just above its cusps, so the heart feeds itself first.",
    0.08, [0.14, 0.44, -0.05], [Math.PI / 2, 0.1, -0.1], [0.3, 1, -0.2]));

  /* ------------- great vessels ------------- */
  core.add(part(vesselGeo([
    [0.14, 0.45, -0.05], [0.18, 0.72, -0.08], [0.06, 0.98, -0.14],
    [-0.18, 1.02, -0.20], [-0.32, 0.84, -0.26], [-0.36, 0.40, -0.30],
    [-0.34, -0.35, -0.32], [-0.30, -0.85, -0.28],
  ], 0.085, 48), {
    id: "aorta", name: "Aorta", color: C_STRUCT,
    blurb: "The body's largest artery, about 2.5 cm across. Its elastic arch stores the energy of each pulse and smooths it into continuous flow downstream.",
    dir: [0, 1, -0.4],
  }));

  // three branch stubs coming off the top of the arch, gently curved
  core.add(part(vesselGeo([
    [0.06, 0.98, -0.13], [0.10, 1.16, -0.08], [0.16, 1.32, -0.02],
  ], 0.034, 16), {
    id: "brachiocephalic", name: "Brachiocephalic Artery", color: C_SECOND,
    blurb: "First branch off the arch. Splits almost immediately to feed the right arm and the right side of the head and brain.",
    dir: [0.2, 1, -0.1],
  }));
  core.add(part(vesselGeo([
    [-0.06, 1.02, -0.17], [-0.06, 1.20, -0.15], [-0.05, 1.36, -0.12],
  ], 0.028, 16), {
    id: "l_carotid", name: "Left Common Carotid", color: C_SECOND,
    blurb: "Second arch branch, running straight up the neck to supply the left half of the brain. The pulse you feel at your throat.",
    dir: [0, 1, -0.1],
  }));
  core.add(part(vesselGeo([
    [-0.17, 1.00, -0.20], [-0.25, 1.16, -0.23], [-0.34, 1.28, -0.26],
  ], 0.028, 16), {
    id: "l_subclavian", name: "Left Subclavian Artery", color: C_SECOND,
    blurb: "Third arch branch, feeding the left arm and, via the vertebral artery, the back of the brain.",
    dir: [-0.2, 1, -0.1],
  }));

  // pulmonary trunk rising off the RV, bifurcating left and right
  core.add(part(vesselGeo([
    [-0.20, 0.36, 0.18], [-0.16, 0.60, 0.16], [-0.05, 0.77, 0.07],
  ], 0.075, 24), {
    id: "pulmonary_trunk", name: "Pulmonary Trunk", color: C_STRUCT,
    blurb: "Carries oxygen-poor blood out of the right ventricle — the only artery in the body transporting deoxygenated blood.",
    dir: [0, 1, 0.5],
  }));
  core.add(part(vesselGeo([
    [-0.05, 0.78, 0.06], [-0.30, 0.86, -0.02], [-0.56, 0.83, 0.02],
  ], 0.055, 24), {
    id: "r_pulmonary_a", name: "Right Pulmonary Artery", color: C_SECOND,
    blurb: "Ducks behind the ascending aorta on its way to the right lung, where CO2 is swapped for fresh oxygen.",
    dir: [-1, 0.4, 0],
  }));
  core.add(part(vesselGeo([
    [-0.05, 0.78, 0.06], [0.16, 0.86, 0.0], [0.40, 0.82, 0.06],
  ], 0.055, 24), {
    id: "l_pulmonary_a", name: "Left Pulmonary Artery", color: C_SECOND,
    blurb: "Short branch to the left lung — slightly smaller than its twin because the heart itself occupies part of that lung's space.",
    dir: [1, 0.4, 0],
  }));

  // pulmonary veins (2 selectable curved trunks + 2 decorative twins = 4 real)
  const lpv = part(vesselGeo([
    [0.70, 0.48, -0.12], [0.56, 0.44, -0.11], [0.44, 0.41, -0.10],
  ], 0.038, 16), {
    id: "l_pulm_veins", name: "Left Pulmonary Veins", color: C_SECOND,
    blurb: "Return oxygen-rich blood from the left lung into the left atrium — among the only veins in the body carrying oxygenated blood.",
    dir: [1, 0.4, -0.3],
  });
  core.add(lpv);
  const lpv2 = new THREE.Mesh(vesselGeo([
    [0.68, 0.32, -0.18], [0.55, 0.32, -0.15], [0.44, 0.33, -0.13],
  ], 0.036, 16), lpv.material);
  core.add(lpv2);

  const rpv = part(vesselGeo([
    [0.14, 0.58, -0.42], [0.26, 0.50, -0.28], [0.36, 0.43, -0.16],
  ], 0.038, 16), {
    id: "r_pulm_veins", name: "Right Pulmonary Veins", color: C_SECOND,
    blurb: "Cross behind the right atrium to deliver oxygenated blood from the right lung into the left atrium.",
    dir: [-0.3, 0.5, -1],
  });
  core.add(rpv);
  const rpv2 = new THREE.Mesh(vesselGeo([
    [0.24, 0.44, -0.46], [0.32, 0.40, -0.32], [0.38, 0.36, -0.20],
  ], 0.036, 16), rpv.material);
  core.add(rpv2);

  // both venae cavae as curved trunks into the right atrium
  core.add(part(vesselGeo([
    [-0.48, 1.05, -0.04], [-0.49, 0.80, 0.02], [-0.47, 0.56, 0.05],
  ], 0.07, 20), {
    id: "svc", name: "Superior Vena Cava", color: C_SECOND,
    blurb: "Drains oxygen-poor blood from the head and arms into the right atrium. It has no valve — flow is driven by pressure gradient alone.",
    dir: [-0.3, 1, 0.1],
  }));
  core.add(part(vesselGeo([
    [-0.48, 0.14, 0.10], [-0.54, -0.25, 0.15], [-0.58, -0.72, 0.20],
  ], 0.075, 20), {
    id: "ivc", name: "Inferior Vena Cava", color: C_SECOND,
    blurb: "The body's widest vein, returning blood from everything below the diaphragm. Abdominal muscles and breathing help push its column of blood uphill.",
    dir: [-0.4, -1, 0.2],
  }));

  /* ------- coronary tree — seven amber branches hugging the shell ------- */
  const coro = (id, name, blurb, path, dir) =>
    part(coronaryGeo(path), { id, name, blurb, color: C_AMBER, dir });
  core.add(coro("lad", "Left Anterior Descending Artery",
    "The 'widow-maker', running down the front interventricular groove to feed the septum and front wall. A blockage here causes the most dangerous heart attacks.",
    [[0.35, 0.80], [0.22, 0.45], [0.12, 0.05], [0.08, -0.42], [0.16, -0.80], [0.30, -0.97]],
    [0, -0.3, 1]));
  core.add(coro("diagonal", "Diagonal Branch",
    "Splits off the LAD to run diagonally across the left ventricle's front face, perfusing the anterolateral wall.",
    [[0.30, 0.55], [0.55, 0.15], [0.75, -0.30], [0.85, -0.62]],
    [0.5, -0.3, 1]));
  core.add(coro("circumflex", "Circumflex Artery",
    "Curls around the left side of the heart in the atrioventricular groove to perfuse the lateral and rear wall of the left ventricle.",
    [[0.45, 0.78], [0.95, 0.55], [1.50, 0.28], [2.00, -0.02], [2.35, -0.30]],
    [1, -0.2, 0]));
  core.add(coro("obtuse_marginal", "Obtuse Marginal Branch",
    "Drops from the circumflex down the rounded left border of the heart, feeding the outer left-ventricular wall.",
    [[1.50, 0.30], [1.62, -0.12], [1.70, -0.55], [1.65, -0.82]],
    [1, -0.5, -0.3]));
  core.add(coro("rca", "Right Coronary Artery",
    "Supplies the right ventricle and, in most people, the SA and AV nodes — so a blockage here can scramble the heart's rhythm itself.",
    [[-0.30, 0.78], [-0.85, 0.50], [-1.40, 0.20], [-1.85, -0.15], [-2.25, -0.40]],
    [-1, -0.3, 0.5]));
  core.add(coro("acute_marginal", "Acute Marginal Branch",
    "Runs from the RCA down the sharp right border of the heart, supplying the right ventricle's free wall.",
    [[-1.00, 0.35], [-1.10, -0.10], [-1.15, -0.50], [-1.05, -0.80]],
    [-1, -0.5, 0.4]));
  core.add(coro("pda", "Posterior Descending Artery",
    "The RCA's final run down the back groove of the heart. Which artery ends up feeding this territory defines your 'coronary dominance'.",
    [[-2.25, -0.38], [-2.70, -0.42], [-3.00, -0.60], [-3.10, -0.85]],
    [-0.4, -0.6, -1]));

  /* ------------- conduction system ------------- */
  core.add(part(new THREE.SphereGeometry(0.045, 12, 10), {
    id: "sa_node", name: "SA Node", color: C_HILITE,
    blurb: "The natural pacemaker. Fires 60-100 times a minute without any command from the brain, setting the rhythm every other cardiac cell follows.",
    pos: [-0.55, 0.50, 0.10], dir: [-0.6, 1, 0.4],
  }));
  core.add(part(new THREE.SphereGeometry(0.04, 12, 10), {
    id: "av_node", name: "AV Node", color: C_HILITE,
    blurb: "The relay station between atria and ventricles. It delays each impulse ~120 ms so the atria finish filling the ventricles before they fire.",
    pos: [-0.18, 0.04, 0.08], dir: [0, 0.5, 1],
  }));

  // decorative conduction halos — pulse with the beat, never fight hover boost
  const saHalo = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), holoSurface(C_HILITE));
  saHalo.position.set(-0.55, 0.50, 0.10);
  const avHalo = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), holoSurface(C_HILITE));
  avHalo.position.set(-0.18, 0.04, 0.08);
  core.add(saHalo, avHalo);

  /* ------------- schematic layer ------------- */
  g.add(schematicFrame(1.05, 2.3));
  g.add(schematicRing(0.85, 0.04)); // valve-plane datum
  g.add(dimensionLine([0.92, 0.64, 0], [0.92, -0.95, 0]));        // base -> apex
  g.add(dimensionLine([-0.80, -1.05, 0.2], [0.75, -1.05, 0.2]));  // width
  g.add(dimensionLine([0.20, 1.42, -0.12], [-0.38, 1.42, -0.25])); // arch span

  const tag = (txt, size, pos) => {
    const s = textSprite(txt, size);
    s.position.set(...pos);
    return s;
  };
  g.add(tag("RA", 0.22, [-0.88, 0.52, 0.10]));
  g.add(tag("LA", 0.22, [0.84, 0.68, -0.05]));
  g.add(tag("RV", 0.22, [-0.82, -0.55, 0.15]));
  g.add(tag("LV", 0.22, [0.74, -0.72, 0]));
  g.add(tag("AORTIC ARCH", 0.17, [-0.05, 1.52, -0.15]));
  g.add(tag("~69 BPM", 0.16, [1.05, 1.15, 0]));

  g.scale.setScalar(0.95);

  /* ------------- heartbeat — atria and ventricles alternate ------------- */
  const bell = (x, c, w) => Math.exp(-((x - c) * (x - c)) / (2 * w * w));
  let clock = 0;

  return {
    group: g,
    animate(dt, t) {
      const step = Number.isFinite(dt) ? Math.min(dt, 0.1) : 0.016;
      clock = Number.isFinite(t) ? t : clock + step;
      const ph = (clock * 1.15) % 1; // ~69 bpm
      const kick = bell(ph, 0.08, 0.045);  // atrial systole
      const sys = bell(ph, 0.28, 0.075);   // ventricular systole ~200 ms later
      // atria squeeze on the kick, then bulge as they refill during systole
      const aS = 1 - 0.10 * kick + 0.045 * sys;
      ra.scale.setScalar(aS);
      la.scale.setScalar(aS);
      // ventricles swell while receiving the kick, then eject
      const vS = 1 + 0.035 * kick - 0.085 * sys;
      rv.scale.setScalar(vS);
      lv.scale.setScalar(vS);
      // whole-organ lub-dub recoil
      core.scale.setScalar(1 + 0.03 * bell(ph, 0.30, 0.05) + 0.014 * bell(ph, 0.46, 0.04));
      boostMat(saHalo, 0.1 + 2.4 * bell(ph, 0.02, 0.03)); // impulse: SA fires...
      boostMat(avHalo, 0.1 + 2.2 * bell(ph, 0.14, 0.03)); // ...AV relays 120 ms later
    },
  };
});
