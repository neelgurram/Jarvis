// Gesture camera pipeline (Stage 5 entry, loaded by main.js).
// Webcam capture -> vendored MediaPipe hand + face landmarkers -> classifier.
// The MediaPipe bundle is imported DYNAMICALLY inside enable() so page load
// never depends on it. Every failure path toasts and cleanly disables.
//
//   window.Gestures = { enable(), disable(), toggle(), active }
//   Keyboard "g" toggles (ignored while typing in an input/textarea).

import { JBus } from "../core/bus.js";
import { Quality } from "../core/quality.js";
import { detectHands, resetHands } from "./hands.js";
import { detectFace, resetHead } from "./head.js";
import "./cursor.js";

const MP_ROOT = "/vendor/mediapipe/tasks-vision";

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],           // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],           // index
  [5, 9], [9, 10], [10, 11], [11, 12],      // middle
  [9, 13], [13, 14], [14, 15], [15, 16],    // ring
  [13, 17], [17, 18], [18, 19], [19, 20],   // pinky
  [0, 17],                                  // palm base
];

const state = {
  active: false,
  enabling: false,
  stream: null,
  video: null,
  hand: null,
  face: null,
  widget: null,
  canvas: null,
  ctx: null,
  chip: null,
  raf: 0,
  lastTick: 0,
  tick: 0,
  paused: false,
};

/* ---------------- helpers ---------------- */
function isTyping() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
    el.isContentEditable === true;
}

function friendlyCameraError(e) {
  const name = e?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera permission denied — gestures unavailable.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No camera found — gestures unavailable.";
  if (name === "NotReadableError")
    return "Camera is busy in another app — gestures unavailable.";
  return `Gesture tracking failed: ${e?.message || e || "unknown error"}`;
}

/* GPU delegate first, silent CPU fallback. */
async function createLandmarker(Ctor, fileset, opts) {
  const withDelegate = (delegate) => ({
    ...opts,
    baseOptions: { ...opts.baseOptions, delegate },
  });
  try {
    return await Ctor.createFromOptions(fileset, withDelegate("GPU"));
  } catch (e) {
    console.warn("[gestures] GPU delegate failed, retrying on CPU", e);
    return await Ctor.createFromOptions(fileset, withDelegate("CPU"));
  }
}

/* ---------------- preview widget (bottom-left glass card) ---------------- */
function injectStyles() {
  if (document.getElementById("gcam-style")) return;
  const st = document.createElement("style");
  st.id = "gcam-style";
  st.textContent = `
    #gesture-cam{position:absolute;left:12px;bottom:calc(var(--console-h,62px) + 12px);
      width:170px;z-index:33;background:var(--glass,rgba(7,22,38,.66));
      border:1px solid var(--a-border,rgba(77,232,255,.35));border-radius:8px;
      overflow:hidden;backdrop-filter: var(--glass-blur);pointer-events:auto;
      box-shadow:0 0 22px rgba(0,0,0,.5),inset 0 0 18px rgba(77,232,255,.04);}
    #gesture-cam .gcam-head{display:flex;align-items:center;gap:6px;padding:5px 7px;
      border-bottom:1px solid rgba(77,232,255,.16);}
    #gesture-cam .gcam-rec{width:7px;height:7px;border-radius:50%;flex-shrink:0;
      background:var(--red,#ff5d6c);box-shadow:0 0 7px var(--red,#ff5d6c);
      animation:gcam-blink 1.3s ease-in-out infinite;}
    @keyframes gcam-blink{50%{opacity:.25;}}
    #gesture-cam .gcam-close{margin-left:auto;flex-shrink:0;}
    #gesture-cam .gcam-view{position:relative;height:128px;background:#010409;}
    #gesture-cam video{position:absolute;inset:0;width:100%;height:100%;
      object-fit:cover;transform:scaleX(-1);opacity:.85;}
    #gesture-cam canvas{position:absolute;inset:0;width:100%;height:100%;}`;
  document.head.appendChild(st);
}

function buildWidget() {
  injectStyles();
  const host = document.getElementById("hud-layer") || document.body;

  const w = document.createElement("div");
  w.id = "gesture-cam";
  if (host === document.body) w.style.position = "fixed";

  const head = document.createElement("div");
  head.className = "gcam-head";
  const rec = document.createElement("span");
  rec.className = "gcam-rec";
  rec.title = "Camera live";
  const chip = document.createElement("span");
  chip.className = "chip ok";
  chip.textContent = "TRACKING";
  const close = document.createElement("button");
  close.className = "p-btn gcam-close";
  close.title = "Disable gestures (G)";
  close.textContent = "✕";
  close.onclick = () => disable();
  head.append(rec, chip, close);

  const view = document.createElement("div");
  view.className = "gcam-view";
  const video = document.createElement("video");
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  const canvas = document.createElement("canvas");
  canvas.width = 340;
  canvas.height = 256;
  view.append(video, canvas);

  w.append(head, view);
  host.appendChild(w);

  state.widget = w;
  state.video = video;
  state.canvas = canvas;
  state.ctx = canvas.getContext("2d");
  state.chip = chip;
  state.paused = false;
}

function setChip(text, cls) {
  if (!state.chip) return;
  state.chip.textContent = text;
  state.chip.className = `chip ${cls}`;
}

function clearCanvas() {
  if (state.ctx && state.canvas) {
    state.ctx.clearRect(0, 0, state.canvas.width, state.canvas.height);
  }
}

