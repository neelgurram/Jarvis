// hologram.js — JARVIS Holographic Interaction Layer (master plan Sections 6-7,
// Phases 11-13, 15-16). A Three.js "pseudo-hologram": cyan wireframe models on a
// glowing platform, explode/reassemble, part Q&A, gesture + head-parallax control.
//
// Contracts used:
//   window.JARVIS.registerPanel / panels.open / toast
//   window.JBus.on / send / emitLocal
//   importmap: "three" and "three/addons/"
// Everything degrades gracefully: if Three.js (CDN) or WebGL is unavailable the
// panel still registers and shows a readable fallback instead of a blank frame.

const { JARVIS, JBus } = window;

/* ------------------------------------------------------------------ colours */
const CYAN = 0x4de8ff, CYAN_DIM = 0x1fa8c9, AMBER = 0xffb84d,
      RED = 0xff5d6c, GREEN = 0x58ffb1, WHITE = 0xbfeaff, HILITE = 0xffffff;

/* ------------------------------------------------------ scoped stylesheet */
(function injectCSS() {
  if (document.getElementById("jhx-style")) return;
  const s = document.createElement("style");
  s.id = "jhx-style";
  s.textContent = `
  .jhx-root{position:absolute;inset:0;display:flex;flex-direction:column;overflow:hidden;
    font-family:var(--font-ui);color:var(--text);}
  .jhx-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;flex-shrink:0;
    border-bottom:1px solid rgba(77,232,255,.16);
    background:linear-gradient(90deg,var(--cyan-faint),transparent 70%);}
  .jhx-toolbar .jhx-tag{font-family:var(--font-mono);font-size:9px;letter-spacing:2px;color:var(--text-dim);
    margin-right:2px;}
  .jhx-select{height:28px;padding:0 8px;background:rgba(2,10,20,.7);border:1px solid var(--glass-border);
    border-radius:3px;color:var(--cyan);font-family:var(--font-mono);font-size:11px;letter-spacing:1px;outline:none;}
  .jhx-select:focus{border-color:var(--cyan);}
  .jhx-btn{height:28px;padding:0 12px;cursor:pointer;background:var(--cyan-faint);
    border:1px solid var(--glass-border);border-radius:3px;color:var(--cyan);
    font-family:var(--font-mono);font-size:10px;letter-spacing:2px;transition:.2s;white-space:nowrap;}
  .jhx-btn:hover{border-color:var(--cyan);box-shadow:0 0 10px rgba(77,232,255,.25);}
  .jhx-btn.on{background:rgba(77,232,255,.22);border-color:var(--cyan);
    box-shadow:0 0 10px rgba(77,232,255,.3);color:var(--text);}
  .jhx-stage{position:relative;flex:1;min-height:120px;overflow:hidden;}
  .jhx-stage canvas{position:absolute;inset:0;width:100%;height:100%;display:block;}
  .jhx-label{position:absolute;pointer-events:none;transform:translate(0,-50%);z-index:5;
    padding:3px 8px;font-family:var(--font-mono);font-size:11px;letter-spacing:1px;color:var(--text);
    background:rgba(4,16,31,.72);border:1px solid var(--glass-border);border-left:2px solid var(--cyan);
    border-radius:3px;white-space:nowrap;display:none;text-shadow:0 0 8px var(--cyan-glow);}
  .jhx-card{position:absolute;left:12px;bottom:12px;width:min(300px,72%);z-index:6;display:none;
    padding:12px 14px;background:var(--glass);border:1px solid var(--glass-border);
    border-left:3px solid var(--cyan);border-radius:6px;backdrop-filter:blur(10px);
    box-shadow:0 0 24px rgba(0,0,0,.5),inset 0 0 24px rgba(77,232,255,.05);}
  .jhx-card .jhx-cname{font-family:var(--font-display);font-size:12px;letter-spacing:3px;color:var(--cyan);
    text-shadow:0 0 10px var(--cyan-glow);margin-bottom:6px;}
  .jhx-card .jhx-cinfo{font-size:13px;line-height:1.45;color:var(--text);margin-bottom:10px;}
  .jhx-card .jhx-crow{display:flex;gap:8px;align-items:center;}
  .jhx-card .jhx-close{margin-left:auto;cursor:pointer;color:var(--text-dim);font-family:var(--font-mono);
    font-size:12px;border:1px solid transparent;border-radius:3px;padding:1px 6px;}
  .jhx-card .jhx-close:hover{color:var(--cyan);border-color:var(--glass-border);}
  .jhx-hint{position:absolute;right:12px;top:10px;z-index:4;font-family:var(--font-mono);font-size:9px;
    letter-spacing:1px;color:var(--text-dim);text-align:right;pointer-events:none;line-height:1.5;opacity:.8;}
  .jhx-fallback{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;
    justify-content:center;gap:10px;text-align:center;padding:24px;color:var(--text-dim);
    font-family:var(--font-mono);font-size:12px;letter-spacing:1px;}
  .jhx-fallback .jhx-glyph{font-size:34px;color:var(--cyan);text-shadow:0 0 18px var(--cyan-glow);
    animation:jhxpulse 2.6s ease-in-out infinite;}
  @keyframes jhxpulse{50%{opacity:.4;}}
  `;
  document.head.appendChild(s);
})();

/* ------------------------------------------------------------ library ids */
const LABELS = {
  pc: "PERSONAL COMPUTER", gpu: "GRAPHICS CARD", cpu: "PROCESSOR",
  engine: "COMBUSTION ENGINE", rocket: "ROCKET", solar_system: "SOLAR SYSTEM",
  heart: "HUMAN HEART", brain: "BRAIN", molecule: "WATER MOLECULE",
  dna: "DNA HELIX", atom: "ATOM", drone: "QUADCOPTER DRONE",
  arc_reactor: "ARC REACTOR", turbine: "JET TURBINE",
};
const IDS = Object.keys(LABELS);

/* ---------------------------------------------- three.js (loaded on demand) */
let THREE = null, OrbitControls = null, threeFailed = false;
async function ensureThree() {
  if (THREE) return true;
  if (threeFailed) return false;
  try {
    THREE = await import("three");
    ({ OrbitControls } = await import("three/addons/controls/OrbitControls.js"));
    return true;
  } catch (e) {
    threeFailed = true;
    console.warn("[hologram] three.js unavailable", e);
    return false;
  }
}

