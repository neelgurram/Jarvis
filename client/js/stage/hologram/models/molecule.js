// Caffeine — C8H10N4O2, 1,3,7-trimethylxanthine. Real fused-ring geometry:
// a six-membered pyrimidinedione ring fused to a five-membered imidazole ring,
// two carbonyl oxygens, three N-methyl groups, ten hydrogens. Ball-and-stick
// schematic with double bonds drawn as parallel rods; the molecule tumbles
// slowly inside a static schematic frame.
import * as THREE from "three";
import { part, textSprite, schematicFrame, dimensionLine, holoSurface } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("molecule", "Caffeine Molecule", () => {
  const g = new THREE.Group();
  const mol = new THREE.Group(); // tumbles; schematic frame + formula stay static
  g.add(mol);

  // ---- planar skeleton coordinates (idealized xanthine, bond length = 1) ----
  const K = 0.5, CX = 0.28, CY = -0.23; // scale + centering
  const P = (x, y, z = 0) => new THREE.Vector3((x - CX) * K, (y - CY) * K, z);

  const EL = {
    C: { r: 0.155, c: 0x4de8ff },
    N: { r: 0.155, c: 0x9d7cff },
    O: { r: 0.165, c: 0xffb84d },
    H: { r: 0.085, c: 0x9fdcec },
  };

  const A = {};
  const put = (k, el, x, y, name, blurb) => { A[k] = { el, p: P(x, y), name, blurb }; };

  // six-membered pyrimidinedione ring
  put("N1", "N", 0.000, 1.000, "N1 — Ring Nitrogen",
    "Methylated ring nitrogen at the top of the six-membered ring. Its lone pair is locked into the amide system, so unlike most amines it is not basic.");
  put("C2", "C", -0.866, 0.500, "C2 — Carbonyl Carbon",
    "Electron-poor carbon double-bonded to oxygen — one of the two carbonyls that make caffeine a xanthine. It anchors the urea-like segment of the ring.");
  put("N3", "N", -0.866, -0.500, "N3 — Ring Nitrogen",
    "Second methylated nitrogen. With N1 and the two carbonyls it completes the pyrimidinedione half of the molecule.");
  put("C4", "C", 0.000, -1.000, "C4 — Fusion Carbon",
    "Ring-fusion carbon shared by both rings. With C5 it forms the double bond that welds the six- and five-membered rings into one flat, rigid plane.");
  put("C5", "C", 0.866, -0.500, "C5 — Fusion Carbon",
    "The other fusion carbon. The C4=C5 double bond lets the two rings share electrons, which is why the whole molecule is planar.");
  put("C6", "C", 0.866, 0.500, "C6 — Carbonyl Carbon",
    "Carbonyl carbon whose oxygen points outward toward the receptor surface when caffeine docks into an adenosine binding site.");
  // five-membered imidazole ring (fused along C4–C5)
  put("N7", "N", 1.609, -1.169, "N7 — Imidazole Nitrogen",
    "Imidazole nitrogen carrying the third methyl group. Methylation at this exact position is what distinguishes caffeine from theophylline.");
  put("C8", "C", 1.203, -2.083, "C8 — Imidazole Carbon",
    "The only ring carbon bonded to a hydrogen. It sits in the C8=N9 double bond that completes the aromatic five-membered ring.");
  put("N9", "N", 0.208, -1.978, "N9 — Imidazole Nitrogen",
    "Pyridine-type nitrogen with a free lone pair — caffeine's best hydrogen-bond acceptor and the closest thing it has to a basic site.");
  // carbonyl oxygens
  put("O2", "O", -1.690, 0.975, "Carbonyl Oxygen (C2)",
    "Strongly polar C=O oxygen. The two carbonyl oxygens mimic adenosine closely enough that caffeine can plug the same receptors and block drowsiness signals.");
  put("O6", "O", 1.690, 0.975, "Carbonyl Oxygen (C6)",
    "Hydrogen-bond acceptor that helps lock caffeine into the adenosine A2A receptor — the interaction behind its stimulant effect.");
  // methyl carbons (1,3,7-trimethyl)
  put("C10", "C", 0.000, 2.000, "N1 Methyl Carbon",
    "One of three CH3 groups. Strip this methyl in the liver and you get theobromine, the milder stimulant found in chocolate.");
  put("C12", "C", -1.732, -1.000, "N3 Methyl Carbon",
    "Methyl group removed first by the liver enzyme CYP1A2, producing paraxanthine — caffeine's main metabolite in your bloodstream.");
  put("C14", "C", 2.587, -0.961, "N7 Methyl Carbon",
    "The methyl that makes caffeine caffeine — remove it and the molecule becomes theophylline, a drug used to treat asthma.");
  // ring hydrogen
  put("H8", "H", 1.528, -2.646, "H — C8",
    "The only hydrogen bonded directly to the ring. Its lone NMR signal is the fingerprint chemists use to identify xanthines.");

  // methyl hydrogens — three per CH3, splayed tetrahedrally out of the plane
  const rot2 = (x, y, a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const addHs = (cKey, dx, dy, name, blurb) => {
    const c = A[cKey].p;
    const dirs = [[dx * 0.45, dy * 0.45, 0.9]];
    for (const sgn of [1, -1]) {
      const [rx, ry] = rot2(dx, dy, sgn * 2.0);
      dirs.push([rx, ry, -0.45]);
    }
    dirs.forEach((d, i) => {
      const p = new THREE.Vector3(d[0], d[1], d[2]).normalize().multiplyScalar(0.3).add(c);
      A[`${cKey}h${i + 1}`] = { el: "H", p, name, blurb };
    });
  };
  addHs("C10", 0.0, 1.0, "H — N1 Methyl",
    "One of three hydrogens on the N1 methyl group. All ten hydrogens together add almost nothing to caffeine's 194-dalton mass.");
  addHs("C12", -0.866, -0.5, "H — N3 Methyl",
    "Hydrogen on the N3 methyl — the group the liver strips first when it clears caffeine, with a half-life of about five hours.");
  addHs("C14", 0.978, 0.208, "H — N7 Methyl",
    "Hydrogen on the N7 methyl, the substituent that separates caffeine from its asthma-drug cousin theophylline.");

  // ---- build atoms as selectable parts (24 total) ----
  const meshes = {};
  for (const k of Object.keys(A)) {
    const a = A[k];
    const e = EL[a.el] || EL.C;
    const seg = a.el === "H" ? [10, 8] : [18, 14];
    const m = part(new THREE.SphereGeometry(e.r, seg[0], seg[1]), {
      id: k, name: a.name, blurb: a.blurb, color: e.c,
      pos: [a.p.x, a.p.y, a.p.z],
      dir: [a.p.x, a.p.y, a.p.z + 0.12], // explode radially outward in the ring plane
    });
    meshes[k] = m;
    mol.add(m);
  }

  // ---- bonds (decorative rods, parented to their first atom so they travel with it) ----
  const bondMat = holoSurface(0x1fa8c9);
  const UP = new THREE.Vector3(0, 1, 0);
  const stick = (a, b, r) => {
    const v = new THREE.Vector3().subVectors(b, a);
    const len = v.length();
    if (len < 1e-5) return null;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10, 1, true), bondMat);
    m.position.copy(a).addScaledVector(v, 0.5);
    m.quaternion.setFromUnitVectors(UP, v.multiplyScalar(1 / len));
    return m;
  };
  const single = (k1, k2, r = 0.028) => {
    const m1 = meshes[k1], m2 = meshes[k2];
    if (!m1 || !m2) return;
    const s = stick(m1.position, m2.position, r);
    if (!s) return;
    s.position.sub(m1.position);
    m1.add(s);
  };
  const double = (k1, k2) => {
    const m1 = meshes[k1], m2 = meshes[k2];
    if (!m1 || !m2) return;
    const dir = new THREE.Vector3().subVectors(m2.position, m1.position).normalize();
    const off = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1));
    if (off.lengthSq() < 1e-6) off.set(1, 0, 0);
    off.normalize().multiplyScalar(0.042);
    for (const sgn of [1, -1]) {
      const s = stick(
        m1.position.clone().addScaledVector(off, sgn),
        m2.position.clone().addScaledVector(off, sgn),
        0.02
      );
      if (!s) continue;
      s.position.sub(m1.position);
      m1.add(s);
    }
  };

  // ring skeleton
  for (const [a, b] of [
    ["N1", "C2"], ["C2", "N3"], ["N3", "C4"], ["C5", "C6"], ["C6", "N1"],
    ["C4", "N9"], ["C5", "N7"], ["N7", "C8"],
    ["N1", "C10"], ["N3", "C12"], ["N7", "C14"],
  ]) single(a, b);
  // double bonds as parallel rod pairs
  double("C2", "O2");
  double("C6", "O6");
  double("C4", "C5");
  double("C8", "N9");
  // hydrogens
  single("C8", "H8", 0.018);
  for (const c of ["C10", "C12", "C14"])
    for (let i = 1; i <= 3; i++) single(c, `${c}h${i}`, 0.018);

  // ---- schematic layer ----
  // ring-axis dimension (N1 → C4 through the hexagon), tracks the molecule
  mol.add(dimensionLine([-0.14, 0.615, -0.35], [-0.14, -0.385, -0.35]));
  const tagIm = textSprite("IMIDAZOLE", 0.16);
  tagIm.position.set(0.25, -0.56, 0.42);
  mol.add(tagIm);
  const tagPy = textSprite("PYRIMIDINE", 0.16);
  tagPy.position.set(-0.14, 0.12, 0.45);
  mol.add(tagPy);
  const tagMe = textSprite("N-CH3", 0.16);
  tagMe.position.set(1.25, -0.02, 0.3);
  mol.add(tagMe);

  // static frame + overall dimensions + formula tag
  g.add(schematicFrame(1.6, 2.8));
  g.add(dimensionLine([-1.05, -1.55, 0], [1.35, -1.55, 0]));
  g.add(dimensionLine([1.6, -1.2, 0], [1.6, 1.2, 0]));
  const tagFormula = textSprite("C8H10N4O2", 0.24);
  tagFormula.position.set(0, 1.5, 0);
  g.add(tagFormula);

  mol.rotation.x = -0.35;
  g.scale.setScalar(0.82);

  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0;
      const tt = Number.isFinite(t) ? t : 0;
      mol.rotation.y += d * 0.28; // slow tumble
      mol.rotation.x = -0.35 + Math.sin(tt * 0.21) * 0.18;
      mol.rotation.z = Math.sin(tt * 0.13) * 0.08;
    },
  };
});
