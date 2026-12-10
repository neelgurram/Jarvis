// Safety confirmation modal (Z5) — wired to the server safety layer.
// Red accent for destructive categories; approval only by click/voice, never gesture.
import { JBus } from "../core/bus.js";
import { Sound } from "../core/sound.js";
import { icon } from "./icons.js";

const layer = document.getElementById("overlay-layer");
const DESTRUCTIVE = new Set(["delete", "system", "purchase"]);

JBus.on("confirm.request", (d) => {
  Sound.error();
  const ov = document.createElement("div");
  ov.className = "confirm-overlay";
  const destructive = DESTRUCTIVE.has(d.category) ? " destructive" : "";
  ov.innerHTML = `
    <div class="confirm-box${destructive}">
      <h3>${icon("alert")}<span>CONFIRMATION REQUIRED · ${(d.category || "action").toUpperCase()}</span></h3>
      <p>${d.description || "Confirm this action"}</p>
      <div class="detail">${d.detail || ""}</div>
      <div class="confirm-actions">
        <button class="btn-approve">CONFIRM</button>
        <button class="btn-deny">CANCEL</button>
      </div>
    </div>`;
  const answer = (approved) => {
    JBus.send("confirm.response", { id: d.id, approved });
    if (approved) Sound.confirm();
    ov.remove();
  };
  ov.querySelector(".btn-approve").onclick = () => answer(true);
  ov.querySelector(".btn-deny").onclick = () => answer(false);
  ov.addEventListener("click", (e) => { if (e.target === ov) answer(false); });
  layer.appendChild(ov);
});
