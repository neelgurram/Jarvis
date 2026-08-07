// gestures.js — JARVIS gesture + head tracking (master plan Phase 16, Section 18).
// MediaPipe Hands + Face Landmarker over the webcam, translated into the shared
// gesture vocabulary and published on the client bus for the hologram viewer.
//
//   window.Gestures = { enable(), disable(), toggle(), active }
//
// Emits (client-local): gesture.action {name,...}, face.pose {x,y}, gesture.status {active}
// Emits (server, throttled): gesture.event {name}   (allowlisted in main.py)
//
// SAFETY: only the non-destructive classification set below is ever produced, and
// emitting auto-suspends (camera stays on) while typing or when the tab is hidden.
// Every failure path degrades to a toast + clean shutdown — it never throws.

const { JARVIS, JBus } = window;

const VISION_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
const WASM_URL   = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const FACE_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

/* --------------------------------------------------------- scoped styles */
(function injectCSS() {
  if (document.getElementById("jgs-style")) return;
  const s = document.createElement("style");
  s.id = "jgs-style";
  s.textContent = `
  .jgs-widget{position:fixed;left:12px;bottom:calc(var(--cmdbar-h,64px) + 12px);z-index:36;
    width:180px;border:1px solid var(--glass-border);border-radius:8px;overflow:hidden;
    background:var(--glass);backdrop-filter:blur(10px);
    box-shadow:0 0 22px rgba(0,0,0,.5),inset 0 0 18px rgba(77,232,255,.05);
    font-family:var(--font-mono);}
  .jgs-head{display:flex;align-items:center;gap:6px;padding:5px 8px;
    border-bottom:1px solid rgba(77,232,255,.18);
    background:linear-gradient(90deg,var(--cyan-faint),transparent 70%);}
  .jgs-title{font-size:9px;letter-spacing:2px;color:var(--cyan);flex:1;}
  .jgs-chip{font-size:8px;letter-spacing:1px;color:var(--green);padding:1px 6px;
    border:1px solid rgba(88,255,177,.4);border-radius:2px;background:rgba(88,255,177,.08);}
  .jgs-chip.warn{color:var(--amber);border-color:rgba(255,184,77,.4);background:rgba(255,184,77,.08);}
  .jgs-x{cursor:pointer;color:var(--text-dim);font-size:11px;padding:0 4px;border:1px solid transparent;border-radius:2px;}
  .jgs-x:hover{color:var(--cyan);border-color:var(--glass-border);}
  .jgs-view{position:relative;width:180px;height:135px;background:#020a14;}
  .jgs-view video,.jgs-view canvas{position:absolute;inset:0;width:180px;height:135px;
    transform:scaleX(-1);object-fit:cover;}
  .jgs-view canvas{pointer-events:none;}
  `;
  document.head.appendChild(s);
})();

/* ------------------------------------------------------------- runtime state */
const G = {
  active: false, starting: false,
  stream: null, video: null, canvas: null, ctx: null, widget: null, chip: null,
  hand: null, face: null, raf: null,
  lastVideoTime: -1, lastHand: null, lastFace: null,
  cooldowns: {}, lastServer: 0,
  pinch: { active: false, start: 0, prev: null },
  prevIndex: null, prevThumb: false, swipePrev: null,
  twoPrev: null, openHeld: false, fistHeld: false,
  freezeStart: 0, freezeInter: null,
  pose: { x: 0, y: 0 },
};

/* --------------------------------------------------------------- utilities */
const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

function cool(key, ms) {
  const now = performance.now();
  if ((G.cooldowns[key] || 0) > now) return false;
  G.cooldowns[key] = now + ms;
  return true;
}
function emit(name, data) { JBus.emitLocal("gesture.action", Object.assign({ name }, data || {})); }
function emitDiscrete(name, data) {
  emit(name, data);
  const now = performance.now();
  if (now - G.lastServer > 350) { G.lastServer = now; JBus.send("gesture.event", { name }); }
}
function suspended() {
  if (document.hidden) return true;
  const el = document.activeElement;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return true;
  return false;
}
function resetTransient() {
  G.pinch.active = false; G.prevIndex = null; G.prevThumb = false; G.swipePrev = null;
  G.twoPrev = null; G.openHeld = false; G.fistHeld = false; G.freezeStart = 0; G.freezeInter = null;
}

/* --------------------------------------------------- landmark classification */
function fingers(lm) {
  const w = lm[0];
  const ext = (tip, pip) => d2(lm[tip], w) > d2(lm[pip], w) * 1.05;
  return {
    thumb: d2(lm[4], w) > d2(lm[2], w) * 1.05,
    index: ext(8, 6), middle: ext(12, 10), ring: ext(16, 14), pinky: ext(20, 18),
  };
}
function shapeOf(lm) {
  if (d3(lm[4], lm[8]) < 0.05) return "pinch";
  const f = fingers(lm);
  const cnt = (f.index ? 1 : 0) + (f.middle ? 1 : 0) + (f.ring ? 1 : 0) + (f.pinky ? 1 : 0);
  if (cnt === 0) return "fist";
  if (cnt >= 4) return "open";
  if (f.index && !f.middle && !f.ring && !f.pinky) return "point";
  return "other";
}

