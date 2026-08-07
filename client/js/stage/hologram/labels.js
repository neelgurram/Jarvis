// Part callouts — DOM labels with leader lines projected from 3D anchors
// (text stays crisp in the DOM layer; Phase 12 part-select Q&A).
import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { camera } from "../stage.js";

const layer = document.getElementById("callout-layer");
const _v = new THREE.Vector3();

let style = document.getElementById("holo-callout-style");
if (!style) {
  style = document.createElement("style");
  style.id = "holo-callout-style";
  style.textContent = `
  .holo-hover {
    position: absolute; transform: translate(-50%, -130%); pointer-events: none;
    font-family: var(--f-mono); font-size: 10px; letter-spacing: 2px;
    color: var(--cyan-200); text-shadow: 0 0 8px var(--a-glow);
    padding: 2px 8px; border: 1px solid var(--a-border); border-radius: 3px;
    background: rgba(4,16,31,0.7); white-space: nowrap;
  }
  .holo-callout {
    position: absolute; width: 230px; pointer-events: auto;
    background: var(--glass); border: 1px solid var(--cyan-400); border-radius: 6px;
    padding: 10px 12px; backdrop-filter: blur(8px);
    box-shadow: 0 0 20px rgba(77,232,255,0.2);
    animation: materialize .24s var(--ease-holo);
  }
  .holo-callout .hc-name {
    font-family: var(--f-display); font-size: 11px; letter-spacing: 3px;
    color: var(--cyan-300); margin-bottom: 5px;
  }
  .holo-callout .hc-blurb { font-size: 13px; line-height: 1.4; color: var(--text); margin-bottom: 8px; }
  .holo-callout .hc-ask { width: 100%; }
  .holo-leader {
    position: absolute; pointer-events: none; height: 1.5px;
    background: linear-gradient(90deg, var(--cyan-400), transparent);
    transform-origin: 0 50%; box-shadow: 0 0 6px var(--a-glow); opacity: .8;
  }`;
  document.head.appendChild(style);
}

const hoverEl = document.createElement("div");
hoverEl.className = "holo-hover hidden";
layer.appendChild(hoverEl);

let callout = null;
let leader = null;
let anchorMesh = null;
let objectName = "";

export function setObjectName(n) { objectName = n; }

export function showHover(mesh, clientX, clientY) {
  if (!mesh) { hoverEl.classList.add("hidden"); return; }
  hoverEl.textContent = mesh.userData.part.name.toUpperCase();
  hoverEl.style.left = clientX + "px";
  hoverEl.style.top = clientY + "px";
  hoverEl.classList.remove("hidden");
}

export function select(mesh) {
  clearSelection();
  if (!mesh) return;
  anchorMesh = mesh;
  const p = mesh.userData.part;
  callout = document.createElement("div");
  callout.className = "holo-callout";
  callout.innerHTML = `
    <div class="hc-name">${p.name.toUpperCase()}</div>
    <div class="hc-blurb">${p.blurb || "No data on file."}</div>
    <button class="holo-btn hc-ask">ASK JARVIS</button>`;
  callout.querySelector(".hc-ask").onclick = () => {
    JBus.send("chat.user", {
      text: `Briefly explain the ${p.name} of a ${objectName}.`,
      session: "default",
    });
  };
  leader = document.createElement("div");
  leader.className = "holo-leader";
  layer.appendChild(leader);
  layer.appendChild(callout);
  update();
}

export function clearSelection() {
  callout?.remove();
  leader?.remove();
  callout = leader = anchorMesh = null;
}

export function update() {
  // Guard every piece: a half-built selection (e.g. select() interrupted
  // between creating the callout and the leader) must never crash the
  // per-frame hook that calls this.
  if (!callout || !leader || !anchorMesh) return;
  anchorMesh.getWorldPosition(_v).project(camera);
  const x = (_v.x * 0.5 + 0.5) * innerWidth;
  const y = (-_v.y * 0.5 + 0.5) * innerHeight;
  const cx = Math.min(innerWidth - 250, x + 70);
  const cy = Math.max(60, y - 40);
  callout.style.left = cx + "px";
  callout.style.top = cy + "px";
  const dx = cx - x, dy = cy + 20 - y;
  leader.style.left = x + "px";
  leader.style.top = y + "px";
  leader.style.width = Math.hypot(dx, dy) + "px";
  leader.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
}
