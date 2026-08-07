// DNA Double Helix — two antiparallel sugar-phosphate backbones winding 8
// turns, 24 color-coded base-pair rungs with a hydrogen-bond gap, and an
// unzipped replication fork at the top with exposed bases. Slow rotation.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_AT = 0x4de8ff;     // adenine-thymine rungs
const C_GC = 0x1fa8c9;     // guanine-cytosine rungs
const C_HILITE = 0x7cebff;

const TURNS = 8;
const H = 2.15;            // helix height
const Y0 = -1.05;          // base of helix
const R = 0.34;            // backbone radius from axis
const PHASE_B = Math.PI * 0.85; // asymmetric offset -> major/minor grooves
const FORK = 0.8;          // fraction of height where the strands unzip
const GAP = 0.07;          // hydrogen-bond gap at the middle of each rung
const INSET = 0.015;

const SEQ = "ATGCGGCATTAGCCGTAAGCTAGC"; // 24 base pairs
const COMP = { A: "T", T: "A", G: "C", C: "G" };
const YUP = new THREE.Vector3(0, 1, 0);

// Position on a strand. Below FORK: normal helix. Above: the twist unwinds
// and the strand splays sideways (forkSign +/-1) into a replication fork.
function strandPos(tt, phase, forkSign) {
  const y = Y0 + tt * H;
  if (tt <= FORK) {
    const a = phase + tt * TURNS * Math.PI * 2;
    return new THREE.Vector3(Math.cos(a) * R, y, Math.sin(a) * R);
  }
  const u = (tt - FORK) / (1 - FORK);
  const a = phase + FORK * TURNS * Math.PI * 2
    + (tt - FORK) * TURNS * Math.PI * 2 * (1 - 0.75 * u);
  const spread = u * u * 0.5;
  return new THREE.Vector3(
    Math.cos(a) * R + forkSign * spread,
    y,
    Math.sin(a) * R + forkSign * spread * 0.35
  );
}

function backboneGeo(phase, forkSign) {
  const pts = [];
  const n = 160;
  for (let i = 0; i <= n; i++) pts.push(strandPos(i / n, phase, forkSign));
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 220, 0.045, 8, false);
}

function alignY(mesh, dir) {
  mesh.quaternion.setFromUnitVectors(YUP, dir.clone().normalize());
}