/* ------------------------------------------------------ geometry shortcuts */
const box  = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl  = (rt, rb, h, s = 16, hs = 1, open = false) => new THREE.CylinderGeometry(rt, rb, h, s, hs, open);
const sph  = (r, ws = 16, hs = 12) => new THREE.SphereGeometry(r, ws, hs);
const tor  = (r, t, rs = 12, ts = 24) => new THREE.TorusGeometry(r, t, rs, ts);
const cone = (r, h, s = 16) => new THREE.ConeGeometry(r, h, s);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
function quatFromTo(a, b) {
  const q = new THREE.Quaternion();
  q.setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize());
  return q;
}

/* Build one holographic part: translucent additive face(s) + bright wire edges.
   Returns a Group tagged userData.isPart with material handles for highlighting. */
function makePart(name, info, subs, opts = {}) {
  const g = new THREE.Group();
  const faceMats = [], edgeMats = [];
  const baseColor = opts.color ?? CYAN;
  const baseOp = opts.opacity ?? 0.13;
  for (const s of subs) {
    const color = s.color ?? baseColor;
    const op = s.opacity ?? baseOp;
    const fm = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: op, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(s.geo, fm);
    const eColor = s.edgeColor ?? opts.edgeColor ?? color;
    const em = new THREE.LineBasicMaterial({
      color: eColor, transparent: true, opacity: s.edgeOpacity ?? opts.edgeOpacity ?? 0.85,
    });
    const line = new THREE.LineSegments(new THREE.EdgesGeometry(s.geo), em);
    if (s.pos) { mesh.position.set(...s.pos); line.position.set(...s.pos); }
    if (s.rot) { mesh.rotation.set(...s.rot); line.rotation.set(...s.rot); }
    if (s.quat) { mesh.quaternion.copy(s.quat); line.quaternion.copy(s.quat); }
    if (s.scale != null) {
      const sc = Array.isArray(s.scale) ? s.scale : [s.scale, s.scale, s.scale];
      mesh.scale.set(...sc); line.scale.set(...sc);
    }
    g.add(mesh); g.add(line);
    faceMats.push({ m: fm, base: op });
    edgeMats.push({ m: em, base: em.opacity, color: eColor });
  }
  g.userData = { isPart: true, name, info, faceMats, edgeMats };
  return g;
}
function place(parent, part, pos, rot, scale) {
  if (pos) part.position.set(...pos);
  if (rot) part.rotation.set(...rot);
  if (scale != null) part.scale.setScalar(scale);
  parent.add(part);
  return part;
}
function dashedRing(r, color, dash, gap) {
  const seg = 128, pts = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    pts.push(V(Math.cos(a) * r, 0, Math.sin(a) * r));
  }
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineDashedMaterial({ color, dashSize: dash, gapSize: gap, transparent: true, opacity: 0.5 })
  );
  line.computeLineDistances();
  return line;
}

