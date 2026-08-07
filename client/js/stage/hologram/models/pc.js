// PC — the reference hologram model ("Jarvis, teach me how a PC works").
// Pattern for every model: primitives only, named part() meshes with blurbs,
// consistent ~2.4-unit envelope, optional animate(dt, t) for moving pieces.
import * as THREE from "three";
import { part } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("pc", "Desktop PC", () => {
  const g = new THREE.Group();

  // case shell — open-frame so the interior reads as a hologram
  g.add(part(new THREE.BoxGeometry(1.15, 2.0, 2.1), {
    id: "case", name: "Case", color: 0x1fa8c9,
    blurb: "The chassis. Directs airflow front-to-back across every component.",
    pos: [0, 0, 0], dir: [0, 0, -1],
  }));

  // motherboard against the right wall
  g.add(part(new THREE.BoxGeometry(0.05, 1.55, 1.6), {
    id: "motherboard", name: "Motherboard",
    blurb: "The nervous system. Every component connects and communicates through it.",
    pos: [0.5, 0.05, 0], dir: [1, 0, 0],
  }));

  // CPU + cooler
  g.add(part(new THREE.BoxGeometry(0.1, 0.3, 0.3), {
    id: "cpu", name: "CPU",
    blurb: "The brain. Executes billions of instructions per second.",
    pos: [0.42, 0.45, -0.25], dir: [1, 0.6, 0],
  }));
  g.add(part(new THREE.CylinderGeometry(0.22, 0.22, 0.18, 20), {
    id: "cooler", name: "CPU Cooler",
    blurb: "Pulls heat off the CPU. Without it, thermal shutdown in seconds.",
    pos: [0.28, 0.45, -0.25], rot: [0, 0, Math.PI / 2], dir: [0.6, 1, 0],
  }));

  // GPU — the big horizontal card
  g.add(part(new THREE.BoxGeometry(0.3, 0.25, 1.15), {
    id: "gpu", name: "Graphics Card",
    blurb: "Thousands of small cores rendering pixels and crunching parallel math.",
    pos: [0.25, -0.05, 0.05], dir: [0, -0.3, 1],
  }));

  // RAM sticks
  for (let i = 0; i < 2; i++) {
    g.add(part(new THREE.BoxGeometry(0.04, 0.5, 0.12), {
      id: `ram${i + 1}`, name: "RAM",
      blurb: "Working memory. Fast, volatile — everything running lives here.",
      pos: [0.42, 0.42, 0.18 + i * 0.16], dir: [0.4, 1, 0.4],
    }));
  }

  // PSU bottom
  g.add(part(new THREE.BoxGeometry(0.75, 0.42, 0.8), {
    id: "psu", name: "Power Supply",
    blurb: "Converts wall AC into the DC rails every part drinks from.",
    pos: [-0.05, -0.72, -0.55], dir: [0, -1, -0.4],
  }));

  // SSD
  g.add(part(new THREE.BoxGeometry(0.35, 0.05, 0.5), {
    id: "ssd", name: "SSD",
    blurb: "Persistent storage. Your files survive power-off here.",
    pos: [-0.2, -0.35, 0.6], dir: [-0.6, -0.5, 1],
  }));

  // front + rear fans (animated)
  const fans = [];
  for (const [z, dirZ] of [[1.0, 1], [-1.0, -1]]) {
    const fan = new THREE.Group();
    const hub = part(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 12), {
      id: `fan_${dirZ > 0 ? "front" : "rear"}`,
      name: dirZ > 0 ? "Intake Fan" : "Exhaust Fan",
      blurb: dirZ > 0
        ? "Pulls cool air in across the drives and GPU."
        : "Pushes hot air out behind the CPU.",
      rot: [Math.PI / 2, 0, 0], dir: [0, 0.4, dirZ],
    });
    fan.add(hub);
    for (let b = 0; b < 5; b++) {
      const blade = new THREE.Mesh(
        new THREE.BoxGeometry(0.03, 0.005, 0.24),
        hub.material
      );
      blade.position.set(0, 0, 0);
      blade.rotation.y = (b / 5) * Math.PI * 2;
      blade.translateZ(0.14);
      hub.add(blade);
    }
    fan.position.set(-0.1, 0.35, z);
    g.add(fan);
    fans.push(fan);
  }

  g.scale.setScalar(0.78);
  return {
    group: g,
    animate(dt) {
      for (const f of fans) f.children[0].rotation.y += dt * 7;
    },
  };
});
