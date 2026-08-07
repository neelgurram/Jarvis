// Desktop PC — full ATX mid-tower interior at motherboard-photo fidelity.
// Open-frame chassis (12 beams + translucent panels), a populated vertical
// motherboard (VRM bank, chipset heatsink, M.2 drive, four RAM slots with
// two sticks, 24-pin and 8-pin power, SATA block, rear I/O), CPU under a
// proper tower cooler (cold plate, four bent heatpipes, fin stack, fan),
// a shrouded dual-fan GPU seated in its PCIe slot, PSU with amber cable
// bundles routed to board and card, and two spinning case fans.
// Explode pulls everything along its real assembly axis.
import * as THREE from "three";
import { part, textSprite, schematicFrame, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

const C_STRUCT = 0x4de8ff;
const C_SECOND = 0x1fa8c9;
const C_HILITE = 0x7cebff;
const C_POWER = 0xffb84d; // energy only — PSU cabling

function tubeGeo(pts, radius, seg = 22, rad = 7) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, seg, radius, rad, false);
}

registerModel("pc", "Desktop PC", () => {
  const g = new THREE.Group();
  const spinners = []; // hubs to rotate in animate()

  /* A fan assembly: selectable hub part with 7 pitched blades + static frame
     ring. axis "z" faces front/rear, axis "y" faces down (GPU fans). */
  function makeFan(radius, axis, opts) {
    const grp = new THREE.Group();
    const hub = part(new THREE.CylinderGeometry(radius * 0.3, radius * 0.3, 0.055, 12), {
      ...opts, rot: axis === "z" ? [Math.PI / 2, 0, 0] : [0, 0, 0],
    });
    const bladeGeo = new THREE.BoxGeometry(radius * 0.34, 0.006, radius * 0.8);
    for (let b = 0; b < 7; b++) {
      const blade = new THREE.Mesh(bladeGeo, hub.material);
      blade.rotation.y = (b / 7) * Math.PI * 2;
      blade.translateZ(radius * 0.55);
      blade.rotateZ(0.5); // blade pitch
      hub.add(blade);
    }
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(radius * 1.04, 0.018, 6, 28), hub.material);
    if (axis === "y") ring.rotation.x = Math.PI / 2;
    grp.add(hub, ring);
    spinners.push(hub);
    return grp;
  }

  /* ---------------- chassis: open frame of 12 beams ---------------- */
  const hw = 0.55, hh = 1.02, hd = 1.02, bt = 0.055;
  const vertGeo = new THREE.BoxGeometry(bt, hh * 2, bt);
  const xBeamGeo = new THREE.BoxGeometry(hw * 2, bt, bt);
  const zBeamGeo = new THREE.BoxGeometry(bt, bt, hd * 2);
  const frameGeo = vertGeo.clone();
  frameGeo.translate(hw, 0, hd); // part geometry = the front-right corner post
  const frame = part(frameGeo, {
    id: "frame", name: "Chassis Frame", color: C_SECOND,
    blurb: "The steel skeleton everything bolts to. Also the electrical ground plane — and the airflow duct, steering intake air front-to-back across every hot part.",
    dir: [0, 1, 0],
  });
  // frame mesh sits at the origin, so child beams use plain case coordinates
  for (const [x, z] of [[-hw, hd], [hw, -hd], [-hw, -hd]]) {
    const b = new THREE.Mesh(vertGeo, frame.material);
    b.position.set(x, 0, z);
    frame.add(b);
  }
  for (const y of [-hh, hh]) for (const z of [-hd, hd]) {
    const b = new THREE.Mesh(xBeamGeo, frame.material);
    b.position.set(0, y, z);
    frame.add(b);
  }
  for (const y of [-hh, hh]) for (const x of [-hw, hw]) {
    const b = new THREE.Mesh(zBeamGeo, frame.material);
    b.position.set(x, y, 0);
    frame.add(b);
  }
  g.add(frame);

  // translucent panels
  g.add(part(new THREE.BoxGeometry(0.015, 1.9, 1.9), {
    id: "glass_panel", name: "Tempered Glass Panel", color: C_HILITE,
    blurb: "The show-off side. Tempered glass shatters into safe pebbles instead of shards — and turns the build into furniture.",
    pos: [-0.56, 0, 0], dir: [-1, 0, 0.2],
  }));
  const front = part(new THREE.BoxGeometry(1.05, 1.95, 0.02), {
    id: "front_panel", name: "Front Mesh Panel", color: C_SECOND,
    blurb: "Perforated mesh: the least glamorous part with the biggest thermal job. A choked front panel can cost the whole system 5-10 °C.",
    pos: [0, 0, 1.05], dir: [0, 0, 1],
  });
  for (let i = 0; i < 3; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.02, 0.03), front.material);
    slat.position.set(0, -0.6 + i * 0.6, 0.02);
    front.add(slat);
  }
  g.add(front);

  /* ---------------- motherboard + on-board decoration ---------------- */
  const mobo = part(new THREE.BoxGeometry(0.035, 1.55, 1.6), {
    id: "motherboard", name: "Motherboard",
    blurb: "The nervous system. Multiple copper layers route power and PCIe lanes between every socket — the CPU talks to everything through these traces.",
    pos: [0.47, 0.10, -0.10], color: C_STRUCT, dir: [1, 0, 0],
  });
  // decorative surface-mount population (part-local coords; board face is -x)
  const decor = (geo, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, mobo.material);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    mobo.add(m);
  };
  decor(new THREE.CylinderGeometry(0.05, 0.05, 0.014, 16), -0.026, -0.30, 0.30, 0, 0, Math.PI / 2); // CMOS battery
  decor(new THREE.BoxGeometry(0.015, 0.05, 0.05), -0.025, -0.35, -0.15); // BIOS chip
  decor(new THREE.BoxGeometry(0.02, 0.08, 0.18), -0.028, -0.55, 0.62);   // audio block
  for (let i = 0; i < 6; i++)
    decor(new THREE.CylinderGeometry(0.014, 0.014, 0.05, 8), -0.04, 0.42, -0.66 + i * 0.05, 0, 0, Math.PI / 2); // caps
  for (let i = 0; i < 3; i++)
    decor(new THREE.BoxGeometry(0.02, 0.03, 0.06), -0.025, 0.60, 0.52 + i * 0.1); // fan headers
  decor(new THREE.BoxGeometry(0.02, 0.04, 0.14), -0.025, -0.66, 0.74); // front-panel header
  g.add(mobo);

  /* ---------------- CPU + tower cooler ---------------- */
  const cpu = part(new THREE.BoxGeometry(0.045, 0.26, 0.26), {
    id: "cpu", name: "CPU",
    blurb: "The brain: billions of transistors executing billions of instructions per second. Nearly all of that work leaves as heat through the metal lid.",
    pos: [0.43, 0.55, -0.35], color: C_HILITE, dir: [-1, 0.3, 0],
  });
  for (const dz of [-0.155, 0.155]) { // socket retention arms
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.30, 0.03), cpu.material);
    arm.position.set(0.005, 0, dz);
    cpu.add(arm);
  }
  g.add(cpu);

  g.add(part(new THREE.BoxGeometry(0.07, 0.18, 0.18), {
    id: "cooler_base", name: "Cooler Cold Plate",
    blurb: "Machined copper pressed onto the CPU lid through a whisper of thermal paste. Every watt the chip makes crosses this one joint first.",
    pos: [0.37, 0.55, -0.35], color: C_SECOND, dir: [-1, 0.2, 0],
  }));

  // four heatpipes: rise off the plate, bend, run vertically through the fins
  const pipePath = (xp, zo) => tubeGeo([
    [0.40, 0.47, -0.35 + (zo + 0.35) * 0.4],
    [0.33, 0.42, zo],
    [xp, 0.50, zo],
    [xp, 0.90, zo],
  ], 0.016, 22, 6);
  const pipes = [[0.10, -0.42], [0.10, -0.28], [0.22, -0.42], [0.22, -0.28]];
  const heatpipes = part(pipePath(...pipes[0]), {
    id: "heatpipes", name: "Heat Pipes",
    blurb: "Sealed copper tubes with a drop of fluid inside. It boils at the hot end, races up as vapor, condenses in the fins — moving heat far faster than solid metal could.",
    color: C_SECOND, dir: [-1, 0.4, 0],
  });
  for (let i = 1; i < 4; i++)
    heatpipes.add(new THREE.Mesh(pipePath(...pipes[i]), heatpipes.material));
  g.add(heatpipes);

  // fin stack: 11 horizontal aluminum plates
  const finGeo = new THREE.BoxGeometry(0.30, 0.012, 0.34);
  const finStack = part(finGeo.clone(), {
    id: "fin_stack", name: "Cooler Fin Stack",
    blurb: "Dozens of aluminum plates multiplying the surface area to shed heat into moving air. More area, more cooling — physics you can stack.",
    pos: [0.16, 0.38, -0.35], color: C_SECOND, dir: [-1, 0.6, 0],
  });
  for (let i = 1; i < 11; i++) {
    const fin = new THREE.Mesh(finGeo, finStack.material);
    fin.position.set(0, i * 0.05, 0);
    finStack.add(fin);
  }
  g.add(finStack);

  const coolerFan = makeFan(0.17, "z", {
    id: "cooler_fan", name: "Cooler Fan", color: C_STRUCT,
    blurb: "Clipped to the fin stack, pushing air through the plates toward the rear exhaust. Spins 500-2000 rpm, chasing the CPU's temperature.",
    dir: [0, 0.3, 1],
  });
  coolerFan.position.set(0.16, 0.62, -0.13);
  g.add(coolerFan);

  /* ---------------- RAM: four slots, two sticks ---------------- */
  const slotGeo = new THREE.BoxGeometry(0.025, 0.80, 0.045);
  const ramSlots = part(slotGeo.clone(), {
    id: "ram_slots", name: "RAM Slots (DIMM)",
    blurb: "Four DDR channels' worth of edge connectors. Populating two matched sticks unlocks dual-channel mode — double the memory lane width for free.",
    pos: [0.44, 0.50, 0.06], color: C_SECOND, dir: [-1, 0.2, 0],
  });
  for (let i = 1; i < 4; i++) {
    const slot = new THREE.Mesh(slotGeo, ramSlots.material);
    slot.position.set(0, 0, i * 0.1);
    ramSlots.add(slot);
  }
  g.add(ramSlots);
  for (const [n, z] of [[1, 0.06], [2, 0.26]]) {
    g.add(part(new THREE.BoxGeometry(0.045, 0.74, 0.032), {
      id: `ram${n}`, name: "RAM Stick",
      blurb: "Working memory. Blisteringly fast, totally volatile — everything currently running lives here and evaporates at power-off.",
      pos: [0.415, 0.53, z], color: C_HILITE, dir: [-0.5, 1, 0],
    }));
  }

  /* ---------------- chipset, M.2, VRM, connectors, I/O ---------------- */
  const chipset = part(new THREE.BoxGeometry(0.05, 0.20, 0.20), {
    id: "chipset", name: "Chipset Heatsink",
    blurb: "Under this finned block lives the chipset — the CPU's southbridge secretary, fanning out extra USB, SATA and PCIe lanes it doesn't handle itself.",
    pos: [0.43, -0.28, -0.30], color: C_SECOND, dir: [-1, -0.3, 0],
  });
  for (const dz of [-0.06, 0, 0.06]) {
    const finP = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.18, 0.03), chipset.material);
    finP.position.set(-0.035, 0, dz);
    chipset.add(finP);
  }
  g.add(chipset);

  const m2 = part(new THREE.BoxGeometry(0.025, 0.045, 0.40), {
    id: "m2_ssd", name: "M.2 NVMe SSD",
    blurb: "A gum-stick of flash talking PCIe directly — no cables, no SATA bottleneck. Loads in seconds what spinning disks took minutes to find.",
    pos: [0.435, 0.05, -0.30], color: C_HILITE, dir: [-1, 0.4, 0.2],
  });
  const m2hs = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.04, 0.36), m2.material);
  m2hs.position.set(-0.018, 0, 0);
  m2.add(m2hs);
  g.add(m2);

  const vrm = part(new THREE.BoxGeometry(0.05, 0.10, 0.45), {
    id: "vrm", name: "VRM Bank",
    blurb: "Voltage regulators stepping the PSU's 12 V down to the CPU's ~1.2 V at over a hundred amps. The chokes and MOSFETs below this heatsink run hot enough to need it.",
    pos: [0.43, 0.88, -0.38], color: C_SECOND, dir: [-1, 0.6, -0.2],
  });
  for (let i = 0; i < 6; i++) { // choke row
    const choke = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.045, 0.05), vrm.material);
    choke.position.set(0, -0.085, -0.17 + i * 0.068);
    vrm.add(choke);
  }
  for (let i = 0; i < 8; i++) { // MOSFET row
    const fet = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.025, 0.035), vrm.material);
    fet.position.set(0.005, -0.135, -0.18 + i * 0.05);
    vrm.add(fet);
  }
  g.add(vrm);

  g.add(part(new THREE.BoxGeometry(0.05, 0.26, 0.09), {
    id: "atx24", name: "24-pin ATX Connector",
    blurb: "The main power umbilical from the PSU. Two dozen pins carrying every voltage rail the board needs, keyed so it only fits one way.",
    pos: [0.43, 0.30, 0.62], color: C_SECOND, dir: [-1, 0, 0.5],
  }));
  g.add(part(new THREE.BoxGeometry(0.05, 0.06, 0.14), {
    id: "eps8", name: "8-pin EPS Connector",
    blurb: "Dedicated CPU power, tucked in the awkward top corner. Forgetting this cable is the classic 'new build won't POST' mistake.",
    pos: [0.43, 0.95, -0.60], color: C_SECOND, dir: [-1, 0.5, 0],
  }));

  const sata = part(new THREE.BoxGeometry(0.05, 0.07, 0.06), {
    id: "sata", name: "SATA Ports",
    blurb: "Four right-angle data ports for 2.5-inch drives and hard disks. Capped at 600 MB/s — quaint next to NVMe, still fine for bulk storage.",
    pos: [0.43, -0.42, 0.52], color: C_SECOND, dir: [-1, -0.3, 0.5],
  });
  for (let i = 1; i < 4; i++) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.06), sata.material);
    p.position.set(0, 0, -i * 0.08);
    sata.add(p);
  }
  g.add(sata);

  const io = part(new THREE.BoxGeometry(0.09, 0.38, 0.10), {
    id: "io_block", name: "Rear I/O Block",
    blurb: "The board's public face: USB stack, Ethernet, audio jacks and video out, all shielded behind one plate at the rear of the case.",
    pos: [0.41, 0.62, -0.85], color: C_SECOND, dir: [0, 0.3, -1],
  });
  for (let i = 0; i < 5; i++) {
    const port = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.045, 0.07), io.material);
    port.position.set(-0.055, -0.14 + i * 0.07, 0);
    io.add(port);
  }
  g.add(io);

  /* ---------------- GPU in its PCIe slot ---------------- */
  g.add(part(new THREE.BoxGeometry(0.025, 0.045, 0.85), {
    id: "pcie_slot", name: "PCIe x16 Slot",
    blurb: "Sixteen lanes of PCIe wired straight to the CPU — the widest, fastest expansion path on the board, reserved for the graphics card.",
    pos: [0.44, -0.02, 0.0], color: C_SECOND, dir: [-1, -0.3, 0],
  }));

  const gpuPcb = part(new THREE.BoxGeometry(0.42, 0.022, 1.15), {
    id: "gpu_pcb", name: "GPU Board",
    blurb: "A computer on a card: graphics processor, its own VRAM ring and its own VRM. Thousands of small cores crunching pixels and parallel math.",
    pos: [0.23, -0.075, -0.15], color: C_STRUCT, dir: [-0.7, -0.5, 0.2],
  });
  const die = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.012, 0.11), gpuPcb.material);
  die.position.set(0.02, 0.017, -0.05);
  gpuPcb.add(die);
  for (let i = 0; i < 8; i++) { // VRAM ring around the die
    const a = (i / 8) * Math.PI * 2;
    const vr = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.008, 0.045), gpuPcb.material);
    vr.position.set(0.02 + Math.cos(a) * 0.11, 0.015, -0.05 + Math.sin(a) * 0.11);
    gpuPcb.add(vr);
  }
  const edgeCon = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.8), gpuPcb.material);
  edgeCon.position.set(0.2, -0.01, 0.15);
  gpuPcb.add(edgeCon);
  g.add(gpuPcb);

  const shroud = part(new THREE.BoxGeometry(0.44, 0.13, 1.18), {
    id: "gpu_shroud", name: "GPU Shroud & Heatsink",
    blurb: "Under the plastic: a vapor chamber and a fin stack running the card's full length. The shroud ducts the fans' air through it and out the vents.",
    pos: [0.23, -0.165, -0.15], color: C_SECOND, dir: [-0.3, -1, 0.3],
  });
  const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.40, 0.025), shroud.material);
  bracket.position.set(-0.16, 0.09, -0.60);
  shroud.add(bracket);
  g.add(shroud);

  for (const [n, z] of [[1, -0.45], [2, 0.13]]) {
    const gf = makeFan(0.15, "y", {
      id: `gpu_fan${n}`, name: "GPU Fan", color: C_STRUCT,
      blurb: "Axial fan pulling air up through the card's fin stack. Below ~60 °C both fans stop entirely — silence until the load arrives.",
      dir: [0, -1, 0],
    });
    gf.position.set(0.23, -0.245, z);
    g.add(gf);
  }

  /* ---------------- PSU + cable bundles ---------------- */
  const psu = part(new THREE.BoxGeometry(0.90, 0.42, 0.78), {
    id: "psu", name: "Power Supply",
    blurb: "Converts wall AC into tightly regulated 12 V, 5 V and 3.3 V rails. A quality unit dies quietly protecting everything downstream; a cheap one takes the build with it.",
    pos: [-0.02, -0.79, -0.58], color: C_SECOND, dir: [0, -1, -0.4],
  });
  const grille = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.012, 6, 24), psu.material);
  grille.rotation.x = Math.PI / 2;
  grille.position.set(0.15, 0.215, 0);
  psu.add(grille);
  for (let i = 0; i < 3; i++) { // modular cable sockets on the front face
    const sock = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.05, 0.02), psu.material);
    sock.position.set(-0.25 + i * 0.18, -0.05, 0.40);
    psu.add(sock);
  }
  g.add(psu);

  const cable = (id, name, blurb, pts, r, dir) => {
    const c = part(tubeGeo(pts, r), { id, name, blurb, color: C_POWER, dir });
    return c;
  };
  const atxCable = cable("cable_atx", "24-pin Cable Bundle",
    "The thickest rope in the case, hauling every rail from PSU to motherboard. Good builds route it behind the tray; holograms get to show it off.",
    [[-0.02, -0.56, -0.20], [0.18, -0.30, 0.30], [0.38, 0.05, 0.62], [0.42, 0.26, 0.62]],
    0.035, [0, 0.3, 1]);
  const atx2 = new THREE.Mesh(tubeGeo(
    [[-0.06, -0.56, -0.16], [0.14, -0.28, 0.34], [0.34, 0.06, 0.66], [0.40, 0.24, 0.66]],
    0.025), atxCable.material);
  atxCable.add(atx2);
  g.add(atxCable);
  g.add(cable("cable_eps", "CPU Power Cable",
    "Runs from the PSU up behind the board to the 8-pin EPS header — the long way around, because the short way would block the airflow.",
    [[-0.25, -0.56, -0.75], [-0.30, 0.20, -0.92], [0.05, 0.85, -0.85], [0.40, 0.94, -0.62]],
    0.028, [-0.3, 0.6, -1]));
  g.add(cable("cable_pcie", "PCIe Power Cable",
    "Feeds the GPU the current its slot can't: the slot supplies 75 W, the card wants several times that. This cable makes up the difference.",
    [[0.10, -0.56, -0.35], [0.30, -0.36, -0.05], [0.28, -0.16, 0.30], [0.24, -0.10, 0.40]],
    0.028, [0, -0.6, 1]));
  g.add(cable("cable_sata", "SATA Power Cable",
    "The flat ribbon daisy-chaining power to 2.5-inch drives and anything else living on the storage shelf.",
    [[-0.32, -0.56, 0.10], [-0.10, -0.44, 0.48], [0.28, -0.42, 0.58], [0.40, -0.42, 0.54]],
    0.02, [-0.5, -0.4, 1]));

  /* ---------------- case fans + front I/O + 2.5" SSD ---------------- */
  const frontFan = makeFan(0.24, "z", {
    id: "fan_front", name: "Intake Fan", color: C_STRUCT,
    blurb: "Pulls cool room air in through the mesh and washes it across the GPU and drives. Slightly overpowered on purpose — positive pressure keeps dust out.",
    dir: [0, 0.2, 1],
  });
  frontFan.position.set(0, 0.30, 0.97);
  g.add(frontFan);
  const rearFan = makeFan(0.20, "z", {
    id: "fan_rear", name: "Exhaust Fan", color: C_STRUCT,
    blurb: "Sits right behind the CPU cooler, throwing its hot exhaust straight out of the case before it can recirculate.",
    dir: [0, 0.2, -1],
  });
  rearFan.position.set(0, 0.62, -0.97);
  g.add(rearFan);

  const fio = part(new THREE.BoxGeometry(0.30, 0.05, 0.18), {
    id: "front_io", name: "Front I/O",
    blurb: "Power button, USB and a headphone jack, wired down to that fiddly front-panel header on the motherboard's bottom edge.",
    pos: [0, 1.05, 0.85], color: C_HILITE, dir: [0, 1, 0.3],
  });
  const pwrBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 12), fio.material);
  pwrBtn.position.set(0.09, 0.032, 0);
  fio.add(pwrBtn);
  for (const dx of [-0.03, -0.09]) {
    const usb = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.015, 0.02), fio.material);
    usb.position.set(dx, 0.03, 0);
    fio.add(usb);
  }
  g.add(fio);

  const ssd = part(new THREE.BoxGeometry(0.30, 0.045, 0.42), {
    id: "ssd", name: "2.5-inch SSD",
    blurb: "SATA flash storage on the shelf — the budget tier of solid state. Slower lane than M.2, but your files still survive power-off here all the same.",
    pos: [-0.30, -0.50, 0.55], color: C_HILITE, dir: [-0.8, -0.4, 0.6],
  });
  const tray = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.01, 0.46), ssd.material);
  tray.position.set(0, -0.03, 0);
  ssd.add(tray);
  g.add(ssd);

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.5, 2.4));
  g.add(dimensionLine([-0.80, -hh, 1.10], [-0.80, hh, 1.10]));    // height
  g.add(dimensionLine([-0.70, -1.18, -hd], [-0.70, -1.18, hd]));  // depth
  g.add(dimensionLine([-hw, -1.18, 1.18], [hw, -1.18, 1.18]));    // width

  const tag = (txt, size, pos) => {
    const s = textSprite(txt, size);
    s.position.set(...pos);
    return s;
  };
  g.add(tag("ATX MID-TOWER", 0.20, [0, 1.32, 0]));
  g.add(tag("INTAKE", 0.15, [0, -0.15, 1.32]));
  g.add(tag("EXHAUST", 0.15, [0, 0.95, -1.28]));
  g.add(tag("GPU", 0.15, [-0.35, -0.16, 0.55]));
  g.add(tag("PSU", 0.15, [-0.72, -0.80, -0.15]));

  g.scale.setScalar(0.75);

  return {
    group: g,
    animate(dt) {
      const d = Number.isFinite(dt) ? Math.min(dt, 0.1) : 0;
      const speeds = [9, 11, 11.5, 6, 7]; // cooler, gpu1, gpu2, front, rear
      for (let i = 0; i < spinners.length; i++)
        spinners[i].rotation.y += d * (speeds[i % speeds.length] || 7);
    },
  };
});
