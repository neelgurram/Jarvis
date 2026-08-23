// Access lock — holographic PIN pad raised when the server demands a code.
// Enforcement is SERVER-side (the socket ignores everything until authed);
// this surface just collects the code.
import { JBus } from "../core/bus.js";
import { Sound } from "../core/sound.js";

let overlay = null;
let entered = "";

const css = document.createElement("style");
css.textContent = `
#lock-overlay {
  position: fixed; inset: 0; z-index: 95;
  display: flex; align-items: center; justify-content: center;
  background: radial-gradient(ellipse at 50% 40%, rgba(7,26,46,.97), rgba(1,4,10,.99));
  backdrop-filter: var(--glass-blur);
}
.lock-box { text-align: center; animation: materialize .3s var(--ease-holo); }
.lock-title {
  font-family: var(--f-display); font-size: 15px; letter-spacing: 6px;
  color: var(--cyan-400); text-shadow: 0 0 14px var(--a-glow); margin-bottom: 6px;
}
.lock-sub { font-family: var(--f-mono); font-size: 10px; letter-spacing: 3px; color: var(--text-dim); margin-bottom: 22px; }
.lock-dots { display: flex; gap: 14px; justify-content: center; margin-bottom: 26px; height: 14px; }
.lock-dot {
  width: 12px; height: 12px; border-radius: 50%;
  border: 1.5px solid var(--a-border); transition: .15s;
}
.lock-dot.filled { background: var(--cyan-400); box-shadow: 0 0 10px var(--a-glow); border-color: var(--cyan-400); }
.lock-pad { display: grid; grid-template-columns: repeat(3, 74px); gap: 12px; justify-content: center; }
.lock-key {
  height: 58px; cursor: pointer; border-radius: 8px;
  background: var(--a-fill); border: 1px solid var(--a-border);
  color: var(--cyan-200); font-family: var(--f-display); font-size: 18px;
  transition: .15s;
}
.lock-key:hover { border-color: var(--cyan-400); box-shadow: 0 0 14px rgba(77,232,255,.25); }
.lock-key:active { background: var(--cyan-400); color: var(--bg-0); }
.lock-key.aux { font-size: 12px; color: var(--text-dim); }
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
      <div class="lock-title">J.A.R.V.I.S.</div>
      <div class="lock-sub">ENTER ACCESS CODE</div>
      <div class="lock-dots">${'<span class="lock-dot"></span>'.repeat(4)}</div>
      <div class="lock-pad">
        ${[1,2,3,4,5,6,7,8,9].map(n => `<button class="lock-key" data-k="${n}">${n}</button>`).join("")}
        <button class="lock-key aux" data-k="clear">CLEAR</button>
        <button class="lock-key" data-k="0">0</button>
        <button class="lock-key aux" data-k="back">⌫</button>
      </div>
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
