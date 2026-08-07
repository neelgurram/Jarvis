// Rocket — two-stage orbital launch vehicle ("Jarvis, show me how a rocket works").
// Stage I: five gimballing engine bells, RP-1 and LOX tank sections with dome
// bulkheads, stowed grid fins and landing legs. Stage II: single vacuum bell +
// tank under a split fairing hiding a satellite. Amber exhaust plume shimmers.
// Explode dirs are staged: Stage I peels downward, Stage II rises, fairing
// halves swing outward, payload lifts free.
import * as THREE from "three";
import { part, textSprite, schematicFrame, schematicRing, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("rocket", "Orbital Launch Vehicle", () => {
  const g = new THREE.Group();
  const inner = new THREE.Group(); // lift the whole stack so the bells sit near the pedestal
  inner.position.y = 0.3;
  g.add(inner);

  /* ---------------- stage I engine cluster ---------------- */
  const bellGeo = new THREE.CylinderGeometry(0.07, 0.17, 0.4, 16, 1, true);
  const bells = [];
  const bellC = part(bellGeo, {
    id: "s1_engine_c", name: "Stage I Engine (Center)",
    blurb: "The center engine of the cluster of five — the last one running on a landing burn, throttled deep to hover-slam the booster.",
    pos: [0, -2.25, 0], dir: [0, -1, 0],
  });
  inner.add(bellC);
  bells.push(bellC);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const b = part(bellGeo, {
      id: `s1_engine_${i + 1}`, name: `Stage I Engine ${i + 1}`,
      blurb: "One of four outer engines. Each bell converts chamber pressure into supersonic exhaust; together they lift the full stack.",
      pos: [Math.cos(a) * 0.28, -2.25, Math.sin(a) * 0.28],
      dir: [Math.cos(a) * 0.55, -1, Math.sin(a) * 0.55],
    });
    inner.add(b);
    bells.push(b);
  }

  const gimbals = part(new THREE.CylinderGeometry(0.05, 0.065, 0.14, 10), {
    id: "gimbals", name: "Engine Gimbal Mounts", color: 0x1fa8c9,
    blurb: "Hydraulic pivots above each bell. Tilting the engines a few degrees vectors the thrust — this is how the rocket steers.",
    pos: [0, -2.0, 0], dir: [0, -1, 0],
  });
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const m = new THREE.Mesh(gimbals.geometry, gimbals.material);
    m.position.set(Math.cos(a) * 0.28, 0, Math.sin(a) * 0.28);
    gimbals.add(m);
  }
  inner.add(gimbals);

  inner.add(part(new THREE.CylinderGeometry(0.5, 0.52, 0.35, 20, 1, true), {
    id: "thrust_structure", name: "Thrust Structure", color: 0x1fa8c9,
    blurb: "The octaweb skirt that takes the combined thrust of all five engines and spreads it into the tank walls above.",
    pos: [0, -1.98, 0], dir: [0, -1, -0.45],
  }));

  /* ---------------- stage I tanks + dome bulkheads ---------------- */
  const domeGeo = new THREE.SphereGeometry(0.5, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);

  const aftDome = part(domeGeo, {
    id: "s1_aft_dome", name: "Aft Dome Bulkhead",
    blurb: "Pressure-carrying end cap of the fuel tank. Dome shapes hold tank pressure with the least possible metal.",
    pos: [0, -1.8, 0], rot: [Math.PI, 0, 0], dir: [0.45, -1, 0.2],
  });
  aftDome.scale.set(1, 0.5, 1);
  inner.add(aftDome);

  inner.add(part(new THREE.CylinderGeometry(0.5, 0.5, 0.85, 20, 1, true), {
    id: "s1_fuel", name: "Stage I Fuel Tank (RP-1)",
    blurb: "Refined kerosene, dense and storable. Sits below the oxygen so the heavier LOX feed line can run straight down its core.",
    pos: [0, -1.35, 0], dir: [-0.45, -1, 0.15],
  }));

  const commonDome = part(domeGeo, {
    id: "s1_common_dome", name: "Common Bulkhead", color: 0x1fa8c9,
    blurb: "A single shared dome separating the two propellants — saving the length and mass of an entire extra tank end.",
    pos: [0, -0.9, 0], dir: [0.25, -1, -0.4],
  });
  commonDome.scale.set(1, 0.45, 1);
  inner.add(commonDome);

  inner.add(part(new THREE.CylinderGeometry(0.5, 0.5, 1.1, 20, 1, true), {
    id: "s1_lox", name: "Stage I LOX Tank",
    blurb: "Liquid oxygen at -183 degrees C — the bulk of the rocket's mass. Roughly two tonnes of oxidizer burn for every tonne of fuel.",
    pos: [0, -0.3, 0], dir: [0.35, -0.9, -0.2],
  }));

  const fwdDome = part(domeGeo, {
    id: "s1_fwd_dome", name: "Stage I Forward Dome",
    blurb: "Tops off the LOX tank and carries the interstage loads down into the tank barrel during max aerodynamic pressure.",
    pos: [0, 0.25, 0], dir: [-0.3, -0.8, 0.3],
  });
  fwdDome.scale.set(1, 0.45, 1);
  inner.add(fwdDome);

  /* ---------------- stage I aero + recovery hardware ---------------- */
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const fin = part(new THREE.BoxGeometry(0.05, 0.34, 0.28), {
      id: `grid_fin_${i + 1}`, name: `Grid Fin ${i + 1} (stowed)`,
      blurb: "Waffle-pattern control surface, folded flat for ascent. On the way back down it steers the booster through hypersonic air.",
      pos: [Math.cos(a) * 0.55, 0.32, Math.sin(a) * 0.55],
      rot: [0, -a, 0], dir: [Math.cos(a), 0.35, Math.sin(a)],
    });
    for (const rx of [0.7, -0.7]) { // lattice cross-bars — decorative
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.32, 0.02), fin.material);
      bar.rotation.x = rx;
      fin.add(bar);
    }
    inner.add(fin);
  }
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const leg = part(new THREE.BoxGeometry(0.07, 1.3, 0.05), {
      id: `landing_leg_${i + 1}`, name: `Landing Leg ${i + 1} (folded)`,
      blurb: "Carbon-fiber leg riding flush against the tank wall. It deploys seconds before touchdown to quadruple the booster's stance.",
      pos: [Math.cos(a) * 0.545, -1.45, Math.sin(a) * 0.545],
      rot: [0, -a, 0], dir: [Math.cos(a), -0.25, Math.sin(a)],
    });
    const hinge = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.08), leg.material);
    hinge.position.y = 0.62;
    leg.add(hinge);
    inner.add(leg);
  }

  /* ---------------- interstage + stage II ---------------- */
  inner.add(part(new THREE.CylinderGeometry(0.5, 0.5, 0.38, 20, 1, true), {
    id: "interstage", name: "Interstage Ring", color: 0x1fa8c9,
    blurb: "Hollow collar joining the stages and sheltering the vacuum bell. Pneumatic pushers separate the stack cleanly here.",
    pos: [0, 0.45, 0], dir: [0, 1, 0.4],
  }));

  inner.add(part(new THREE.CylinderGeometry(0.06, 0.24, 0.42, 16, 1, true), {
    id: "s2_engine", name: "Stage II Vacuum Engine",
    blurb: "One engine with a huge bell — in vacuum the exhaust can expand much further, squeezing extra velocity from the same propellant.",
    pos: [0, 0.84, 0], dir: [0, 1, -0.35],
  }));

  inner.add(part(new THREE.CylinderGeometry(0.42, 0.42, 0.85, 20, 1, true), {
    id: "s2_tank", name: "Stage II Tank Section",
    blurb: "A compact tank set: the upper stage does most of the accelerating to orbital speed, but starts high and light.",
    pos: [0, 1.44, 0], dir: [0, 1, 0],
  }));

  const s2DomeGeo = new THREE.SphereGeometry(0.42, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2);
  const s2Dome = part(s2DomeGeo, {
    id: "s2_fwd_dome", name: "Stage II Forward Dome",
    blurb: "Caps the upper-stage tank and carries the payload adapter — every gram of satellite rides through this dome.",
    pos: [0, 1.86, 0], dir: [0.3, 1, 0],
  });
  s2Dome.scale.set(1, 0.45, 1);
  inner.add(s2Dome);

  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const pod = part(new THREE.BoxGeometry(0.09, 0.12, 0.09), {
      id: `rcs_${i + 1}`, name: `RCS Thruster Pod ${i + 1}`,
      blurb: "Cold-gas jets for attitude control once the main engine is silent — orienting the stage for payload release.",
      pos: [Math.cos(a) * 0.43, 1.72, Math.sin(a) * 0.43],
      rot: [0, -a, 0], dir: [Math.cos(a), 0.45, Math.sin(a)],
    });
    for (const dz of [0.055, -0.055]) {
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.022, 0.04, 8), pod.material);
      nozzle.rotation.x = dz > 0 ? Math.PI / 2 : -Math.PI / 2;
      nozzle.position.set(0.02, 0, dz);
      pod.add(nozzle);
    }
    inner.add(pod);
  }

  /* ---------------- payload fairing (split halves) + satellite ---------------- */
  function fairingHalf(sign, id, name) {
    const start = sign > 0 ? -Math.PI / 2 : Math.PI / 2; // +Z half vs -Z half
    const p = part(new THREE.CylinderGeometry(0.45, 0.45, 0.45, 16, 1, true, start, Math.PI), {
      id, name,
      blurb: "One of two clamshell halves shielding the payload through the atmosphere, then jettisoned outward the moment drag is gone.",
      pos: [0, 2.12, 0], dir: [0, 0.25, sign],
    });
    const cone = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.45, 0.55, 16, 1, true, start, Math.PI),
      p.material
    );
    cone.position.y = 0.5;
    p.add(cone);
    return p;
  }
  inner.add(fairingHalf(1, "fairing_a", "Payload Fairing (Half A)"));
  inner.add(fairingHalf(-1, "fairing_b", "Payload Fairing (Half B)"));

  const sat = part(new THREE.BoxGeometry(0.2, 0.3, 0.2), {
    id: "payload", name: "Payload Satellite", color: 0x7cebff,
    blurb: "The entire reason the vehicle exists: a few hundred kilograms of spacecraft delivered by thousands of tonnes of machine.",
    pos: [0, 2.2, 0], dir: [0, 1, 0],
  });
  const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.02, 0.035, 12), sat.material);
  dish.position.y = 0.18;
  sat.add(dish);
  inner.add(sat);

  for (const sign of [1, -1]) {
    inner.add(part(new THREE.BoxGeometry(0.02, 0.28, 0.16), {
      id: `solar_${sign > 0 ? "a" : "b"}`, name: "Solar Array (stowed)",
      blurb: "Folded flat against the bus for launch. Once in orbit it unfolds to several times the satellite's own width.",
      pos: [sign * 0.125, 2.2, 0], dir: [sign, 0.5, 0],
    }));
  }

  /* ---------------- exhaust plume — decorative, amber, non-selectable ---------------- */
  const plume = part(new THREE.CylinderGeometry(0.16, 0.36, 0.85, 16, 1, true), {
    color: 0xffb84d, pos: [0, -2.85, 0],
  });
  plume.userData.part = null; // decorative: not selectable, ignored by explode
  inner.add(plume);

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.1, 4.2));
  inner.add(schematicRing(0.62, 1.9));    // fairing separation plane
  inner.add(schematicRing(0.75, -2.46));  // engine cluster datum
  inner.add(dimensionLine([-0.95, -2.45, 0], [-0.95, 2.9, 0]));  // overall height
  inner.add(dimensionLine([-0.5, -2.62, 0], [0.5, -2.62, 0]));   // core diameter
  inner.add(dimensionLine([0.8, -2.15, 0], [0.8, 0.64, 0]));     // stage I span
  inner.add(dimensionLine([0.8, 0.64, 0], [0.8, 1.9, 0]));       // stage II span

  const tags = [
    [textSprite("STAGE I", 0.44), [1.22, -0.75, 0]],
    [textSprite("STAGE II", 0.44), [1.28, 1.27, 0]],
    [textSprite("PAYLOAD", 0.4), [1.0, 2.45, 0]],
    [textSprite("RP-1", 0.34), [0, -1.35, 0.64]],
    [textSprite("LOX", 0.34), [0, -0.3, 0.64]],
  ];
  for (const [s, p] of tags) { s.position.set(...p); inner.add(s); }

  g.scale.setScalar(0.5);

  /* ---------------- animation: gimbal jitter + plume shimmer ---------------- */
  let clock = 0;
  return {
    group: g,
    animate(dt) {
      const step = Math.min(dt || 0.016, 0.1);
      clock += step;
      for (let i = 0; i < bells.length; i++) { // thrust-vector micro-corrections
        bells[i].rotation.x = Math.sin(clock * 2.1 + i * 1.7) * 0.04;
        bells[i].rotation.z = Math.cos(clock * 1.7 + i * 1.3) * 0.04;
      }
      const u = plume.material?.uniforms?.uBoost;
      if (u) u.value = 0.35 + Math.sin(clock * 9.1) * 0.18 + Math.sin(clock * 23.7) * 0.08;
      plume.scale.y = 1 + Math.sin(clock * 11.3) * 0.05;
    },
  };
});