/* ----------------------------------------------------------- model builders */
function buildPC() {
  const g = new THREE.Group();
  place(g, makePart("Case", "The chassis houses and protects every component and directs cooling airflow.",
    [{ geo: box(1.7, 2.5, 1.05) }], { opacity: 0.05, edgeOpacity: 0.5 }));
  place(g, makePart("Motherboard", "The main board that connects and lets every component communicate.",
    [{ geo: box(1.45, 2.1, 0.05) }], { color: GREEN, opacity: 0.1 }), [0, 0, -0.42]);
  place(g, makePart("CPU", "The central processor — the brain that executes program instructions.",
    [{ geo: box(0.34, 0.34, 0.08) }], { color: WHITE, opacity: 0.18 }), [0.12, 0.55, -0.36]);
  place(g, makePart("CPU Cooler", "Draws heat off the CPU and dissipates it so the processor stays in range.",
    [{ geo: cyl(0.24, 0.24, 0.28, 20) }], { opacity: 0.12 }), [0.12, 0.55, -0.16]);
  place(g, makePart("Graphics Card", "The GPU renders images and parallel workloads — including this hologram.",
    [{ geo: box(1.25, 0.28, 0.55) }], { opacity: 0.14 }), [0, -0.15, -0.05]);
  place(g, makePart("RAM", "High-speed memory holding the data the CPU is actively working with.",
    [{ geo: box(0.06, 0.7, 0.42) }, { geo: box(0.06, 0.7, 0.42), pos: [0.14, 0, 0] }],
    { opacity: 0.16 }), [0.45, 0.7, -0.2]);
  place(g, makePart("Power Supply", "Converts wall AC into the regulated DC voltages every part needs.",
    [{ geo: box(1.45, 0.5, 0.92) }], { color: AMBER, opacity: 0.1 }), [0, -1.0, 0]);
  place(g, makePart("SSD", "Solid-state storage that holds the OS, apps and files persistently.",
    [{ geo: box(0.5, 0.36, 0.06) }], { color: GREEN, opacity: 0.14 }), [-0.5, 0.25, -0.2]);
  place(g, makePart("Intake Fans", "Pull cool air across the components to carry heat out of the case.",
    [{ geo: cyl(0.28, 0.28, 0.05, 20), pos: [0, 0.55, 0], rot: [Math.PI / 2, 0, 0] },
     { geo: cyl(0.28, 0.28, 0.05, 20), pos: [0, -0.35, 0], rot: [Math.PI / 2, 0, 0] }],
    { opacity: 0.1 }), [0, 0, 0.5]);
  return g;
}
function buildGPU() {
  const g = new THREE.Group();
  place(g, makePart("PCB", "The circuit board carrying power and signals between every chip.",
    [{ geo: box(2.6, 1.05, 0.05) }], { color: GREEN, opacity: 0.1 }));
  place(g, makePart("GPU Die", "The processor itself — thousands of cores rendering pixels in parallel.",
    [{ geo: box(0.5, 0.5, 0.07) }], { color: WHITE, opacity: 0.2 }), [0, 0, 0.06]);
  const vram = [];
  for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2; vram.push({ geo: box(0.18, 0.18, 0.05), pos: [Math.cos(a) * 0.55, Math.sin(a) * 0.35, 0.05] }); }
  place(g, makePart("VRAM", "Dedicated video memory storing textures and frame buffers next to the die.",
    vram, { opacity: 0.16 }));
  const fins = [];
  for (let i = 0; i < 10; i++) fins.push({ geo: box(2.2, 0.5, 0.02), pos: [0, 0, 0.1 + i * 0.045] });
  place(g, makePart("Heatsink", "Metal fins that spread and radiate heat away from the GPU die.",
    fins, { opacity: 0.08, edgeOpacity: 0.55 }), [0, 0.15, 0]);
  place(g, makePart("Cooling Fans", "Force air through the heatsink fins and exhaust the heat.",
    [{ geo: cyl(0.32, 0.32, 0.06, 20), pos: [-0.6, -0.1, 0.3], rot: [Math.PI / 2, 0, 0] },
     { geo: cyl(0.32, 0.32, 0.06, 20), pos: [0.6, -0.1, 0.3], rot: [Math.PI / 2, 0, 0] }],
    { opacity: 0.1 }));
  place(g, makePart("Backplate", "A rigid rear plate that supports the board and helps shed heat.",
    [{ geo: box(2.6, 1.05, 0.03) }], { opacity: 0.07, edgeOpacity: 0.5 }), [0, 0, -0.06]);
  place(g, makePart("PCIe Connector", "The gold edge contacts that slot into the motherboard for power and data.",
    [{ geo: box(1.2, 0.18, 0.04) }], { color: AMBER, opacity: 0.2 }), [-0.4, -0.62, 0]);
  return g;
}
function buildCPU() {
  const g = new THREE.Group();
  place(g, makePart("Substrate", "The package that carries the die and routes its contacts outward.",
    [{ geo: box(1.6, 1.6, 0.08) }], { color: GREEN, opacity: 0.1 }));
  place(g, makePart("Silicon Die", "The sliver of silicon where billions of transistors switch.",
    [{ geo: box(0.7, 0.7, 0.06) }], { color: WHITE, opacity: 0.22 }), [0, 0, 0.08]);
  place(g, makePart("Heat Spreader", "The metal lid that protects the die and conducts heat to the cooler.",
    [{ geo: box(1.1, 1.1, 0.12) }], { opacity: 0.12 }), [0, 0, 0.16]);
  const pins = [], n = 6;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++)
    pins.push({ geo: cyl(0.02, 0.02, 0.12, 6), pos: [(i - (n - 1) / 2) * 0.22, (j - (n - 1) / 2) * 0.22, -0.1] });
  place(g, makePart("Pin Grid", "Hundreds of contacts that connect the chip to the motherboard socket.",
    pins, { color: AMBER, opacity: 0.18, edgeOpacity: 0.7 }));
  return g;
}
function buildEngine() {
  const g = new THREE.Group();
  place(g, makePart("Engine Block", "The cast body holding the cylinders where combustion drives the pistons.",
    [{ geo: box(1.8, 1.2, 1.2) }], { opacity: 0.07, edgeOpacity: 0.5 }));
  const strokes = [0.35, -0.15, 0.15, -0.35];
  for (let i = 0; i < 4; i++) {
    place(g, makePart("Piston " + (i + 1), "Slides in its cylinder, pushed down by burning fuel to make power.",
      [{ geo: cyl(0.16, 0.16, 0.22, 16) }, { geo: box(0.06, 0.4, 0.06), pos: [0, -0.32, 0] }],
      { color: WHITE, opacity: 0.18 }), [(i - 1.5) * 0.42, strokes[i], 0]);
  }
  place(g, makePart("Crankshaft", "Converts the pistons' up-and-down motion into the rotation that drives the wheels.",
    [{ geo: cyl(0.1, 0.1, 1.7, 16), rot: [0, 0, Math.PI / 2] }], { color: AMBER, opacity: 0.16 }), [0, -0.65, 0]);
  place(g, makePart("Intake Manifold", "Feeds the air-fuel mixture into each cylinder before combustion.",
    [{ geo: cyl(0.12, 0.12, 1.6, 14), rot: [Math.PI / 2, 0, 0] }], { color: CYAN, opacity: 0.14 }), [0, 0.5, 0.55]);
  place(g, makePart("Exhaust Manifold", "Collects the burnt gases from the cylinders and routes them out.",
    [{ geo: cyl(0.12, 0.12, 1.6, 14), rot: [Math.PI / 2, 0, 0] }], { color: RED, opacity: 0.14 }), [0, 0.2, -0.6]);
  return g;
}
function buildRocket() {
  const g = new THREE.Group();
  place(g, makePart("First Stage", "The large lower booster that provides thrust to lift off the pad.",
    [{ geo: cyl(0.5, 0.5, 1.6, 24) }], { opacity: 0.09 }), [0, -0.9, 0]);
  place(g, makePart("Second Stage", "The upper stage that fires after separation to reach orbital speed.",
    [{ geo: cyl(0.42, 0.5, 1.0, 24) }], { opacity: 0.1 }), [0, 0.35, 0]);
  place(g, makePart("Payload Fairing", "The nose cone shielding the cargo through the dense lower atmosphere.",
    [{ geo: cone(0.42, 0.9, 24) }], { color: WHITE, opacity: 0.14 }), [0, 1.35, 0]);
  const bells = [];
  for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2; bells.push({ geo: cone(0.16, 0.35, 16), pos: [Math.cos(a) * 0.22, 0, Math.sin(a) * 0.22], rot: [Math.PI, 0, 0] }); }
  place(g, makePart("Engines", "The rocket engines that burn propellant to generate thrust.",
    bells, { color: AMBER, opacity: 0.18 }), [0, -1.85, 0]);
  const fins = [];
  for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2; fins.push({ geo: box(0.05, 0.5, 0.4), pos: [Math.cos(a) * 0.5, 0, Math.sin(a) * 0.5], rot: [0, -a, 0] }); }
  place(g, makePart("Grid Fins", "Steer and stabilise the vehicle during ascent and descent.",
    fins, { color: CYAN, opacity: 0.14 }), [0, -1.5, 0]);
  return g;
}
function buildSolarSystem() {
  const g = new THREE.Group();
  place(g, makePart("Sun", "The star at the centre; its gravity holds the planets in orbit.",
    [{ geo: sph(0.5, 20, 16) }], { color: AMBER, opacity: 0.24, edgeOpacity: 1 }));
  const planets = [["Mercury", 0.09], ["Venus", 0.14], ["Earth", 0.15], ["Mars", 0.12],
    ["Jupiter", 0.3], ["Saturn", 0.26], ["Uranus", 0.19], ["Neptune", 0.18]];
  const pivots = [];
  planets.forEach((p, i) => {
    const r = 0.85 + i * 0.24;
    g.add(dashedRing(r, CYAN_DIM, 0.06, 0.06));
    const pivot = new THREE.Group();
    pivot.rotation.y = Math.random() * Math.PI * 2;
    const part = makePart(p[0], `${p[0]} orbits the Sun at radius ${r.toFixed(1)} units in this scaled model.`,
      [{ geo: sph(p[1], 14, 10) }], { color: i === 2 ? CYAN : WHITE, opacity: 0.18 });
    part.position.set(r, 0, 0);
    pivot.add(part); g.add(pivot);
    pivots.push({ pivot, speed: 0.5 / (1 + i * 0.45) });
  });
  g.userData.animate = (dt) => { for (const o of pivots) o.pivot.rotation.y += dt * o.speed; };
  return g;
}
function buildHeart() {
  const g = new THREE.Group();
  place(g, makePart("Right Atrium", "Receives oxygen-poor blood returning from the body.",
    [{ geo: sph(0.45, 16, 12) }], { color: CYAN, opacity: 0.16 }), [-0.4, 0.5, 0.1]);
  place(g, makePart("Left Atrium", "Receives oxygen-rich blood coming back from the lungs.",
    [{ geo: sph(0.42, 16, 12) }], { color: RED, opacity: 0.16 }), [0.4, 0.5, -0.1]);
  place(g, makePart("Right Ventricle", "Pumps blood to the lungs to pick up oxygen.",
    [{ geo: sph(0.55, 16, 12) }], { color: CYAN, opacity: 0.16 }), [-0.35, -0.35, 0.1]);
  place(g, makePart("Left Ventricle", "The strongest chamber; pumps oxygen-rich blood to the whole body.",
    [{ geo: sph(0.6, 16, 12) }], { color: RED, opacity: 0.16 }), [0.35, -0.4, -0.05]);
  place(g, makePart("Aorta", "The main artery carrying oxygen-rich blood out to the body.",
    [{ geo: cyl(0.14, 0.14, 0.9, 14) }], { color: RED, opacity: 0.18 }), [0.3, 0.95, -0.05], [0, 0, -0.3]);
  place(g, makePart("Pulmonary Artery", "Carries blood from the heart to the lungs.",
    [{ geo: cyl(0.12, 0.12, 0.8, 14) }], { color: CYAN, opacity: 0.18 }), [-0.2, 0.95, 0.1], [0, 0, 0.35]);
  place(g, makePart("Vena Cava", "Large veins returning oxygen-poor blood into the heart.",
    [{ geo: cyl(0.13, 0.13, 0.7, 14) }], { color: CYAN, opacity: 0.16 }), [-0.6, 0.75, 0.15]);
  return g;
}
function buildBrain() {
  const g = new THREE.Group();
  const lobe = (name, info, x) => {
    const p = makePart(name, info, [{ geo: sph(0.75, 18, 14) }], { color: CYAN, opacity: 0.14 });
    p.position.set(x, 0.2, 0); p.scale.set(0.9, 0.8, 1.1); g.add(p);
  };
  lobe("Left Hemisphere", "Handles language, logic and the right side of the body.", -0.42);
  lobe("Right Hemisphere", "Handles spatial skills, creativity and the left side of the body.", 0.42);
  place(g, makePart("Cerebellum", "Coordinates balance, posture and fine, smooth movement.",
    [{ geo: sph(0.4, 16, 12) }], { color: GREEN, opacity: 0.16 }), [0, -0.55, -0.55]);
  place(g, makePart("Brainstem", "Controls automatic functions such as breathing and heartbeat.",
    [{ geo: cyl(0.15, 0.2, 0.7, 14) }], { color: AMBER, opacity: 0.16 }), [0, -0.85, -0.3]);
  return g;
}
function buildMolecule() {
  const g = new THREE.Group();
  const o = V(0, -0.3, 0), ang = (104.5 * Math.PI) / 180, L = 0.95;
  const hA = V(Math.sin(ang / 2) * L, Math.cos(ang / 2) * L - 0.3, 0);
  const hB = V(-Math.sin(ang / 2) * L, Math.cos(ang / 2) * L - 0.3, 0);
  place(g, makePart("Oxygen", "The oxygen atom pulls the shared electrons closer, giving it a slight negative charge.",
    [{ geo: sph(0.5, 20, 16) }], { color: RED, opacity: 0.18 }), [o.x, o.y, o.z]);
  place(g, makePart("Hydrogen A", "One of two hydrogen atoms bonded to oxygen, slightly positive.",
    [{ geo: sph(0.3, 16, 12) }], { color: WHITE, opacity: 0.18 }), [hA.x, hA.y, hA.z]);
  place(g, makePart("Hydrogen B", "The second hydrogen atom, set at water's 104.5° bond angle.",
    [{ geo: sph(0.3, 16, 12) }], { color: WHITE, opacity: 0.18 }), [hB.x, hB.y, hB.z]);
  const bond = (a, b, name) => {
    const mid = a.clone().add(b).multiplyScalar(0.5), len = a.distanceTo(b);
    const p = makePart(name, "A covalent bond: oxygen and hydrogen share a pair of electrons.",
      [{ geo: cyl(0.06, 0.06, len, 10) }], { color: CYAN, opacity: 0.2 });
    p.position.copy(mid); p.quaternion.copy(quatFromTo(a, b)); g.add(p);
  };
  bond(o, hA, "O–H Bond A"); bond(o, hB, "O–H Bond B");
  return g;
}
function buildDNA() {
  const g = new THREE.Group();
  const turns = 5, H = 3.0, R = 0.6, N = 160;
  const strand = (phase, name, info, color) => {
    const pts = [];
    for (let i = 0; i <= N; i++) { const t = i / N, a = t * turns * Math.PI * 2 + phase; pts.push(V(Math.cos(a) * R, t * H - H / 2, Math.sin(a) * R)); }
    const geo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), N, 0.06, 6, false);
    place(g, makePart(name, info, [{ geo }], { color, opacity: 0.14, edgeOpacity: 0.7 }));
  };
  strand(0, "Backbone A", "A sugar-phosphate strand forming one side of the double helix.", CYAN);
  strand(Math.PI, "Backbone B", "The complementary strand running antiparallel to the first.", GREEN);
  const rungs = [], M = 24;
  for (let k = 0; k < M; k++) {
    const t = k / (M - 1), a = t * turns * Math.PI * 2;
    const a1 = V(Math.cos(a) * R, t * H - H / 2, Math.sin(a) * R);
    const a2 = V(Math.cos(a + Math.PI) * R, t * H - H / 2, Math.sin(a + Math.PI) * R);
    const mid = a1.clone().add(a2).multiplyScalar(0.5);
    rungs.push({ geo: cyl(0.03, 0.03, a1.distanceTo(a2), 6), pos: [mid.x, mid.y, mid.z], quat: quatFromTo(a1, a2) });
  }
  place(g, makePart("Base Pairs", "The rungs — paired bases (A-T, G-C) that encode genetic information.",
    rungs, { color: AMBER, opacity: 0.16, edgeOpacity: 0.6 }));
  return g;
}
function buildAtom() {
  const g = new THREE.Group();
  const nuc = [];
  for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; nuc.push({ geo: sph(0.16, 12, 10), pos: [Math.cos(a) * 0.18, Math.sin(a) * 0.18, i % 2 ? 0.12 : -0.12], color: i % 2 ? RED : CYAN }); }
  place(g, makePart("Nucleus", "The dense core of protons and neutrons holding almost all the atom's mass.",
    nuc, { opacity: 0.2, edgeOpacity: 0.9 }));
  const tilts = [[0, 0, 0], [Math.PI / 3, 0, Math.PI / 4], [-Math.PI / 3, 0, -Math.PI / 4]];
  const spins = [];
  for (let i = 0; i < 3; i++) {
    const tilt = new THREE.Group(); tilt.rotation.set(...tilts[i]);
    const spin = new THREE.Group();
    spin.add(dashedRing(1.0, CYAN_DIM, 0.08, 0.05));
    const e = makePart("Electron " + (i + 1), "A negatively charged particle racing around the nucleus in its shell.",
      [{ geo: sph(0.1, 12, 10) }], { color: GREEN, opacity: 0.24, edgeOpacity: 1 });
    e.position.set(1.0, 0, 0); spin.add(e);
    tilt.add(spin); g.add(tilt);
    spins.push({ spin, speed: 1.2 + i * 0.4 });
  }
  g.userData.animate = (dt) => { for (const o of spins) o.spin.rotation.y += dt * o.speed; };
  return g;
}
function buildDrone() {
  const g = new THREE.Group();
  place(g, makePart("Frame", "The rigid X-shaped body that holds the motors, battery and electronics.",
    [{ geo: box(1.6, 0.06, 0.14) }, { geo: box(0.14, 0.06, 1.6) }], { opacity: 0.1 }));
  const arms = [[0.7, 0.7], [0.7, -0.7], [-0.7, 0.7], [-0.7, -0.7]];
  const props = [];
  arms.forEach((p, i) => {
    place(g, makePart("Motor " + (i + 1), "A brushless motor that spins the propeller to generate lift.",
      [{ geo: cyl(0.1, 0.1, 0.14, 14) }], { color: AMBER, opacity: 0.16 }), [p[0], 0.02, p[1]]);
    const prop = makePart("Propeller " + (i + 1), "Angled blades that push air down, lifting the drone up.",
      [{ geo: box(0.9, 0.02, 0.08) }, { geo: box(0.08, 0.02, 0.9) }], { color: CYAN, opacity: 0.14, edgeOpacity: 0.7 });
    prop.position.set(p[0], 0.12, p[1]); g.add(prop); props.push(prop);
  });
  place(g, makePart("Camera Gimbal", "A stabilised mount that keeps the camera steady while flying.",
    [{ geo: sph(0.14, 12, 10) }, { geo: box(0.12, 0.1, 0.18), pos: [0, -0.12, 0.06] }],
    { color: WHITE, opacity: 0.18 }), [0, -0.2, 0.2]);
  place(g, makePart("Battery", "The lithium pack that powers the motors and electronics.",
    [{ geo: box(0.5, 0.16, 0.24) }], { color: GREEN, opacity: 0.16 }), [0, 0.14, 0]);
  g.userData.animate = (dt) => { for (const p of props) p.rotation.y += dt * 14; };
  return g;
}
function buildArcReactor() {
  const g = new THREE.Group();
  const core = makePart("Core", "The glowing heart of the reactor — a compact, clean power source.",
    [{ geo: sph(0.32, 18, 14) }], { color: WHITE, opacity: 0.4, edgeOpacity: 1 });
  g.add(core);
  place(g, makePart("Core Torus", "The primary ring channelling energy around the core.",
    [{ geo: tor(0.55, 0.12, 12, 28) }], { color: CYAN, opacity: 0.3, edgeOpacity: 1 }));
  const coils = [];
  for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; coils.push({ geo: tor(0.1, 0.04, 8, 14), pos: [Math.cos(a) * 0.85, Math.sin(a) * 0.85, 0], rot: [Math.PI / 2, 0, a] }); }
  place(g, makePart("Coils", "Inductor coils arranged in a ring that shape the reactor's field.",
    coils, { color: CYAN, opacity: 0.22, edgeOpacity: 0.9 }));
  place(g, makePart("Inner Ring", "A secondary ring adding structure between the core and casing.",
    [{ geo: tor(0.95, 0.06, 10, 32) }], { color: CYAN, opacity: 0.16 }));
  place(g, makePart("Casing", "The outer housing ring that contains and protects the assembly.",
    [{ geo: tor(1.15, 0.1, 12, 36) }], { color: WHITE, opacity: 0.12, edgeOpacity: 0.7 }));
  g.userData.animate = (dt, t) => { core.scale.setScalar(1 + Math.sin(t * 3) * 0.06); };
  return g;
}
function buildTurbine() {
  const g = new THREE.Group();
  place(g, makePart("Nacelle", "The outer casing that houses the engine and shapes the incoming air.",
    [{ geo: cyl(0.85, 0.85, 2.0, 28, 1, true), rot: [Math.PI / 2, 0, 0] }], { opacity: 0.06, edgeOpacity: 0.5 }));
  const blades = [];
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; blades.push({ geo: box(0.06, 0.6, 0.16), pos: [Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0], rot: [0, 0, a + 0.5] }); }
  const fan = makePart("Fan", "The big front fan; its blades pull air into the engine.",
    blades, { color: CYAN, opacity: 0.16, edgeOpacity: 0.8 });
  fan.position.set(0, 0, 0.95); g.add(fan);
  place(g, makePart("Compressor", "Cones and stages that squeeze the air to high pressure before combustion.",
    [{ geo: cone(0.5, 0.7, 20), rot: [Math.PI / 2, 0, 0], pos: [0, 0, 0.2] },
     { geo: cone(0.35, 0.6, 20), rot: [Math.PI / 2, 0, 0], pos: [0, 0, -0.3] }],
    { color: WHITE, opacity: 0.12 }));
  place(g, makePart("Exhaust", "The rear nozzle where the hot gases expand and blast out for thrust.",
    [{ geo: cone(0.6, 0.7, 24), rot: [-Math.PI / 2, 0, 0] }], { color: AMBER, opacity: 0.14 }), [0, 0, -1.1]);
  g.userData.animate = (dt) => { fan.rotation.z += dt * 3.0; };
  return g;
}
const BUILDERS = {
  pc: buildPC, gpu: buildGPU, cpu: buildCPU, engine: buildEngine, rocket: buildRocket,
  solar_system: buildSolarSystem, heart: buildHeart, brain: buildBrain, molecule: buildMolecule,
  dna: buildDNA, atom: buildAtom, drone: buildDrone, arc_reactor: buildArcReactor, turbine: buildTurbine,
};

