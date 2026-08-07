// Iron Man Suit (Mark VII) — full-body armor as an engineering schematic.
// Forty selectable plates and assemblies built face-on along +Z: helmet with
// proud faceplate and glowing eye slits, chest plate carrying the arc reactor,
// stacked abdominal segments, pauldrons, gauntlets with palm repulsors, and
// flight boots with heel thrusters. Cyan armor, amber only where energy lives.
// Explode reads like the suit-up sequence frozen mid-assembly: helmet lifts,
// faceplate swings up-forward, chest and back shells split fore/aft, limbs
// fan outward, boots drop away — the pelvis girdle is the assembly datum.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, schematicRing, dimensionLine,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_STRUCT = 0x4de8ff;
const C_SECOND = 0x1fa8c9;
const C_HILITE = 0x7cebff;
const C_AMBER = 0xffb84d; // reactor core, repulsor palms, boot thrusters, eye slits ONLY

/** Partial sphere shell facing along phiCenter (PI/2 = +Z, -PI/2 = -Z). */
function shellGeo(r, phiCenter, phiLen, thetaStart, thetaLen, w = 20, h = 12) {
  return new THREE.SphereGeometry(r, w, h, phiCenter - phiLen / 2, phiLen, thetaStart, thetaLen);
}

function scaled(geo, sx, sy, sz) {
  geo.scale(sx, sy, sz);
  return geo;
}

