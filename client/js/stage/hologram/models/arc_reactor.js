// Arc Reactor Mark I — the showpiece. Built face-on along the Z axis:
// palladium core torus pulsing amber-white, ten wound induction coils on a
// slowly indexing ring, a magnetic rotor counter-rotating against them, three
// concentric casing rings with a sixteen-bolt seal, ten radial struts, wire
// loops, mounting lugs, vacuum housing and a glass emitter face. Explode
// peels the layers apart axially — face forward, casings and housing aft.
import * as THREE from "three";
import { part, textSprite, schematicFrame, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("arc_reactor", "Arc Reactor", () => {
  const g = new THREE.Group();
  const rct = new THREE.Group(); // the reactor assembly, tilted back on display
  rct.rotation.x = -0.38;
  g.add(rct);

  // ---- reaction core (amber = the only hot thing in the room) ----
  const plasma = part(new THREE.CylinderGeometry(0.075, 0.075, 0.12, 16), {
    id: "plasma", name: "Plasma Channel", color: 0xffb84d,
    pos: [0, 0, 0.02], rot: [Math.PI / 2, 0, 0], dir: [0, 0, 1],
    blurb: "The reaction volume itself — palladium-catalyzed plasma held mid-air by magnetic fields. Nothing physical touches it while it burns.",
  });
  rct.add(plasma);

  const core = part(new THREE.TorusGeometry(0.17, 0.05, 10, 36), {
    id: "core", name: "Palladium Core", color: 0xffb84d,
    pos: [0, 0, 0.02], dir: [0, 0, 1],
    blurb: "Palladium lattice ring that seeds and sustains the reaction. It slowly poisons with use — the reason a Mark I core has a service life, not a warranty.",
  });
  rct.add(core);

  // ---- ten induction coils on an indexing ring, wound-coil look via mini tori ----
  const coilRing = new THREE.Group();
  rct.add(coilRing);
  const miniTorusGeo = new THREE.TorusGeometry(0.055, 0.011, 5, 12);
  const wireGeoA = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.07, 0.04, 0.02),
    new THREE.Vector3(0.2, 0.1, 0.1),
    new THREE.Vector3(0.34, 0.17, 0.03),
  ]), 10, 0.009, 5, false);
  const wireGeoB = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.07, -0.04, 0.02),
    new THREE.Vector3(0.2, -0.1, 0.1),
    new THREE.Vector3(0.34, -0.17, 0.03),
  ]), 10, 0.009, 5, false);

  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    const coil = part(new THREE.CylinderGeometry(0.045, 0.045, 0.2, 12), {
      id: `coil${i + 1}`, name: "Induction Coil", color: 0x4de8ff,
      pos: [c * 0.44, s * 0.44, 0.02], rot: [0, 0, a],
      dir: [c, s, 0.55], // explode: coils fan outward and forward
      blurb: "One of ten copper-wound electromagnets. Fired in sequence, they squeeze and steer the plasma torus while tapping its energy inductively.",
    });
    // winding turns
    for (let k = 0; k < 4; k++) {
      const turn = new THREE.Mesh(miniTorusGeo, coil.material);
      turn.position.y = -0.066 + k * 0.044;
      turn.rotation.x = Math.PI / 2;
      coil.add(turn);
    }
    // feed wires looping out to the inner casing (in coil-local space: +X is radial)
    coil.add(new THREE.Mesh(wireGeoA, coil.material));
    coil.add(new THREE.Mesh(wireGeoB, coil.material));
    coilRing.add(coil);
  }

  // ---- magnetic rotor — counter-rotates against the coil ring ----
  const rotor = part(new THREE.TorusGeometry(0.6, 0.022, 8, 48), {
    id: "rotor", name: "Magnetic Rotor", color: 0x7cebff,
    pos: [0, 0, 0.07], dir: [0, 0, 1],
    blurb: "Counter-rotating field ring. Spinning opposite the coil sequence doubles the relative field speed without doubling the power draw.",
  });
  const hub = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.014, 6, 32), rotor.material);
  rotor.add(hub);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.014), rotor.material);
    spoke.position.set(Math.cos(a) * 0.4, Math.sin(a) * 0.4, 0);
    spoke.rotation.z = a;
    rotor.add(spoke);
  }
  rct.add(rotor);

  // ---- three concentric casing rings, stepping aft ----
  const casings = [
    { id: "casing_inner", name: "Inner Casing Ring", r: 0.78, tube: 0.035, z: -0.02, color: 0x1fa8c9,
      blurb: "First containment boundary. Absorbs stray field flux and reflects radiated heat back onto the core." },
    { id: "casing_mid", name: "Mid Casing Ring", r: 0.92, tube: 0.042, z: -0.07, color: 0x4de8ff,
      blurb: "Structural backbone of the reactor. Every strut, lug and coil mount ultimately carries its load into this ring." },
    { id: "casing_outer", name: "Outer Casing Ring", r: 1.06, tube: 0.05, z: -0.12, color: 0x1fa8c9,
      blurb: "Armored outer boundary sealed by a sixteen-bolt circle. Rated to contain a full magnetic quench." },
  ];
  let outerCasing = null;
  for (const cdef of casings) {
    const ring = part(new THREE.TorusGeometry(cdef.r, cdef.tube, 8, 48), {
      id: cdef.id, name: cdef.name, color: cdef.color,
      pos: [0, 0, cdef.z], dir: [0, 0, -1], // explode: casings peel aft
      blurb: cdef.blurb,
    });
    rct.add(ring);
    if (cdef.id === "casing_outer") outerCasing = ring;
  }
  // bolt circle studding the outer casing face
  if (outerCasing) {
    const boltGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.045, 6);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const bolt = new THREE.Mesh(boltGeo, outerCasing.material);
      bolt.position.set(Math.cos(a) * 1.06, Math.sin(a) * 1.06, 0.05);
      bolt.rotation.x = Math.PI / 2;
      outerCasing.add(bolt);
    }
  }

  // ---- ten radial support struts tying coils to the outer casing ----
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 10; // offset between coils
    const c = Math.cos(a), s = Math.sin(a);
    rct.add(part(new THREE.BoxGeometry(0.5, 0.04, 0.03), {
      id: `strut${i + 1}`, name: "Support Strut", color: 0x1fa8c9,
      pos: [c * 0.82, s * 0.82, -0.09], rot: [0, 0, a],
      dir: [c, s, -0.3], // explode: starburst outward, slightly aft
      blurb: "One of ten radial ribs tying the coil assembly to the outer casing — each machined from a single titanium billet to kill resonance.",
    }));
  }

  // ---- vacuum housing (aft shell) and glass emitter face (forward) ----
  rct.add(part(new THREE.CylinderGeometry(1.0, 1.06, 0.06, 24, 1, true), {
    id: "housing", name: "Vacuum Housing", color: 0x1fa8c9,
    pos: [0, 0, -0.18], rot: [Math.PI / 2, 0, 0], dir: [0, 0, -1],
    blurb: "Rear shell holding hard vacuum around the reaction. No air means no convective losses — and no oxidation eating the palladium.",
  }));
  rct.add(part(new THREE.CylinderGeometry(0.72, 0.72, 0.016, 24), {
    id: "glass_face", name: "Glass Emitter Face", color: 0x7cebff,
    pos: [0, 0, 0.16], rot: [Math.PI / 2, 0, 0], dir: [0, 0, 1],
    blurb: "Transparent forward plate that seals the vacuum. The iconic glow shining through it is waste light — the real output leaves by wire.",
  }));

  // ---- four mounting lugs on the rim ----
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i / 4) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    rct.add(part(new THREE.BoxGeometry(0.14, 0.11, 0.1), {
      id: `lug${i + 1}`, name: "Mounting Lug", color: 0x1fa8c9,
      pos: [c * 1.16, s * 1.16, -0.1], rot: [0, 0, a], dir: [c, s, 0],
      blurb: "Hard point for chest-plate mounting. Designed for quick release — the whole unit swaps out in under a minute.",
    }));
  }

  // ---- schematic layer ----
  rct.add(dimensionLine([-1.06, -1.32, 0], [1.06, -1.32, 0]));   // outer casing Ø
  rct.add(dimensionLine([-0.22, 0.5, 0.05], [0.22, 0.5, 0.05])); // core Ø
  rct.add(dimensionLine([1.32, 0, -0.21], [1.32, 0, 0.17]));     // stack depth
  const tagCore = textSprite("PD CORE", 0.16);
  tagCore.position.set(0.5, 0.4, 0.12);
  rct.add(tagCore);
  const tagRotor = textSprite("ROTOR", 0.16);
  tagRotor.position.set(-0.78, 0.52, 0.1);
  rct.add(tagRotor);

  g.add(schematicFrame(1.3, 2.3));
  const tagMk = textSprite("MK I", 0.26);
  tagMk.position.set(0, 1.38, 0);
  g.add(tagMk);
  const tagOut = textSprite("3 GJ/s", 0.2);
  tagOut.position.set(1.0, -1.05, 0);
  g.add(tagOut);

  g.scale.setScalar(0.9);

  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0;
      const tt = Number.isFinite(t) ? t : 0;
      coilRing.rotation.z += d * 0.35;  // coil ring indexes slowly...
      rotor.rotation.z -= d * 1.15;     // ...rotor spins hard the other way
      // palladium core pulses amber-white; plasma leads it slightly
      if (core.material?.uniforms?.uBoost)
        core.material.uniforms.uBoost.value = 0.45 + Math.sin(tt * 3.3) * 0.35;
      if (plasma.material?.uniforms?.uBoost)
        plasma.material.uniforms.uBoost.value = 0.55 + Math.sin(tt * 3.3 + 0.9) * 0.4;
    },
  };
});