/* ================================================================= runtime */
let H = null;          // active instance (null when panel closed)
let pending = null;    // {id, toast} requested before the scene finished init

function disposeObject(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
  });
}

function buildScene(inst) {
  const { stage } = inst;
  const w = Math.max(2, stage.clientWidth), h = Math.max(2, stage.clientHeight);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  renderer.setClearColor(0x000000, 0);
  stage.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x02060e, 0.05);

  const camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 100);
  camera.position.set(0, 1.2, 5.0);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 2.4;
  controls.maxDistance = 9;
  controls.target.set(0, 0.35, 0);

  // Parallax carrier — the whole hologram slides opposite the viewer's head.
  const world = new THREE.Group();
  scene.add(world);

  // Platform: polar grid disc + counter-rotating dashed rings + soft light.
  const platform = new THREE.Group();
  platform.position.y = -0.95;
  const grid = new THREE.PolarGridHelper(1.9, 8, 6, 64, CYAN_DIM, CYAN_DIM);
  grid.material.transparent = true; grid.material.opacity = 0.28;
  platform.add(grid);
  const ringA = dashedRing(2.1, CYAN, 0.14, 0.1); ringA.material.opacity = 0.6;
  const ringB = dashedRing(2.35, CYAN, 0.08, 0.16); ringB.material.opacity = 0.4;
  platform.add(ringA); platform.add(ringB);
  world.add(platform);

  const light = new THREE.PointLight(CYAN, 1.2, 20);
  light.position.set(0, 3, 3);
  scene.add(light);
  scene.add(new THREE.AmbientLight(0x223344, 1.0));

  const modelGroup = new THREE.Group();
  modelGroup.position.y = 0.35;
  world.add(modelGroup);

  Object.assign(inst, {
    renderer, scene, camera, controls, world, platform, modelGroup, ringA, ringB,
    baseY: 0.35, raycaster: new THREE.Raycaster(),
    parallax: new THREE.Vector3(0, 0, 0),
    currentModel: null, currentParts: [], currentId: null,
    spinning: true, frozen: false, exploded: false, userScale: 1,
    explodeAmount: 0, expFrom: 0, expTo: 0, expStart: 0, exploding: false,
    hovered: null, selected: null, last: performance.now(), elapsed: 0,
  });
  inst.raycaster.params.Line.threshold = 0.05;

  // Interaction: hover + click select (drag-aware so it never fights OrbitControls).
  const el = renderer.domElement;
  let downX = 0, downY = 0, downT = 0;
  const ndc = (clientX, clientY) => {
    const r = el.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * 2 - 1, y: -(((clientY - r.top) / r.height) * 2 - 1), r };
  };
  inst._onMove = (e) => {
    if (!inst.currentParts.length) return;
    const p = ndc(e.clientX, e.clientY);
    const part = raycastPart(inst, p.x, p.y);
    if (part !== inst.hovered) {
      inst.hovered = part;
      applyStyles(inst);
    }
    if (part) {
      inst.label.style.display = "block";
      inst.label.textContent = part.userData.name;
      inst.label.style.left = (e.clientX - p.r.left + 14) + "px";
      inst.label.style.top = (e.clientY - p.r.top) + "px";
    } else {
      inst.label.style.display = "none";
    }
  };
  inst._onLeave = () => { inst.hovered = null; inst.label.style.display = "none"; applyStyles(inst); };
  inst._onDown = (e) => { downX = e.clientX; downY = e.clientY; downT = performance.now(); };
  inst._onUp = (e) => {
    const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
    if (moved > 6 || performance.now() - downT > 500) return; // was an orbit drag
    const p = ndc(e.clientX, e.clientY);
    selectPart(inst, raycastPart(inst, p.x, p.y));
  };
  el.addEventListener("pointermove", inst._onMove);
  el.addEventListener("pointerleave", inst._onLeave);
  el.addEventListener("pointerdown", inst._onDown);
  el.addEventListener("pointerup", inst._onUp);
}

