// JARVIS client boot orchestrator.
// Order: boot overlay -> core wiring -> bus connect -> stage (WebGL) ->
// UI surfaces -> panels. Stage and panel modules load dynamically and are
// individually optional — a missing/broken module degrades, never blanks.

import { JBus } from "./core/bus.js";
import { Quality } from "./core/quality.js";
import { Sound } from "./core/sound.js";
import "./ui/lock.js";
import "./ui/fx.js";
import "./ui/shell.js";
import "./ui/toast.js";
import "./ui/confirm.js";
import "./ui/transcript.js";
import "./ui/console.js";

/* ---------- display modes ---------- */
// /hologram — the dedicated projection screen (second monitor): pure hologram
// + gesture key + JARVIS's narration subtitles. Same bus, same voice.
// /simulation — the dedicated SIMULATION screen: the stage runs the physics
// scenario / manufacturing process, a slim header names the subject + material
// and reports BUILDING / TESTING / COMPLETE, and JARVIS's narration lands as a
// centred subtitle strip. Same bus, same voice, second monitor.
export const SIM_DISPLAY = location.pathname.startsWith("/simulation");

export const HOLO_DISPLAY = location.pathname.startsWith("/hologram") || SIM_DISPLAY;
if (HOLO_DISPLAY) {
  // The projection-screen class is the shared primitive: it centres the 3D
  // working volume (stage/environment.js, the hologram + sim pedestals all read
  // it) and strips the shell down to stage + subtitles. /simulation layers its
  // own instrument placement on top via .sim-display.
  document.body.classList.add("holo-display");
  document.title = "J.A.R.V.I.S. — PROJECTION";
}
if (SIM_DISPLAY) {
  document.body.classList.add("sim-display");
  document.title = "J.A.R.V.I.S. — SIMULATION";
}
// Declutter: on the main workspace the dock hides off the left edge and slides
// in only when the pointer reaches the left rail. Panels also open on command.
if (!HOLO_DISPLAY) document.body.classList.add("declutter");

// GLASS SWITCH. backdrop-filter is off by default because its backdrop includes
// the WebGL canvas, which repaints every frame — so each glass element
// re-snapshots its backdrop 60 times a second, and on real hardware a failed
// snapshot paints that element's whole composited region black for a frame.
// `?glass=1` turns it back on, which is the fastest way to confirm the cause on
// a machine where it reproduces.
try {
  if (new URLSearchParams(location.search).get("glass") === "1") {
    document.documentElement.style.setProperty(
      "--glass-blur", "blur(14px) saturate(1.2)");
  }
} catch { /* no-op */ }

/* ---------- boot sequence (rings converge -> systems type -> ONLINE flare)
   Under 3s end to end, skippable with a click or any key. Every timer is
   registered so a skip cancels the whole reel instead of firing into a
   removed DOM. ---------- */
const boot = document.getElementById("boot");
const bootStatus = document.getElementById("boot-status");
const bootLines = document.getElementById("boot-lines");
// [rail label, status line]
const BOOT_LINES = [
  ["REACTOR CORE", "INITIALIZING CORE"],
  ["EVENT BUS", "LINKING EVENT BUS"],
  ["HOLO STAGE", "CALIBRATING HOLOGRAPHIC STAGE"],
  ["SENSOR ARRAY", "SYSTEMS NOMINAL"],
];
let bootDone = false;
const bootTimers = [];
const at = (ms, fn) => { bootTimers.push(setTimeout(fn, ms)); };

function finishBoot() {
  if (bootDone) return;
  bootDone = true;
  bootTimers.forEach(clearTimeout);
  bootTimers.length = 0;
  boot.classList.add("done");
  setTimeout(() => boot.remove(), 620);
}
boot.addEventListener("click", finishBoot);
addEventListener("keydown", finishBoot, { once: true });

function typeInto(el, text) {
  el.textContent = "";
  for (let i = 0; i < text.length; i++) {
    at(15 * i, () => { el.textContent = text.slice(0, i + 1); });
  }
}

