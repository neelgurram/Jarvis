// Parametric Bohr atom. Builds ANY light element (H..Ca) with the correct
// proton / neutron / electron counts and shell filling, so "show me a hydrogen
// atom" and "show me a carbon atom" are genuinely different structures. Every
// proton, neutron, electron and shell is a selectable part carrying a plural
// GROUP tag ("protons", "electrons", "nucleus"...), so "show me the protons and
// electrons" lights up all of them at once and you can drill deeper from there.
// Not to scale — a real atom is 99.999% void.
import * as THREE from "three";
import { part, textSprite, schematicFrame, schematicRing, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

// name -> { Z: protons, n: neutrons of the common isotope }
const ELEMENTS = {
  hydrogen: { Z: 1, n: 0 }, helium: { Z: 2, n: 2 }, lithium: { Z: 3, n: 4 },
  beryllium: { Z: 4, n: 5 }, boron: { Z: 5, n: 6 }, carbon: { Z: 6, n: 6 },
  nitrogen: { Z: 7, n: 7 }, oxygen: { Z: 8, n: 8 }, fluorine: { Z: 9, n: 10 },
  neon: { Z: 10, n: 10 }, sodium: { Z: 11, n: 12 }, magnesium: { Z: 12, n: 12 },
  aluminum: { Z: 13, n: 14 }, aluminium: { Z: 13, n: 14 }, silicon: { Z: 14, n: 14 },
  phosphorus: { Z: 15, n: 16 }, sulfur: { Z: 16, n: 16 }, sulphur: { Z: 16, n: 16 },
  chlorine: { Z: 17, n: 18 }, argon: { Z: 18, n: 22 }, potassium: { Z: 19, n: 20 },
  calcium: { Z: 20, n: 20 },
};
const SYM = ["", "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne", "Na",
  "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca"];
const NAME = ["", "Hydrogen", "Helium", "Lithium", "Beryllium", "Boron", "Carbon",
  "Nitrogen", "Oxygen", "Fluorine", "Neon", "Sodium", "Magnesium", "Aluminum",
  "Silicon", "Phosphorus", "Sulfur", "Chlorine", "Argon", "Potassium", "Calcium"];
const BY_SYM = {}; SYM.forEach((s, i) => { if (s) BY_SYM[s.toUpperCase()] = i; });
const SHELL_CAP = [2, 8, 8, 18];
const SHELL_TAG = ["K", "L", "M", "N"];

function resolveElement(req) {
  const key = String(req || "").toLowerCase().trim();
  if (ELEMENTS[key]) return ELEMENTS[key].Z;
  if (BY_SYM[key.toUpperCase()]) return BY_SYM[key.toUpperCase()];
  return 6; // default: carbon (the classic teaching atom)
}

function electronShells(Z) {
  const out = [];
  let left = Z;
  for (let i = 0; i < SHELL_CAP.length && left > 0; i++) {
    const c = Math.min(SHELL_CAP[i], left);
    out.push(c);
    left -= c;
  }
  return out;
}

// Fibonacci sphere — evenly packs n nucleons on a shell of `radius`.
function packSphere(n, radius) {
  const pts = [];
  if (n <= 1) { pts.push(new THREE.Vector3(0, 0, 0)); return pts; }
  const off = 2 / n, inc = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = i * off - 1 + off / 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * inc;
    pts.push(new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r).multiplyScalar(radius));
  }
  return pts;
}

