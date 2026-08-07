// Brain — wrinkled cortex built the right way: each lobe is an icosahedron
// displaced along its normals with layered sine noise (~8% amplitude) so the
// silhouette reads as gyri and sulci, not a balloon. Four overlapping
// displaced ellipsoids per hemisphere with distinct centers make the seams
// read as the major sulci; the cerebellum is a finer-grained displaced body
// ridged with stacked flattened tori (folia); the brainstem is three lathe
// segments; corpus callosum arcs across the midline. Synapses keep firing.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_STRUCT = 0x4de8ff;
const C_SECOND = 0x1fa8c9;
const C_HILITE = 0x7cebff;

/* Displace a unit icosphere along its normals with layered sine noise, then
   scale into an ellipsoid. amp ≈ 0.08 gives the mandatory wrinkled cortex. */
function corticalGeo(rx, ry, rz, seed = 0, amp = 0.085, freq = 1, detail = 3) {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const n =
      Math.sin(v.x * 5.3 * freq + seed) * Math.sin(v.y * 4.1 * freq + seed * 2.1) +
      0.6 * Math.sin(v.y * 8.2 * freq + v.z * 6.4 * freq + seed * 1.3) +
      0.4 * Math.sin((v.x + v.z) * 11.7 * freq + seed * 2.7) *
        Math.sin(v.z * 7.9 * freq - seed);
    const r = 1 + amp * (n / 2);
    pos.setXYZ(i, v.x * r, v.y * r, v.z * r);
  }
  geo.computeVertexNormals();
  geo.scale(rx, ry, rz);
  return geo;
}

function tubeGeo(pts, radius, seg = 24, rad = 6) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, seg, radius, rad, false);
}

function latheGeo(profile, seg = 20) {
  return new THREE.LatheGeometry(
    profile.map((p) => new THREE.Vector2(p[0], p[1])), seg);
}

