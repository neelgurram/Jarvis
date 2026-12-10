// Access lock — holographic PIN pad raised when the server demands a code.
// Enforcement is SERVER-side (the socket ignores everything until authed);
// this surface just collects the code.
import { JBus } from "../core/bus.js";
import { Sound } from "../core/sound.js";
import { icon } from "./icons.js";

let overlay = null;
let entered = "";

const css = document.createElement("style");
css.textContent = `
#lock-overlay {
  position: fixed; inset: 0; z-index: 95;
  display: flex; align-items: center; justify-content: center;
  background: radial-gradient(ellipse at 50% 38%, #0a1b2c, var(--bg-void) 70%);
  backdrop-filter: var(--glass-blur);
}
.lock-box {
  width: 320px; padding: 32px 28px 26px; text-align: center;
  background: var(--surface-1); border-radius: var(--r-card);
  box-shadow: var(--shadow-float-hi), var(--inner-hi);
  animation: materialize-glass .3s var(--ease-holo);
}
.lock-mark {
  width: 40px; height: 40px; margin: 0 auto 16px; border-radius: 12px;
  display: grid; place-items: center; color: var(--accent);
  background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent-line);
}
.lock-mark svg { width: 20px; height: 20px; }
.lock-title {
  font-family: var(--f-display); font-weight: 500; font-size: 13px;
  letter-spacing: 0.42em; padding-left: 0.42em; color: var(--text-1); margin-bottom: 6px;
}
.lock-sub {
  font-family: var(--f-ui); font-weight: 600; font-size: 12px;
  letter-spacing: var(--track-label); color: var(--text-3); margin-bottom: 22px;
}
.lock-dots { display: flex; gap: 14px; justify-content: center; margin-bottom: 24px; height: 10px; }
.lock-dot {
  width: 10px; height: 10px; border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--hairline-strong); transition: .15s;
}
.lock-dot.filled { background: var(--accent); box-shadow: 0 0 10px var(--a-glow); }
.lock-pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.lock-key {
  height: 56px; cursor: pointer; border-radius: var(--r-panel);
  background: var(--rest-fill); border: 0; box-shadow: inset 0 0 0 1px var(--hairline-c), var(--inner-hi);
  color: var(--text-1); font-family: var(--f-ui); font-weight: 600; font-size: 22px;
  display: grid; place-items: center;
  transition: background .15s, transform .1s, box-shadow .15s;
}
.lock-key:hover { background: var(--hover-fill); box-shadow: inset 0 0 0 1px var(--hairline-strong), var(--inner-hi); }
.lock-key:active { transform: translateY(1px); background: var(--accent-soft); }
.lock-key.aux { font-size: 11px; letter-spacing: var(--track-label); color: var(--text-2); }
.lock-key.aux svg { width: 22px; height: 22px; pointer-events: none; }
.lock-hint {
  margin-top: 18px; font-family: var(--f-text); font-size: 12px; color: var(--text-3);
  display: flex; gap: 6px; justify-content: center; align-items: center;
}
.lock-box.deny { animation: lock-shake .4s; }
@keyframes lock-shake {
  20%, 60% { transform: translateX(-9px); } 40%, 80% { transform: translateX(9px); }
}`;
document.head.appendChild(css);

function render() {
  if (overlay) return;
  overlay = document.createElement("div");
  overlay.id = "lock-overlay";
  overlay.innerHTML = `
    <div class="lock-box">
      <div class="lock-mark">${icon("lock")}</div>
      <div class="lock-title">J.A.R.V.I.S.</div>
      <div class="lock-sub">ENTER ACCESS CODE</div>
      <div class="lock-dots">${'<span class="lock-dot"></span>'.repeat(4)}</div>
      <div class="lock-pad">
        ${[1,2,3,4,5,6,7,8,9].map(n => `<button class="lock-key" data-k="${n}">${n}</button>`).join("")}
        <button class="lock-key aux" data-k="clear">CLEAR</button>
        <button class="lock-key" data-k="0">0</button>
        <button class="lock-key aux" data-k="back" aria-label="Delete">${icon("backspace")}</button>
      </div>
      <div class="lock-hint">Type <kbd class="kbd">0</kbd>–<kbd class="kbd">9</kbd> · <kbd class="kbd">Backspace</kbd> deletes</div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (e) => {
    const k = e.target.dataset?.k;
    if (k) key(k);
  });
  addEventListener("keydown", onType);
}

function onType(e) {
  if (!overlay) return;
  if (/^[0-9]$/.test(e.key)) key(e.key);
  else if (e.key === "Backspace") key("back");
}

function key(k) {
  if (k === "clear") entered = "";
  else if (k === "back") entered = entered.slice(0, -1);
  else if (entered.length < 4) { entered += k; Sound.tick(); }
  overlay.querySelectorAll(".lock-dot").forEach((d, i) =>
    d.classList.toggle("filled", i < entered.length));
  if (entered.length === 4) {
    JBus.tryPin(entered);
    entered = "";
  }
}

function dismiss() {
  if (!overlay) return;
  removeEventListener("keydown", onType);
  overlay.classList.add("derez");
  const el = overlay;
  overlay = null;
  setTimeout(() => el.remove(), 220);
  Sound.confirm();
}

JBus.on("_lock", render);
JBus.on("auth.required", () => { if (!sessionStorage.getItem("jarvis.pin")) render(); });
JBus.on("auth.result", (d) => {
  if (d.ok) dismiss();
  else if (overlay) {
    const box = overlay.querySelector(".lock-box");
    box.classList.remove("deny");
    void box.offsetWidth; // restart animation
    box.classList.add("deny");
    Sound.error();
    overlay.querySelectorAll(".lock-dot").forEach((d) => d.classList.remove("filled"));
  } else {
    render(); // stored code was wrong — ask again
  }
});
