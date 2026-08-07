// Toast banners (HUD notifications, Z7).
import { JBus } from "../core/bus.js";
import { Sound } from "../core/sound.js";

const root = document.getElementById("toast-root");

export function toast(level, text, ms = 5000) {
  const t = document.createElement("div");
  t.className = `toast ${level || "info"}`;
  t.textContent = text;
  root.appendChild(t);
  if (level === "error") Sound.error();
  setTimeout(() => {
    t.classList.add("derez");
    setTimeout(() => t.remove(), 170);
  }, ms);
}

JBus.on("toast", (d) => toast(d.level, d.text));
JBus.on("voice.error", (d) => toast("warn", `Voice ${d.stage}: ${d.message}`));
window.toast = toast;
