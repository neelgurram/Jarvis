// JARVIS client boot orchestrator.
// Order: boot overlay -> core wiring -> bus connect -> stage (WebGL) ->
// UI surfaces -> panels. Stage and panel modules load dynamically and are
// individually optional — a missing/broken module degrades, never blanks.

import { JBus } from "./core/bus.js";
import { Quality } from "./core/quality.js";
import { Sound } from "./core/sound.js";
import "./ui/lock.js";
import "./ui/shell.js";
import "./ui/toast.js";
import "./ui/confirm.js";
import "./ui/transcript.js";
import "./ui/console.js";

/* ---------- display modes ---------- */
// /hologram — the dedicated projection screen (second monitor): pure hologram
// + gesture key + JARVIS's narration subtitles. Same bus, same voice.
export const HOLO_DISPLAY = location.pathname.startsWith("/hologram");
if (HOLO_DISPLAY) {
  document.body.classList.add("holo-display");
  document.title = "J.A.R.V.I.S. — PROJECTION";
}

/* ---------- boot sequence (<2.5s, click to skip) ---------- */
const boot = document.getElementById("boot");
const bootStatus = document.getElementById("boot-status");
const BOOT_LINES = [
  "INITIALIZING CORE",
  "LINKING EVENT BUS",
  "CALIBRATING HOLOGRAPHIC STAGE",
  "SYSTEMS NOMINAL",
];
let bootDone = false;

function finishBoot() {
  if (bootDone) return;
  bootDone = true;
  boot.classList.add("done");
  setTimeout(() => boot.remove(), 600);
}
boot.addEventListener("click", finishBoot);
BOOT_LINES.forEach((line, i) =>
  setTimeout(() => { if (!bootDone) bootStatus.textContent = line; }, 350 * i)
);
setTimeout(finishBoot, 350 * BOOT_LINES.length + 500);

/* ---------- statusbar ---------- */
const linkChip = document.getElementById("link-chip");
JBus.on("_link", (d) => {
  linkChip.classList.toggle("offline", !d.up);
  linkChip.textContent = d.up ? "ONLINE" : "LINK LOST";
});
setInterval(() => {
  document.getElementById("clock").textContent =
    new Date().toLocaleTimeString("en-US", { hour12: false });
}, 1000);

/* ---------- connect ---------- */
JBus.connect();
JBus.on("voice.wake", () => Sound.wake());

/* ---------- stage + feature modules (each optional) ---------- */
const FEATURES = [
  "./stage/stage.js",          // Stage 3: environment + orb + postfx + parallax
  "./core/audio-out.js",       // Stage 3: browser TTS fallback + analyser chain
  "./core/speech-in.js",       // Stage 3: browser SR fallback
  "./stage/hologram/viewer.js",// Stage 4
  "./stage/hologram/molecule.js", // Stage 4b: live molsim.show ball-and-stick renderer
  "./stage/sim/scenario.js",   // Stage 4c: watchable physics sim — figure swings, strand holds/snaps
  "./stage/sim/process.js",    // Stage 4d: wet-spinning / creation animation — dope→spinneret→bath→draw→wind
  "./stage/hologram/design.js", // Design spec → interactive hologram: parts labeled by function, explode, STL
  "./gestures/camera.js",      // Stage 5
  "./ui/panels/whiteboard/board.js", // Stage 6
  "./ui/panels/tutor.js",      // Stage 7
  "./ui/panels/smarthome.js",
  "./ui/panels/lab.js",
  "./ui/panels/research.js",
  "./ui/panels/rnd.js",       // R&D MODE: autonomous router + accuracy checker
  "./ui/panels/budget.js",
  "./ui/panels/style.js",
  "./ui/panels/screen.js",    // PC control: what JARVIS sees on the monitor
  "./ui/hud.js",
  "./ui/gesture-key.js",
  "./ui/dropzone.js",         // Phase 25: drop/paste an image -> hologram
];
for (const path of FEATURES) {
  import(path).catch((e) => {
    if (e?.message?.includes("Failed to fetch")) {
      console.info(`[boot] ${path} not present yet — skipped`);
    } else {
      console.error(`[boot] ${path} failed`, e);
    }
  });
}

/* ---------- projection-screen auto-layout ---------- */
if (HOLO_DISPLAY) {
  // Open hologram controls + gesture key once their modules register
  // (dynamic imports land at their own pace).
  const want = new Set(["hologram", "gestures"]);
  const placer = { hologram: { left: "14px" }, gestures: { right: true } };
  const tryOpen = setInterval(() => {
    for (const id of [...want]) {
      if (!window.Panels) break;
      window.Panels.open(id);
      const el = window.Panels.el(id);
      if (el) {
        want.delete(id);
        el.style.top = "10px";
        if (placer[id].right) el.style.left = `${innerWidth - el.offsetWidth - 16}px`;
        else el.style.left = placer[id].left;
      }
    }
    if (!want.size) clearInterval(tryOpen);
  }, 700);
  setTimeout(() => clearInterval(tryOpen), 15000);
}

/* ---------- PWA service worker (Phase 24) ---------- */
if ("serviceWorker" in navigator && location.hostname !== "localhost") {
  // Registered off-localhost only (iPad/Tailscale) — dev stays cache-free.
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

/* ---------- debug overlay (?debug=1) ---------- */
if (new URLSearchParams(location.search).has("debug")) {
  const el = document.createElement("div");
  el.className = "hud-widget";
  el.style.cssText = "left:12px;bottom:74px;";
  document.getElementById("hud-layer").appendChild(el);
  setInterval(() => {
    el.textContent = `${Quality.fps} FPS · ${Quality.tier}`;
  }, 500);
}