/* Overlay: landmark dots + connections, mirrored to match the mirrored feed. */
function drawHands(hands) {
  const ctx = state.ctx;
  if (!ctx || !state.canvas) return;
  const w = state.canvas.width, h = state.canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!Array.isArray(hands)) return;
  for (const hand of hands) {
    const lm = hand?.landmarks;
    if (!Array.isArray(lm)) continue;
    ctx.strokeStyle = "rgba(77,232,255,0.55)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      const pa = lm[a], pb = lm[b];
      if (!pa || !pb) continue;
      ctx.moveTo((1 - pa.x) * w, pa.y * h);
      ctx.lineTo((1 - pb.x) * w, pb.y * h);
    }
    ctx.stroke();
    ctx.fillStyle = "rgba(191,244,255,0.9)";
    for (const p of lm) {
      if (!p) continue;
      ctx.beginPath();
      ctx.arc((1 - p.x) * w, p.y * h, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/* ---------------- detection loop ---------------- */
function loop() {
  if (!state.active) return;
  state.raf = requestAnimationFrame(loop);

  const hz = Math.max(5, Quality?.params?.gestureHz || 20);
  const now = performance.now();
  if (now - state.lastTick < 1000 / hz - 2) return;
  state.lastTick = now;

  const v = state.video;
  if (!v || v.readyState < 2) return;

  // typing rule: suspend classification while hidden or focus is in an input
  if (document.hidden || isTyping()) {
    if (!state.paused) {
      state.paused = true;
      resetHands();
      clearCanvas();
      setChip("PAUSED", "dim");
    }
    return;
  }
  if (state.paused) {
    state.paused = false;
    setChip("TRACKING", "ok");
  }

  state.tick++;
  let hands = [];
  try {
    hands = detectHands(state.hand, v, now); // classifies internally
  } catch (e) {
    console.error("[gestures] hand pass", e);
  }
  drawHands(hands);

  // head pose every other frame — half the face-landmarker cost
  if (state.face && state.tick % 2 === 0) {
    try {
      detectFace(state.face, v, now);
    } catch (e) {
      console.error("[gestures] face pass", e);
    }
  }
}

/* ---------------- enable / disable ---------------- */
async function enable() {
  if (state.active || state.enabling) return;
  state.enabling = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("camera API unavailable (needs HTTPS or localhost)");
    }
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: false,
    });

    // MediaPipe loads lazily — page boot never depends on it
    const vision = await import(`${MP_ROOT}/vision_bundle.mjs`);
    const fileset = await vision.FilesetResolver.forVisionTasks(`${MP_ROOT}/wasm`);

    state.hand = await createLandmarker(vision.HandLandmarker, fileset, {
      baseOptions: { modelAssetPath: `${MP_ROOT}/hand_landmarker.task` },
      runningMode: "VIDEO",
      numHands: 2,
    });

    try {
      state.face = await createLandmarker(vision.FaceLandmarker, fileset, {
        baseOptions: { modelAssetPath: `${MP_ROOT}/face_landmarker.task` },
        runningMode: "VIDEO",
        numFaces: 1,
      });
    } catch (e) {
      // head parallax is an enhancement — hands still work without it
      console.warn("[gestures] face landmarker unavailable", e);
      state.face = null;
      window.toast?.("warn", "Head tracking unavailable — hand gestures only.");
    }

    buildWidget();
    state.video.srcObject = state.stream;
    await state.video.play();
    for (const t of state.stream.getVideoTracks()) {
      t.onended = () => {
        window.toast?.("warn", "Camera feed ended — gestures disabled.");
        disable();
      };
    }

    state.active = true;
    state.lastTick = 0;
    state.tick = 0;
    state.raf = requestAnimationFrame(loop);
    window.toast?.("info", "Gesture tracking online — press G to toggle.");
  } catch (e) {
    console.error("[gestures] enable failed", e);
    window.toast?.("warn", friendlyCameraError(e));
    disable(); // clean teardown of anything partially built — never throws up
  } finally {
    state.enabling = false;
  }
}

function disable() {
  state.active = false;
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = 0;
  try {
    state.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  } catch { /* already gone */ }
  state.stream = null;
  try { if (state.video) state.video.srcObject = null; } catch { /* detached */ }
  try { state.hand?.close(); } catch { /* wasm already torn down */ }
  state.hand = null;
  try { state.face?.close(); } catch { /* wasm already torn down */ }
  state.face = null;
  try { state.widget?.remove(); } catch { /* detached */ }
  state.widget = state.video = state.canvas = state.ctx = state.chip = null;
  state.paused = false;
  resetHands();  // clear the classifier FSM
  resetHead();   // recenter parallax
}

function toggle() {
  if (state.enabling) return; // ignore while spinning up
  if (state.active) disable();
  else enable();
}

/* ---------------- keyboard + wiring ---------------- */
addEventListener("keydown", (e) => {
  if (e.key !== "g" && e.key !== "G") return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (isTyping()) return;
  toggle();
});

// Voice/server route — JARVIS turns hand tracking on/off when asked ("use my
// hands"). A boolean `on` is deterministic; a bare event just flips it.
JBus.on("gesture.toggle", (d) => {
  if (d && typeof d.on === "boolean") {
    if (d.on && !state.active) enable();
    else if (!d.on && state.active) disable();
  } else {
    toggle();
  }
});

export const Gestures = {
  enable,
  disable,
  toggle,
  get active() { return state.active; },
};
window.Gestures = Gestures;
