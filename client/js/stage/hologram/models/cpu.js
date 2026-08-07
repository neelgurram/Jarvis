// CPU — a desktop processor package as a 3D engineering schematic.
// Vertical build stack: socket → 1331-pin PGA → substrate → die with a
// 4×4 core array, cache and IO blocks → translucent IHS lid on top.
// 28 selectable parts; exploding peels the layers apart vertically.
import * as THREE from "three";
import {
  part, textSprite, schematicFrame, dimensionLine, holoSurface,
} from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("cpu", "CPU Package", () => {
  const g = new THREE.Group();

  /* ---------------- socket ---------------- */
  g.add(part(new THREE.BoxGeometry(1.7, 0.06, 1.7), {
    id: "socket", name: "Socket Body", color: 0x1fa8c9,
    blurb: "Socket body. Aligns all 1331 pins with their spring contacts and clamps the package under a precise, even load.",
    pos: [0, -0.245, 0], dir: [0, -1, 0],
  }));
  const railGeo = new THREE.BoxGeometry(1.82, 0.09, 0.13);
  const frame = part(railGeo, {
    id: "socket_frame", name: "Retention Frame", color: 0x1fa8c9,
    blurb: "Retention frame. Presses the substrate perfectly flat so every pin keeps contact through years of thermal cycling.",
    pos: [0, -0.195, 0.845], dir: [0, -0.8, 0.55],
  });
  const railB = new THREE.Mesh(railGeo, frame.material);
  railB.position.set(0, 0, -1.69);
  frame.add(railB);
  const sideGeo = new THREE.BoxGeometry(0.13, 0.09, 1.56);
  for (const sx of [-0.845, 0.845]) {
    const rail = new THREE.Mesh(sideGeo, frame.material);
    rail.position.set(sx, 0, -0.845);
    frame.add(rail);
  }
  g.add(frame);

  const leverGeo = new THREE.CylinderGeometry(0.018, 0.018, 1.7, 10);
  leverGeo.rotateZ(Math.PI / 2); // axis along X, baked in
  const lever = part(leverGeo, {
    id: "lever", name: "ZIF Lever", color: 0x1fa8c9,
    blurb: "Zero-insertion-force lever. Cams the socket contacts sideways to grip every pin at once — the CPU drops in with no force at all.",
    pos: [0, -0.17, 0.92], dir: [0.9, -0.2, 0.45],
  });
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.3), lever.material);
  handle.position.set(0.83, 0, -0.16);
  lever.add(handle);
  g.add(lever);

  /* ---------------- 13×13 pin-grid array ---------------- */
  const pinGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.09, 6);
  const pin = part(pinGeo, {
    id: "pins", name: "Pin Grid Array", color: 0x1fa8c9,
    blurb: "Pin-grid array — 1331 gold-plated pins carrying power, clocks and every I/O signal. Hundreds are dedicated purely to delivering current.",
    pos: [-0.6, -0.135, -0.6], dir: [0, -1, 0],
  });
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 13; j++) {
      if (i === 0 && j === 0) continue;
      const p = new THREE.Mesh(pinGeo, pin.material);
      p.position.set(i * 0.1, 0, j * 0.1);
      pin.add(p);
    }
  }
  g.add(pin);

  /* ---------------- substrate + decoupling caps ---------------- */
  g.add(part(new THREE.BoxGeometry(1.5, 0.06, 1.5), {
    id: "substrate", name: "Substrate", color: 0x1fa8c9,
    blurb: "Fibreglass substrate. Fans the die's micro-bumps out to pin pitch through a dozen buried wiring layers.",
    pos: [0, -0.06, 0], dir: [0, -0.3, 1],
  }));
  const capGeo = new THREE.BoxGeometry(0.05, 0.03, 0.09);
  const caps = part(capGeo, {
    id: "caps", name: "Decoupling Capacitors", color: 0x1fa8c9,
    blurb: "Decoupling capacitors. Tiny charge reservoirs that catch the nanosecond current spikes the motherboard VRM is far too slow to see.",
    pos: [-0.62, -0.015, -0.55], dir: [-0.4, 0.8, -0.9],
  });
  for (let i = 0; i < 10; i++) {
    if (i === 0) continue;
    const c = new THREE.Mesh(capGeo, caps.material);
    c.position.set((i % 5) * 0.085, 0, i < 5 ? 0 : 0.13);
    caps.add(c);
  }
  g.add(caps);

  /* ---------------- die + 4×4 cores + cache/IO blocks ---------------- */
  g.add(part(new THREE.BoxGeometry(0.95, 0.045, 0.7), {
    id: "die", name: "Silicon Die", color: 0x7cebff,
    blurb: "The silicon die. A thumbnail-sized slab of 7 nm-class transistors where all computation physically happens.",
    pos: [0, -0.005, 0], dir: [0, 0.3, 1.15],
  }));

  const glowMat = holoSurface(0x7cebff); // core-activity shimmer, animated below
  const dotGeo = new THREE.BoxGeometry(0.06, 0.008, 0.05);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const n = r * 4 + c;
      const x = -0.2 + (c - 1.5) * 0.16;
      const z = (r - 1.5) * 0.14;
      const core = part(new THREE.BoxGeometry(0.13, 0.045, 0.11), {
        id: `core${n}`, name: `Core ${n}`, color: 0x7cebff,
        blurb: "A complete out-of-order machine — fetch, decode, execute, retire — with its own private L1 and L2 caches.",
        pos: [x, 0.04, z], dir: [(x + 0.2) * 3, 2, z * 3],
      });
      const dot = new THREE.Mesh(dotGeo, glowMat);
      dot.position.set(0, 0.032, 0);
      core.add(dot);
      g.add(core);
    }
  }
  for (const [n, z] of [[1, -0.16], [2, 0.16]]) {
    g.add(part(new THREE.BoxGeometry(0.12, 0.045, 0.28), {
      id: `l3_${n}`, name: "L3 Cache Slice",
      blurb: "Shared L3 cache slice. The last stop before slow main memory — all sixteen cores compete for these megabytes.",
      pos: [0.22, 0.04, z], dir: [1.3, 1.1, z * 3],
    }));
  }
  g.add(part(new THREE.BoxGeometry(0.13, 0.045, 0.26), {
    id: "imc", name: "Memory Controller",
    blurb: "Integrated memory controller. Schedules every DRAM read and write, hiding hundred-nanosecond latencies behind deep queues.",
    pos: [0.38, 0.04, -0.16], dir: [1.4, 1, -0.5],
  }));
  g.add(part(new THREE.BoxGeometry(0.13, 0.045, 0.26), {
    id: "io", name: "I/O & PCIe Block",
    blurb: "I/O block. PCIe lanes, display and inter-chip links all leave the die through this strip of SerDes transceivers.",
    pos: [0.38, 0.04, 0.16], dir: [1.4, 1, 0.5],
  }));

  /* ---------------- IHS lid ---------------- */
  const ihs = part(new THREE.BoxGeometry(1.15, 0.07, 1.15), {
    id: "ihs", name: "Heat Spreader (IHS)",
    blurb: "Integrated heat spreader. A nickel-plated copper lid soldered to the die — it protects the silicon and spreads its heat into the cooler above.",
    pos: [0, 0.14, 0], dir: [0, 1, 0],
  });
  const ihsTop = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.03, 0.92), ihs.material);
  ihsTop.position.set(0, 0.05, 0);
  ihs.add(ihsTop);
  g.add(ihs);

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.05, 1.7));
  g.add(dimensionLine([-0.75, -0.45, 0.95], [0.75, -0.45, 0.95]));
  g.add(dimensionLine([1.0, -0.28, 0.8], [1.0, 0.18, 0.8]));
  g.add(dimensionLine([-0.95, -0.45, -0.75], [-0.95, -0.45, 0.75]));
  const labels = [
    ["40 mm", 0.16, [0, -0.6, 0.95]],
    ["7.3 mm", 0.16, [1.28, -0.05, 0.8]],
    ["IHS Cu/Ni", 0.16, [0.85, 0.45, -0.6]],
    ["CORE ARRAY 4×4", 0.16, [-0.3, 0.7, 0]],
    ["L3 CACHE", 0.16, [0.62, 0.5, 0.3]],
    ["PGA 1331", 0.16, [0, -0.52, 1.05]],
  ];
  for (const [text, size, pos] of labels) {
    const s = textSprite(text, size);
    s.position.set(...pos);
    g.add(s);
  }

  g.scale.setScalar(1.32);

  let tt = 0;
  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0.016;
      tt = Number.isFinite(t) ? t : tt + d;
      if (glowMat.uniforms?.uBoost) {
        glowMat.uniforms.uBoost.value =
          0.35 + Math.sin(tt * 2.3) * 0.25 + Math.sin(tt * 5.1) * 0.12;
      }
    },
  };
});