function boostMat(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

/* Lobe centers are pulled off the midline so the longitudinal fissure stays
   open, and each lobe gets its own noise seed so the overlap seams shift —
   those seams are what read as the central and lateral sulci. */
const LOBES = [
  {
    id: "frontal", name: "Frontal Lobe", seed: 1.3,
    pos: [0.32, 0.18, 0.50], rad: [0.34, 0.40, 0.48], dir: [0.5, 0.3, 1],
    color: C_STRUCT,
    blurbs: {
      L: "Home of speech: in most people Broca's area sits here, assembling words before you say them. Also plans and drives movement for the right side of the body.",
      R: "Handles impulse control, novelty and big-picture judgment, and drives movement on the body's left side. The last brain region to finish maturing — around age 25.",
    },
  },
  {
    id: "parietal", name: "Parietal Lobe", seed: 2.9,
    pos: [0.30, 0.44, -0.12], rad: [0.33, 0.36, 0.46], dir: [0.5, 1, -0.15],
    color: C_STRUCT,
    blurbs: {
      L: "Integrates touch, temperature and body position into a live body map, and on the left side handles numbers and symbols — your arithmetic runs here.",
      R: "Builds your real-time 3D map of surrounding space. Damage here can make a patient completely ignore the left half of the world.",
    },
  },
  {
    id: "temporal", name: "Temporal Lobe", seed: 4.1,
    pos: [0.44, -0.14, 0.10], rad: [0.26, 0.24, 0.44], dir: [1, -0.2, 0.25],
    color: C_SECOND,
    blurbs: {
      L: "Decodes speech through Wernicke's area — where heard sound becomes meaning. It also files new verbal memories via the hippocampus tucked inside it.",
      R: "Processes melody, tone of voice and faces. Its fusiform region is the reason you can spot a friend in a crowd in a fraction of a second.",
    },
  },
  {
    id: "occipital", name: "Occipital Lobe", seed: 5.7,
    pos: [0.28, 0.12, -0.60], rad: [0.30, 0.30, 0.34], dir: [0.4, 0.2, -1],
    color: C_SECOND,
    blurbs: {
      L: "The left visual cortex. Everything in the RIGHT visual field of both eyes is decoded here into edges, color and motion.",
      R: "The right visual cortex, decoding the LEFT half of your visual field. Vision is fully crossed — each side sees the opposite world.",
    },
  },
];

registerModel("brain", "Brain", () => {
  const g = new THREE.Group();

  /* -------- hemispheres: four wrinkled lobes per side -------- */
  for (const s of [1, -1]) {
    const key = s === 1 ? "R" : "L";
    const sideName = s === 1 ? "Right" : "Left";
    for (const L of LOBES) {
      g.add(part(corticalGeo(L.rad[0], L.rad[1], L.rad[2], L.seed + s * 0.35), {
        id: `${key.toLowerCase()}_${L.id}`,
        name: `${sideName} ${L.name}`,
        blurb: L.blurbs[key],
        color: L.color,
        pos: [s * L.pos[0], L.pos[1], L.pos[2]],
        dir: [s * L.dir[0], L.dir[1], L.dir[2]],
      }));
    }

    /* -------- cerebellum: fine wrinkles + stacked folia ridges -------- */
    const cbPos = [s * 0.24, -0.46, -0.50];
    const cbRad = [0.27, 0.20, 0.25];
    const cb = part(corticalGeo(cbRad[0], cbRad[1], cbRad[2], 7.9 + s, 0.05, 2.3, 2), {
      id: `${key.toLowerCase()}_cerebellum`,
      name: `${sideName} Cerebellum`,
      blurb: `Packs over half of the brain's neurons into a tenth of its volume, fine-tuning timing and balance for the ${sideName.toLowerCase()} side — the cerebellum works ipsilaterally, unlike the cortex.`,
      color: C_SECOND, pos: cbPos, dir: [s * 0.5, -0.6, -0.8],
    });
    g.add(cb);
    // folia: flattened tori stacked up the cerebellar hemisphere
    for (let i = 0; i < 5; i++) {
      const yy = -0.55 + i * 0.28;
      const hr = Math.sqrt(Math.max(0.04, 1 - yy * yy));
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(cbRad[0] * hr * 1.04, 0.011, 5, 30), cb.material);
      ring.rotation.x = Math.PI / 2;
      ring.scale.set(1, cbRad[2] / cbRad[0], 1);
      ring.position.set(cbPos[0], cbPos[1] + yy * cbRad[1], cbPos[2]);
      g.add(ring);
    }

    /* -------- hippocampus + amygdala inside each temporal lobe -------- */
    g.add(part(tubeGeo([
      [s * 0.36, -0.16, 0.28], [s * 0.44, -0.10, 0.10],
      [s * 0.42, -0.04, -0.08], [s * 0.32, -0.02, -0.22],
    ], 0.035, 24, 6), {
      id: `${key.toLowerCase()}_hippocampus`,
      name: `${sideName} Hippocampus`,
      blurb: "Converts short-term experience into long-term memory and maps the space around you. It is the first structure Alzheimer's disease attacks.",
      color: C_HILITE, dir: [s, -0.3, 0.4],
    }));
    g.add(part(new THREE.SphereGeometry(0.05, 10, 8), {
      id: `${key.toLowerCase()}_amygdala`,
      name: `${sideName} Amygdala`,
      blurb: "The almond at the tip of the hippocampus that tags experience with emotion — especially fear. It can trigger fight-or-flight before the cortex even knows why.",
      color: C_HILITE, pos: [s * 0.40, -0.18, 0.32], dir: [s, -0.4, 0.8],
    }));
  }

  // vermis — the wrinkled worm bridging both cerebellar hemispheres (decor)
  const vermis = new THREE.Mesh(
    corticalGeo(0.11, 0.15, 0.20, 9.4, 0.05, 2.6, 2), holoSurface(C_SECOND));
  vermis.position.set(0, -0.48, -0.50);
  g.add(vermis);

  /* -------- midline structures -------- */
  const ccGeo = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.16, 0.30), new THREE.Vector3(0, 0.30, 0.20),
      new THREE.Vector3(0, 0.36, 0.0), new THREE.Vector3(0, 0.32, -0.20),
      new THREE.Vector3(0, 0.20, -0.32), new THREE.Vector3(0, 0.08, -0.30),
    ]),
    32, 0.05, 8, false
  );
  ccGeo.scale(1.9, 1, 1); // widen into a flat bundle bridging both hemispheres
  g.add(part(ccGeo, {
    id: "corpus_callosum", name: "Corpus Callosum",
    blurb: "A C-shaped bundle of ~200 million axons — the broadband cable letting the two hemispheres share everything they know, in a few milliseconds.",
    color: C_HILITE, dir: [0, 1, 0],
  }));

  const thalGeo = new THREE.SphereGeometry(1, 16, 12);
  thalGeo.scale(0.20, 0.12, 0.16);
  g.add(part(thalGeo, {
    id: "thalamus", name: "Thalamus",
    blurb: "Grand central for the senses. Every input except smell is routed and filtered here before it is allowed to reach the cortex.",
    color: C_SECOND, pos: [0, 0.02, -0.10], dir: [0, 0.8, 0.5],
  }));
  const hypoGeo = new THREE.SphereGeometry(1, 12, 10);
  hypoGeo.scale(0.11, 0.06, 0.09);
  g.add(part(hypoGeo, {
    id: "hypothalamus", name: "Hypothalamus",
    blurb: "A sugar-cube-sized regulator running hunger, thirst, temperature and the body clock. It bosses the pituitary around by direct hormonal wire.",
    color: C_HILITE, pos: [0, -0.15, 0.02], dir: [0, -0.6, 0.8],
  }));

  /* -------- brainstem: three lathe segments, tilted forward -------- */
  g.add(part(latheGeo([
    [0.02, -0.11], [0.10, -0.09], [0.13, 0.0], [0.10, 0.09], [0.02, 0.11],
  ]), {
    id: "midbrain", name: "Midbrain",
    blurb: "Relay for visual and auditory reflexes — it snaps your eyes toward sudden movement before you are even aware of it.",
    color: C_STRUCT, pos: [0, -0.26, -0.18], rot: [0.30, 0, 0], dir: [0, -0.6, 0.4],
  }));
  const ponsGeo = latheGeo([
    [0.02, -0.12], [0.10, -0.10], [0.16, -0.03], [0.16, 0.04], [0.11, 0.10], [0.02, 0.12],
  ]);
  ponsGeo.scale(1, 1, 0.8);
  g.add(part(ponsGeo, {
    id: "pons", name: "Pons",
    blurb: "The bridge relaying traffic between cerebellum and cortex. It also paces your breathing rhythm and gates REM sleep.",
    color: C_STRUCT, pos: [0, -0.44, -0.22], rot: [0.20, 0, 0], dir: [0, -0.85, 0.4],
  }));
  g.add(part(latheGeo([
    [0.0, -0.17], [0.05, -0.15], [0.065, -0.08], [0.08, 0.02], [0.095, 0.10], [0.02, 0.14],
  ]), {
    id: "medulla", name: "Medulla Oblongata",
    blurb: "Runs the autopilot: heart rate, blood pressure, breathing, swallowing. Damage here is immediately life-threatening.",
    color: C_STRUCT, pos: [0, -0.64, -0.28], rot: [0.22, 0, 0], dir: [0, -1, 0.2],
  }));

  const pit = part(new THREE.SphereGeometry(0.055, 12, 10), {
    id: "pituitary", name: "Pituitary Gland",
    blurb: "Pea-sized master gland dangling below the hypothalamus, dispatching the hormones that govern growth, stress and metabolism.",
    color: C_HILITE, pos: [0, -0.44, 0.14], dir: [0, -1, 0.5],
  });
  g.add(pit);
  const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.14, 8), pit.material);
  stalk.position.set(0, -0.36, 0.12);
  stalk.rotation.x = 0.25;
  g.add(stalk);

  const chiasm = part(new THREE.BoxGeometry(0.22, 0.028, 0.09), {
    id: "optic_chiasm", name: "Optic Chiasm",
    blurb: "Crossover junction where half of each eye's nerve fibers switch sides, giving each hemisphere a complete view of the opposite visual field.",
    color: C_HILITE, pos: [0, -0.30, 0.22], rot: [0, 0.5, 0], dir: [0, -0.4, 1],
  });
  g.add(chiasm);
  const chiasm2 = new THREE.Mesh(chiasm.geometry, chiasm.material);
  chiasm2.position.set(0, -0.30, 0.22);
  chiasm2.rotation.set(0, -0.5, 0);
  g.add(chiasm2);

  /* -------- firing synapses — decorative points pulsing via uBoost -------- */
  const SYN_POS = [
    [-0.38, 0.34, 0.42], [0.34, 0.48, 0.18], [-0.22, 0.55, -0.28],
    [0.44, 0.18, -0.44], [-0.52, -0.02, 0.12], [0.28, 0.08, 0.55],
    [-0.32, 0.24, -0.52], [0.52, 0.34, 0.08], [0.06, 0.60, 0.12],
    [-0.10, 0.44, 0.55],
  ];
  const synapses = SYN_POS.map((p, i) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 6), holoSurface(C_HILITE));
    m.position.set(...p);
    g.add(m);
    return { m, ph: i * 1.73 };
  });

  /* -------- schematic layer -------- */
  g.add(schematicFrame(1.05, 1.8));
  g.add(schematicRing(0.92, 0.16)); // axial datum through the lobes
  g.add(dimensionLine([-0.80, -0.95, 0.35], [0.80, -0.95, 0.35])); // width
  g.add(dimensionLine([0.88, -0.95, 1.0], [0.88, -0.95, -0.95]));  // length
  g.add(dimensionLine([-0.88, -0.78, -0.55], [-0.88, 0.85, -0.55])); // height

  const tag = (txt, size, pos) => {
    const s = textSprite(txt, size);
    s.position.set(...pos);
    return s;
  };
  g.add(tag("FRONTAL", 0.18, [0, 0.75, 0.88]));
  g.add(tag("PARIETAL", 0.18, [0, 0.98, -0.15]));
  g.add(tag("TEMPORAL", 0.17, [0.88, -0.35, 0.35]));
  g.add(tag("OCCIPITAL", 0.18, [0, 0.62, -0.98]));
  g.add(tag("CEREBELLUM", 0.17, [0.75, -0.62, -0.62]));
  g.add(tag("BRAINSTEM", 0.17, [0.52, -0.82, -0.02]));

  g.scale.setScalar(1.15);

  let clock = 0;
  return {
    group: g,
    animate(dt, t) {
      const step = Number.isFinite(dt) ? Math.min(dt, 0.1) : 0.016;
      clock = Number.isFinite(t) ? t : clock + step;
      for (const s of synapses) {
        const v = Math.pow(Math.max(0, Math.sin(clock * 2.1 + s.ph)), 8) * 2.4;
        boostMat(s.m, v);
        s.m.scale.setScalar(1 + v * 0.15);
      }
    },
  };
});
