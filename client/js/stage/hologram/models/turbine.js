// TURBINE — a high-bypass turbofan engine as a 3D engineering schematic.
// Axis along Z, intake at +Z. Twin spools: fan + LP compressor + LP turbine
// spin together; the HP compressor/turbine pack counter-rotates faster.
// 23 selectable parts, ~130 twisted blades, amber only where the gas is hot.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("turbine", "Turbofan Engine", () => {
  const g = new THREE.Group();

  /* Bladed rotor: group at z spins about the engine axis; the hub is the
     selectable part, blades are decorative children sharing its material. */
  function rotor(opts) {
    const grp = new THREE.Group();
    grp.position.z = opts.z;
    const hubGeo = opts.open
      ? new THREE.CylinderGeometry(opts.hubR, opts.hubR, opts.hubL, 16, 1, true)
      : new THREE.CylinderGeometry(opts.hubR, opts.hubR, opts.hubL, 16);
    const hub = part(hubGeo, {
      id: opts.id, name: opts.name, blurb: opts.blurb,
      color: opts.color ?? 0x4de8ff,
      rot: [Math.PI / 2, 0, 0], dir: opts.dir ?? [0, 0, 1],
    });
    const bladeGeo = new THREE.BoxGeometry(0.016, opts.chord, opts.len);
    bladeGeo.rotateZ(opts.twist);                        // aerodynamic twist
    bladeGeo.translate(0, 0, opts.hubR + opts.len / 2 - 0.02);
    for (let b = 0; b < opts.blades; b++) {
      const blade = new THREE.Mesh(bladeGeo, hub.material);
      blade.rotation.y = (b / opts.blades) * Math.PI * 2;
      hub.add(blade);
    }
    grp.add(hub);
    g.add(grp);
    return grp;
  }

  /* ---------------- fan module (LP spool, +z end) ---------------- */
  const fan = rotor({
    id: "fan", name: "Fan Disc", z: 0.85,
    hubR: 0.15, hubL: 0.14, blades: 18, len: 0.46, chord: 0.16, twist: 0.6,
    color: 0x7cebff, dir: [0, 0, 1],
    blurb: "Fan disc — 18 wide-chord twisted blades. Produces ~80% of total thrust by accelerating bypass air that never touches the core.",
  });
  const spinner = part(new THREE.ConeGeometry(0.15, 0.3, 16), {
    id: "spinner", name: "Spinner Cone", color: 0x7cebff,
    blurb: "Spinner cone. Guides intake air smoothly into the blade roots; its painted spiral shows ground crew the fan is turning.",
    pos: [0, 0, 0.24], rot: [Math.PI / 2, 0, 0], dir: [0, 0, 1],
  });
  fan.add(spinner);

  rotor({
    id: "ogv", name: "Outlet Guide Vanes", z: 0.55,
    hubR: 0.32, hubL: 0.06, blades: 12, len: 0.3, chord: 0.1, twist: 0.12,
    color: 0x1fa8c9, open: true, dir: [0, 0.8, 0.6],
    blurb: "Outlet guide vanes. Static aerofoils that de-swirl the fan's bypass stream, recovering rotation energy as straight-line thrust.",
  });

  /* ---------------- compressor stages ---------------- */
  const lpSpool = [fan];
  const hpSpool = [];
  [[1, 0.42, 0.26], [2, 0.28, 0.24]].forEach(([n, z, len]) => {
    lpSpool.push(rotor({
      id: `lpc${n}`, name: `LP Compressor Stage ${n}`, z,
      hubR: 0.12, hubL: 0.1, blades: 14, len, chord: 0.08, twist: 0.45,
      dir: [0, 0, 1],
      blurb: "Low-pressure compressor stage. The first squeeze of the core stream, spinning on the same shaft as the fan.",
    }));
  });
  [[1, 0.1, 0.17], [2, -0.04, 0.15], [3, -0.18, 0.13]].forEach(([n, z, len]) => {
    hpSpool.push(rotor({
      id: `hpc${n}`, name: `HP Compressor Stage ${n}`, z,
      hubR: 0.11, hubL: 0.09, blades: 16, len, chord: 0.07, twist: 0.5,
      dir: [0, 0, 1],
      blurb: "High-pressure compressor stage. Each row adds pressure — by the last stage the air is squeezed ~40:1 and hot enough to glow.",
    }));
  });

  /* ---------------- combustor + fuel injectors (hot: amber) ------------- */
  g.add(part(new THREE.TorusGeometry(0.25, 0.085, 12, 36), {
    id: "combustor", name: "Combustion Chamber", color: 0xffb84d,
    blurb: "Annular combustion chamber. Fuel burns continuously at ~2000 °C — hotter than the melting point of the walls that contain it.",
    pos: [0, 0, -0.36], dir: [0, 1, 0],
  }));
  const glowMat = holoSurface(0xffb84d); // hot-section shimmer, animated below
  const flame = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.05, 8, 24), glowMat);
  flame.position.set(0, 0, -0.36);
  g.add(flame);

  const injGeo = new THREE.CylinderGeometry(0.02, 0.035, 0.18, 8);
  injGeo.rotateX(Math.PI / 2); // nozzle points aft, into the combustor
  const injector = part(injGeo, {
    id: "injectors", name: "Fuel Injector Ring", color: 0x1fa8c9,
    blurb: "Fuel injector ring. Eight nozzles atomise kerosene into the swirling primary zone for stable, complete combustion.",
    pos: [0, 0.25, -0.2], dir: [0, 0.85, 0.5],
  });
  for (let i = 1; i < 8; i++) {
    const a = i * (Math.PI / 4) + Math.PI / 2;
    const m = new THREE.Mesh(injGeo, injector.material);
    m.position.set(Math.cos(a) * 0.25, Math.sin(a) * 0.25 - 0.25, 0);
    injector.add(m);
  }
  g.add(injector);

  /* ---------------- turbine stages ---------------- */
  hpSpool.push(rotor({
    id: "hpt", name: "HP Turbine", z: -0.52,
    hubR: 0.13, hubL: 0.1, blades: 14, len: 0.16, chord: 0.09, twist: 0.5,
    color: 0x7cebff, dir: [0, 0, -1],
    blurb: "High-pressure turbine. Single-crystal blades harvest energy from the combustion gas to drive the HP compressor upstream.",
  }));
  [[1, -0.68, 0.2], [2, -0.84, 0.24]].forEach(([n, z, len]) => {
    lpSpool.push(rotor({
      id: `lpt${n}`, name: `LP Turbine Stage ${n}`, z,
      hubR: 0.14, hubL: 0.1, blades: 14, len, chord: 0.1, twist: 0.5,
      dir: [0, 0, -1],
      blurb: "Low-pressure turbine stage. Extracts the remaining gas energy to spin the fan through the long LP shaft.",
    }));
  });

  /* ---------------- exhaust (hot: amber) ---------------- */
  g.add(part(new THREE.CylinderGeometry(0.42, 0.3, 0.45, 24, 1, true), {
    id: "nozzle", name: "Exhaust Nozzle", color: 0x1fa8c9,
    blurb: "Converging exhaust nozzle. Accelerates the core gas one last time to complete the thrust equation.",
    pos: [0, 0, -1.02], rot: [Math.PI / 2, 0, 0], dir: [0, 0, -1],
  }));
  g.add(part(new THREE.ConeGeometry(0.15, 0.55, 16), {
    id: "tailcone", name: "Exhaust Cone", color: 0xffb84d,
    blurb: "Exhaust cone. Diffuses the flow leaving the turbine, killing turbulence before the nozzle accelerates it.",
    pos: [0, 0, -0.95], rot: [-Math.PI / 2, 0, 0], dir: [0, -0.25, -1],
  }));
  const plume = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.8, 12), glowMat);
  plume.rotation.x = -Math.PI / 2;
  plume.position.set(0, 0, -1.25);
  g.add(plume);

  /* ---------------- shells, shafts, mounts ---------------- */
  g.add(part(new THREE.CylinderGeometry(0.68, 0.62, 1.55, 24, 1, true), {
    id: "nacelle", name: "Nacelle / Fan Cowl", color: 0x1fa8c9,
    blurb: "Nacelle and fan cowl. Shapes smooth intake airflow and hides an acoustic liner that soaks up fan noise.",
    pos: [0, 0, 0.35], rot: [Math.PI / 2, 0, 0], dir: [0, 1, 0.3],
  }));
  g.add(part(new THREE.TorusGeometry(0.66, 0.045, 10, 36), {
    id: "inlet", name: "Inlet Lip", color: 0x1fa8c9,
    blurb: "Inlet lip. A heated ring that keeps intake air attached — and ice from forming — at every angle of attack.",
    pos: [0, 0, 1.12], dir: [0, 0.35, 1],
  }));
  g.add(part(new THREE.CylinderGeometry(0.71, 0.71, 0.3, 24, 1, true), {
    id: "fancase", name: "Fan Containment Case",
    blurb: "Containment case. A Kevlar-wound ring around the fan, built to catch a released blade at full speed.",
    pos: [0, 0, 0.85], rot: [Math.PI / 2, 0, 0], dir: [0, 1, -0.2],
  }));
  g.add(part(new THREE.CylinderGeometry(0.37, 0.3, 1.35, 20, 1, true), {
    id: "corecowl", name: "Core Cowl", color: 0x1fa8c9,
    blurb: "Core cowl. The inner flowpath wall separating the cold bypass stream from the hot core machinery.",
    pos: [0, 0, -0.26], rot: [Math.PI / 2, 0, 0], dir: [0, -1, -0.2],
  }));
  g.add(part(new THREE.CylinderGeometry(0.045, 0.045, 1.95, 12), {
    id: "lpshaft", name: "LP Shaft",
    blurb: "LP shaft. Runs the length of the engine inside the HP spool, tying the fan to the LP turbine at ~3,000 rpm.",
    pos: [0, 0, -0.05], rot: [Math.PI / 2, 0, 0], dir: [0, -1, 0],
  }));
  g.add(part(new THREE.CylinderGeometry(0.075, 0.075, 0.72, 12, 1, true), {
    id: "hpspool", name: "HP Spool",
    blurb: "HP spool. The concentric outer shaft linking HP compressor to HP turbine, counter-rotating at ~15,000 rpm.",
    pos: [0, 0, -0.2], rot: [Math.PI / 2, 0, 0], dir: [0, -0.8, 0.35],
  }));
  g.add(part(new THREE.BoxGeometry(0.14, 0.5, 0.7), {
    id: "pylon", name: "Pylon Mount", color: 0x1fa8c9,
    blurb: "Pylon mount. Transfers every newton of thrust into the wing spar through a handful of shear pins.",
    pos: [0, 0.95, 0.2], dir: [0, 1, 0],
  }));
  g.add(part(new THREE.BoxGeometry(0.34, 0.16, 0.42), {
    id: "gearbox", name: "Accessory Gearbox", color: 0x1fa8c9,
    blurb: "Accessory gearbox. Bleeds a little shaft power to run the fuel pumps, oil pumps and electrical generators.",
    pos: [0, -0.76, 0.35], dir: [0, -1, 0.2],
  }));

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.35, 2.35));
  const fanRing = schematicRing(0.74, 0);
  fanRing.rotation.x = Math.PI / 2;
  fanRing.position.z = 0.85;
  g.add(fanRing);
  g.add(dimensionLine([1.0, -0.72, 0.85], [1.0, 0.72, 0.85]));
  g.add(dimensionLine([0.95, -0.95, 1.24], [0.95, -0.95, -1.3]));
  const labels = [
    ["Ø FAN 2.9 m", 0.18, [1.4, 0, 0.85]],
    ["4.3 m", 0.18, [1.25, -1.08, 0]],
    ["BYPASS 9:1", 0.2, [-1.0, 0.62, 0.62]],
    ["INTAKE", 0.2, [0.5, 0.35, 1.45]],
    ["COMBUSTOR", 0.2, [-0.72, -0.55, -0.36]],
    ["EXHAUST", 0.2, [0.45, -0.4, -1.35]],
  ];
  for (const [text, size, pos] of labels) {
    const s = textSprite(text, size);
    s.position.set(...pos);
    g.add(s);
  }

  g.scale.setScalar(0.95);

  let tt = 0;
  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0.016;
      tt = Number.isFinite(t) ? t : tt + d;
      for (const r of lpSpool) r.rotation.z += d * 6.2;   // N1: fan + LP
      for (const r of hpSpool) r.rotation.z -= d * 11.5;  // N2: counter-rotates
      if (glowMat.uniforms?.uBoost) {
        glowMat.uniforms.uBoost.value =
          0.3 + Math.sin(tt * 4.2) * 0.18 + Math.sin(tt * 9.1) * 0.07;
      }
    },
  };
});