/* -------------------------------------------------------------- processing */
function processHands(res, now) {
  const hands = res.landmarks || [];
  if (hands.length >= 2) { handleTwoHands(hands[0], hands[1], now); return; }
  if (hands.length === 1) { handleOneHand(hands[0], now); return; }
  resetTransient();
}

function handleTwoHands(a, b, now) {
  // single-hand transients are meaningless with two hands present
  G.pinch.active = false; G.prevIndex = null; G.openHeld = false; G.fistHeld = false; G.swipePrev = null;

  const inter = d2(a[0], b[0]);
  if (G.twoPrev != null) {
    const delta = inter - G.twoPrev;
    if (Math.abs(delta) > 0.006) emit("spread", { delta: delta * 1.6 }); // expand>0 / contract<0
  }
  G.twoPrev = inter;

  // two open palms held steady 600ms -> freeze
  if (shapeOf(a) === "open" && shapeOf(b) === "open") {
    const moved = G.freezeInter == null ? 1 : Math.abs(inter - G.freezeInter);
    if (G.freezeStart === 0 || moved > 0.05) { G.freezeStart = now; G.freezeInter = inter; }
    else if (now - G.freezeStart > 600) {
      if (cool("freeze", 1500)) emitDiscrete("freeze");
      G.freezeStart = now;
    }
  } else { G.freezeStart = 0; G.freezeInter = null; }
}

function handleOneHand(lm, now) {
  G.twoPrev = null; G.freezeStart = 0; G.freezeInter = null;
  const s = shapeOf(lm);

  // open palm -> explode (fire once per appearance, 1s cooldown)
  if (s === "open") {
    if (!G.openHeld) { G.openHeld = true; if (cool("explode", 1000)) emitDiscrete("explode"); }
  } else G.openHeld = false;

  // closed fist -> reassemble
  if (s === "fist") {
    if (!G.fistHeld) { G.fistHeld = true; if (cool("fist", 1000)) emitDiscrete("fist"); }
  } else G.fistHeld = false;

  // pinch + hold -> grab: stream movement as rotation
  if (s === "pinch") {
    const tip = lm[8];
    if (!G.pinch.active) { G.pinch.active = true; G.pinch.start = now; G.pinch.prev = { x: tip.x, y: tip.y }; }
    else if (now - G.pinch.start > 150) {
      emit("pinch_move", { dx: -(tip.x - G.pinch.prev.x), dy: tip.y - G.pinch.prev.y });
      G.pinch.prev = { x: tip.x, y: tip.y };
    }
  } else G.pinch.active = false;

  // index point -> targeting; z-jab or thumb-tap -> point_tap
  if (s === "point") {
    const tip = lm[8];
    const thumbExt = d2(lm[4], lm[0]) > d2(lm[2], lm[0]) * 1.05;
    const zJab = G.prevIndex && (tip.z - G.prevIndex.z) < -0.03;
    const thumbTap = G.prevThumb === true && thumbExt === false;
    if ((zJab || thumbTap) && cool("tap", 700)) emitDiscrete("point_tap", { x: 1 - tip.x, y: tip.y });
    G.prevIndex = { x: tip.x, y: tip.y, z: tip.z };
    G.prevThumb = thumbExt;
  } else { G.prevIndex = null; G.prevThumb = false; }

  // fast lateral open-hand motion -> swipe (0.8s cooldown)
  if (s === "open") {
    const wx = lm[0].x;
    if (G.swipePrev != null) {
      const vx = wx - G.swipePrev;
      if (Math.abs(vx) > 0.06 && cool("swipe", 800)) emitDiscrete(vx < 0 ? "swipe_right" : "swipe_left");
    }
    G.swipePrev = wx;
  } else G.swipePrev = null;
}

function processFace(res) {
  const faces = res.faceLandmarks;
  if (!faces || !faces[0]) return;
  const nose = faces[0][1] || faces[0][4];
  if (!nose) return;
  const x = (nose.x - 0.5) * 2, y = (nose.y - 0.5) * 2;
  G.pose.x = G.pose.x * 0.8 + (-x) * 0.2; // mirror to match the mirrored view
  G.pose.y = G.pose.y * 0.8 + y * 0.2;
  JBus.emitLocal("face.pose", { x: G.pose.x, y: G.pose.y });
}

