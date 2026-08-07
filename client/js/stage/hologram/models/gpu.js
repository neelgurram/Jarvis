// GPU — a modern graphics card rendered as a 3D engineering schematic.
// Card lies flat: PCB plane at y=0, cooler stack above, backplate below.
// 29 selectable parts + decorative pin/cap/fin/blade arrays, 3 spinning
// axial fans, heatpipes as real tube curves, and a dimensioned frame.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("gpu", "Graphics Card", () => {
  const g = new THREE.Group();

  /* ---------------- PCB + backplate ---------------- */
  g.add(part(new THREE.BoxGeometry(2.4, 0.045, 1.1), {
    id: "pcb", name: "PCB", color: 0x1fa8c9,
    blurb: "12-layer printed circuit board carrying every trace between die, memory and power stages. 21 Gbps signalling forces the VRAM within millimetres of the GPU.",
    pos: [0, 0, 0], dir: [0, -1, 0.3],
  }));
  g.add(part(new THREE.BoxGeometry(2.32, 0.025, 1.06), {
    id: "backplate", name: "Backplate", color: 0x1fa8c9,
    blurb: "Metal backplate. Stiffens the PCB against cooler sag and wicks a little heat off the memory backside.",
    pos: [0, -0.062, 0], dir: [0, -1, -0.3],
  }));

  /* ---------------- die + hot-spot glow ---------------- */
  const die = part(new THREE.BoxGeometry(0.36, 0.055, 0.36), {
    id: "die", name: "GPU Die", color: 0x7cebff,
    blurb: "The GPU die — tens of billions of transistors arranged into streaming multiprocessors, executing thousands of threads in lock-step.",
    pos: [0, 0.05, 0], dir: [0, 1, 0],
  });
  const glowMat = holoSurface(0xffb84d); // hot-spot shimmer, animated below
  const dieGlow = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.015, 0.3), glowMat);
  dieGlow.position.set(0, 0.04, 0);
  die.add(dieGlow);
  g.add(die);

  /* ---------------- 8 VRAM chips ringing the die ---------------- */
  const vramSpots = [
    [-0.3, -0.38], [0, -0.38], [0.3, -0.38],
    [-0.3, 0.38], [0, 0.38], [0.3, 0.38],
    [-0.44, 0], [0.44, 0],
  ];
  vramSpots.forEach(([x, z], i) => {
    const side = Math.abs(x) > 0.4;
    g.add(part(new THREE.BoxGeometry(0.2, 0.035, 0.16), {
      id: `vram${i + 1}`, name: "VRAM (GDDR7)",
      blurb: "GDDR memory chip. Eight of them ring the die on matched-length traces, together moving roughly a terabyte per second over a 256-bit bus.",
      pos: [x, 0.04, z], rot: side ? [0, Math.PI / 2, 0] : [0, 0, 0],
      dir: [x, 1.2, z],
    }));
  });

  /* ---------------- VRM banks + inductor row ---------------- */
  for (const [bank, z] of [["a", -0.24], ["b", 0.24]]) {
    const plate = part(new THREE.BoxGeometry(0.4, 0.03, 0.24), {
      id: `vrm_${bank}`, name: `VRM Bank ${bank.toUpperCase()}`, color: 0x1fa8c9,
      blurb: "Voltage regulator bank. Steps 12 V down to the ~1 V core rail, switching at hundreds of kHz; the capacitor row smooths every pulse.",
      pos: [0.78, 0.04, z], dir: [0.5, 1, z > 0 ? 0.4 : -0.4],
    });
    const capGeo = new THREE.CylinderGeometry(0.035, 0.035, 0.1, 10);
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 4; c++) {
        const cap = new THREE.Mesh(capGeo, plate.material);
        cap.position.set(-0.135 + c * 0.09, 0.065, (r ? 0.055 : -0.055));
        plate.add(cap);
      }
    }
    g.add(plate);
  }
  const chokeGeo = new THREE.BoxGeometry(0.1, 0.055, 0.1);
  const choke = part(chokeGeo, {
    id: "inductors", name: "Inductor Array", color: 0x1fa8c9,
    blurb: "Power-stage inductors. Each choke stores energy between VRM switching cycles, filtering ripple before current reaches the die.",
    pos: [0.52, 0.05, -0.3], dir: [0.3, 1, 0],
  });
  for (let i = 1; i < 6; i++) {
    const m = new THREE.Mesh(chokeGeo, choke.material);
    m.position.set(0, 0, i * 0.12);
    choke.add(m);
  }
  g.add(choke);

  /* ---------------- 4 heatpipes over the die ---------------- */
  for (const [i, z] of [-0.33, -0.11, 0.11, 0.33].entries()) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-1.0, 0.09, z),
      new THREE.Vector3(-0.5, 0.15, z * 0.8),
      new THREE.Vector3(0, 0.11, z * 0.6),
      new THREE.Vector3(0.5, 0.15, z * 0.8),
      new THREE.Vector3(1.0, 0.09, z),
    ]);
    g.add(part(new THREE.TubeGeometry(curve, 22, 0.028, 8), {
      id: `heatpipe${i + 1}`, name: "Heatpipe",
      blurb: "Sintered copper heatpipe. Working fluid evaporates over the die, condenses in the fin stack, and wicks back — moving heat with no moving parts.",
      dir: [0, 1, z * 1.2],
    }));
  }

  /* ---------------- fin stack (14 thin fins) ---------------- */
  const finGeo = new THREE.BoxGeometry(2.15, 0.16, 0.014);
  const fin = part(finGeo, {
    id: "fins", name: "Fin Stack",
    blurb: "Aluminium fin stack. Spreads ~300 W of die heat into a huge surface area for the axial fans to scrub away.",
    pos: [0, 0.18, -0.455], dir: [0, 0.12, -1],
  });
  for (let i = 1; i < 14; i++) {
    const f = new THREE.Mesh(finGeo, fin.material);
    f.position.set(0, 0, i * 0.07);
    fin.add(f);
  }
  g.add(fin);

  /* ---------------- 3 axial fans (spinning) ---------------- */
  const hubs = [];
  const bladeGeo = new THREE.BoxGeometry(0.085, 0.012, 0.3);
  bladeGeo.rotateZ(0.5);            // blade pitch, baked into the geometry
  bladeGeo.translate(0, 0, 0.21);   // grow outward from the hub
  ["a", "b", "c"].forEach((tag, i) => {
    const hub = part(new THREE.CylinderGeometry(0.09, 0.09, 0.07, 14), {
      id: `fan_${tag}`, name: `Axial Fan ${tag.toUpperCase()}`,
      blurb: "Axial cooling fan. Pushes air down through the fin stack; neighbouring fans counter-rotate to cut turbulence between them.",
      pos: [-0.8 + i * 0.8, 0.37, 0], dir: [0, 1, 0],
    });
    for (let b = 0; b < 9; b++) {
      const blade = new THREE.Mesh(bladeGeo, hub.material);
      blade.rotation.y = (b / 9) * Math.PI * 2;
      hub.add(blade);
    }
    g.add(hub);
    hubs.push(hub);
  });

  /* ---------------- shroud frame + fan rings ---------------- */
  const railGeo = new THREE.BoxGeometry(2.42, 0.05, 0.07);
  const shroud = part(railGeo, {
    id: "shroud", name: "Shroud", color: 0x1fa8c9,
    blurb: "Fan shroud. Ducts intake air down through the fins instead of letting it spill off the card edges.",
    pos: [0, 0.42, -0.545], dir: [0, 1, 0],
  });
  const rail2 = new THREE.Mesh(railGeo, shroud.material);
  rail2.position.set(0, 0, 1.09);
  shroud.add(rail2);
  const capGeo2 = new THREE.BoxGeometry(0.07, 0.05, 1.16);
  for (const ex of [-1.175, 1.175]) {
    const end = new THREE.Mesh(capGeo2, shroud.material);
    end.position.set(ex, 0, 0.545);
    shroud.add(end);
  }
  const ringGeo = new THREE.TorusGeometry(0.33, 0.012, 8, 36);
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(ringGeo, shroud.material);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(-0.8 + i * 0.8, 0, 0.545);
    shroud.add(ring);
  }
  g.add(shroud);

  /* ---------------- PCIe edge + IO bracket + outputs ---------------- */
  g.add(part(new THREE.BoxGeometry(1.3, 0.11, 0.05), {
    id: "pcie", name: "PCIe x16 Edge", color: 0x7cebff,
    blurb: "PCIe x16 edge connector. Sixteen lanes of Gen-5 signalling — up to 64 GB/s between GPU and host, plus 75 W of slot power.",
    pos: [-0.35, -0.085, -0.565], dir: [0, -1, -0.5],
  }));
  g.add(part(new THREE.BoxGeometry(0.04, 0.62, 1.08), {
    id: "bracket", name: "IO Bracket", color: 0x1fa8c9,
    blurb: "Slot bracket. Anchors the card to the chassis and carries the display connectors out the back of the case.",
    pos: [-1.23, 0.12, 0], dir: [-1, 0, 0],
  }));
  const dpGeo = new THREE.BoxGeometry(0.03, 0.05, 0.13);
  const dp = part(dpGeo, {
    id: "dp", name: "DisplayPort Outputs", color: 0x7cebff,
    blurb: "DisplayPort output. Packet-based video with enough bandwidth for 4K at 240 Hz on every one of the three ports.",
    pos: [-1.26, 0.08, -0.3], dir: [-1, 0.3, -0.2],
  });
  for (let i = 1; i < 3; i++) {
    const p = new THREE.Mesh(dpGeo, dp.material);
    p.position.set(0, 0, i * 0.2);
    dp.add(p);
  }
  g.add(dp);
  g.add(part(new THREE.BoxGeometry(0.03, 0.06, 0.16), {
    id: "hdmi", name: "HDMI 2.1", color: 0x7cebff,
    blurb: "HDMI 2.1 output. A 48 Gbps fixed-rate link — the living-room standard for TVs and consoles.",
    pos: [-1.26, 0.08, 0.32], dir: [-1, 0.3, 0.2],
  }));

  /* ---------------- 2 × 8-pin power inputs ---------------- */
  const pinGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.09, 6);
  for (const [n, x] of [[1, 0.95], [2, 0.6]]) {
    const housing = part(new THREE.BoxGeometry(0.32, 0.11, 0.18), {
      id: `pwr8_${n}`, name: "8-pin Power", color: 0x1fa8c9,
      blurb: "8-pin PCIe power input. Each connector feeds up to 150 W of 12 V from the PSU — the card draws most of its power here, not the slot.",
      pos: [x, 0.07, 0.44], dir: [0.4, 1, 0.4],
    });
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 4; c++) {
        const pin = new THREE.Mesh(pinGeo, housing.material);
        pin.position.set(-0.12 + c * 0.08, 0.09, (r ? 0.045 : -0.045));
        housing.add(pin);
      }
    }
    g.add(housing);
  }

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.45, 2.2));
  g.add(dimensionLine([-1.2, -0.34, 0.75], [1.2, -0.34, 0.75]));
  g.add(dimensionLine([-1.36, -0.34, -0.55], [-1.36, -0.34, 0.55]));
  g.add(dimensionLine([1.36, -0.09, 0.62], [1.36, 0.45, 0.62]));
  const labels = [
    ["304 mm", 0.16, [0, -0.5, 0.75]],
    ["137 mm", 0.16, [-1.62, -0.5, 0]],
    ["61 mm", 0.16, [1.6, 0.18, 0.62]],
    ["GPU DIE", 0.18, [0, 0.72, 0]],
    ["VRAM ×8", 0.18, [-0.55, 0.58, -0.52]],
    ["VRM 12-PHASE", 0.18, [1.02, 0.55, 0.3]],
  ];
  for (const [text, size, pos] of labels) {
    const s = textSprite(text, size);
    s.position.set(...pos);
    g.add(s);
  }

  g.scale.setScalar(1.02);

  let tt = 0;
  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0.016;
      tt = Number.isFinite(t) ? t : tt + d;
      hubs.forEach((hub, i) => {
        hub.rotation.y += d * 7.5 * (i % 2 ? -1 : 1);
      });
      if (glowMat.uniforms?.uBoost) {
        glowMat.uniforms.uBoost.value =
          0.25 + Math.sin(tt * 3.1) * 0.15 + Math.sin(tt * 7.3) * 0.06;
      }
    },
  };
});
