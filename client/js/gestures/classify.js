// Gesture classifier — finite-state machine over normalized hand landmarks
// (master plan Phase 16 core set). Coordinates are mirrored (x -> 1-x) so all
// emitted positions/deltas match what the user sees on screen.
//
// Every recognition emits BOTH local events:
//   JBus.emitLocal("gesture.action", { name, ... })    -> hologram viewer et al.
//   JBus.emitLocal("gesture.status", { gesture: name }) -> gesture-key trainer rows
//
// SAFETY: the names below are the exhaustive emit set — explode, fist,
// pinch_move, spread, point, point_tap, swipe_left, swipe_right, freeze,
// rotate. Nothing destructive can ever be emitted from this module.

import { JBus } from "../core/bus.js";

/* ---------------- landmark indices ---------------- */
const WRIST = 0;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const MIDDLE_MCP = 9;
const PINKY_MCP = 17;
const INDEX_TIP = 8;
const PINKY_TIP = 20;
const TIPS = [8, 12, 16, 20]; // index, middle, ring, pinky
const PIPS = [6, 10, 14, 18];

/* ---------------- tuning ---------------- */
const PINCH_ON = 0.055;        // engage: thumb-index distance below this...
const PINCH_ON_FRAMES = 4;     // ...for this many consecutive frames
const PINCH_OFF = 0.085;       // release: above this...
const PINCH_OFF_FRAMES = 3;    // ...for this many frames
const HOLD_MS = 250;           // palm / fist dwell before firing
const FREEZE_MS = 600;         // two steady open palms dwell
const SWIPE_DIST = 0.17;       // lateral travel (normalized) within the window
const SWIPE_WINDOW_MS = 320;
const STILL_EPS = 0.013;       // per-frame center movement considered "steady"
const JAB_DZ = 0.05;           // index-tip z drop (toward camera) = forward jab
const JAB_WINDOW_MS = 200;
const THUMB_TAP_ON = 0.05;     // thumb tip touches index MCP while pointing
const THUMB_TAP_OFF = 0.09;

const COOLDOWN_MS = {
  explode: 1200,
  fist: 1200,
  point_tap: 600,
  swipe: 900,   // shared by swipe_left / swipe_right
  freeze: 1500,
};

/* ---------------- emission (cooldown-gated) ---------------- */
let NOW = 0;
const lastEmit = Object.create(null);

function emit(name, extra, cdKey) {
  const key = cdKey || name;
  const cd = COOLDOWN_MS[key] || 0;
  if (cd && NOW - (lastEmit[key] ?? -1e12) < cd) return false;
  lastEmit[key] = NOW;
  JBus.emitLocal("gesture.action", extra ? { name, ...extra } : { name });
  JBus.emitLocal("gesture.status", { gesture: name });
  return true;
}

/* ---------------- geometry helpers ---------------- */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/* Per-frame features for one hand (21 normalized landmarks, mirrored). */
function features(landmarks) {
  const P = new Array(21);
  for (let i = 0; i < 21; i++) {
    const p = landmarks[i];
    if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
    P[i] = { x: 1 - p.x, y: p.y, z: isFinite(p.z) ? p.z : 0 };
  }
  const wrist = P[WRIST];
  const ext = [];
  let extCount = 0, curlCount = 0;
  for (let f = 0; f < 4; f++) {
    const dTip = dist(P[TIPS[f]], wrist);
    const dPip = dist(P[PIPS[f]], wrist);
    const e = dTip > dPip * 1.12;
    ext.push(e);
    if (e) extCount++;
    if (dTip < dPip * 0.96) curlCount++;
  }
  const knuckle = Math.max(dist(P[INDEX_MCP], P[PINKY_MCP]), 1e-3);
  const spreadRatio = dist(P[INDEX_TIP], P[PINKY_TIP]) / knuckle;
  return {
    isPalm: extCount === 4 && spreadRatio > 1.05,   // 4 fingers extended + spread
    isFist: curlCount === 4,                        // all fingers curled
    isPoint: ext[0] && !ext[1] && !ext[2] && !ext[3],
    pinchDist: dist(P[THUMB_TIP], P[INDEX_TIP]),
    pinchPt: {
      x: (P[THUMB_TIP].x + P[INDEX_TIP].x) / 2,
      y: (P[THUMB_TIP].y + P[INDEX_TIP].y) / 2,
    },
    center: {
      x: (wrist.x + P[INDEX_MCP].x + P[PINKY_MCP].x) / 3,
      y: (wrist.y + P[INDEX_MCP].y + P[PINKY_MCP].y) / 3,
    },
    mcpAngle: Math.atan2(P[PINKY_MCP].y - P[INDEX_MCP].y,
                         P[PINKY_MCP].x - P[INDEX_MCP].x),
    indexTip: P[INDEX_TIP],
    thumbGap: dist(P[THUMB_TIP], P[INDEX_MCP]),
  };
}

