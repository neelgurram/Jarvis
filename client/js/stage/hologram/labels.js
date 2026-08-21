// Part callouts — DOM labels with leader lines projected from 3D anchors
// (text stays crisp in the DOM layer; Phase 12 part-select Q&A).
//
// Typography contract for every hologram label in the app:
//   · small mono for eyebrow/role text, display face for the NAME, UI face for prose
//   · a real backdrop blur behind the glass so text never sits on top of the
//     model it is describing
//   · thin 1px leaders with a node dot at the anchor end
//   · fade-in, and hard clamping to the viewport so nothing ever clips off-frame
import * as THREE from "three";
import { JBus } from "../../core/bus.js";
import { camera } from "../stage.js";

const layer = document.getElementById("callout-layer");
const _v = new THREE.Vector3();

const CARD_W = 226;
const EDGE_PAD = 14;
const TOP_PAD = 62;

let style = document.getElementById("holo-callout-style");
if (!style) {
  style = document.createElement("style");
  style.id = "holo-callout-style";
  style.textContent = `
  .holo-hover {
    position: absolute; transform: translate(-50%, -130%); pointer-events: none;
    font-family: var(--f-mono); font-size: 10px; letter-spacing: 1.8px;
    color: var(--cyan-100, #eafcff);
    padding: 3px 9px; border: 1px solid rgba(77,232,255,.32); border-radius: 4px;
    background: rgba(3,12,24,.72);
    backdrop-filter: blur(7px) saturate(1.15); -webkit-backdrop-filter: blur(7px) saturate(1.15);
    box-shadow: 0 2px 14px rgba(0,0,0,.5);
    white-space: nowrap; z-index: 40;
    animation: holo-label-in .16s var(--ease-holo, ease-out);
  }
  @keyframes holo-label-in { from { opacity: 0; transform: translate(-50%, -120%); } }

  .holo-callout {
    position: absolute; left: 0; top: 0; width: ${CARD_W}px; pointer-events: auto;
    background: linear-gradient(180deg, rgba(9,26,44,.82), rgba(3,12,24,.88));
    border: 1px solid rgba(77,232,255,.30); border-left: 2px solid var(--cyan-400);
    border-radius: 7px; padding: 9px 11px 10px;
    backdrop-filter: blur(12px) saturate(1.2); -webkit-backdrop-filter: blur(12px) saturate(1.2);
    box-shadow: 0 8px 28px rgba(0,0,0,.58);
    opacity: 0; animation: holo-card-in .22s var(--ease-holo) forwards;
    /* NO transform transition — update() writes transform every frame and a
       transition would fight it. Easing lives in the 3D motion, not here. */
    z-index: 42;
  }
  /* Same rule as the design callout: this card has backdrop-filter, so its
     entrance must not animate the filter property, or it flashes black. */
  @keyframes holo-card-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  .holo-callout.flip {
    border-left: 1px solid rgba(77,232,255,.30); border-right: 2px solid var(--cyan-400);
  }
  .holo-callout .hc-eyebrow {
    font-family: var(--f-mono); font-size: 8px; letter-spacing: 2.4px;
    color: var(--cyan-500); margin-bottom: 3px;
  }
  .holo-callout .hc-name {
    font-family: var(--f-display); font-size: 10px; letter-spacing: 2.6px;
    color: var(--cyan-100, #eafcff); margin-bottom: 6px; line-height: 1.3;
  }
  .holo-callout .hc-blurb {
    font-family: var(--f-ui); font-size: 12.5px; line-height: 1.45;
    color: var(--text-dim); margin-bottom: 9px;
    display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden;
  }
  .holo-callout .hc-ask { width: 100%; }
  .holo-leader {
    position: absolute; left: 0; top: 0; pointer-events: none; height: 1px; z-index: 41;
    background: linear-gradient(90deg, rgba(77,232,255,.85), rgba(77,232,255,.18));
    transform-origin: 0 50%; opacity: .75;
  }
  .holo-leader::after {
    content: ""; position: absolute; left: -2px; top: -2px; width: 5px; height: 5px;
    border-radius: 50%; background: var(--cyan-300);
    box-shadow: 0 0 8px var(--a-glow);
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
  // clamp so a label near the frame edge never gets cut in half
  hoverEl.style.left = Math.max(60, Math.min(innerWidth - 60, clientX)) + "px";
  hoverEl.style.top = Math.max(30, Math.min(innerHeight - 10, clientY)) + "px";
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
    <div class="hc-eyebrow">${escapeHtml((objectName || "COMPONENT").toUpperCase())}</div>
    <div class="hc-name">${escapeHtml(p.name).toUpperCase()}</div>
    <div class="hc-blurb">${escapeHtml(p.blurb || "No data on file.")}</div>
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
  if (_v.z > 1) { callout.style.display = "none"; leader.style.display = "none"; return; }
  callout.style.display = ""; leader.style.display = "";

  const W = innerWidth, H = innerHeight;
  const ax = (_v.x * 0.5 + 0.5) * W;
  const ay = (-_v.y * 0.5 + 0.5) * H;
  const h = callout.offsetHeight || 120;

  // flip to whichever side of the anchor has room, then clamp into the frame
  const side = ax >= W * 0.55 ? -1 : 1;
  let cx = side === 1 ? ax + 62 : ax - 62 - CARD_W;
  cx = Math.max(EDGE_PAD, Math.min(W - CARD_W - EDGE_PAD, cx));
  let cy = ay - 34;
  cy = Math.max(TOP_PAD, Math.min(H - h - EDGE_PAD - 70, cy));

  callout.classList.toggle("flip", side === -1);
  callout.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0)`;

  const px = side === 1 ? cx : cx + CARD_W;
  const py = cy + Math.min(h * 0.5, 24);
  const dx = px - ax, dy = py - ay;
  leader.style.width = Math.hypot(dx, dy) + "px";
  leader.style.transform =
    `translate3d(${Math.round(ax)}px, ${Math.round(ay)}px, 0) rotate(${Math.atan2(dy, dx)}rad)`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c]));
}
