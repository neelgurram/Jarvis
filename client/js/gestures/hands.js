// Hand landmark wrapper — defensively runs HandLandmarker.detectForVideo and
// hands the normalized per-hand landmarks to the gesture classifier.
// Returns a plain array camera.js can draw: [{ landmarks, handedness }].

import { classifyFrame, resetClassifier } from "./classify.js";

let lastTs = -1; // detectForVideo demands strictly increasing timestamps

export function detectHands(landmarker, video, tsMs, opts = {}) {
  if (!landmarker || !video) return [];

  let ts = isFinite(tsMs) ? tsMs : performance.now();
  if (ts <= lastTs) ts = lastTs + 1;
  lastTs = ts;

  let result = null;
  try {
    result = landmarker.detectForVideo(video, ts);
  } catch (e) {
    console.error("[gestures] detectForVideo (hands)", e);
    return [];
  }

  const hands = [];
  const lms = result?.landmarks;
  if (Array.isArray(lms)) {
    // field name differs across tasks-vision releases
    const handed = result.handednesses || result.handedness || [];
    for (let i = 0; i < lms.length && hands.length < 2; i++) {
      const pts = lms[i];
      if (!Array.isArray(pts) || pts.length < 21) continue;
      hands.push({
        landmarks: pts,
        handedness: handed?.[i]?.[0]?.categoryName || "",
      });
    }
  }

  if (opts.classify !== false) {
    try {
      classifyFrame(hands, ts);
    } catch (e) {
      console.error("[gestures] classify", e);
    }
  }
  return hands;
}

/* Clear the classifier FSM (called on pause / disable / hands lost). */
export function resetHands() {
  try { resetClassifier(); } catch { /* never throw */ }
}