/* ---------------- per-hand tracked state ---------------- */
function newTrack() {
  return {
    center: null,           // last-seen palm center (for association + motion)
    mode: "",               // last pose bucket, clears the trail on change
    palmSince: 0,
    fistSince: 0,
    pointFrames: 0,
    pinchOn: false,
    onFrames: 0,
    offFrames: 0,
    lastPinchPt: null,
    lastAngle: null,
    pinchDx: 0, pinchDy: 0, rotDelta: 0,
    trail: [],              // {t, x, z} — swipe history (palm) / jab history (point)
    thumbReady: true,
  };
}

let tracks = [];
const twoHand = { prevDist: null, steadySince: 0 };

/* Match this frame's hands to existing tracks by palm-center proximity. */
function associate(feats) {
  const out = new Array(feats.length).fill(null);
  const used = new Set();
  for (let i = 0; i < feats.length; i++) {
    let best = -1, bestD = 0.3;
    for (let j = 0; j < tracks.length; j++) {
      if (used.has(j) || !tracks[j].center) continue;
      const d = dist(feats[i].center, tracks[j].center);
      if (d < bestD) { bestD = d; best = j; }
    }
    if (best >= 0) { used.add(best); out[i] = tracks[best]; }
  }
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = newTrack();
  tracks = out;
  return out;
}

/* ---------------- pinch FSM (state + per-frame deltas, no emission) ------- */
function updatePinch(s, f) {
  s.pinchDx = 0; s.pinchDy = 0; s.rotDelta = 0;
  if (!s.pinchOn) {
    if (f.pinchDist < PINCH_ON) {
      if (++s.onFrames >= PINCH_ON_FRAMES) {
        s.pinchOn = true;
        s.offFrames = 0;
        s.lastPinchPt = f.pinchPt;
        s.lastAngle = f.mcpAngle;
      }
    } else {
      s.onFrames = 0;
    }
    return;
  }
  if (f.pinchDist > PINCH_OFF) {
    if (++s.offFrames >= PINCH_OFF_FRAMES) {
      s.pinchOn = false;
      s.onFrames = 0;
      s.lastPinchPt = null;
      s.lastAngle = null;
    }
    return;
  }
  s.offFrames = 0;
  if (s.lastPinchPt) {
    s.pinchDx = clamp(f.pinchPt.x - s.lastPinchPt.x, -0.2, 0.2);
    s.pinchDy = clamp(f.pinchPt.y - s.lastPinchPt.y, -0.2, 0.2);
  }
  if (s.lastAngle != null) {
    let da = f.mcpAngle - s.lastAngle;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    if (Math.abs(da) < 1.2) s.rotDelta = clamp(da, -0.35, 0.35); // ignore flips
  }
  s.lastPinchPt = f.pinchPt;
  s.lastAngle = f.mcpAngle;
}