/* ------------------------------------------------------------- preview draw */
function drawPreview(res) {
  if (!G.ctx || !G.canvas) return;
  const c = G.canvas, ctx = G.ctx;
  ctx.clearRect(0, 0, c.width, c.height);
  if (res && res.landmarks) {
    ctx.fillStyle = "rgba(77,232,255,0.9)";
    ctx.strokeStyle = "rgba(77,232,255,0.35)";
    ctx.lineWidth = 1;
    for (const hand of res.landmarks) {
      for (const p of hand) {
        ctx.beginPath(); ctx.arc(p.x * c.width, p.y * c.height, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
}

/* ---------------------------------------------------------------- main loop */
function loop() {
  G.raf = requestAnimationFrame(loop);
  const v = G.video;
  if (!v || v.readyState < 2) return;
  const now = performance.now();

  if (v.currentTime !== G.lastVideoTime) {
    G.lastVideoTime = v.currentTime;
    try { if (G.hand) G.lastHand = G.hand.detectForVideo(v, now); } catch (e) { /* skip frame */ }
    try { if (G.face) G.lastFace = G.face.detectForVideo(v, now + 0.5); } catch (e) { /* skip frame */ }
  }
  drawPreview(G.lastHand);

  if (suspended()) { resetTransient(); return; }   // typing / hidden -> camera on, no emits
  if (G.lastHand) processHands(G.lastHand, now); else resetTransient();
  if (G.lastFace) processFace(G.lastFace);
}

/* --------------------------------------------------------------- lifecycle */
function buildWidget() {
  const w = document.createElement("div");
  w.className = "jgs-widget";
  w.innerHTML = `
    <div class="jgs-head">
      <span class="jgs-title">GESTURE LINK</span>
      <span class="jgs-chip">TRACKING</span>
      <span class="jgs-x" title="Stop tracking">✕</span>
    </div>
    <div class="jgs-view">
      <video muted playsinline autoplay></video>
      <canvas width="180" height="135"></canvas>
    </div>`;
  document.body.appendChild(w);
  G.widget = w;
  G.chip = w.querySelector(".jgs-chip");
  G.video = w.querySelector("video");
  G.canvas = w.querySelector("canvas");
  G.ctx = G.canvas.getContext("2d");
  w.querySelector(".jgs-x").onclick = () => Gestures.disable();
}

function cleanup() {
  if (G.raf) cancelAnimationFrame(G.raf);
  G.raf = null;
  if (G.stream) { G.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} }); G.stream = null; }
  try { G.hand && G.hand.close(); } catch (e) {} G.hand = null;
  try { G.face && G.face.close(); } catch (e) {} G.face = null;
  if (G.widget) { try { G.widget.remove(); } catch (e) {} }
  G.widget = G.video = G.canvas = G.ctx = G.chip = null;
  G.lastVideoTime = -1; G.lastHand = G.lastFace = null;
  resetTransient();
}

async function makeLandmarker(Ctor, fileset, model, extra) {
  const opts = Object.assign({ baseOptions: { modelAssetPath: model, delegate: "GPU" }, runningMode: "VIDEO" }, extra);
  try { return await Ctor.createFromOptions(fileset, opts); }
  catch (e) {
    opts.baseOptions.delegate = "CPU";      // GPU delegate unsupported -> fall back
    return await Ctor.createFromOptions(fileset, opts);
  }
}

const Gestures = {
  active: false,

  async enable() {
    if (G.active || G.starting) return;
    G.starting = true;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      JARVIS.toast("warn", "No camera available for gestures");
      G.starting = false; return;
    }

    let vision;
    try { vision = await import(/* @vite-ignore */ VISION_URL); }
    catch (e) { JARVIS.toast("warn", "Gesture engine unreachable (offline)"); G.starting = false; return; }

    try {
      const { FilesetResolver, HandLandmarker, FaceLandmarker } = vision;
      const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
      G.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
      G.hand = await makeLandmarker(HandLandmarker, fileset, HAND_MODEL, { numHands: 2 });
      G.face = await makeLandmarker(FaceLandmarker, fileset, FACE_MODEL, { numFaces: 1 });

      buildWidget();
      G.video.srcObject = G.stream;
      try { await G.video.play(); } catch (e) { /* autoplay policies — loop still reads frames */ }

      G.active = true; Gestures.active = true; G.starting = false;
      JBus.emitLocal("gesture.status", { active: true });
      JARVIS.toast("info", "Gesture tracking active");
      loop();
    } catch (e) {
      console.warn("[gestures] enable failed", e);
      const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
      JARVIS.toast("warn", denied ? "Camera permission denied" : "Gesture tracking failed to start");
      cleanup();
      G.active = false; Gestures.active = false; G.starting = false;
      JBus.emitLocal("gesture.status", { active: false });
    }
  },

  disable() {
    const was = G.active || G.starting;
    cleanup();
    G.active = false; Gestures.active = false; G.starting = false;
    JBus.emitLocal("gesture.status", { active: false });
    if (was) JARVIS.toast("info", "Gesture tracking stopped");
  },

  toggle() { if (G.active || G.starting) this.disable(); else this.enable(); },
};

// Keep emitting suspended but tracking alive as focus/visibility change (belt-and-suspenders;
// the loop also checks suspended() every frame).
document.addEventListener("visibilitychange", () => { if (document.hidden) resetTransient(); });

window.Gestures = Gestures;