function boostMat(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

registerModel("dna", "DNA Double Helix", () => {
  const g = new THREE.Group();
  const helix = new THREE.Group(); // the part that slowly rotates
  g.add(helix);

  /* ---------------- backbones ---------------- */
  helix.add(part(backboneGeo(0, 1), {
    id: "backbone_a", name: "Backbone - Strand A", color: C_HILITE,
    blurb: "Sugar-phosphate backbone read 5-prime to 3-prime going up. Its phosphate groups carry the negative charge that lets gels and binding proteins grip DNA.",
    dir: [1, 0.1, 0.2],
  }));
  helix.add(part(backboneGeo(PHASE_B, -1), {
    id: "backbone_b", name: "Backbone - Strand B", color: C_HILITE,
    blurb: "The antiparallel partner, running 3-prime to 5-prime alongside strand A. That opposed orientation is what forces the ladder to twist into a helix.",
    dir: [-1, 0.1, -0.2],
  }));

  /* -------- 24 base-pair rungs: paired half-cylinders + H-bond gap -------- */
  for (let i = 0; i < 24; i++) {
    const tt = 0.03 + (i / 23) * 0.74;
    const A = strandPos(tt, 0, 1);
    const B = strandPos(tt, PHASE_B, -1);
    const ab = B.clone().sub(A);
    const dist = ab.length();
    const dir = ab.normalize();
    const halfLen = Math.max(0.08, dist / 2 - GAP / 2 - INSET);
    const b = SEQ[i];
    const c = COMP[b];
    const isAT = b === "A" || b === "T";
    const geo = new THREE.CylinderGeometry(0.032, 0.032, halfLen, 10);
    const half = part(geo, {
      id: `bp${String(i + 1).padStart(2, "0")}`,
      name: `Base Pair ${i + 1} (${b}-${c})`,
      blurb: isAT
        ? "An adenine-thymine pair held by just two hydrogen bonds — the weaker pairing, so AT-rich stretches are where the helix unzips first during replication."
        : "A guanine-cytosine pair locked by three hydrogen bonds. GC-rich DNA holds together more tightly and melts only at higher temperature.",
      color: isAT ? C_AT : C_GC,
      dir: [dir.x, 0.08, dir.z], // rungs slide out along their own chord
    });
    half.position.copy(A.clone().add(dir.clone().multiplyScalar(INSET + halfLen / 2)));
    alignY(half, dir);
    helix.add(half);
    // complementary half reuses the pair's material: selecting one lights both
    const twin = new THREE.Mesh(geo, half.material);
    twin.position.copy(B.clone().sub(dir.clone().multiplyScalar(INSET + halfLen / 2)));
    alignY(twin, dir);
    helix.add(twin);
  }

  /* -------- replication fork: unpaired bases on the splayed arms -------- */
  const glows = [];
  const forkBases = [
    { tt: 0.86, phase: 0, sign: 1, b: "A" },
    { tt: 0.93, phase: 0, sign: 1, b: "G" },
    { tt: 0.885, phase: PHASE_B, sign: -1, b: "C" },
    { tt: 0.955, phase: PHASE_B, sign: -1, b: "T" },
  ];
  forkBases.forEach((f, i) => {
    const P = strandPos(f.tt, f.phase, f.sign);
    const inward = new THREE.Vector3(-P.x, 0, -P.z).normalize();
    const isAT = f.b === "A" || f.b === "T";
    const mesh = part(new THREE.CylinderGeometry(0.032, 0.032, 0.2, 10), {
      id: `fork_base_${i + 1}`,
      name: `Unpaired Base (${f.b}) - Replication Fork`,
      blurb: "A base left exposed where the helix has unzipped, waiting for DNA polymerase to match it with a free nucleotide and build the new strand.",
      color: isAT ? C_AT : C_GC,
      dir: [P.x, 0.5, P.z],
    });
    mesh.position.copy(P.clone().add(inward.clone().multiplyScalar(INSET + 0.1)));
    alignY(mesh, inward);
    helix.add(mesh);
    // decorative glow at the free tip, pulsing "ready to bond"
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 6), holoSurface(C_HILITE));
    tip.position.copy(P.clone().add(inward.clone().multiplyScalar(INSET + 0.2)));
    helix.add(tip);
    glows.push({ m: tip, ph: i * 1.7 });
  });

  /* -------- strand ends: 5' / 3' caps (antiparallel) -------- */
  const ends = [
    {
      tt: 0, phase: 0, sign: 1, id: "end_5_a", name: "5' End - Strand A",
      blurb: "The 5-prime phosphate end. Polymerases can never extend this end — synthesis only runs 5-prime to 3-prime, a rule that shapes all of replication.",
    },
    {
      tt: 0, phase: PHASE_B, sign: -1, id: "end_3_b", name: "3' End - Strand B",
      blurb: "The 3-prime hydroxyl end of strand B — a growing tip where DNA polymerase can bolt on the next nucleotide.",
    },
    {
      tt: 1, phase: 0, sign: 1, id: "end_3_a", name: "3' End - Strand A",
      blurb: "Strand A's 3-prime end, up on the fork arm. Because the strands are antiparallel, each end of the molecule shows one 5-prime and one 3-prime.",
    },
    {
      tt: 1, phase: PHASE_B, sign: -1, id: "end_5_b", name: "5' End - Strand B",
      blurb: "Strand B's 5-prime end. During replication this arm becomes the lagging strand, copied backwards in short Okazaki fragments.",
    },
  ];
  for (const e of ends) {
    const P = strandPos(e.tt, e.phase, e.sign);
    helix.add(part(new THREE.SphereGeometry(0.055, 12, 10), {
      id: e.id, name: e.name, blurb: e.blurb, color: C_HILITE,
      pos: [P.x, P.y, P.z],
      dir: [P.x, e.tt === 0 ? -0.7 : 0.7, P.z],
    }));
  }

  // 5'/3' tags ride with the helix; sprites always face the camera
  const tag = (txt, size, pos) => {
    const s = textSprite(txt, size);
    s.position.set(...pos);
    return s;
  };
  const a0 = strandPos(0, 0, 1);
  const b0 = strandPos(0, PHASE_B, -1);
  helix.add(tag("5'", 0.2, [a0.x * 1.5, a0.y - 0.14, a0.z * 1.5]));
  helix.add(tag("3'", 0.2, [b0.x * 1.5, b0.y - 0.14, b0.z * 1.5]));

  /* ---------------- schematic layer (static) ---------------- */
  g.add(schematicFrame(0.85, 2.2));
  g.add(schematicRing(R + 0.1, Y0 + 0.01)); // helix envelope datum
  g.add(dimensionLine([0.52, -0.55, 0], [0.52, -0.55 + H / TURNS, 0])); // one turn
  g.add(dimensionLine([-R, -1.12, 0], [R, -1.12, 0]));                  // diameter
  g.add(dimensionLine([-0.6, Y0, 0], [-0.6, Y0 + H, 0]));               // full span
  g.add(tag("3.4 nm", 0.18, [0.82, -0.42, 0]));
  g.add(tag("2.0 nm", 0.16, [0.62, -1.1, 0]));
  g.add(tag("REPLICATION FORK", 0.17, [0, 1.32, 0]));

  g.scale.setScalar(1.02);

  let clock = 0;
  return {
    group: g,
    animate(dt, t) {
      const step = typeof dt === "number" && isFinite(dt) ? Math.min(dt, 0.1) : 0.016;
      clock = typeof t === "number" && isFinite(t) ? t : clock + step;
      helix.rotation.y += step * 0.3; // slow, readable rotation
      for (const glow of glows) {
        const v = 0.3 + 2.0 * Math.pow(0.5 + 0.5 * Math.sin(clock * 1.8 + glow.ph), 3);
        boostMat(glow.m, v);
      }
    },
  };
});
