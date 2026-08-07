// Head pose from FaceLandmarker — nose tip, EMA-smoothed, emitted as
// JBus.emitLocal("face.pose", { x, y }) normalized -1..1 and MIRRORED so
// leaning left shifts the view left (stage/parallax.js consumes this).

import { JBus } from "../core/bus.js";

const ALPHA = 0.22;      // EMA smoothing factor
const NOSE_TIP = 1;      // canonical face-mesh nose tip index

let ex = 0, ey = 0;
let primed = false;
let lastTs = -1;         // detectForVideo demands strictly increasing timestamps

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function detectFace(landmarker, video, tsMs) {
  if (!landmarker || !video) return;

  let ts = isFinite(tsMs) ? tsMs : performance.now();
  if (ts <= lastTs) ts = lastTs + 1;
  lastTs = ts;

  let result = null;
  try {
    result = landmarker.detectForVideo(video, ts);
  } catch (e) {
    console.error("[gestures] detectForVideo (face)", e);
    return;
  }

  const face = result?.faceLandmarks?.[0];
  const nose = Array.isArray(face) && face.length > NOSE_TIP ? face[NOSE_TIP] : null;
  if (!nose || !isFinite(nose.x) || !isFinite(nose.y)) return;

  // mirror: raw x -> 1-x, then center to -1..1 (matches mouse-parallax feel)
  const tx = clamp((0.5 - nose.x) * 2, -1, 1);
  const ty = clamp((nose.y - 0.5) * 2, -1, 1);

  if (!primed) {
    ex = tx; ey = ty; primed = true;
  } else {
    ex += (tx - ex) * ALPHA;
    ey += (ty - ey) * ALPHA;
  }
  JBus.emitLocal("face.pose", { x: +ex.toFixed(4), y: +ey.toFixed(4) });
}

/* Recenter the view when tracking stops (parallax falls back to the mouse). */
export function resetHead() {
  primed = false;
  ex = 0; ey = 0;
  try { JBus.emitLocal("face.pose", { x: 0, y: 0 }); } catch { /* never throw */ }
}