function raycastPart(inst, x, y) {
  inst.raycaster.setFromCamera({ x, y }, inst.camera);
  const hits = inst.raycaster.intersectObjects(inst.currentParts, true);
  if (!hits.length) return null;
  let o = hits[0].object;
  while (o && !o.userData?.isPart) o = o.parent;
  return o || null;
}

function setStyle(part, mode) {
  if (!part) return;
  for (const f of part.userData.faceMats)
    f.m.opacity = mode === "base" ? f.base : Math.min(0.92, f.base * (mode === "select" ? 2.8 : 2.0));
  for (const e of part.userData.edgeMats) {
    if (mode === "select") { e.m.opacity = 1; e.m.color.set(HILITE); }
    else if (mode === "hover") { e.m.opacity = Math.min(1, e.base + 0.2); e.m.color.set(e.color); }
    else { e.m.opacity = e.base; e.m.color.set(e.color); }
  }
}
function applyStyles(inst) {
  for (const p of inst.currentParts) setStyle(p, "base");
  if (inst.selected) setStyle(inst.selected, "select");
  if (inst.hovered && inst.hovered !== inst.selected) setStyle(inst.hovered, "hover");
}
function selectPart(inst, part) {
  inst.selected = part;
  applyStyles(inst);
  if (!part) { inst.card.style.display = "none"; return; }
  inst.card.style.display = "block";
  inst.cardName.textContent = part.userData.name;
  inst.cardInfo.textContent = part.userData.info || "";
}