/* ---------------- single-hand gestures ---------------- */
function singleHand(s, f, movedDist) {
  const mode = s.pinchOn ? "pinch"
    : f.isPoint ? "point"
    : f.isPalm ? "palm"
    : f.isFist ? "fist" : "other";
  if (mode !== s.mode) { s.trail.length = 0; s.mode = mode; }

  // -- pinch drag + wrist twist (highest priority while engaged) --
  if (s.pinchOn) {
    s.palmSince = 0; s.fistSince = 0; s.pointFrames = 0;
    if (Math.abs(s.pinchDx) + Math.abs(s.pinchDy) > 0.0012) {
      emit("pinch_move", { dx: s.pinchDx, dy: s.pinchDy });
    }
    if (Math.abs(s.rotDelta) > 0.02) {
      emit("rotate", { delta: s.rotDelta });
    }
    return;
  }

  // -- index point + tap --
  if (f.isPoint) {
    s.palmSince = 0; s.fistSince = 0;
    if (++s.pointFrames >= 2) {
      const x = clamp(f.indexTip.x, 0, 1);
      const y = clamp(f.indexTip.y, 0, 1);
      emit("point", { x, y });

      // forward z-jab: index tip lunges toward the camera within the window
      s.trail.push({ t: NOW, x, z: f.indexTip.z });
      while (s.trail.length && NOW - s.trail[0].t > JAB_WINDOW_MS) s.trail.shift();
      let tap = s.trail.length > 1 && (s.trail[0].z - f.indexTip.z > JAB_DZ);

      // thumb-tap: thumb tip touches the index knuckle while pointing
      if (f.thumbGap < THUMB_TAP_ON && s.thumbReady) { tap = true; s.thumbReady = false; }
      else if (f.thumbGap > THUMB_TAP_OFF) s.thumbReady = true;

      if (tap && emit("point_tap", { x, y })) s.trail.length = 0;
    }
    return;
  }
  s.pointFrames = 0;

  // -- open palm: fast lateral swipe beats the explode dwell --
  if (f.isPalm) {
    s.fistSince = 0;
    s.trail.push({ t: NOW, x: f.center.x, z: 0 });
    while (s.trail.length && NOW - s.trail[0].t > SWIPE_WINDOW_MS) s.trail.shift();
    const dx = s.trail.length ? f.center.x - s.trail[0].x : 0;
    if (Math.abs(dx) > SWIPE_DIST) {
      if (emit(dx > 0 ? "swipe_right" : "swipe_left", null, "swipe")) {
        s.trail.length = 0;
        s.palmSince = 0;
      }
      return;
    }
    if (movedDist > STILL_EPS * 2.2) { s.palmSince = 0; return; } // in motion
    if (!s.palmSince) s.palmSince = NOW;
    else if (NOW - s.palmSince >= HOLD_MS && emit("explode")) s.palmSince = 0;
    return;
  }
  s.palmSince = 0;

  // -- closed fist --
  if (f.isFist) {
    if (!s.fistSince) s.fistSince = NOW;
    else if (NOW - s.fistSince >= HOLD_MS && emit("fist")) s.fistSince = 0;
  } else {
    s.fistSince = 0;
  }
}

/* ---------------- two-hand gestures ---------------- */
function twoHands(st, feats, moved) {
  const usePinch = st[0].pinchOn && st[1].pinchOn;
  const a = usePinch ? feats[0].pinchPt : feats[0].center;
  const b = usePinch ? feats[1].pinchPt : feats[1].center;
  const d = dist(a, b);
  let delta = 0;
  if (twoHand.prevDist != null) {
    delta = clamp((d - twoHand.prevDist) / Math.max(twoHand.prevDist, 0.08), -0.25, 0.25);
    if (Math.abs(delta) > 0.004) emit("spread", { delta });
  }
  twoHand.prevDist = d;

  // two open palms held steady -> freeze
  const steady = feats[0].isPalm && feats[1].isPalm &&
    moved[0] < STILL_EPS && moved[1] < STILL_EPS && Math.abs(delta) <= 0.004;
  if (steady) {
    if (!twoHand.steadySince) twoHand.steadySince = NOW;
    else if (NOW - twoHand.steadySince >= FREEZE_MS && emit("freeze")) {
      twoHand.steadySince = 0;
    }
  } else {
    twoHand.steadySince = 0;
  }

  // a two-hand pose must never leak single-hand dwell gestures
  for (const s of st) {
    s.palmSince = 0;
    s.fistSince = 0;
    s.pointFrames = 0;
    s.trail.length = 0;
    s.mode = "two";
  }
}

/* ---------------- public API ---------------- */
export function classifyFrame(hands, tsMs) {
  NOW = isFinite(tsMs) ? tsMs : performance.now();

  const feats = [];
  for (const h of hands || []) {
    if (!h || !Array.isArray(h.landmarks) || h.landmarks.length < 21) continue;
    const f = features(h.landmarks);
    if (f) feats.push(f);
    if (feats.length === 2) break;
  }
  if (!feats.length) { resetClassifier(); return; }

  const st = associate(feats);
  const moved = feats.map((f, i) => (st[i].center ? dist(f.center, st[i].center) : 0));

  // pinch engage/release runs for every hand, every frame
  feats.forEach((f, i) => updatePinch(st[i], f));

  const two = feats.length === 2 &&
    ((feats[0].isPalm && feats[1].isPalm) || (st[0].pinchOn && st[1].pinchOn));

  if (two) {
    twoHands(st, feats, moved);
  } else {
    twoHand.prevDist = null;
    twoHand.steadySince = 0;
    feats.forEach((f, i) => singleHand(st[i], f, moved[i]));
  }

  feats.forEach((f, i) => { st[i].center = f.center; });
}

/* Drop all tracked hand state (hands lost / tracking suspended / disabled).
   Cooldown timestamps survive so re-acquired hands can't machine-gun events. */
export function resetClassifier() {
  tracks = [];
  twoHand.prevDist = null;
  twoHand.steadySince = 0;
}