function boost(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

registerModel("ironman", "Iron Man Suit", () => {
  const g = new THREE.Group();
  const suit = new THREE.Group(); // ~2.6 units tall, feet near y=-1.25
  g.add(suit);

  /* ================= HELMET ================= */
  const helmet = part(scaled(new THREE.SphereGeometry(0.165, 20, 14), 0.95, 1.1, 1.0), {
    id: "helmet", name: "Helmet Cranial Shell", color: C_STRUCT,
    pos: [0, 1.13, 0], dir: [0, 1, 0],
    blurb: "Gold-titanium cranial shell, the last piece to seat during suit-up. The 11 mm gap between shell and liner houses the entire sensor-fusion stack and the HUD projection cavity.",
  });
  suit.add(helmet);

  const faceplate = part(scaled(shellGeo(0.168, Math.PI / 2, 1.9, 0.6, 1.15, 16, 10), 0.98, 1.05, 1.0), {
    id: "faceplate", name: "Faceplate", color: C_HILITE,
    pos: [0, 1.13, 0.032], dir: [0, 0.75, 1],
    blurb: "The iconic mask, riding slightly proud of the cranial shell on micro-hinges. It seals magnetically for flight and doubles as a debris shield for the optics stacked behind it.",
  });
  suit.add(faceplate);

  const eyeGeo = new THREE.BoxGeometry(0.055, 0.014, 0.014);
  const eyeL = part(eyeGeo, {
    id: "eye_l", name: "Left Eye Slit", color: C_AMBER,
    pos: [0.052, 1.155, 0.186], dir: [0, 0.75, 1],
    blurb: "Slit lens over a phased optical array — telescopic, thermal and low-light feeds all share this one aperture. Its glow tracks the HUD refresh cycle.",
  });
  const eyeR = part(eyeGeo, {
    id: "eye_r", name: "Right Eye Slit", color: C_AMBER,
    pos: [-0.052, 1.155, 0.186], dir: [0, 0.75, 1],
    blurb: "Twin of the left aperture. The two slits give the targeting computer a stereo baseline for passive rangefinding — no emissions for an enemy to detect.",
  });
  suit.add(eyeL, eyeR);

  const jaw = part(scaled(shellGeo(0.16, Math.PI / 2, 1.9, 1.72, 0.85, 16, 8), 0.95, 0.95, 0.98), {
    id: "jaw", name: "Jaw Guard", color: C_SECOND,
    pos: [0, 1.135, 0.02], dir: [0, 0.5, 0.85],
    blurb: "Articulated chin section closing the last gap in the helmet seal. Houses the comm mic and the rebreather intake for high-altitude and submerged operation.",
  });
  suit.add(jaw);

  const neckRing = part(new THREE.TorusGeometry(0.088, 0.024, 8, 20), {
    id: "neck_ring", name: "Neck Seal Ring", color: C_SECOND,
    pos: [0, 0.95, 0.01], rot: [Math.PI / 2, 0, 0], dir: [0, 1, 0.15],
    blurb: "Pressure interface mating helmet to torso. A shape-memory collar inside lets the head turn seventy degrees without ever breaking the environmental seal.",
  });
  // decorative neck column under the ring (child rotation cancels the ring's tilt)
  const neckCol = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.078, 0.16, 14, 1, true), neckRing.material);
  neckCol.rotation.x = -Math.PI / 2;
  neckCol.position.set(0, 0, 0.03);
  neckRing.add(neckCol);
  suit.add(neckRing);

  /* ================= TORSO ================= */
  const chest = part(scaled(shellGeo(0.35, Math.PI / 2, 2.5, 0.5, 1.3, 22, 12), 1.02, 1.0, 0.8), {
    id: "chest_plate", name: "Chest Plate", color: C_STRUCT,
    pos: [0, 0.50, 0.02], dir: [0, 0, 1],
    blurb: "Primary ballistic shell and the structural hub of the whole armor — every limb load path terminates here. The reactor mount at its center is machined into the plate, not welded on.",
  });
  // collar seam lines (decorative, reuse the plate material)
  const collarSeamGeo = new THREE.BoxGeometry(0.15, 0.012, 0.012);
  for (const sx of [-1, 1]) {
    const seam = new THREE.Mesh(collarSeamGeo, chest.material);
    seam.position.set(sx * 0.115, 0.22, 0.185);
    seam.rotation.z = -sx * 0.6;
    seam.rotation.y = sx * 0.35;
    chest.add(seam);
  }
  suit.add(chest);

  const reactorHousing = part(new THREE.TorusGeometry(0.095, 0.03, 10, 24), {
    id: "reactor_housing", name: "Arc Reactor Housing", color: C_HILITE,
    pos: [0, 0.60, 0.272], dir: [0, 0, 1],
    blurb: "Quick-release bezel locking the reactor into the chest plate. Sixteen contact pins around its rim carry the full power bus — the reactor swaps out in under a minute.",
  });
  suit.add(reactorHousing);

  const reactorCore = part(new THREE.CylinderGeometry(0.062, 0.062, 0.035, 16), {
    id: "reactor_core", name: "Arc Reactor Core", color: C_AMBER,
    pos: [0, 0.60, 0.272], rot: [Math.PI / 2, 0, 0], dir: [0, 0, 1],
    blurb: "The emitter face of the arc reactor — three gigajoules per second on tap, most of it idle until the repulsors call for burst power. Its pulse is the suit's heartbeat.",
  });
  suit.add(reactorCore);

  const abDefs = [
    { id: "ab_plate_1", name: "Upper Abdominal Plate", r: 0.265, y: 0.335, dir: [0, -0.1, 1],
      blurb: "Top segment of the abdominal stack, lapping under the chest plate's lower edge. The overlap keeps the seam sealed through a full combat crouch." },
    { id: "ab_plate_2", name: "Mid Abdominal Plate", r: 0.245, y: 0.225, dir: [0, -0.15, -1],
      blurb: "Middle slip-plate of the torso articulation. Three stacked segments slide over one another to give thirty degrees of trunk flex without ever opening a gap." },
    { id: "ab_plate_3", name: "Lower Abdominal Plate", r: 0.225, y: 0.115, dir: [0, -0.2, 1],
      blurb: "Waist segment indexing directly off the pelvic girdle. Its inner face carries the flexible power couplings that bridge torso to legs." },
  ];
  let abMid = null;
  for (const d of abDefs) {
    const ab = part(scaled(new THREE.CylinderGeometry(d.r, d.r - 0.02, 0.105, 20), 1, 1, 0.72), {
      id: d.id, name: d.name, color: C_SECOND,
      pos: [0, d.y, 0], dir: d.dir, blurb: d.blurb,
    });
    suit.add(ab);
    if (d.id === "ab_plate_2") abMid = ab;
  }
  if (abMid) {
    const seam = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.09, 0.012), abMid.material);
    seam.position.set(0, 0, 0.185);
    abMid.add(seam);
  }

  const backPlate = part(scaled(shellGeo(0.35, -Math.PI / 2, 2.2, 0.55, 1.3, 22, 12), 1.0, 1.0, 0.78), {
    id: "back_plate", name: "Back Plate", color: C_STRUCT,
    pos: [0, 0.50, 0.0], dir: [0, 0, -1],
    blurb: "Dorsal shell carrying the stabilizer-fin mounts and the primary heat exchangers — the suit dumps almost all of its waste heat straight aft, away from the sensors.",
  });
  const backSeam = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.012, 0.012), backPlate.material);
  backSeam.position.set(0, 0.05, -0.268);
  backPlate.add(backSeam);
  suit.add(backPlate);

  const spine = part(new THREE.CylinderGeometry(0.032, 0.032, 0.5, 10), {
    id: "spine", name: "Spinal Power Trunk", color: C_SECOND,
    pos: [0, 0.30, -0.255], dir: [0, -0.25, -1],
    blurb: "Armored channel running the main power bus and fiber trunk from reactor to boots. Segmented vertebra housings let it flex with the abdominal stack.",
  });
  const vertGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.025, 10);
  for (let i = 0; i < 4; i++) {
    const v = new THREE.Mesh(vertGeo, spine.material);
    v.position.y = -0.18 + i * 0.12;
    spine.add(v);
  }
  suit.add(spine);

  const weaponPod = part(new THREE.BoxGeometry(0.12, 0.035, 0.16), {
    id: "weapon_pod", name: "Weapon Pod Hatch", color: C_HILITE,
    pos: [0.33, 0.965, -0.04], rot: [0, 0, -0.28], dir: [0.35, 1, -0.3],
    blurb: "Flush hatch over the shoulder munitions rack. It snaps open in a fifth of a second to deploy micro-missiles, then reseals to restore the aerodynamic profile.",
  });
  suit.add(weaponPod);

  /* ================= PELVIS ================= */
  const pelvis = part(scaled(new THREE.CylinderGeometry(0.235, 0.205, 0.20, 20), 1, 1, 0.75), {
    id: "pelvis", name: "Pelvic Girdle", color: C_STRUCT,
    pos: [0, -0.05, 0], dir: [0, -0.3, -0.7],
    blurb: "The suit's assembly datum — every other section indexes off this casting during suit-up, so it is the one piece that barely moves. Both hip bearings hang from it.",
  });
  const hipGeo = new THREE.SphereGeometry(0.075, 12, 8);
  for (const s of [-1, 1]) {
    const hip = new THREE.Mesh(hipGeo, pelvis.material);
    hip.position.set(s * 0.155, -0.115, 0);
    pelvis.add(hip);
  }
  suit.add(pelvis);

  /* ============ MIRRORED LIMB ASSEMBLIES (suit-left at +X) ============ */
  const upperArmGeo = new THREE.CapsuleGeometry(0.075, 0.26, 4, 12);
  const armWrapGeo = new THREE.CylinderGeometry(0.088, 0.092, 0.09, 12, 1, true);
  const foreGeo = new THREE.CapsuleGeometry(0.068, 0.24, 4, 12);
  const gauntWrapGeo = new THREE.CylinderGeometry(0.082, 0.09, 0.13, 12, 1, true);
  const ridgeGeo = new THREE.BoxGeometry(0.024, 0.15, 0.05);
  const handGeo = scaled(new THREE.SphereGeometry(0.062, 14, 10), 0.9, 1.25, 0.65);
  const repulsorGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.018, 16);
  const elbowGeo = new THREE.TorusGeometry(0.058, 0.02, 8, 18);
  const pauldronGeo = scaled(new THREE.SphereGeometry(0.15, 16, 10, 0, Math.PI * 2, 0, 1.75), 1.2, 0.85, 1.05);
  const finGeo = new THREE.BoxGeometry(0.025, 0.34, 0.11);
  const thighGeo = new THREE.CapsuleGeometry(0.10, 0.30, 4, 14);
  const thighWrapGeo = new THREE.CylinderGeometry(0.112, 0.116, 0.20, 14, 1, true, -Math.PI * 0.45, Math.PI * 0.9);
  const kneeGeo = new THREE.TorusGeometry(0.068, 0.022, 8, 18);
  const shinGeo = new THREE.CapsuleGeometry(0.082, 0.26, 4, 14);
  const calfGeo = new THREE.CylinderGeometry(0.098, 0.092, 0.20, 14, 1, true, Math.PI * 0.55, Math.PI * 0.9);
  const bootGeo = new THREE.BoxGeometry(0.17, 0.11, 0.30);
  const toeGeo = new THREE.BoxGeometry(0.15, 0.075, 0.10);
  const ankleGeo = new THREE.CylinderGeometry(0.085, 0.095, 0.08, 14);
  const thrusterGeo = new THREE.CylinderGeometry(0.028, 0.05, 0.07, 12);
  const legSeamGeo = new THREE.BoxGeometry(0.012, 0.2, 0.012);

  const repulsors = [];
  const thrusters = [];

  for (const [suf, side, s] of [["l", "Left", 1], ["r", "Right", -1]]) {
    // ---- shoulder & arm, tilted slightly out from the torso ----
    const pauldron = part(pauldronGeo, {
      id: `pauldron_${suf}`, name: `${side} Pauldron`, color: C_STRUCT,
      pos: [s * 0.37, 0.83, 0], rot: [0, 0, -s * 0.32], dir: [s, 0.35, 0],
      blurb: "Shoulder shell riding a three-ring bearing, so the arm swings a full circle without ever exposing the joint beneath. First armor piece to take a shoulder-check.",
    });
    suit.add(pauldron);

    const upperArm = part(upperArmGeo, {
      id: `upper_arm_${suf}`, name: `${side} Upper Arm`, color: C_SECOND,
      pos: [s * 0.41, 0.60, 0], rot: [0, 0, s * 0.18], dir: [s, 0.15, 0],
      blurb: "Load-bearing arm capsule with the bicep servo bundle running its full length. The sliding plate cuff around it covers the actuator stroke at any elbow angle.",
    });
    const armWrap = new THREE.Mesh(armWrapGeo, upperArm.material);
    armWrap.position.y = 0.05;
    upperArm.add(armWrap);
    suit.add(upperArm);

    const elbow = part(elbowGeo, {
      id: `elbow_${suf}`, name: `${side} Elbow Joint`, color: C_HILITE,
      pos: [s * 0.455, 0.42, 0], rot: [Math.PI / 2, 0, s * 0.15], dir: [s, 0, 0.15],
      blurb: "Elbow bearing ring with a single rotary servo inside delivering torque assist. The torus shell exists mostly to keep shrapnel and grit out of the joint.",
    });
    suit.add(elbow);

    const gauntlet = part(foreGeo, {
      id: `gauntlet_${suf}`, name: `${side} Gauntlet`, color: C_STRUCT,
      pos: [s * 0.49, 0.25, 0.01], rot: [0, 0, s * 0.10], dir: [s, -0.15, 0],
      blurb: "Forearm gauntlet housing the repulsor feed lines and a backup flight-control processor. The raised outer ridge is a hardpoint for mission accessory modules.",
    });
    const gauntWrap = new THREE.Mesh(gauntWrapGeo, gauntlet.material);
    gauntWrap.position.y = 0.03;
    gauntlet.add(gauntWrap);
    const ridge = new THREE.Mesh(ridgeGeo, gauntlet.material);
    ridge.position.set(s * 0.062, 0.03, 0);
    gauntlet.add(ridge);
    suit.add(gauntlet);

    const hand = part(handGeo, {
      id: `hand_${suf}`, name: `${side} Hand`, color: C_SECOND,
      pos: [s * 0.525, 0.02, 0.02], dir: [s, -0.25, 0],
      blurb: "Armored hand with per-finger servo assist. Grip force is software-limited — the hardware could crush what the pilot only means to hold.",
    });
    suit.add(hand);

    const repulsor = part(repulsorGeo, {
      id: `repulsor_${suf}`, name: `${side} Palm Repulsor`, color: C_AMBER,
      pos: [s * 0.525, 0.0, 0.068], rot: [Math.PI / 2, 0, 0], dir: [s * 0.9, -0.3, 0.5],
      blurb: "Variable-intensity muon-collimated thrust emitter set into the palm. It is flight control and the suit's signature weapon in the same 90-millimeter disc.",
    });
    repulsors.push(repulsor);
    suit.add(repulsor);

    // ---- flight stabilizer fin on the back plate ----
    const fin = part(finGeo, {
      id: `fin_${suf}`, name: `${side} Stabilizer Fin`, color: C_SECOND,
      pos: [s * 0.14, 0.57, -0.31], rot: [-0.14, 0, -s * 0.3], dir: [s * 0.35, 0.3, -1],
      blurb: "Deployable flight-stabilizer fin. It trims yaw during supersonic dash and folds flat against the back plate below Mach 0.8 to cut drag.",
    });
    suit.add(fin);

    // ---- leg ----
    const thigh = part(thighGeo, {
      id: `thigh_${suf}`, name: `${side} Thigh`, color: C_STRUCT,
      pos: [s * 0.15, -0.43, 0], dir: [s, 0, 0.15],
      blurb: "Thigh section built around the suit's largest single actuator — it absorbs the landing loads of a full-speed touchdown so the pilot's femur doesn't have to.",
    });
    const thighWrap = new THREE.Mesh(thighWrapGeo, thigh.material);
    thighWrap.position.set(s * 0.01, 0.02, 0.01);
    thigh.add(thighWrap);
    const thighSeam = new THREE.Mesh(legSeamGeo, thigh.material);
    thighSeam.position.set(s * 0.02, -0.02, 0.105);
    thigh.add(thighSeam);
    suit.add(thigh);

    const knee = part(kneeGeo, {
      id: `knee_${suf}`, name: `${side} Knee Joint`, color: C_HILITE,
      pos: [s * 0.15, -0.665, 0.005], rot: [Math.PI / 2, 0, 0], dir: [s, -0.1, 0.2],
      blurb: "Knee bearing ring rated for the shock of a three-point superhero landing. Torque assist here does most of the work in a standing jump to altitude.",
    });
    suit.add(knee);

    const shin = part(shinGeo, {
      id: `shin_${suf}`, name: `${side} Shin`, color: C_SECOND,
      pos: [s * 0.15, -0.92, 0], dir: [s, -0.15, 0],
      blurb: "Shin member with a wraparound calf plate shielding the boot's fuel and coolant lines. Micro-flaps along its trailing edge trim the suit in hover.",
    });
    const calf = new THREE.Mesh(calfGeo, shin.material);
    calf.position.set(0, 0.02, -0.01);
    shin.add(calf);
    const shinSeam = new THREE.Mesh(legSeamGeo, shin.material);
    shinSeam.position.set(0, 0, 0.09);
    shin.add(shinSeam);
    suit.add(shin);

    const boot = part(bootGeo, {
      id: `boot_${suf}`, name: `${side} Flight Boot`, color: C_STRUCT,
      pos: [s * 0.15, -1.19, 0.03], dir: [s * 0.25, -1, 0],
      blurb: "Landing gear, ground locomotion and thrust vectoring in one assembly. The sole is ablative and field-replaceable — it takes the heat so the ankle servos don't.",
    });
    const toe = new THREE.Mesh(toeGeo, boot.material);
    toe.position.set(0, -0.005, 0.19);
    toe.rotation.x = 0.12;
    boot.add(toe);
    const ankle = new THREE.Mesh(ankleGeo, boot.material);
    ankle.position.set(0, 0.085, -0.03);
    boot.add(ankle);
    suit.add(boot);

    const thruster = part(thrusterGeo, {
      id: `thruster_${suf}`, name: `${side} Heel Thruster`, color: C_AMBER,
      pos: [s * 0.15, -1.225, -0.10], dir: [s * 0.15, -1, -0.3],
      blurb: "Heel thruster nozzle, gimballed eight degrees. Together with both palm repulsors it forms the four-point thrust diamond that keeps a hover rock-steady.",
    });
    thrusters.push(thruster);
    suit.add(thruster);
  }

  /* ================= SCHEMATIC LAYER ================= */
  g.add(schematicFrame(1.4, 2.7));
  g.add(schematicRing(0.8, 0.82)); // shoulder-plane datum
  g.add(dimensionLine([0.95, -1.245, 0], [0.95, 1.315, 0]));   // overall height
  g.add(dimensionLine([-0.66, 0.0, 0.32], [0.66, 0.0, 0.32])); // wingspan at the palms
  g.add(dimensionLine([-0.10, 0.44, 0.30], [0.10, 0.44, 0.30])); // reactor bore Ø

  const tag = (txt, size, pos) => {
    const sp = textSprite(txt, size);
    sp.position.set(...pos);
    return sp;
  };
  g.add(tag("MK VII", 0.26, [0.58, 1.32, 0]));
  g.add(tag("ARC REACTOR", 0.18, [-0.74, 0.64, 0.28]));
  g.add(tag("REPULSOR", 0.16, [0.95, -0.14, 0.12]));
  g.add(tag("THRUSTER", 0.16, [-0.72, -1.14, -0.05]));

  /* ================= POWER RHYTHM =================
     Reactor leads, repulsors answer, thrusters idle last in the phase chain.
     The viewer owns the hover bob — this never translates the group. */
  return {
    group: g,
    animate(dt, t) {
      const tt = Number.isFinite(t) ? t : 0;
      boost(reactorCore, 0.5 + Math.sin(tt * 2.8) * 0.35);
      boost(reactorHousing, 0.12 + Math.sin(tt * 2.8 - 0.5) * 0.1);
      boost(repulsors[0], 0.35 + Math.sin(tt * 2.8 + 2.1) * 0.3);
      boost(repulsors[1], 0.35 + Math.sin(tt * 2.8 + 2.5) * 0.3);
      boost(thrusters[0], 0.3 + Math.sin(tt * 2.8 + 4.2) * 0.26);
      boost(thrusters[1], 0.3 + Math.sin(tt * 2.8 + 4.6) * 0.26);
      const eyeGlow = 0.35 + Math.sin(tt * 1.3) * 0.22; // slow, steady watchfulness
      boost(eyeL, eyeGlow);
      boost(eyeR, eyeGlow);
    },
  };
});