function finalize(inst, model) {
  inst.scene.updateMatrixWorld(true);
  const parts = [];
  model.traverse((o) => { if (o.userData?.isPart) parts.push(o); });
  const modelBox = new THREE.Box3().setFromObject(model);
  const center = modelBox.getCenter(new THREE.Vector3());
  const tmp = new THREE.Vector3();
  for (const p of parts) {
    const pb = new THREE.Box3().setFromObject(p);
    const pc = pb.getCenter(new THREE.Vector3());
    const size = pb.getSize(tmp).length();
    let dir = pc.clone().sub(center);
    if (dir.lengthSq() < 1e-4) dir.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
    dir.normalize();
    p.userData.home = p.position.clone();
    p.userData.explodeVec = dir.multiplyScalar(0.5 + size * 0.55);
  }
  inst.currentParts = parts;
}

function doLoad(inst, id, toast) {
  const builder = BUILDERS[id];
  if (!builder) return;
  // tear down previous model
  if (inst.currentModel) { inst.modelGroup.remove(inst.currentModel); disposeObject(inst.currentModel); }
  inst.hovered = inst.selected = null;
  inst.card.style.display = "none";
  inst.label.style.display = "none";
  inst.exploded = false; inst.exploding = false; inst.explodeAmount = 0; inst.expTo = 0;
  inst.userScale = 1;
  inst.modelGroup.rotation.set(0, 0, 0);
  inst.modelGroup.scale.setScalar(1);

  let model;
  try { model = builder(); }
  catch (e) { console.warn("[hologram] build failed", id, e); JARVIS.toast("warn", "Model failed to build"); return; }
  inst.modelGroup.add(model);
  inst.currentModel = model;
  inst.currentId = id;
  finalize(inst, model);

  if (inst.select) inst.select.value = id;
  updateButtons(inst);
  if (toast) JARVIS.toast("info", "Rendering " + LABELS[id]);
  JBus.send("hologram.state", { object: id, exploded: inst.exploded });
}

