// Brain — two hemispheres built from four lobed ellipsoids per side, ridged
// cerebellum, three-part brainstem, corpus callosum bridge and deep structures,
// with decorative gyri arcs and firing synapse points pulsing via uBoost.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_STRUCT = 0x4de8ff;
const C_SECOND = 0x1fa8c9;
const C_HILITE = 0x7cebff;

function ellipsoid(rx, ry, rz, w = 22, h = 16) {
  const geo = new THREE.SphereGeometry(1, w, h);
  geo.scale(rx, ry, rz);
  return geo;
}

function tubeGeo(pts, radius, seg = 24, rad = 6) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, seg, radius, rad, false);
}

// A gyrus: a thin tube arcing along the outer surface of an ellipsoidal lobe.
function surfaceArc(center, rad, yFrac, a0, a1) {
  const pts = [];
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    const yy = Math.max(-0.9, Math.min(0.9, yFrac + Math.sin(i * 2.1) * 0.08));
    const hr = Math.sqrt(1 - yy * yy) * 1.03;
    pts.push(new THREE.Vector3(
      center[0] + Math.cos(a) * rad[0] * hr,
      center[1] + yy * rad[1] * 1.03,
      center[2] + Math.sin(a) * rad[2] * hr
    ));
  }
  return new THREE.CatmullRomCurve3(pts);
}