const BOOT_T0 = 560;   // rings have converged by here
const BOOT_STEP = 350;
BOOT_LINES.forEach(([label, status], i) => {
  at(BOOT_T0 + i * BOOT_STEP, () => {
    if (bootDone || !bootLines) return;
    bootStatus.textContent = status;
    const row = document.createElement("div");
    row.className = "boot-line";
    row.innerHTML = `<span class="bl-txt"></span><span class="bl-ok">✓</span>`;
    bootLines.appendChild(row);
    typeInto(row.querySelector(".bl-txt"), label);
    at(BOOT_STEP * 0.7, () => row.classList.add("ok"));
  });
});
const BOOT_ONLINE = BOOT_T0 + BOOT_LINES.length * BOOT_STEP + 100; // ~2.06s
at(BOOT_ONLINE, () => {
  boot.classList.add("online");
  bootStatus.textContent = "J.A.R.V.I.S. ONLINE";
  Sound.wake();
});
at(BOOT_ONLINE + 660, finishBoot);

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
  "./stage/sim/impact.js",     // Stage 4e: WATCHABLE impact events — punch, collision, fall
  "./stage/hologram/design.js", // Design spec → interactive hologram: parts labeled by function, explode, STL
  "./gestures/camera.js",      // Stage 5
  "./gestures/holo-control.js", // hands drive EVERY renderer, not just the library viewer
  "./ui/panels/whiteboard/board.js", // Stage 6
  "./ui/panels/tutor.js",      // Stage 7
  "./ui/panels/smarthome.js",
  "./ui/panels/lab.js",
  "./ui/panels/research.js",
  "./ui/panels/rnd.js",       // R&D MODE: autonomous router + accuracy checker
  "./ui/panels/budget.js",
  "./ui/panels/memory.js",    // review + forget what he stores about you
  "./ui/panels/lecture.js",   // class assistant: live transcription + board reads -> notes
  "./ui/panels/style.js",
  "./ui/panels/screen.js",    // PC control: what JARVIS sees on the monitor
  "./ui/hud.js",
  "./ui/gesture-key.js",
  "./ui/dropzone.js",         // Phase 25: drop/paste an image -> hologram
  "./ui/edit-mode.js",        // UNIVERSAL EDIT: gizmo + inspector over ANY subject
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
if (HOLO_DISPLAY && !SIM_DISPLAY) {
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

/* ---------- simulation screen: subject header + live status ---------- */
// A slim holographic bar under the status bar. It answers the two questions a
// watcher has — WHAT is being simulated, and WHERE is the run — from the bus
// alone, so it is identical in every window that has this screen open.
if (SIM_DISPLAY) {
  const head = document.createElement("header");
  head.id = "sim-head";
  head.innerHTML = `
    <div class="sh-side sh-left">
      <span class="sh-tick"></span><span class="sh-eyebrow">SIMULATION</span>
    </div>
    <div class="sh-mid">
      <div class="sh-subject" id="sh-subject">AWAITING SUBJECT</div>
      <div class="sh-meta">
        <span class="sh-mat" id="sh-material" hidden></span>
        <span class="sh-label" id="sh-label" hidden></span>
      </div>
    </div>
    <div class="sh-side sh-right">
      <span class="sh-elapsed" id="sh-elapsed">T+00.0</span>
      <span class="sh-state" id="sh-state" data-s="standby"><i></i><b>STANDBY</b></span>
    </div>
    <span class="sh-scan"></span>`;
  document.body.appendChild(head);

  const elSubject = head.querySelector("#sh-subject");
  const elMaterial = head.querySelector("#sh-material");
  const elLabel = head.querySelector("#sh-label");
  const elState = head.querySelector("#sh-state");
  const elElapsed = head.querySelector("#sh-elapsed");
  const WORD = {
    standby: "STANDBY", building: "BUILDING",
    testing: "TESTING", complete: "COMPLETE",
  };

  let phase = "standby";
  let startedAt = 0;
  let heldFor = 0;

  const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

  function setPhase(next, { fail = false } = {}) {
    const want = fail ? "fail" : next;
    if (next === phase && elState.dataset.s === want) return;
    phase = next;
    if (next === "standby") { startedAt = 0; heldFor = 0; }
    else if (next !== "complete" && !startedAt) startedAt = performance.now();
    else if (next === "complete" && startedAt) {
      heldFor = performance.now() - startedAt;
      startedAt = 0;
    }
    elState.dataset.s = fail ? "fail" : next;
    elState.querySelector("b").textContent =
      fail ? "COMPLETE · FAIL" : WORD[next] || "STANDBY";
  }

  // simulation.subject is authoritative — once it names the run, later stage
  // events (which only know their own material) must not overwrite it.
  let subjectPinned = false;
  function setSubject(v, pin) {
    const t = clean(v);
    if (!t || (subjectPinned && !pin)) return;
    subjectPinned = subjectPinned || Boolean(pin);
    elSubject.textContent = t.toUpperCase();
    elSubject.title = t;
  }
  function setMeta(el, v, prefix) {
    const t = clean(v);
    el.hidden = !t;
    if (t) el.textContent = (prefix || "") + t.toUpperCase();
  }

  setInterval(() => {
    // The test rig only announces FAILURES on the bus (scenario.js is careful
    // never to editorialise a pass), so read its public phase for the verdict:
    // "hold" = the strand held, "snapped" = it broke.
    const rig = window.Scenario?.phase;
    if (phase === "testing" && (rig === "hold" || rig === "snapped")) {
      setPhase("complete", { fail: rig === "snapped" });
    }
    const ms = startedAt ? performance.now() - startedAt : heldFor;
    elElapsed.textContent = "T+" + (ms / 1000).toFixed(1).padStart(4, "0");
  }, 100);

  // WHAT is being simulated — published before any of the heavy work runs.
  JBus.on("simulation.subject", (d) => {
    d = d || {};
    subjectPinned = false;
    setSubject(d.subject, true);
    setMeta(elMaterial, d.material_name, "MATERIAL · ");
    setMeta(elLabel, "");
    setPhase("building");
  });
  // Manufacturing line (dope -> spinneret -> bath -> draw -> wind).
  JBus.on("sim.process", (d) => {
    d = d || {};
    setSubject(d.material);
    setMeta(elMaterial, d.material, "MATERIAL · ");
    setMeta(elLabel, d.label);
    setPhase("building");
  });
  // Molecular assembly still counts as build work.
  JBus.on("molsim.show", (d) => {
    setMeta(elLabel, (d || {}).label);
    if (phase === "standby" || phase === "complete") setPhase("building");
  });
  // The physics test rig — this is the TESTING phase.
  JBus.on("sim.scenario", (d) => {
    d = d || {};
    setSubject(d.material_name || d.material);
    setMeta(elMaterial, d.material_name || d.material, "MATERIAL · ");
    setMeta(elLabel, d.label);
    setPhase("testing");
  });
  // scenario.js emits sim.result locally the instant the strand fails.
  JBus.on("sim.result", (d) => setPhase("complete", { fail: (d || {}).holds === false }));
  JBus.on("simulation.result", (d) => {
    d = d || {};
    setPhase("complete", { fail: Boolean(d.refused || d.error) });
    setSubject(d.target, true);
  });
  const idle = () => { subjectPinned = false; setPhase("standby"); };
  JBus.on("sim.clear", idle);
  JBus.on("sim.process.clear", idle);
}

/* ---------- pop this screen out of the main window ---------- */
{
  const chip = document.getElementById("sim-chip");
  if (chip && SIM_DISPLAY) chip.remove();
  else if (chip) {
    chip.addEventListener("click", () =>
      window.open("/simulation", "jarvis-sim",
        "width=1440,height=900,menubar=no,toolbar=no"));
    // Quietly light up while a simulation is live, so the affordance surfaces
    // itself exactly when it is worth clicking.
    let off = null;
    const live = () => {
      chip.classList.remove("dim");
      chip.classList.add("ok");
      clearTimeout(off);
      off = setTimeout(() => {
        chip.classList.remove("ok");
        chip.classList.add("dim");
      }, 45000);
    };
    for (const t of ["simulation.subject", "sim.scenario", "sim.process"]) JBus.on(t, live);
  }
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