function setExplode(inst, on) {
  if (!inst.currentParts.length) return;
  inst.expFrom = inst.explodeAmount;
  inst.expTo = on ? 1 : 0;
  inst.expStart = performance.now();
  inst.exploding = true;
  inst.exploded = on;
  updateButtons(inst);
  JBus.send("hologram.state", { object: inst.currentId, exploded: inst.exploded });
}

function updateButtons(inst) {
  if (inst.btnExplode) {
    inst.btnExplode.textContent = inst.exploded ? "ASSEMBLE" : "EXPLODE";
    inst.btnExplode.classList.toggle("on", inst.exploded);
  }
  if (inst.btnSpin) inst.btnSpin.classList.toggle("on", inst.spinning);
  if (inst.btnGest) {
    const on = !!(window.Gestures && window.Gestures.active);
    inst.btnGest.classList.toggle("on", on);
    inst.btnGest.textContent = on ? "GESTURES ON" : "GESTURES";
  }
}

function cycle(inst, dir) {
  const i = IDS.indexOf(inst.currentId);
  const n = (i + dir + IDS.length) % IDS.length;
  doLoad(inst, IDS[n], true);
}

function resize(inst) {
  if (!inst || !inst.renderer) return;
  const w = inst.stage.clientWidth, h = inst.stage.clientHeight;
  if (w < 2 || h < 2) return;
  inst.camera.aspect = w / h;
  inst.camera.updateProjectionMatrix();
  inst.renderer.setSize(w, h, false);
}

function startLoop(inst) {
  inst.last = performance.now();
  const tick = (now) => {
    if (!H || H !== inst) return;           // panel closed → stop the loop entirely
    inst.raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - inst.last) / 1000);
    inst.last = now;
    inst.controls.update();
    if (!inst.frozen) {
      inst.elapsed += dt;
      if (inst.spinning) inst.modelGroup.rotation.y += dt * 0.35;
      inst.modelGroup.position.y = inst.baseY + Math.sin(inst.elapsed * 1.1) * 0.06;
      inst.ringA.rotation.z += dt * 0.12;
      inst.ringB.rotation.z -= dt * 0.18;
      inst.currentModel?.userData.animate?.(dt, inst.elapsed);
    }
    if (inst.exploding) {
      const t = Math.min(1, (now - inst.expStart) / 700);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
      inst.explodeAmount = inst.expFrom + (inst.expTo - inst.expFrom) * e;
      for (const p of inst.currentParts)
        p.position.copy(p.userData.home).addScaledVector(p.userData.explodeVec, inst.explodeAmount);
      if (t >= 1) inst.exploding = false;
    }
    inst.world.position.lerp(inst.parallax, 0.08);
    inst.renderer.render(inst.scene, inst.camera);
  };
  inst.raf = requestAnimationFrame(tick);
}

/* --------------------------------------------------- bus wiring (per-instance) */
function wireBus(inst) {
  const offs = [];
  offs.push(JBus.on("hologram.explode", () => setExplode(inst, true)));
  offs.push(JBus.on("hologram.reassemble", () => setExplode(inst, false)));
  offs.push(JBus.on("gesture.status", () => updateButtons(inst)));
  offs.push(JBus.on("gesture.action", (d) => {
    if (!H || H !== inst || !d) return;
    switch (d.name) {
      case "explode": setExplode(inst, true); break;
      case "fist": setExplode(inst, false); break;
      case "pinch_move":
        inst.modelGroup.rotation.y += (d.dx || 0) * 3;
        inst.modelGroup.rotation.x = Math.max(-1.2, Math.min(1.2, inst.modelGroup.rotation.x + (d.dy || 0) * 3));
        break;
      case "spread":
        inst.userScale = Math.max(0.4, Math.min(2.5, inst.userScale * (1 + (d.delta || 0))));
        inst.modelGroup.scale.setScalar(inst.userScale);
        break;
      case "rotate": inst.modelGroup.rotation.y += d.delta || 0; break;
      case "point_tap": {
        const x = (d.x ?? 0.5) * 2 - 1, y = 1 - (d.y ?? 0.5) * 2;
        selectPart(inst, raycastPart(inst, x, y));
        break;
      }
      case "swipe_left": cycle(inst, -1); break;
      case "swipe_right": cycle(inst, 1); break;
      case "freeze":
        inst.frozen = !inst.frozen;
        JARVIS.toast("info", inst.frozen ? "Hologram frozen" : "Hologram resumed");
        break;
    }
  }));
  offs.push(JBus.on("face.pose", (d) => {
    if (!H || H !== inst || !d) return;
    inst.parallax.x = Math.max(-0.6, Math.min(0.6, -(d.x || 0) * 0.6));
    inst.parallax.y = Math.max(-0.4, Math.min(0.4, (d.y || 0) * 0.4));
  }));
  inst.offs = offs;
}