function boostMat(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

const LOBES = [
  {
    id: "frontal", name: "Frontal Lobe",
    pos: [0.28, 0.16, 0.52], rad: [0.42, 0.40, 0.50], dir: [0.5, 0.3, 1],
    color: C_STRUCT, gyri: [[0.4, 0], [-0.05, 0.4]],
    blurbs: {
      L: "Home of speech: in most people Broca's area sits here, assembling words before you say them. Also plans and drives movement for the right side of the body.",
      R: "Handles impulse control, novelty and big-picture judgment, and drives movement on the body's left side. The last brain region to finish maturing — around age 25.",
    },
  },
  {
    id: "parietal", name: "Parietal Lobe",
    pos: [0.28, 0.42, -0.10], rad: [0.40, 0.38, 0.48], dir: [0.5, 1, -0.15],
    color: C_STRUCT, gyri: [[0.45, 0.2], [0.05, -0.3]],
    blurbs: {
      L: "Integrates touch, temperature and body position into a live body map, and on the left side handles numbers and symbols — your arithmetic runs here.",
      R: "Builds your real-time 3D map of surrounding space. Damage here can make a patient completely ignore the left half of the world.",
    },
  },
  {
    id: "temporal", name: "Temporal Lobe",
    pos: [0.46, -0.16, 0.12], rad: [0.30, 0.26, 0.46], dir: [1, -0.2, 0.25],
    color: C_SECOND, gyri: [[0.1, 0]],
    blurbs: {
      L: "Decodes speech through Wernicke's area — where heard sound becomes meaning. It also files new verbal memories via the hippocampus tucked inside it.",
      R: "Processes melody, tone of voice and faces. Its fusiform region is the reason you can spot a friend in a crowd in a fraction of a second.",
    },
  },
  {
    id: "occipital", name: "Occipital Lobe",
    pos: [0.26, 0.14, -0.62], rad: [0.34, 0.32, 0.36], dir: [0.4, 0.2, -1],
    color: C_SECOND, gyri: [[0.2, -0.7]],
    blurbs: {
      L: "The left visual cortex. Everything in the RIGHT visual field of both eyes is decoded here into edges, color and motion.",
      R: "The right visual cortex, decoding the LEFT half of your visual field. Vision is fully crossed — each side sees the opposite world.",
    },
  },
];

registerModel("brain", "Brain", () => {
  const g = new THREE.Group();

  /* -------- hemispheres: four lobes per side + gyri detail -------- */
  for (const s of [1, -1]) {
    const key = s === 1 ? "R" : "L";
    const sideName = s === 1 ? "Right" : "Left";
    for (const L of LOBES) {
      const pos = [s * L.pos[0], L.pos[1], L.pos[2]];
      const mesh = part(ellipsoid(L.rad[0], L.rad[1], L.rad[2]), {
        id: `${key.toLowerCase()}_${L.id}`,
        name: `${sideName} ${L.name}`,
        blurb: L.blurbs[key],
        color: L.color, pos,
        dir: [s * L.dir[0], L.dir[1], L.dir[2]],
      });
      g.add(mesh);
      // decorative gyri arcs reuse the lobe's material (pc.js fan-blade rule)
      for (const [yf, shift] of L.gyri) {
        const a0 = (s === 1 ? -0.9 : Math.PI - 0.9) + (s === 1 ? shift : -shift);
        const gy = new THREE.Mesh(
          new THREE.TubeGeometry(surfaceArc(pos, L.rad, yf, a0, a0 + 1.8), 24, 0.016, 5, false),
          mesh.material
        );
        g.add(gy);
      }
    }

    /* -------- ridged cerebellum -------- */
    const cbPos = [s * 0.22, -0.44, -0.52];
    const cbRad = [0.28, 0.22, 0.26];
    const cb = part(ellipsoid(cbRad[0], cbRad[1], cbRad[2], 20, 14), {
      id: `${key.toLowerCase()}_cerebellum`,
      name: `${sideName} Cerebellum`,
      blurb: `Packs over half of the brain's neurons into a tenth of its volume, fine-tuning timing and balance for the ${sideName.toLowerCase()} side — the cerebellum works ipsilaterally, unlike the cortex.`,
      color: C_SECOND, pos: cbPos, dir: [s * 0.5, -0.6, -0.8],
    });
    g.add(cb);
    // folia ridges: flattened rings stacked around each cerebellar hemisphere
    for (let i = 0; i < 4; i++) {
      const yy = -0.5 + i * 0.32;
      const hr = Math.sqrt(Math.max(0.05, 1 - yy * yy)) * 1.02;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(cbRad[0] * hr, 0.009, 5, 30),
        cb.material
      );
      ring.rotation.x = Math.PI / 2;
      ring.scale.set(1, cbRad[2] / cbRad[0], 1);
      ring.position.set(cbPos[0], cbPos[1] + yy * cbRad[1], cbPos[2]);
      g.add(ring);
    }

    /* -------- hippocampus, one curled tube inside each temporal lobe -------- */
    g.add(part(tubeGeo([
      [s * 0.36, -0.16, 0.28], [s * 0.44, -0.10, 0.10],
      [s * 0.42, -0.04, -0.08], [s * 0.32, -0.02, -0.22],
    ], 0.035, 24, 6), {
      id: `${key.toLowerCase()}_hippocampus`,
      name: `${sideName} Hippocampus`,
      blurb: "Converts short-term experience into long-term memory and maps the space around you. It is the first structure Alzheimer's disease attacks.",
      color: C_HILITE, dir: [s, -0.3, 0.4],
    }));
  }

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

  g.add(part(ellipsoid(0.20, 0.12, 0.16, 16, 12), {
    id: "thalamus", name: "Thalamus",
    blurb: "Grand central for the senses. Every input except smell is routed and filtered here before it is allowed to reach the cortex.",
    color: C_SECOND, pos: [0, 0.0, -0.12], dir: [0, 0.8, 0.5],
  }));

  g.add(part(new THREE.CylinderGeometry(0.09, 0.11, 0.2, 14), {
    id: "midbrain", name: "Midbrain",
    blurb: "Relay for visual and auditory reflexes — it snaps your eyes toward sudden movement before you are even aware of it.",
    color: C_STRUCT, pos: [0, -0.26, -0.20], rot: [0.3, 0, 0], dir: [0, -0.6, 0.4],
  }));
  g.add(part(ellipsoid(0.15, 0.11, 0.12, 16, 12), {
    id: "pons", name: "Pons",
    blurb: "The bridge relaying traffic between cerebellum and cortex. It also paces your breathing rhythm and gates REM sleep.",
    color: C_STRUCT, pos: [0, -0.44, -0.24], dir: [0, -0.85, 0.4],
  }));
  g.add(part(new THREE.CylinderGeometry(0.07, 0.05, 0.28, 12), {
    id: "medulla", name: "Medulla Oblongata",
    blurb: "Runs the autopilot: heart rate, blood pressure, breathing, swallowing. Damage here is immediately life-threatening.",
    color: C_STRUCT, pos: [0, -0.64, -0.30], rot: [0.22, 0, 0], dir: [0, -1, 0.2],
  }));

  const pit = part(new THREE.SphereGeometry(0.055, 12, 10), {
    id: "pituitary", name: "Pituitary Gland",
    blurb: "Pea-sized master gland dangling below the hypothalamus, dispatching the hormones that govern growth, stress and metabolism.",
    color: C_HILITE, pos: [0, -0.47, 0.14], dir: [0, -1, 0.5],
  });
  g.add(pit);
  const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.12, 8), pit.material);
  stalk.position.set(0, -0.40, 0.17);
  stalk.rotation.x = 0.25;
  g.add(stalk);

  const chiasm = part(new THREE.BoxGeometry(0.22, 0.028, 0.09), {
    id: "optic_chiasm", name: "Optic Chiasm",
    blurb: "Crossover junction where half of each eye's nerve fibers switch sides, giving each hemisphere a complete view of the opposite visual field.",
    color: C_HILITE, pos: [0, -0.34, 0.24], rot: [0, 0.5, 0], dir: [0, -0.4, 1],
  });
  g.add(chiasm);
  const chiasm2 = new THREE.Mesh(chiasm.geometry, chiasm.material);
  chiasm2.position.set(0, -0.34, 0.24);
  chiasm2.rotation.set(0, -0.5, 0);
  g.add(chiasm2);

  /* -------- firing synapses — decorative points pulsing via uBoost -------- */
  const SYN_POS = [
    [-0.35, 0.30, 0.45], [0.30, 0.45, 0.20], [-0.20, 0.50, -0.30],
    [0.42, 0.15, -0.45], [-0.50, -0.05, 0.10], [0.25, 0.05, 0.55],
    [-0.30, 0.20, -0.55], [0.50, 0.30, 0.05], [0.05, 0.55, 0.15],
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
  g.add(dimensionLine([-0.78, -0.9, 0.35], [0.78, -0.9, 0.35])); // width
  g.add(dimensionLine([0.85, -0.9, 1.0], [0.85, -0.9, -0.95]));  // length
  g.add(dimensionLine([-0.85, -0.78, -0.6], [-0.85, 0.8, -0.6])); // height

  const tag = (txt, size, pos) => {
    const s = textSprite(txt, size);
    s.position.set(...pos);
    return s;
  };
  g.add(tag("FRONTAL", 0.18, [0, 0.72, 0.85]));
  g.add(tag("PARIETAL", 0.18, [0, 0.95, -0.15]));
  g.add(tag("OCCIPITAL", 0.18, [0, 0.62, -0.95]));
  g.add(tag("CEREBELLUM", 0.17, [0.72, -0.62, -0.62]));
  g.add(tag("BRAINSTEM", 0.17, [0.52, -0.80, -0.05]));

  g.scale.setScalar(1.18);

  let clock = 0;
  return {
    group: g,
    animate(dt, t) {
      const step = typeof dt === "number" && isFinite(dt) ? Math.min(dt, 0.1) : 0.016;
      clock = typeof t === "number" && isFinite(t) ? t : clock + step;
      for (const s of synapses) {
        const v = Math.pow(Math.max(0, Math.sin(clock * 2.1 + s.ph)), 8) * 2.4;
        boostMat(s.m, v);
        s.m.scale.setScalar(1 + v * 0.15);
      }
    },
  };
});