registerModel("atom", "Atom", (opts = {}) => {
  const Z = resolveElement(opts.element);
  const N = (ELEMENTS[NAME[Z]?.toLowerCase()] || { n: Z }).n;
  const name = NAME[Z] || "Atom";
  const sym = SYM[Z] || "?";
  const g = new THREE.Group();

  // ---- nucleus: Z protons + N neutrons, interleaved so charge looks mixed ----
  const nuc = new THREE.Group();
  g.add(nuc);
  const nucleons = Z + N;
  const nucR = nucleons <= 1 ? 0 : 0.12 + Math.min(0.18, nucleons * 0.012);
  const pts = packSphere(nucleons, nucR);
  const types = [];
  let p = Z, nn = N;
  while (p > 0 || nn > 0) { if (p-- > 0) types.push("p"); if (nn-- > 0) types.push("n"); }
  const nucleonSize = THREE.MathUtils.clamp(0.14 - nucleons * 0.003, 0.06, 0.12);
  const protons = [];
  let pi = 0, ni = 0;
  pts.forEach((pos, i) => {
    const isP = types[i] === "p";
    const m = part(new THREE.SphereGeometry(nucleonSize, 14, 10), {
      id: isP ? `proton${++pi}` : `neutron${++ni}`,
      name: isP ? "Proton" : "Neutron",
      group: isP ? "protons nucleus nucleon" : "neutrons nucleus nucleon",
      color: isP ? 0x7cebff : 0x1fa8c9,
      blurb: isP
        ? `Positively charged nucleon. Having ${Z} proton${Z > 1 ? "s" : ""} is exactly what makes this atom ${name.toLowerCase()} — its atomic number is Z=${Z}.`
        : `Neutral nucleon binding the core together. ${Z} protons + ${N} neutrons gives a mass number of A=${Z + N}.`,
      pos: [pos.x, pos.y, pos.z],
      dir: nucleons <= 1 ? [0, 1, 0] : [pos.x || 0.01, pos.y, pos.z],
    });
    if (isP) protons.push(m);
    nuc.add(m);
  });

  // ---- electron shells: tilted orbit groups with rotating carriers ----
  const shells = electronShells(Z);
  const carriers = [];
  const baseR = 0.52, gap = 0.4;
  shells.forEach((count, si) => {
    const radius = baseR + si * gap;
    const shell = new THREE.Group();
    shell.rotation.set(0.5 - si * 0.32, si * 0.7, 0.22 - si * 0.22);
    g.add(shell);
    shell.add(schematicRing(radius, 0)); // dashed orbit datum

    shell.add(part(new THREE.TorusGeometry(radius, 0.012, 6, 48), {
      id: `shell_${SHELL_TAG[si].toLowerCase()}`, name: `${SHELL_TAG[si]} Shell`,
      group: "shells shell orbit", color: 0x1fa8c9, rot: [Math.PI / 2, 0, 0],
      dir: [0, si % 2 ? -1 : 1, 0],
      blurb: `Electron shell ${SHELL_TAG[si]} (n=${si + 1}) holds up to ${SHELL_CAP[si]} electrons; here it carries ${count}.`,
    }));

    const carrier = new THREE.Group();
    carrier.rotation.y = si * 0.8;
    shell.add(carrier);
    const valence = si === shells.length - 1;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      carrier.add(part(new THREE.SphereGeometry(0.045, 10, 8), {
        id: `e_${SHELL_TAG[si].toLowerCase()}_${i + 1}`,
        name: valence ? "Valence Electron" : `${SHELL_TAG[si]}-shell Electron`,
        group: valence ? "electrons valence" : "electrons",
        color: 0x7cebff,
        blurb: valence
          ? "Outer-shell (valence) electron — these are the electrons that form chemical bonds and drive this atom's chemistry."
          : `Inner electron bound in the ${SHELL_TAG[si]} shell, held tightly by the nucleus.`,
        pos: [Math.cos(a) * radius, 0, Math.sin(a) * radius],
        dir: [Math.cos(a), 0, Math.sin(a)],
      }));
    }
    carriers.push({ carrier, speed: 2.4 - si * 0.5 });

    const tag = textSprite(`${SHELL_TAG[si]}: ${count}e`, 0.16);
    tag.position.set(radius + 0.2, 0.12, 0);
    shell.add(tag);
  });

  // ---- sparse probability cloud (decorative) ----
  const cloud = [];
  const scatter = (n, r) => {
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const rr = r * (1 + (Math.random() - 0.5) * 0.28);
      cloud.push(s * Math.cos(th) * rr, u * rr, s * Math.sin(th) * rr);
    }
  };
  shells.forEach((_, si) => scatter(60 + si * 40, baseR + si * gap));
  const cloudGeo = new THREE.BufferGeometry();
  cloudGeo.setAttribute("position", new THREE.Float32BufferAttribute(cloud, 3));
  g.add(new THREE.Points(cloudGeo, new THREE.PointsMaterial({
    color: 0x1fa8c9, size: 0.016, transparent: true, opacity: 0.3,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  })));

  // ---- schematic layer ----
  const outerR = baseR + Math.max(0, shells.length - 1) * gap;
  g.add(schematicFrame(Math.max(1.3, outerR + 0.3), 2.5));
  const tagName = textSprite(sym, 0.26);
  tagName.position.set(0, outerR + 0.42, 0);
  g.add(tagName);
  const tagZ = textSprite(`Z=${Z}  A=${Z + N}`, 0.16);
  tagZ.position.set(0, -(outerR + 0.2), 0);
  g.add(tagZ);
  if (outerR > 0.3) g.add(dimensionLine([-outerR, -(outerR + 0.02), 0], [outerR, -(outerR + 0.02), 0]));

  g.scale.setScalar(1.02);

  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0;
      const tt = Number.isFinite(t) ? t : 0;
      for (const c of carriers) c.carrier.rotation.y += d * c.speed;
      nuc.rotation.y += d * 0.5;
      nuc.rotation.x += d * 0.13;
      nuc.scale.setScalar(1 + Math.sin(tt * 2.8) * 0.035);
      protons.forEach((pr, i) => {
        if (pr.material?.uniforms?.uBoost)
          pr.material.uniforms.uBoost.value = 0.12 + Math.sin(tt * 2.2 + i * 1.1) * 0.12;
      });
    },
  };
});