/* ------------------------------------------------------------- panel object */
JARVIS.registerPanel({
  id: "hologram", title: "HOLOGRAM", icon: "⬡", order: 1, w: 920, h: 600,

  mount(body) {
    const root = document.createElement("div");
    root.className = "jhx-root";
    root.innerHTML = `
      <div class="jhx-toolbar">
        <span class="jhx-tag">OBJECT</span>
        <select class="jhx-select"></select>
        <button class="jhx-btn" data-a="explode">EXPLODE</button>
        <button class="jhx-btn on" data-a="spin">SPIN</button>
        <button class="jhx-btn" data-a="gest">GESTURES</button>
        <button class="jhx-btn" data-a="reset">RESET VIEW</button>
      </div>
      <div class="jhx-stage">
        <div class="jhx-hint">DRAG orbit · SCROLL zoom · CLICK a part<br>swipe ◄ ► to change object</div>
        <div class="jhx-label"></div>
        <div class="jhx-card">
          <div class="jhx-crow"><div class="jhx-cname"></div><span class="jhx-close">✕</span></div>
          <div class="jhx-cinfo"></div>
          <button class="jhx-btn" data-a="ask">ASK JARVIS</button>
        </div>
      </div>`;
    body.appendChild(root);

    const inst = { body, root, stage: root.querySelector(".jhx-stage") };
    inst.select = root.querySelector(".jhx-select");
    inst.label = root.querySelector(".jhx-label");
    inst.card = root.querySelector(".jhx-card");
    inst.cardName = root.querySelector(".jhx-cname");
    inst.cardInfo = root.querySelector(".jhx-cinfo");
    inst.btnExplode = root.querySelector('[data-a="explode"]');
    inst.btnSpin = root.querySelector('[data-a="spin"]');
    inst.btnGest = root.querySelector('[data-a="gest"]');

    IDS.forEach((id) => {
      const o = document.createElement("option");
      o.value = id; o.textContent = LABELS[id];
      inst.select.appendChild(o);
    });

    H = inst;
    inst.ready = false;

    ensureThree().then((ok) => {
      if (H !== inst) return; // panel was closed before three loaded
      if (!ok) {
        inst.stage.innerHTML =
          `<div class="jhx-fallback"><div class="jhx-glyph">⬡</div>
           <div>3D engine unavailable offline.<br>Reconnect to render the holographic viewer.</div></div>`;
        JARVIS.toast("warn", "Hologram needs the 3D engine (offline)");
        return;
      }
      try {
        buildScene(inst);
      } catch (e) {
        console.warn("[hologram] WebGL init failed", e);
        inst.stage.innerHTML =
          `<div class="jhx-fallback"><div class="jhx-glyph">⬡</div>
           <div>WebGL is not available on this device.</div></div>`;
        JARVIS.toast("warn", "WebGL unavailable — hologram disabled");
        return;
      }
      wireBus(inst);
      startLoop(inst);
      inst.ready = true;

      // toolbar actions
      inst.select.onchange = () => doLoad(inst, inst.select.value, true);
      inst.btnExplode.onclick = () => setExplode(inst, !inst.exploded);
      inst.btnSpin.onclick = () => { inst.spinning = !inst.spinning; updateButtons(inst); };
      inst.btnGest.onclick = () => {
        if (window.Gestures && typeof window.Gestures.toggle === "function") window.Gestures.toggle();
        else JARVIS.toast("warn", "Gesture module not available");
        setTimeout(() => updateButtons(inst), 60);
      };
      root.querySelector('[data-a="reset"]').onclick = () => {
        inst.controls.reset();
        inst.controls.target.set(0, 0.35, 0);
        inst.modelGroup.rotation.set(0, 0, 0);
        inst.userScale = 1; inst.modelGroup.scale.setScalar(1);
        inst.parallax.set(0, 0, 0);
      };
      root.querySelector(".jhx-close").onclick = () => selectPart(inst, null);
      root.querySelector('[data-a="ask"]').onclick = () => {
        if (!inst.selected) return;
        JBus.send("chat.user", {
          text: "Briefly explain the " + inst.selected.userData.name + " in a " + LABELS[inst.currentId],
        });
        JARVIS.toast("info", "Asked JARVIS about the " + inst.selected.userData.name);
      };

      // ResizeObserver keeps the renderer matched to the panel
      inst.ro = new ResizeObserver(() => resize(inst));
      inst.ro.observe(inst.stage);

      // first model — never leave the panel blank
      const first = pending && BUILDERS[pending.id] ? pending.id : "pc";
      const firstToast = pending ? pending.toast : false;
      pending = null;
      doLoad(inst, first, firstToast);
      updateButtons(inst);
    });
  },

  onOpen(ctx) {
    if (H) updateButtons(H);
    if (ctx && typeof ctx === "object" && ctx.object && BUILDERS[ctx.object]) {
      if (H && H.ready) doLoad(H, ctx.object, true);
      else pending = { id: ctx.object, toast: true };
    }
  },

  onResize() { resize(H); },

  onClose() {
    const inst = H;
    H = null;
    if (!inst) return;
    if (inst.raf) cancelAnimationFrame(inst.raf);
    if (inst.ro) inst.ro.disconnect();
    (inst.offs || []).forEach((off) => { try { off(); } catch {} });
    if (inst.renderer) {
      const el = inst.renderer.domElement;
      el.removeEventListener("pointermove", inst._onMove);
      el.removeEventListener("pointerleave", inst._onLeave);
      el.removeEventListener("pointerdown", inst._onDown);
      el.removeEventListener("pointerup", inst._onUp);
      inst.controls?.dispose();
      if (inst.scene) disposeObject(inst.scene);
      inst.renderer.dispose();
      try { inst.renderer.forceContextLoss(); } catch {}
    }
  },
});

/* ------------------------------------------ global loader (works while closed) */
JBus.on("hologram.load", (d) => {
  const id = d && d.object;
  if (!id || !BUILDERS[id]) {
    JARVIS.toast("warn", `No hologram model for "${id || "that"}"`);
    return;                                   // unknown object → keep current
  }
  JARVIS.panels.open("hologram");             // mounts if closed, focuses if open
  if (H && H.ready) doLoad(H, id, true);
  else pending = { id, toast: true };
});
