// Iron Man Suit (Mark VII) — a full armored figure, not a stick figure.
// Heroic 7.5-head proportions (2.6 units tall, 0.33 head, broad 0.85 shoulder
// span tapering to a 0.5 waist, thick thighs, flared boots). Every armor
// surface is a hand-authored LatheGeometry profile curve — helmet dome with
// cheek flare, pectoral-bulge cuirass (half-lathe scaled shallow in z), dome
// pauldrons with flared skirts, tapered thigh/shin shells, gauntlets that
// flare toward the cuff. The faceplate is an ExtrudeGeometry of the iconic
// mask silhouette with the eye slits cut as real holes — amber slabs glow
// through from behind. Plates overlap their neighbors like real armor lamina.
// Amber is reserved for energy: reactor core, palm repulsors, boot thrusters,
// eyes. Explode plays the suit-up sequence frozen mid-assembly: faceplate
// swings up-forward, helmet lifts, chest and back split fore/aft, ab plates
// step away, limb chains fan progressively outward, boots drop — while the
// pelvic girdle (a non-selectable datum casting) stays anchored in place.
import * as THREE from "three";
import {
  part, holoSurface, holoEdges, textSprite, schematicFrame, schematicRing,
  dimensionLine,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

/* ---------------- palette (amber = energy ONLY) ---------------- */
const C_STRUCT = 0x4de8ff; // primary armor plate
const C_SECOND = 0x1fa8c9; // secondary / under-layer plate
const C_HILITE = 0x7cebff; // joints, bezels, accents
const C_AMBER  = 0xffb84d; // reactor, repulsors, thrusters, eyes — nothing else

/* ---------------- skeleton datum (y, suit-local; figure spans ±1.30) ------ */
const HEAD_TOP   =  1.30;   // crown apex
const HEAD_Y     =  1.11;   // helmet center
const BROW_Y     =  1.228;  // brow ridge band
const EYE_Y      =  1.164;  // optic line
const JAW_Y      =  0.97;   // jaw guard band
const NECK_Y     =  0.945;  // neck seal ring
const SHOULDER_Y =  0.84;   // clavicle / pauldron plane
const CHEST_Y    =  0.52;   // cuirass origin (pec mass)
const REACTOR_Y  =  0.60;   // arc reactor bore
const SOLAR_Y    =  0.315;  // solar plexus plate
const WAIST_Y    =  0.11;   // waist liner column
const HIP_Y      = -0.115;  // pelvic girdle origin
const KNEE_Y     = -0.715;  // knee cop
const ANKLE_Y    = -1.135;  // boot cuff flare
const SOLE_Y     = -1.30;   // ground plane

/* ---------------- lateral datum ---------------- */
const LEG_X      = 0.17;    // leg centerline
const SHOULDER_X = 0.315;   // pauldron center
const ARM_X      = 0.365;   // bicep centerline
const WRIST_X    = 0.402;   // gauntlet centerline
const HAND_X     = 0.428;   // hand center

/* ---------------- geometry helpers ----------------
   LatheGeometry revolves a (radius, y) profile around Y; phi = 0 faces +Z,
   so arcLathe(..., center: 0) is a front shell, Math.PI a back shell, and
   ±Math.PI/2 face the sides. Scales are baked into the geometry so children
   and explode bounding boxes stay honest. */
const V2 = (pts) => pts.map(([x, y]) => new THREE.Vector2(x, y));

function fullLathe(pts, seg = 22) {
  return new THREE.LatheGeometry(V2(pts), seg);
}
function arcLathe(pts, seg, center, arc) {
  return new THREE.LatheGeometry(V2(pts), seg, center - arc / 2, arc);
}
function scaled(geo, x, y, z) {
  geo.scale(x, y, z);
  return geo;
}
function trapezoid(halfTop, halfBot, h) {
  const s = new THREE.Shape();
  s.moveTo(-halfTop, h / 2);
  s.lineTo(halfTop, h / 2);
  s.lineTo(halfBot, -h / 2);
  s.lineTo(-halfBot, -h / 2);
  s.closePath();
  return s;
}
const EXTRUDE_PLATE = {
  depth: 0.016, bevelEnabled: true, bevelThickness: 0.008,
  bevelSize: 0.006, bevelSegments: 2, curveSegments: 8,
};
function boost(mesh, v) {
  const u = mesh && mesh.material && mesh.material.uniforms;
  if (u && u.uBoost) u.uBoost.value = v;
}

/* ---------------- the iconic faceplate silhouette ----------------
   Drawn in XY (origin at mid-face), extruded +Z with a bevel. The eye slits
   are Path holes — real cutouts the optic slabs glow through. */
function faceplateGeometry() {
  const f = new THREE.Shape();
  f.moveTo(-0.100, 0.100);
  f.quadraticCurveTo(0.0, 0.128, 0.100, 0.100);      // crown line
  f.lineTo(0.106, 0.030);                            // temple
  f.quadraticCurveTo(0.101, -0.032, 0.075, -0.072);  // cheek
  f.quadraticCurveTo(0.046, -0.120, 0.0, -0.130);    // to chin point
  f.quadraticCurveTo(-0.046, -0.120, -0.075, -0.072);
  f.quadraticCurveTo(-0.101, -0.032, -0.106, 0.030);
  f.closePath();
  for (const s of [1, -1]) {                         // canted eye slits
    const e = new THREE.Path();
    e.moveTo(s * 0.024, 0.030);
    e.lineTo(s * 0.078, 0.038);
    e.lineTo(s * 0.078, 0.058);
    e.lineTo(s * 0.024, 0.052);
    e.closePath();
    f.holes.push(e);
  }
  return new THREE.ExtrudeGeometry(f, {
    depth: 0.018, bevelEnabled: true, bevelThickness: 0.010,
    bevelSize: 0.007, bevelSegments: 2, curveSegments: 8,
  });
}

registerModel("ironman", "Iron Man Suit", () => {
  const g = new THREE.Group();
  const suit = new THREE.Group();
  g.add(suit);

  /* ==================== HELMET ==================== */
  // Cranium: full-lathe upper dome + partial lower shell with a 0.7-rad
  // frontal wedge left open for the faceplate. Both baked 0.9x narrow.
  const craniumGeo = scaled(fullLathe([
    [0.001, 0.190], [0.055, 0.184], [0.100, 0.168], [0.138, 0.133],
    [0.158, 0.090], [0.166, 0.045], [0.167, 0.000],
  ], 24), 0.90, 1, 1.02);
  const helmet = part(craniumGeo, {
    id: "helmet", name: "Helmet Cranial Shell", color: C_STRUCT,
    pos: [0, HEAD_Y, 0], dir: [0, 1, 0],
    blurb: "Gold-titanium cranial dome, the final piece to seat during suit-up. The 11 mm standoff between shell and liner carries the sensor-fusion stack and the HUD projection cavity.",
  });
  // lower cheek/occiput shell — wraps everything except the face opening
  const lowerShell = new THREE.Mesh(
    scaled(arcLathe([
      [0.148, 0.125], [0.163, 0.075], [0.170, 0.020], [0.166, -0.030],
      [0.157, -0.080], [0.148, -0.125], [0.146, -0.155], [0.151, -0.168],
      [0.134, -0.178],
    ], 22, Math.PI, Math.PI * 2 - 1.4), 0.90, 1, 1.02),
    helmet.material
  );
  helmet.add(lowerShell);
  helmet.add(holoEdges(lowerShell.geometry));
  suit.add(helmet);

  const faceplate = part(faceplateGeometry(), {
    id: "faceplate", name: "Faceplate", color: C_HILITE,
    pos: [0, 1.12, 0.128], dir: [0, 0.75, 1],
    blurb: "The mask itself, riding micro-hinges at the temples. It swings up and forward for suit-up, then seals magnetically — the beveled rim laps over the cranial shell on every edge.",
  });
  suit.add(faceplate);

  const browRidge = part(
    scaled(arcLathe([[0.152, -0.016], [0.160, 0.004], [0.152, 0.026]],
      18, 0, 1.9), 0.92, 1, 1.04), {
    id: "brow_ridge", name: "Brow Ridge", color: C_SECOND,
    pos: [0, BROW_Y, 0.012], dir: [0, 1, 0.4],
    blurb: "Reinforced band bridging faceplate and crown. It stiffens the face opening against frontal impact and hides the hinge race under its overhang.",
  });
  suit.add(browRidge);

  const jaw = part(
    scaled(arcLathe([
      [0.125, 0.050], [0.140, 0.020], [0.145, -0.015], [0.135, -0.045],
      [0.118, -0.065],
    ], 20, 0, 2.5), 0.94, 1, 1.05), {
    id: "jaw", name: "Jaw Guard", color: C_SECOND,
    pos: [0, JAW_Y, 0.018], dir: [0, 0.35, 1],
    blurb: "Articulated chin section closing the last gap in the helmet seal. Houses the comm mic and the rebreather intake for high-altitude and submerged work.",
  });
  suit.add(jaw);

  const earGeo = new THREE.CylinderGeometry(0.050, 0.056, 0.024, 16);
  const eyeSlabGeo = new THREE.BoxGeometry(0.058, 0.024, 0.012);
  const eyes = [];
  for (const [suf, side, s] of [["l", "Left", 1], ["r", "Right", -1]]) {
    const ear = part(earGeo, {
      id: `ear_${suf}`, name: `${side} Ear Disc`, color: C_HILITE,
      pos: [s * 0.155, HEAD_Y - 0.015, 0.008], rot: [0, 0, Math.PI / 2],
      dir: [s, 0.5, 0],
      blurb: "Phased acoustic array under a hard disc — directional hearing, active noise floor, and the antenna farm for short-range comms all share this one aperture.",
    });
    const earHub = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.03, 12), ear.material);
    ear.add(earHub);
    suit.add(ear);

    const eye = part(eyeSlabGeo, {
      id: `eye_${suf}`, name: `${side} Optic Array`, color: C_AMBER,
      pos: [s * 0.051, EYE_Y, 0.130], dir: [0, 0.75, 1],
      blurb: "Emissive optic slab seated behind the faceplate cutout. Telescopic, thermal and low-light feeds share the slit; the glow you see is backscatter from the HUD projectors.",
    });
    eyes.push(eye);
    suit.add(eye);
  }

  const neckRing = part(new THREE.TorusGeometry(0.098, 0.026, 8, 20), {
    id: "neck_ring", name: "Neck Seal Ring", color: C_SECOND,
    pos: [0, NECK_Y, 0.01], rot: [Math.PI / 2, 0, 0], dir: [0, 1, 0.15],
    blurb: "Pressure interface mating helmet to torso. A shape-memory collar inside gives seventy degrees of head turn without ever breaking the environmental seal.",
  });
  const neckCol = new THREE.Mesh(
    new THREE.CylinderGeometry(0.070, 0.082, 0.13, 14, 1, true), neckRing.material);
  neckCol.rotation.x = -Math.PI / 2;
  neckCol.position.set(0, 0, 0.045);
  neckRing.add(neckCol);
  suit.add(neckRing);

  /* ==================== TORSO ==================== */
  // Chest cuirass: pectoral-bulge profile, front half-lathe (1.15π so it
  // wraps past the sides and overlaps the back carapace), scaled shallow.
  const chest = part(
    scaled(arcLathe([
      [0.148, 0.300], [0.235, 0.265], [0.298, 0.200], [0.328, 0.115],
      [0.342, 0.030], [0.335, -0.040], [0.312, -0.095], [0.285, -0.130],
      [0.272, -0.145],
    ], 26, 0, Math.PI * 1.15), 0.85, 1, 0.67), {
    id: "chest", name: "Chest Cuirass", color: C_STRUCT,
    pos: [0, CHEST_Y, 0.03], dir: [0, 0.05, 1],
    blurb: "Primary ballistic shell and the structural hub of the armor — every limb load path terminates in this one pressing. The reactor bore is machined into the plate, not welded on.",
  });
  // pectoral caps + center ridge (decorative laminate on the cuirass)
  const pecGeo = scaled(
    new THREE.SphereGeometry(0.10, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2),
    1.25, 0.72, 0.60);
  for (const s of [1, -1]) {
    const pec = new THREE.Mesh(pecGeo, chest.material);
    pec.rotation.x = Math.PI / 2;
    pec.position.set(s * 0.14, 0.03, 0.20);
    chest.add(pec);
  }
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.20, 0.018), chest.material);
  ridge.position.set(0, 0.10, 0.225);
  chest.add(ridge);
  suit.add(chest);

  // Arc reactor recess: bezel torus + amber core + inner coil ring
  const reactorHousing = part(new THREE.TorusGeometry(0.085, 0.027, 10, 24), {
    id: "reactor_housing", name: "Arc Reactor Housing", color: C_HILITE,
    pos: [0, REACTOR_Y, 0.262], dir: [0, 0, 1],
    blurb: "Quick-release bezel locking the reactor into the cuirass bore. Sixteen contact pins around the rim carry the full power bus — the unit swaps in under a minute.",
  });
  suit.add(reactorHousing);
  const reactorCore = part(new THREE.CylinderGeometry(0.055, 0.055, 0.030, 18), {
    id: "reactor_core", name: "Arc Reactor Core", color: C_AMBER,
    pos: [0, REACTOR_Y, 0.268], rot: [Math.PI / 2, 0, 0], dir: [0, 0, 1],
    blurb: "The emitter face of the arc reactor — three gigajoules per second on tap, most of it idle until the repulsors call for burst power. Its pulse is the suit's heartbeat.",
  });
  suit.add(reactorCore);
  const reactorCoil = part(new THREE.TorusGeometry(0.052, 0.011, 8, 20), {
    id: "reactor_coil", name: "Reactor Coil Ring", color: C_HILITE,
    pos: [0, REACTOR_Y, 0.272], dir: [0, 0, 1],
    blurb: "Inner induction ring that couples reactor output into the chest bus without physical contact — no connector to arc, no pin to burn.",
  });
  suit.add(reactorCoil);

  const solarPlexus = part(
    scaled(arcLathe([
      [0.298, 0.075], [0.280, 0.030], [0.258, -0.030], [0.242, -0.075],
    ], 20, 0, 2.3), 0.86, 1, 0.68), {
    id: "solar_plexus", name: "Solar Plexus Plate", color: C_SECOND,
    pos: [0, SOLAR_Y, 0.02], dir: [0, -0.15, 1],
    blurb: "Transition plate stepping the cuirass down into the abdominal stack. Its top edge rides under the chest lip so the seam stays closed through a full crouch.",
  });
  suit.add(solarPlexus);

  // waist liner — full shaped column behind the ab plates (decor, anchored to
  // the schematic datum; keeps the side and back silhouette closed)
  const waistLiner = new THREE.Mesh(
    scaled(fullLathe([
      [0.232, 0.270], [0.244, 0.150], [0.230, 0.020], [0.214, -0.100],
      [0.222, -0.200],
    ], 22), 0.93, 1, 0.66),
    holoSurface(C_SECOND)
  );
  waistLiner.position.set(0, WAIST_Y, 0);
  waistLiner.add(holoEdges(waistLiner.geometry));
  suit.add(waistLiner);

  // three overlapping ab plates — beveled trapezoid extrudes, shingled
  const abDefs = [
    { id: "ab_plate_1", name: "Upper Abdominal Plate", wT: 0.205, wB: 0.185,
      y: 0.205, z: 0.155, tilt: 0.06, dir: [0, -0.10, 1],
      blurb: "Top segment of the abdominal stack, lapping under the solar plexus plate. The three plates slide over one another for thirty degrees of trunk flex with zero gap." },
    { id: "ab_plate_2", name: "Mid Abdominal Plate", wT: 0.190, wB: 0.165,
      y: 0.100, z: 0.148, tilt: 0.12, dir: [0, -0.25, 1],
      blurb: "Middle slip-plate of the torso articulation. Its inner face carries the flexible power couplings bridging reactor bus to the leg trunks." },
    { id: "ab_plate_3", name: "Lower Abdominal Plate", wT: 0.175, wB: 0.150,
      y: 0.000, z: 0.142, tilt: 0.20, dir: [0, -0.40, 1],
      blurb: "Waist segment indexing directly off the pelvic girdle — the last plate to close during suit-up and the first to open for egress." },
  ];
  for (const d of abDefs) {
    suit.add(part(new THREE.ExtrudeGeometry(trapezoid(d.wT, d.wB, 0.125), EXTRUDE_PLATE), {
      id: d.id, name: d.name, color: C_SECOND,
      pos: [0, d.y, d.z], rot: [d.tilt, 0, 0], dir: d.dir, blurb: d.blurb,
    }));
  }

  // Back carapace: rear half-lathe, flatter than the chest, overlapping wrap
  const back = part(
    scaled(arcLathe([
      [0.150, 0.300], [0.245, 0.255], [0.300, 0.170], [0.318, 0.060],
      [0.310, -0.050], [0.288, -0.130], [0.262, -0.175],
    ], 26, Math.PI, Math.PI * 1.15), 0.88, 1, 0.62), {
    id: "back", name: "Back Carapace", color: C_STRUCT,
    pos: [0, 0.53, -0.005], dir: [0, 0.05, -1],
    blurb: "Dorsal shell carrying the stabilizer mounts and primary heat exchangers — the suit dumps nearly all waste heat straight aft, away from its own sensors.",
  });
  for (const s of [1, -1]) { // exhaust vents (decorative laminate)
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 0.016), back.material);
    vent.position.set(s * 0.12, 0.16, -0.185);
    vent.rotation.y = s * 0.15;
    back.add(vent);
  }
  suit.add(back);

  const spineRidge = part(new THREE.BoxGeometry(0.055, 0.60, 0.025), {
    id: "spine_ridge", name: "Spinal Ridge", color: C_SECOND,
    pos: [0, 0.25, -0.198], dir: [0, -0.2, -1],
    blurb: "Armored channel over the main power bus and fiber trunk running reactor to boots. Segmented vertebra housings let it flex with the abdominal stack.",
  });
  const vertGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.018, 12);
  for (let i = 0; i < 5; i++) {
    const v = new THREE.Mesh(vertGeo, spineRidge.material);
    v.rotation.x = Math.PI / 2;
    v.position.set(0, -0.24 + i * 0.12, -0.006);
    spineRidge.add(v);
  }
  suit.add(spineRidge);

  // wing stabilizers — thin extruded fins sweeping up and out off the back
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(0.10, 0.03);
  finShape.lineTo(0.16, 0.34);
  finShape.lineTo(0.055, 0.30);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.014, bevelEnabled: true, bevelThickness: 0.005,
    bevelSize: 0.004, bevelSegments: 1, curveSegments: 4,
  });
  for (const [suf, side, s] of [["l", "Left", 1], ["r", "Right", -1]]) {
    const fin = part(finGeo, {
      id: `stabilizer_${suf}`, name: `${side} Wing Stabilizer`, color: C_SECOND,
      pos: [s * 0.13, 0.60, -0.19], rot: [0.10, s * 0.35, 0],
      dir: [s * 0.5, 0.35, -1],
      blurb: "Deployable flight surface trimming yaw during supersonic dash. It folds flat against the carapace below Mach 0.8 to cut drag.",
    });
    fin.scale.set(s, 1, 1);
    suit.add(fin);
  }

  /* ==================== PELVIS ==================== */
  // The girdle is the assembly datum — every section indexes off it during
  // suit-up, so it is deliberately NOT a part(): it never explodes.
  const pelvis = new THREE.Mesh(
    scaled(fullLathe([
      [0.240, 0.130], [0.256, 0.050], [0.248, -0.030], [0.224, -0.100],
      [0.185, -0.165],
    ], 22), 0.97, 1, 0.72),
    holoSurface(C_STRUCT)
  );
  pelvis.position.set(0, HIP_Y, 0);
  pelvis.add(holoEdges(pelvis.geometry));
  suit.add(pelvis);

  // cod piece — beveled V-plate over the girdle front
  const codShape = new THREE.Shape();
  codShape.moveTo(-0.115, 0.055);
  codShape.lineTo(0.115, 0.055);
  codShape.lineTo(0.075, -0.030);
  codShape.lineTo(0.0, -0.095);
  codShape.lineTo(-0.075, -0.030);
  codShape.closePath();
  const cod = part(new THREE.ExtrudeGeometry(codShape, EXTRUDE_PLATE), {
    id: "cod_piece", name: "Cod Piece", color: C_SECOND,
    pos: [0, -0.235, 0.165], rot: [-0.20, 0, 0], dir: [0, -0.5, 1],
    blurb: "Angled deflector plate closing the girdle front. Its V-section sheds impacts down and outboard, away from the hip bearings on either side.",
  });
  suit.add(cod);

  /* ==================== LIMBS (mirrored; suit-left at +X) ==================== */
  // Shared symmetric geometries — baked scales, authored profile curves.
  const pauldronGeo = scaled(fullLathe([
    [0.001, 0.085], [0.065, 0.079], [0.117, 0.060], [0.150, 0.031],
    [0.166, -0.008], [0.172, -0.050], [0.181, -0.092],
  ], 22), 0.76, 0.95, 1.04);
  const deltoidGeo = fullLathe([
    [0.001, 0.060], [0.050, 0.054], [0.082, 0.038], [0.100, 0.012],
    [0.104, -0.030],
  ], 18);
  const bicepGeo = scaled(fullLathe([
    [0.082, 0.150], [0.094, 0.090], [0.099, 0.020], [0.092, -0.060],
    [0.080, -0.130], [0.084, -0.160],
  ], 20), 1, 1, 0.95);
  const elbowGeo = fullLathe([
    [0.001, 0.055], [0.040, 0.050], [0.060, 0.032], [0.068, 0.005],
    [0.064, -0.030],
  ], 16);
  const gauntletGeo = scaled(fullLathe([
    [0.088, 0.185], [0.098, 0.130], [0.090, 0.050], [0.081, -0.030],
    [0.076, -0.100], [0.085, -0.155], [0.088, -0.185],
  ], 20), 1, 1, 0.94);
  const hatchGeo = new THREE.BoxGeometry(0.024, 0.105, 0.058);
  const handGeo = scaled(new THREE.SphereGeometry(0.068, 14, 10), 0.85, 1.20, 0.62);
  const knuckleGeo = new THREE.BoxGeometry(0.070, 0.030, 0.050);
  const repulsorGeo = new THREE.CylinderGeometry(0.040, 0.040, 0.014, 18);
  const hipCopGeo = scaled(fullLathe([
    [0.001, 0.075], [0.055, 0.068], [0.090, 0.050], [0.108, 0.020],
    [0.112, -0.025], [0.118, -0.060],
  ], 18), 1, 0.90, 1.10);
  const thighGeo = scaled(fullLathe([
    [0.115, 0.235], [0.127, 0.135], [0.132, 0.030], [0.122, -0.070],
    [0.106, -0.170], [0.094, -0.240],
  ], 22), 1, 1, 0.92);
  const kneeGeo = scaled(arcLathe([
    [0.055, 0.085], [0.078, 0.045], [0.086, -0.005], [0.078, -0.055],
    [0.058, -0.090],
  ], 16, 0, 2.4), 1.05, 1, 1);
  const shinGeo = scaled(arcLathe([
    [0.090, 0.215], [0.098, 0.135], [0.092, 0.040], [0.082, -0.060],
    [0.075, -0.145], [0.080, -0.205], [0.090, -0.235],
  ], 20, 0, 3.4), 1, 1, 0.95);
  const crestGeo = new THREE.BoxGeometry(0.020, 0.30, 0.035);
  const calfGeo = arcLathe([
    [0.086, 0.170], [0.100, 0.100], [0.105, 0.030], [0.093, -0.060],
    [0.078, -0.150],
  ], 18, Math.PI, 2.5);
  const bootCuffGeo = scaled(fullLathe([
    [0.084, 0.100], [0.090, 0.040], [0.100, -0.020], [0.117, -0.080],
    [0.127, -0.115],
  ], 18), 1, 1, 0.95);
  const bootGeo = new THREE.BoxGeometry(0.160, 0.075, 0.270);
  const toeGeo = new THREE.BoxGeometry(0.135, 0.050, 0.095);
  const heelGeo = new THREE.BoxGeometry(0.125, 0.065, 0.075);
  const thrusterGeo = new THREE.CylinderGeometry(0.028, 0.050, 0.062, 14);

  const repulsors = [];
  const thrusters = [];

  for (const [suf, side, s] of [["l", "Left", 1], ["r", "Right", -1]]) {
    /* ----- shoulder & arm chain (explodes progressively along ±X) ----- */
    const pauldron = part(pauldronGeo, {
      id: `pauldron_${suf}`, name: `${side} Pauldron`, color: C_STRUCT,
      pos: [s * SHOULDER_X, 0.87, 0], rot: [0, 0, -s * 0.34], dir: [s, 0.55, 0],
      blurb: "Dome shoulder shell with a flared skirt, riding a three-ring bearing so the arm swings a full circle without exposing the joint. First plate to take a shoulder-check.",
    });
    suit.add(pauldron);

    const deltoid = part(deltoidGeo, {
      id: `deltoid_${suf}`, name: `${side} Deltoid Cap`, color: C_SECOND,
      pos: [s * (ARM_X - 0.01), 0.715, 0], rot: [0, 0, -s * 0.55], dir: [s, 0.3, 0],
      blurb: "Under-cap sealing the gap the pauldron sweeps over. It rotates with the arm while the pauldron floats above it — two layers, no exposed seam at any pose.",
    });
    suit.add(deltoid);

    const bicep = part(bicepGeo, {
      id: `bicep_${suf}`, name: `${side} Bicep Shell`, color: C_STRUCT,
      pos: [s * ARM_X, 0.55, 0], rot: [0, 0, -s * 0.07], dir: [s, 0.12, 0],
      blurb: "Muscle-profiled upper-arm shell around the bicep servo bundle. The bulge is not styling — the actuator stroke needs exactly that clearance at full curl.",
    });
    suit.add(bicep);

    const elbow = part(elbowGeo, {
      id: `elbow_${suf}`, name: `${side} Elbow Cop`, color: C_HILITE,
      pos: [s * 0.39, 0.385, -0.03], rot: [-1.3, 0, -s * 0.15], dir: [s, 0, -0.15],
      blurb: "Cupped dome over the elbow point, tracking the joint through its full arc. The rotary torque-assist servo lives directly beneath it.",
    });
    suit.add(elbow);

    const gauntlet = part(gauntletGeo, {
      id: `gauntlet_${suf}`, name: `${side} Gauntlet`, color: C_STRUCT,
      pos: [s * WRIST_X, 0.205, 0.005], rot: [0, 0, -s * 0.06], dir: [s, -0.12, 0],
      blurb: "Forearm shell flaring toward the cuff, housing the repulsor feed lines and a backup flight-control processor. The flare laps over the wrist bearing.",
    });
    suit.add(gauntlet);

    const hatch = part(hatchGeo, {
      id: `missile_hatch_${suf}`, name: `${side} Missile Hatch`, color: C_HILITE,
      pos: [s * 0.478, 0.265, 0.01], rot: [0, 0, -s * 0.06], dir: [s, -0.05, 0.35],
      blurb: "Flush door over the forearm munitions rack. It snaps open in a fifth of a second to deploy micro-missiles, then reseals to restore the aerodynamic line.",
    });
    suit.add(hatch);

    const hand = part(handGeo, {
      id: `hand_${suf}`, name: `${side} Hand`, color: C_SECOND,
      pos: [s * HAND_X, -0.02, 0.015], dir: [s, -0.28, 0],
      blurb: "Armored gauntlet hand with per-finger servo assist. Grip force is software-limited — the hardware could crush what the pilot only means to hold.",
    });
    const knuckle = new THREE.Mesh(knuckleGeo, hand.material);
    knuckle.position.set(0, 0.045, -0.028);
    knuckle.rotation.x = -0.25;
    hand.add(knuckle);
    suit.add(hand);

    const repulsor = part(repulsorGeo, {
      id: `repulsor_${suf}`, name: `${side} Palm Repulsor`, color: C_AMBER,
      pos: [s * HAND_X, -0.03, 0.062], rot: [Math.PI / 2, 0, 0],
      dir: [s * 0.85, -0.35, 0.5],
      blurb: "Variable-intensity muon-collimated thrust emitter set into the palm — flight control and the suit's signature weapon in the same 80-millimeter disc.",
    });
    repulsors.push(repulsor);
    suit.add(repulsor);

    /* ----- leg chain ----- */
    const hipCop = part(hipCopGeo, {
      id: `hip_cop_${suf}`, name: `${side} Hip Cop`, color: C_SECOND,
      pos: [s * 0.235, -0.125, 0], rot: [0, 0, -s * 0.95], dir: [s, 0.05, 0],
      blurb: "Dome plate shielding the hip bearing — the most heavily loaded joint in the suit. It overlaps girdle above and thigh shell below at every stride angle.",
    });
    suit.add(hipCop);

    const thigh = part(thighGeo, {
      id: `thigh_${suf}`, name: `${side} Thigh Guard`, color: C_STRUCT,
      pos: [s * LEG_X, -0.47, 0], rot: [0, 0, -s * 0.03], dir: [s, -0.1, 0.15],
      blurb: "Quad-profiled outer shell around the suit's largest single actuator. It absorbs full-speed landing loads so the pilot's femur doesn't have to.",
    });
    suit.add(thigh);

    // inner thigh plate — partial lathe facing the midline, layered over the guard
    const thighInner = part(
      scaled(arcLathe([
        [0.128, 0.110], [0.136, 0.010], [0.126, -0.090], [0.110, -0.175],
      ], 14, -s * Math.PI / 2, 1.9), 1, 1, 0.96), {
      id: `thigh_inner_${suf}`, name: `${side} Inner Thigh Plate`, color: C_SECOND,
      pos: [s * LEG_X, -0.46, 0], dir: [s * 0.3, -0.15, 0.9],
      blurb: "Sacrificial lamina on the inboard face where the legs scissor past each other in a sprint — it wears so the structural shell underneath never does.",
    });
    suit.add(thighInner);

    const knee = part(kneeGeo, {
      id: `knee_${suf}`, name: `${side} Knee Cop`, color: C_HILITE,
      pos: [s * LEG_X, KNEE_Y, 0.03], dir: [s * 0.35, -0.15, 1],
      blurb: "Curved cop over the knee bearing, rated for a three-point superhero landing. Torque assist here does most of the work in a standing jump to altitude.",
    });
    suit.add(knee);

    const shin = part(shinGeo, {
      id: `shin_${suf}`, name: `${side} Shin Greave`, color: C_STRUCT,
      pos: [s * LEG_X, -0.945, 0.008], dir: [s * 0.45, -0.25, 1],
      blurb: "Tapered greave wrapping shin and sides, flaring at the ankle to lap the boot cuff. The raised crest stiffens the plate against frontal strikes.",
    });
    const crest = new THREE.Mesh(crestGeo, shin.material);
    crest.position.set(0, 0.02, 0.088);
    crest.rotation.x = -0.06;
    shin.add(crest);
    suit.add(shin);

    const calf = part(calfGeo, {
      id: `calf_${suf}`, name: `${side} Calf Shell`, color: C_SECOND,
      pos: [s * LEG_X, -0.925, -0.015], dir: [s * 0.4, -0.25, -1],
      blurb: "Rear shell with the gastrocnemius bulge profiled in — it shields the boot's fuel and coolant risers and gives the side view its calf curve.",
    });
    suit.add(calf);

    const bootCuff = part(bootCuffGeo, {
      id: `boot_cuff_${suf}`, name: `${side} Boot Cuff`, color: C_SECOND,
      pos: [s * LEG_X, ANKLE_Y, 0.005], dir: [s * 0.6, -0.6, 0],
      blurb: "Flared collar mating greave to boot. The flare is the silhouette's final taper break — and the expansion joint that lets the ankle gimbal under thrust.",
    });
    suit.add(bootCuff);

    const boot = part(bootGeo, {
      id: `boot_${suf}`, name: `${side} Flight Boot`, color: C_STRUCT,
      pos: [s * LEG_X, -1.255, 0.045], dir: [s * 0.15, -1, 0.1],
      blurb: "Landing gear, ground locomotion and thrust structure in one casting. The sole is ablative and field-replaceable — it takes the heat so the ankle servos don't.",
    });
    const toe = new THREE.Mesh(toeGeo, boot.material);
    toe.position.set(0, 0.008, 0.155);
    toe.rotation.x = 0.14;
    boot.add(toe);
    const heel = new THREE.Mesh(heelGeo, boot.material);
    heel.position.set(0, 0.006, -0.105);
    boot.add(heel);
    suit.add(boot);

    const thruster = part(thrusterGeo, {
      id: `thruster_${suf}`, name: `${side} Boot Thruster`, color: C_AMBER,
      pos: [s * LEG_X, SOLE_Y, -0.095], dir: [s * 0.1, -1, -0.35],
      blurb: "Heel thruster nozzle, gimballed eight degrees. With both palm repulsors it forms the four-point thrust diamond that keeps a hover rock-steady.",
    });
    thrusters.push(thruster);
    suit.add(thruster);
  }

  /* ==================== SCHEMATIC LAYER ==================== */
  g.add(schematicFrame(1.5, 2.8));
  g.add(schematicRing(0.78, SHOULDER_Y));                       // shoulder datum
  g.add(dimensionLine([1.05, SOLE_Y, 0], [1.05, HEAD_TOP, 0])); // overall height
  g.add(dimensionLine([-0.56, -0.03, 0.25], [0.56, -0.03, 0.25])); // wingspan
  g.add(dimensionLine([-0.115, 0.465, 0.30], [0.115, 0.465, 0.30])); // reactor bore

  const tag = (txt, size, pos) => {
    const sp = textSprite(txt, size);
    sp.position.set(...pos);
    return sp;
  };
  g.add(tag("MK VII", 0.26, [0.62, 1.40, 0]));
  g.add(tag("ARC REACTOR", 0.17, [-0.78, 0.62, 0.30]));
  g.add(tag("REPULSOR", 0.15, [0.92, -0.16, 0.15]));
  g.add(tag("THRUSTER", 0.15, [-0.75, -1.18, -0.05]));

  /* ==================== POWER RHYTHM ====================
     Reactor breathes, repulsors answer, thrusters idle last in the phase
     chain, optics flicker slow. The viewer owns all group motion — this
     never translates anything. */
  return {
    group: g,
    animate(dt, t) {
      const tt = Number.isFinite(t) ? t : 0;
      const beat = tt * 2.6;
      boost(reactorCore, 0.55 + Math.sin(beat) * 0.38);              // breathing
      boost(reactorHousing, 0.14 + Math.sin(beat - 0.6) * 0.11);
      boost(reactorCoil, 0.20 + Math.sin(beat - 0.3) * 0.16);
      boost(repulsors[0], 0.35 + Math.sin(beat + 2.0) * 0.30);       // offset pulses
      boost(repulsors[1], 0.35 + Math.sin(beat + 2.4) * 0.30);
      boost(thrusters[0], 0.30 + Math.sin(beat + 4.1) * 0.26);
      boost(thrusters[1], 0.30 + Math.sin(beat + 4.5) * 0.26);
      const eyeGlow =                                                // slow flicker
        0.40 + Math.sin(tt * 1.2) * 0.18 + Math.sin(tt * 6.7 + 1.3) * 0.07;
      boost(eyes[0], eyeGlow);
      boost(eyes[1], eyeGlow);
    },
  };
});
