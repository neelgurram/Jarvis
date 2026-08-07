// Carbon-12 atom — Bohr-style schematic. Nucleus of 6 protons + 6 neutrons
// packed on icosahedron vertices, two tilted electron shells (1s² inner,
// 2s² 2p² outer) with electrons orbiting at different speeds, plus a sparse
// probability-cloud point field. Not to scale — a real atom is 99.999% void.
import * as THREE from "three";
import { part, textSprite, schematicFrame, schematicRing, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("atom", "Carbon-12 Atom", () => {
  const g = new THREE.Group();

  // ---- nucleus: 12 nucleons on icosahedron vertices ----
  const nuc = new THREE.Group();
  g.add(nuc);
  const PHI = (1 + Math.sqrt(5)) / 2;
  const RAW = [
    [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
    [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
    [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
  ];
  const protons = [];
  RAW.forEach((v, i) => {
    const p = new THREE.Vector3(v[0], v[1], v[2]).normalize().multiplyScalar(0.17);
    const isProton = i % 2 === 0;
    const m = part(new THREE.SphereGeometry(0.115, 14, 10), {
      id: isProton ? `proton${i / 2 + 1}` : `neutron${(i + 1) / 2}`,
      name: isProton ? "Proton" : "Neutron",
      color: isProton ? 0x7cebff : 0x1fa8c9,
      blurb: isProton
        ? "Positively charged nucleon — six of these are exactly what makes this atom carbon. The strong nuclear force overpowers their mutual repulsion at this range."
        : "Neutral nucleon that spaces the protons apart and glues the core together. Six protons plus six neutrons gives the isotope its name: carbon-12.",
      pos: [p.x, p.y, p.z],
      dir: [p.x, p.y, p.z], // explode: nucleus bursts radially
    });
    if (isProton) protons.push(m);
    nuc.add(m);
  });

  // ---- electron shells: tilted orbit groups with rotating carriers ----
  const carriers = [];
  const makeShell = (radius, tilt, torusOpts, electrons, tagText, speed) => {
    const shell = new THREE.Group();
    shell.rotation.set(tilt[0], tilt[1], tilt[2]);
    g.add(shell);

    shell.add(schematicRing(radius, 0)); // dashed orbit datum

    const torus = part(new THREE.TorusGeometry(radius, 0.012, 6, 48), {
      id: torusOpts.id, name: torusOpts.name, blurb: torusOpts.blurb,
      color: 0x1fa8c9, rot: [Math.PI / 2, 0, 0], dir: torusOpts.dir,
    });
    shell.add(torus);

    const carrier = new THREE.Group();
    carrier.rotation.y = torusOpts.phase || 0;
    shell.add(carrier);
    electrons.forEach((e, i) => {
      const a = (i / electrons.length) * Math.PI * 2;
      const m = part(new THREE.SphereGeometry(0.045, 10, 8), {
        id: e.id, name: e.name, blurb: e.blurb, color: 0x7cebff,
        pos: [Math.cos(a) * radius, 0, Math.sin(a) * radius],
        dir: [Math.cos(a), 0, Math.sin(a)], // explode outward along the orbit plane
      });
      carrier.add(m);
    });
    carriers.push({ carrier, speed });

    const tag = textSprite(tagText, 0.18);
    tag.position.set(radius + 0.22, 0.12, 0);
    shell.add(tag);
    return shell;
  };

  const s1 = makeShell(
    0.55, [0.55, 0, 0.25],
    {
      id: "kshell", name: "K Shell (1s)", dir: [0, 1, 0], phase: 0.7,
      blurb: "The innermost shell holds a maximum of two electrons. In carbon it is completely full, forming an inert core that never takes part in chemistry.",
    },
    [
      { id: "e1s_1", name: "1s Electron", blurb: "Innermost electron, bound tightest to the nucleus. Prying a 1s electron loose takes over forty times the energy of removing a valence electron." },
      { id: "e1s_2", name: "1s Electron", blurb: "Second electron of the 1s pair. The two share an orbital with opposite spins — the Pauli exclusion principle at work." },
    ],
    "1s2", 2.3
  );
  const s2 = makeShell(
    1.0, [-0.5, 0.6, -0.35],
    {
      id: "lshell", name: "L Shell (2s 2p)", dir: [0, -1, 0], phase: 2.1,
      blurb: "Carbon's outer shell holds four electrons of a possible eight — exactly half full. That half-filled shell is why carbon bonds so readily in every direction.",
    },
    [
      { id: "e2s_1", name: "2s Electron", blurb: "Outer-shell electron in the spherical 2s orbital. In real bonding it hybridizes with the p orbitals to give carbon four equal bonds." },
      { id: "e2p_1", name: "2p Electron", blurb: "Valence electron in a dumbbell-shaped p orbital. Carbon's four outer electrons let it build chains, rings, diamonds — and life." },
      { id: "e2s_2", name: "2s Electron", blurb: "Second 2s electron. Promoting one of this pair into an empty p orbital costs energy, but the four bonds it enables pay it back with interest." },
      { id: "e2p_2", name: "2p Electron", blurb: "Second p electron. Two half-filled p orbitals plus hybridization give carbon its famous tetrahedral geometry." },
    ],
    "2s2 2p2", 1.05
  );
  // shell-radius dimension spans, drawn in each shell's own orbit plane
  s1.add(dimensionLine([0.26, 0, 0], [0.55, 0, 0]));
  s2.add(dimensionLine([-0.26, 0, 0], [-1.0, 0, 0]));

  // ---- sparse probability cloud (decorative points around each shell) ----
  const pts = [];
  const scatter = (n, r) => {
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const rr = r * (1 + (Math.random() - 0.5) * 0.28);
      pts.push(s * Math.cos(th) * rr, u * rr, s * Math.sin(th) * rr);
    }
  };
  scatter(80, 0.55);
  scatter(160, 1.0);
  const cloudGeo = new THREE.BufferGeometry();
  cloudGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  g.add(new THREE.Points(cloudGeo, new THREE.PointsMaterial({
    color: 0x1fa8c9, size: 0.016, transparent: true, opacity: 0.3,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  })));

  // ---- schematic layer ----
  g.add(schematicFrame(1.3, 2.5));
  g.add(dimensionLine([-1.0, -1.28, 0], [1.0, -1.28, 0])); // outer-shell diameter
  const tagName = textSprite("C-12", 0.24);
  tagName.position.set(0, 1.4, 0);
  g.add(tagName);
  const tagZ = textSprite("Z=6  A=12", 0.16);
  tagZ.position.set(0, -1.05, 0);
  g.add(tagZ);

  g.scale.setScalar(1.02);

  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0;
      const tt = Number.isFinite(t) ? t : 0;
      // electrons orbit — inner shell fast, outer shell slower
      for (const c of carriers) c.carrier.rotation.y += d * c.speed;
      // nucleus slowly rotates and breathes
      nuc.rotation.y += d * 0.5;
      nuc.rotation.x += d * 0.13;
      nuc.scale.setScalar(1 + Math.sin(tt * 2.8) * 0.035);
      // gentle charge shimmer on the protons
      protons.forEach((p, i) => {
        if (p.material?.uniforms?.uBoost)
          p.material.uniforms.uBoost.value = 0.12 + Math.sin(tt * 2.2 + i * 1.1) * 0.12;
      });
    },
  };
});
