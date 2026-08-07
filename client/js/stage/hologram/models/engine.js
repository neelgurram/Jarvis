// Engine — inline-4 combustion engine ("Jarvis, show me how an engine works").
// Full rotating assembly: crankshaft + rods + pistons reciprocating at true
// flat-plane phasing (1 & 4 opposite 2 & 3, firing 1-3-4-2), camshaft geared at
// half crank speed through a timing chain, amber exhaust tract, and a schematic
// layer with stroke / bore-pitch dimensions and flow tags.
import * as THREE from "three";
import { part, textSprite, schematicFrame, schematicRing, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("engine", "Inline-4 Engine", () => {
  const g = new THREE.Group();

  const BORE = [-0.825, -0.275, 0.275, 0.825]; // cylinder centerlines along X
  const PHASE = [0, Math.PI, Math.PI, 0];      // flat-plane crank: 1&4 vs 2&3
  const CRANK_Y = -0.55, THROW = 0.16, ROD = 0.5;

  /* ---------------- static structure ---------------- */
  g.add(part(new THREE.BoxGeometry(2.35, 1.05, 0.85), {
    id: "block", name: "Engine Block", color: 0x1fa8c9,
    blurb: "Cast structural core of the engine. It carries the four bores, the coolant jacket and the main crank bearings, and reacts every combustion load.",
    pos: [0, -0.2, 0], dir: [0, 0, -1],
  }));
  g.add(part(new THREE.BoxGeometry(2.35, 0.32, 0.78), {
    id: "head", name: "Cylinder Head",
    blurb: "Caps the four cylinders and carries the entire valvetrain. Its port and chamber shapes decide how well the engine breathes.",
    pos: [0, 0.5, 0], dir: [0, 1, 0.4],
  }));
  g.add(part(new THREE.BoxGeometry(2.15, 0.16, 0.55), {
    id: "valve_cover", name: "Valve Cover", color: 0x1fa8c9,
    blurb: "Seals the camshaft and valve gear, and the oil mist that lubricates them, away from the outside world.",
    pos: [0, 0.75, 0], dir: [0, 1, 0],
  }));
  g.add(part(new THREE.BoxGeometry(2.1, 0.32, 0.7), {
    id: "oil_pan", name: "Oil Pan", color: 0x1fa8c9,
    blurb: "Sump under the crankcase. Oil drains back here, is picked up by the pump, and is fed to every bearing surface again.",
    pos: [0, -0.95, 0], dir: [0, -0.6, 0.8],
  }));

  /* ------------- cylinders (translucent liners) ------------- */
  const linerGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.66, 20, 1, true);
  for (let i = 0; i < 4; i++) {
    g.add(part(linerGeo, {
      id: `cyl${i + 1}`, name: `Cylinder ${i + 1} Liner`, color: 0x1fa8c9,
      blurb: "Hardened bore the piston runs in, honed to a fine crosshatch so the rings seal yet still hold an oil film.",
      pos: [BORE[i], 0.02, 0], dir: [0, 0.55, 1],
    }));
  }

  /* ------------- pistons + connecting rods (reciprocating) ------------- */
  const carriers = [], rods = [];
  const ringGeo = new THREE.TorusGeometry(0.157, 0.007, 6, 24);
  for (let i = 0; i < 4; i++) {
    const carrier = new THREE.Group(); // animated in Y; parts inside stay explode-safe
    carrier.position.set(BORE[i], 0, 0);

    const piston = part(new THREE.CylinderGeometry(0.155, 0.155, 0.2, 20), {
      id: `piston${i + 1}`, name: `Piston ${i + 1}`, color: 0x7cebff,
      blurb: "Compresses the charge and takes the combustion blow. Pistons 1 and 4 move together, opposite 2 and 3, so the crank stays balanced.",
      pos: [0, 0.1, 0], dir: [0, 1, 0],
    });
    for (const ry of [0.06, 0.025]) { // ring grooves — decorative
      const ring = new THREE.Mesh(ringGeo, piston.material);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = ry;
      piston.add(ring);
    }

    const rodGeo = new THREE.BoxGeometry(0.07, ROD, 0.09);
    rodGeo.translate(0, -ROD / 2, 0); // pivot at the piston pin
    const rod = part(rodGeo, {
      id: `rod${i + 1}`, name: `Connecting Rod ${i + 1}`,
      blurb: "Turns the piston's straight thrust into rotation at the crank pin. Loaded in tension and compression thousands of times a minute.",
      pos: [0, 0, 0], dir: [0, 0.35, 1],
    });
    const bigEnd = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.11, 12), rod.material);
    bigEnd.rotation.z = Math.PI / 2;
    bigEnd.position.y = -ROD;
    rod.add(bigEnd);

    carrier.add(piston, rod);
    g.add(carrier);
    carriers.push(carrier);
    rods.push(rod);
  }

  /* ------------- crankshaft (rotating, with webs + counterweights) ------------- */
  const crank = part(new THREE.CylinderGeometry(0.07, 0.07, 2.5, 14), {
    id: "crankshaft", name: "Crankshaft",
    blurb: "Offset crank pins convert linear piston thrust into torque. The counterweights opposite each pin cancel the shaking forces.",
    pos: [0, CRANK_Y, 0], rot: [0, 0, Math.PI / 2], dir: [0, -1, 0.45],
  });
  // In the crank's local frame the shaft axis is +Y and local Y maps to world -X.
  for (let i = 0; i < 4; i++) {
    const sgn = PHASE[i] === 0 ? 1 : -1;
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.16, 12), crank.material);
    pin.position.set(sgn * THROW, -BORE[i], 0);
    crank.add(pin);
    for (const dy of [-0.11, 0.11]) { // crank webs / counterweights
      const web = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.055, 0.18), crank.material);
      web.position.set(-sgn * 0.07, -BORE[i] + dy, 0);
      crank.add(web);
    }
  }
  const crankSprocket = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 16), crank.material);
  crankSprocket.position.set(0, 1.28, 0); // world x = -1.28 (timing end)
  crank.add(crankSprocket);
  g.add(crank);

  /* ------------- camshaft (half crank speed, lobed) ------------- */
  const cam = part(new THREE.CylinderGeometry(0.045, 0.045, 2.5, 12), {
    id: "camshaft", name: "Camshaft",
    blurb: "Spins at exactly half crank speed. Its egg-shaped lobes decide when each valve opens, how far, and for how long.",
    pos: [0, 0.62, 0], rot: [0, 0, Math.PI / 2], dir: [0, 1, -0.5],
  });
  for (let i = 0; i < 4; i++) {
    for (const [off, ang] of [[-0.09, PHASE[i] * 0.5], [0.09, PHASE[i] * 0.5 + 2.3]]) {
      const lobe = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.045, 12), cam.material);
      lobe.position.set(Math.cos(ang) * 0.03, -BORE[i] + off, Math.sin(ang) * 0.03);
      cam.add(lobe);
    }
  }
  const camSprocket = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.045, 20), cam.material);
  camSprocket.position.set(0, 1.28, 0);
  cam.add(camSprocket);
  g.add(cam);

  /* ------------- timing chain (torus loop crank -> cam) ------------- */
  const chain = part(new THREE.TorusGeometry(0.55, 0.02, 8, 48), {
    id: "timing_chain", name: "Timing Chain", color: 0x1fa8c9,
    blurb: "Links crank to camshaft at a locked 2:1 ratio, so the valves are always exactly where the pistons expect them to be.",
    pos: [-1.28, 0.035, 0], rot: [0, Math.PI / 2, 0], dir: [-1, 0, 0],
  });
  chain.scale.set(0.45, 1.15, 1); // squashed loop spanning both sprockets
  g.add(chain);

  /* ------------- valves (two banks, angled) ------------- */
  function valveBank(id, name, z, tilt, blurb, dir) {
    const stemGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.24, 8);
    const discGeo = new THREE.CylinderGeometry(0.055, 0.03, 0.025, 12);
    const bank = part(stemGeo, { id, name, blurb, pos: [BORE[0], 0.47, z], rot: [tilt, 0, 0], dir });
    const disc0 = new THREE.Mesh(discGeo, bank.material);
    disc0.position.y = -0.13;
    bank.add(disc0);
    for (let i = 1; i < 4; i++) {
      const stem = new THREE.Mesh(stemGeo, bank.material);
      stem.position.set(BORE[i] - BORE[0], 0, 0);
      const disc = new THREE.Mesh(discGeo, bank.material);
      disc.position.y = -0.13;
      stem.add(disc);
      bank.add(stem);
    }
    return bank;
  }
  g.add(valveBank("valves_intake", "Intake Valves", 0.12, 0.22,
    "Open on the intake stroke to admit the fresh air-fuel charge, then seal the chamber for compression.",
    [0, 0.8, 0.6]));
  g.add(valveBank("valves_exhaust", "Exhaust Valves", -0.12, -0.22,
    "Open to release the burnt gases. They run several hundred degrees hotter than the intakes and shed heat through their seats.",
    [0, 0.8, -0.6]));

  /* ------------- spark plugs ------------- */
  for (let i = 0; i < 4; i++) {
    const plug = part(new THREE.CylinderGeometry(0.03, 0.02, 0.16, 10), {
      id: `plug${i + 1}`, name: `Spark Plug ${i + 1}`, color: 0x7cebff,
      blurb: "Fires a few degrees before top dead center, in the order 1-3-4-2, lighting the compressed charge at exactly the right moment.",
      pos: [BORE[i], 0.88, 0], dir: [0, 1, 0],
    });
    const hex = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.03, 6), plug.material);
    hex.position.y = 0.045;
    plug.add(hex);
    g.add(plug);
  }

  /* ------------- intake tract ------------- */
  const plenum = part(new THREE.CylinderGeometry(0.15, 0.15, 2.0, 14), {
    id: "plenum", name: "Intake Plenum", color: 0x1fa8c9,
    blurb: "Reservoir of still air feeding all four runners evenly. Its volume smooths the sharp suction pulses of the intake strokes.",
    pos: [0, 0.38, 0.74], rot: [0, 0, Math.PI / 2], dir: [0, 0.4, 1],
  });
  const throttle = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.18, 12), plenum.material);
  throttle.position.set(0, 1.08, 0); // world -X end of the plenum
  plenum.add(throttle);
  g.add(plenum);
  for (let i = 0; i < 4; i++) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(BORE[i], 0.38, 0.68),
      new THREE.Vector3(BORE[i], 0.47, 0.52),
      new THREE.Vector3(BORE[i], 0.52, 0.35),
    ]);
    g.add(part(new THREE.TubeGeometry(curve, 10, 0.055, 8), {
      id: `runner${i + 1}`, name: `Intake Runner ${i + 1}`,
      blurb: "Tuned-length pipe feeding one cylinder. The length is chosen so reflected pressure waves ram extra air in near peak RPM.",
      dir: [0, 0.4, 1],
    }));
  }

  /* ------------- exhaust tract (amber = hot) ------------- */
  const headers = [];
  for (let i = 0; i < 4; i++) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(BORE[i], 0.45, -0.36),
      new THREE.Vector3(BORE[i], 0.25, -0.6),
      new THREE.Vector3((BORE[i] + 0.5) / 2, -0.12, -0.68),
      new THREE.Vector3(0.5, -0.45, -0.7),
    ]);
    const h = part(new THREE.TubeGeometry(curve, 14, 0.048, 8), {
      id: `header${i + 1}`, name: `Exhaust Header ${i + 1}`, color: 0xffb84d,
      blurb: "Carries the burnt charge away from one cylinder. At full load these pipes glow — gas leaves at several hundred degrees C.",
      dir: [0, -0.3, -1],
    });
    headers.push(h);
    g.add(h);
  }
  const collector = part(new THREE.CylinderGeometry(0.085, 0.085, 0.75, 12), {
    id: "collector", name: "Exhaust Collector", color: 0xffb84d,
    blurb: "Merges all four exhaust pulses into one stream. A well-shaped merge uses each pulse to help scavenge the next cylinder.",
    pos: [0.9, -0.45, -0.7], rot: [0, 0, Math.PI / 2], dir: [0.5, -0.5, -1],
  });
  g.add(collector);

  /* ------------- flywheel (rotates with crank) ------------- */
  const flywheel = part(new THREE.CylinderGeometry(0.4, 0.4, 0.09, 24), {
    id: "flywheel", name: "Flywheel",
    blurb: "Inertia disc that smooths the gaps between firing strokes. Its outer ring gear is where the starter motor engages.",
    pos: [1.32, CRANK_Y, 0], rot: [0, 0, Math.PI / 2], dir: [1, 0, 0],
  });
  for (let tth = 0; tth < 18; tth++) {
    const a = (tth / 18) * Math.PI * 2;
    const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.045, 0.05), flywheel.material);
    tooth.position.set(Math.cos(a) * 0.42, 0, Math.sin(a) * 0.42);
    tooth.rotation.y = -a;
    flywheel.add(tooth);
  }
  g.add(flywheel);

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.45, 2.4));
  g.add(schematicRing(0.34, 1.0));
  g.add(dimensionLine([BORE[0], 1.02, 0], [BORE[1], 1.02, 0]));       // bore pitch
  g.add(dimensionLine([1.14, -0.21, 0.4], [1.14, 0.11, 0.4]));        // stroke (pin travel)
  g.add(dimensionLine([-1.28, -1.28, 0.45], [1.37, -1.28, 0.45]));    // overall length

  const tags = [
    [textSprite("INTAKE", 0.26), [0, 0.62, 1.05]],
    [textSprite("EXHAUST", 0.26), [0.2, -0.8, -0.92]],
    [textSprite("FIRING 1-3-4-2", 0.28), [0, 1.32, 0]],
    [textSprite("STROKE", 0.2), [1.44, -0.05, 0.4]],
  ];
  for (const [s, p] of tags) { s.position.set(...p); g.add(s); }

  g.scale.setScalar(0.85);

  /* ---------------- kinematics ---------------- */
  let theta = 0;
  return {
    group: g,
    animate(dt) {
      const step = Math.min(dt || 0.016, 0.1);
      theta += step * 5.2;
      crank.rotation.x = theta;      // euler stays (theta, 0, PI/2) — spin on shaft axis
      flywheel.rotation.x = theta;
      cam.rotation.x = theta / 2;    // valvetrain at half crank speed
      for (let i = 0; i < 4; i++) {
        const phi = theta + PHASE[i];
        const s = THROW * Math.sin(phi);
        carriers[i].position.y =
          CRANK_Y + THROW * Math.cos(phi) + Math.sqrt(Math.max(ROD * ROD - s * s, 1e-6));
        rods[i].rotation.x = -Math.asin(Math.max(-1, Math.min(1, s / ROD)));
      }
      for (let i = 0; i < headers.length; i++) { // exhaust heat shimmer
        const u = headers[i].material?.uniforms?.uBoost;
        if (u) u.value = 0.18 + Math.sin(theta * 0.7 + i * 1.6) * 0.12;
      }
    },
  };
});
