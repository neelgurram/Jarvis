// Hologram viewer (Phases 11-13) — the pedestal lives ON the stage; the
// "HOLOGRAM" panel is a compact control card. Voice: "show me a <object>"
// fires hologram.load via the server intent switchboard.
import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { Spring } from "../../core/spring.js";
import { scene, onFrame, raycast, lookTarget } from "../stage.js";
import { holoTime, setBoost } from "./holo-material.js";
import { Exploder } from "./explode.js";
import { MODELS, loadAllModels, MODEL_IDS } from "./registry.js";
import * as labels from "./labels.js";

/* ---------- pedestal ---------- */
// Main screen: right-of-center beside the conversation. Projection screen
// (/hologram): dead center — the hologram IS the screen.
const HOLO_DISPLAY = document.body.classList.contains("holo-display");
const PEDESTAL = HOLO_DISPLAY
  ? new THREE.Vector3(0, 0, 0.5)
  : new THREE.Vector3(1.75, 0, 0.2);
const root = new THREE.Group();
root.position.copy(PEDESTAL);
root.visible = false;
scene.add(root);

// emitter rings
for (const [r, op] of [[1.5, 0.5], [1.28, 0.25], [1.05, 0.15]]) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(r - 0.02, r, 72),
    new THREE.MeshBasicMaterial({
      color: 0x4de8ff, transparent: true, opacity: op,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.012;
  root.add(ring);
}

// rising light motes
const MOTES = 90;
const moteGeo = new THREE.BufferGeometry();
const motePos = new Float32Array(MOTES * 3);
for (let i = 0; i < MOTES; i++) {
  const a = Math.random() * Math.PI * 2, r = Math.random() * 1.35;
  motePos.set([Math.cos(a) * r, Math.random() * 2.6, Math.sin(a) * r], i * 3);
}
moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
const motes = new THREE.Points(moteGeo, new THREE.PointsMaterial({
  color: 0x4de8ff, size: 0.016, transparent: true, opacity: 0.5,
  blending: THREE.AdditiveBlending, depthWrite: false,
}));
root.add(motes);

// model mount
const mount = new THREE.Group();
mount.position.y = 1.3;
root.add(mount);

/* ---------- state ---------- */
const exploder = new Exploder();
const scaleSpring = new Spring(1, 60, 14);
const appearSpring = new Spring(0, 55, 13);
let current = null;        // { id, name, group, animate }
let spin = true;
let frozen = false;
let hovered = null;
let selected = null;
let modelsReady = loadAllModels();

/* ---------- load / close ---------- */
async function load(id) {
  await modelsReady;
  const def = MODELS.get(id);
  if (!def) {
    window.toast?.("warn", `No hologram model for "${id}" yet.`);
    return;
  }
  clearModel();
  const built = def.build();
  current = { id, name: def.name, group: built.group, animate: built.animate };
  mount.add(built.group);
  exploder.prepare(built.group);
  labels.setObjectName(def.name);
  root.visible = true;
  appearSpring.snap(0);
  appearSpring.target = 1;
  scaleSpring.snap(HOLO_DISPLAY ? 1.25 : 1);
  lookTarget.set(HOLO_DISPLAY ? 0 : 0.8, 1.15, 0); // glance toward the pedestal
  window.toast?.("info", `Rendering ${def.name}`);
  JBus.send("hologram.state", { object: id, exploded: false });
  syncPanel();
}

function clearModel() {
  labels.clearSelection();
  hovered = selected = null;
  if (current) {
    mount.remove(current.group);
    current.group.traverse((o) => {
      o.geometry?.dispose?.();
      if (o.material?.dispose) o.material.dispose();
    });
    current = null;
  }
}

function closeViewer() {
  clearModel();
  root.visible = false;
  lookTarget.set(0, 1.15, 0);
  JBus.emitLocal("hologram.closed", {});
  JBus.send("hologram.state", { object: null }); // server tracks the live projection
  syncPanel();
}

/* ---------- bus ---------- */
JBus.on("hologram.load", (d) => {
  if (d?.object) {
    window.Panels?.open("hologram");
    load(d.object);
  }
});
JBus.on("hologram.explode", () => { exploder.amount = 1; syncPanel(); });
JBus.on("hologram.reassemble", () => { exploder.amount = 0; syncPanel(); });

// Voice control of the live projection ("zoom in", "highlight the crankshaft").
JBus.on("hologram.command", (d) => {
  if (!d?.action) return;
  switch (d.action) {
    case "zoom":
      scaleSpring.target = THREE.MathUtils.clamp(
        scaleSpring.target * (d.factor || 1.2), 0.45, 2.4);
      break;
    case "spin_toggle": spin = !spin; break;
    case "spin_on": spin = true; break;
    case "cycle": cycle(d.dirn || 1); break;
    case "close": window.Panels?.close("hologram"); break;
    case "highlight": highlightByName(d.query || ""); break;
  }
  syncPanel();
});

function highlightByName(query) {
  if (!current || !query) return;
  const q = query.toLowerCase();
  let best = null, bestScore = 0;
  for (const mesh of partMeshes()) {
    const name = mesh.userData.part.name.toLowerCase();
    const id = mesh.userData.part.id.toLowerCase();
    let score = 0;
    if (name === q || id === q) score = 3;
    else if (name.includes(q) || q.includes(name)) score = 2;
    else if (q.split(/\s+/).some((w) => w.length > 2 && name.includes(w))) score = 1;
    if (score > bestScore) { bestScore = score; best = mesh; }
  }
  if (best) {
    selected = best;
    labels.select(best);
    setBoost(best, 1);
  } else {
    window.toast?.("warn", `No part matching "${query}" in this projection.`);
  }
}

/* ---------- gestures (local events; destructive actions impossible) ---------- */
JBus.on("gesture.action", (g) => {
  if (!current) return;
  switch (g.name) {
    case "explode": exploder.amount = 1; break;
    case "fist": exploder.amount = 0; break;
    case "pinch_move":
      mount.rotation.y += (g.dx || 0) * 3.2;
      mount.rotation.x = THREE.MathUtils.clamp(
        mount.rotation.x + (g.dy || 0) * 2.0, -0.7, 0.7);
      break;
    case "spread":
      scaleSpring.target = THREE.MathUtils.clamp(
        scaleSpring.target * (1 + (g.delta || 0)), 0.45, 2.4);
      break;
    case "rotate": mount.rotation.y += g.delta || 0; break;
    case "swipe_left": cycle(-1); break;
    case "swipe_right": cycle(1); break;
    case "freeze": frozen = !frozen; break;
    case "point_tap":
      if (g.x != null) pickAt(g.x * innerWidth, g.y * innerHeight, true);
      break;
  }
  syncPanel();
});

function cycle(dirn) {
  const ids = [...MODELS.keys()];
  if (!ids.length) return;
  const i = Math.max(0, ids.indexOf(current?.id));
  load(ids[(i + dirn + ids.length) % ids.length]);
}

/* ---------- picking ---------- */
function partMeshes() {
  const out = [];
  current?.group.traverse((o) => { if (o.userData?.part && o.isMesh) out.push(o); });
  return out;
}

function pickAt(clientX, clientY, isSelect) {
  if (!current) return;
  const hits = raycast(clientX, clientY, partMeshes());
  const mesh = hits.length ? hits[0].object : null;
  if (isSelect) {
    selected = mesh;
    labels.select(mesh);
    if (mesh) setBoost(mesh, 1);
  } else {
    if (hovered && hovered !== selected) setBoost(hovered, 0);
    hovered = mesh;
    if (mesh && mesh !== selected) setBoost(mesh, 0.5);
    labels.showHover(mesh, clientX, clientY - 14);
  }
}

const canvas = document.getElementById("stage-canvas");
canvas.addEventListener("pointermove", (e) => {
  if (root.visible) pickAt(e.clientX, e.clientY, false);
});
canvas.addEventListener("click", (e) => {
  if (root.visible) pickAt(e.clientX, e.clientY, true);
});
canvas.addEventListener("wheel", (e) => {
  if (!root.visible || !current) return;
  scaleSpring.target = THREE.MathUtils.clamp(
    scaleSpring.target * (e.deltaY > 0 ? 0.92 : 1.08), 0.45, 2.4);
}, { passive: true });

// drag rotate (mouse fallback for the pinch gesture)
let dragging = false, lastX = 0, lastY = 0;
canvas.addEventListener("pointerdown", (e) => {
  if (!root.visible || !current) return;
  dragging = true; lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointermove", (e) => {
  if (!dragging) return;
  mount.rotation.y += (e.clientX - lastX) * 0.008;
  mount.rotation.x = THREE.MathUtils.clamp(
    mount.rotation.x + (e.clientY - lastY) * 0.005, -0.7, 0.7);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener("pointerup", () => (dragging = false));

/* ---------- frame ---------- */
onFrame((dt, t) => {
  holoTime.value = t;
  if (!root.visible) return;
  appearSpring.update(dt);
  scaleSpring.update(dt);
  const s = appearSpring.value * scaleSpring.value;
  mount.scale.setScalar(Math.max(0.001, s));
  if (!frozen) {
    if (spin && !dragging) mount.rotation.y += dt * 0.25;
    exploder.update(dt);
    current?.animate?.(dt, t);
    const mp = moteGeo.attributes.position;
    for (let i = 0; i < MOTES; i++) {
      mp.array[i * 3 + 1] += dt * (0.25 + (i % 5) * 0.06);
      if (mp.array[i * 3 + 1] > 2.7) mp.array[i * 3 + 1] = 0;
    }
    mp.needsUpdate = true;
  }
  labels.update();
});

/* ---------- control panel ---------- */
let panelBody = null;
window.Panels?.register({
  id: "hologram",
  title: "HOLOGRAM",
  icon: "⬡",
  order: 1,
  size: [300, 268],
  mount(body) {
    panelBody = body;
    body.innerHTML = `
      <div style="padding:12px;display:flex;flex-direction:column;gap:10px;">
        <select id="holo-select" style="height:32px;background:rgba(2,10,20,.7);
          border:1px solid var(--a-border);color:var(--text);border-radius:4px;
          font-family:var(--f-ui);font-size:14px;padding:0 8px;"></select>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="holo-btn" id="holo-explode">EXPLODE</button>
          <button class="holo-btn" id="holo-spin">SPIN</button>
          <button class="holo-btn" id="holo-gestures">GESTURES</button>
          ${HOLO_DISPLAY ? "" : '<button class="holo-btn" id="holo-window" title="Open the dedicated projection screen (drag to a second monitor)">DISPLAY ⧉</button>'}
        </div>
        <div class="mono" style="font-size:10px;color:var(--text-dim);letter-spacing:1px;line-height:1.7;">
          DRAG rotate · WHEEL scale · CLICK part info<br>
          Voice: "show me a graphics card"
        </div>
        <button class="holo-btn danger" id="holo-close">CLOSE PROJECTION</button>
      </div>`;
    const sel = body.querySelector("#holo-select");
    modelsReady.then(() => {
      sel.innerHTML = MODEL_IDS
        .filter((id) => MODELS.has(id))
        .map((id) => `<option value="${id}">${MODELS.get(id).name.toUpperCase()}</option>`)
        .join("");
      if (current) sel.value = current.id;
    });
    sel.onchange = () => load(sel.value);
    body.querySelector("#holo-explode").onclick = () => { exploder.toggle(); syncPanel(); };
    body.querySelector("#holo-spin").onclick = () => { spin = !spin; syncPanel(); };
    body.querySelector("#holo-gestures").onclick = () => window.Gestures?.toggle();
    body.querySelector("#holo-window")?.addEventListener("click", () =>
      window.open("/hologram", "jarvis-projection",
        "width=1280,height=800,menubar=no,toolbar=no"));
    body.querySelector("#holo-close").onclick = () => window.Panels.close("hologram");
  },
  onOpen() {
    if (!current) modelsReady.then(() => { if (!current && MODELS.size) load(MODELS.has("pc") ? "pc" : [...MODELS.keys()][0]); });
  },
  onClose: closeViewer,
});

function syncPanel() {
  if (!panelBody) return;
  const ex = panelBody.querySelector("#holo-explode");
  const sp = panelBody.querySelector("#holo-spin");
  if (ex) { ex.textContent = exploder.amount > 0.5 ? "ASSEMBLE" : "EXPLODE"; }
  if (sp) sp.classList.toggle("active", spin);
  const sel = panelBody.querySelector("#holo-select");
  if (sel && current) sel.value = current.id;
}
