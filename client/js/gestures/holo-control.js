// HAND CONTROL FOR EVERY HOLOGRAM — one gesture handler, all renderers.
//
// Five different modules can own the pedestal: the library viewer, generated
// design models (the sword), molecules, physics rigs and process animations.
// The gesture handler used to live INSIDE the library viewer, so hands worked
// on the built-in models and silently did nothing on everything else — ask for
// a sword and you could not touch it.
//
// Each renderer now exposes the same small `__manip` surface, and this module
// is the single consumer of `gesture.action`. Anything a renderer cannot do is
// feature-detected and skipped, never assumed: a molecule has no explode, a
// physics rig has no part-drag. Renderers that expose nothing at all still get
// rotate/scale through a generic adapter built on their `__edit.group`, so a
// NEW renderer is hand-controllable the day it lands, with no work here.
//
// Gesture -> action
//   open palm     explode / spread apart
//   fist          reassemble, drop selection
//   pinch + move  rotate the object (or move the selected part, where supported)
//   two-hand      scale
//   wrist twist   spin on Y
//   point + tap   select the part under the reticle
//   swipe L/R     previous / next model (library viewer only)
//   two palms     freeze
//
// Safety (master plan §18): no destructive action is reachable by gesture.

import * as THREE from "three";
import { JBus } from "../core/bus.js";

/* -------- who owns the pedestal -------- */
const SOURCES = [
  () => window.HoloView,
  () => window.DesignView,
  () => window.MolSim,
  () => window.ImpactView,
  () => window.Scenario,
  () => window.ProcessView,
];

// Fixed priority is not enough: the renderers do not all clear one another, so
// a library model and a molecule can be live at the same moment and a static
// order would hand your hands to the wrong one. Whatever was summoned LAST is
// what you are looking at, so that wins — as long as it is still showing.
const ACTIVATED_BY = {
  "hologram.load": () => window.HoloView,
  "design.model": () => window.DesignView,
  "molsim.show": () => window.MolSim,
  "sim.impact": () => window.ImpactView,
  "scenario.result": () => window.Scenario,
  "scenario.run": () => window.Scenario,
  "process.show": () => window.ProcessView,
  "sim.process": () => window.ProcessView,
};
let mostRecent = null;
for (const [topic, get] of Object.entries(ACTIVATED_BY)) {
  JBus.on(topic, () => { mostRecent = get; });
}

/** Rotate/scale for a renderer that never declared a __manip of its own.
 *  Built from its edit adapter's group, so nothing has to be special-cased. */
function genericManip(edit) {
  const group = edit.group;
  if (!group) return null;
  return {
    kind: edit.kind || "generic",
    generic: true,
    active: true,
    rotate(dx, dy) {
      group.rotation.y += dx;
      group.rotation.x = THREE.MathUtils.clamp(group.rotation.x + dy, -0.7, 0.7);
    },
    scaleBy(f) {
      const s = THREE.MathUtils.clamp((group.scale.x || 1) * f, 0.4, 2.6);
      group.scale.setScalar(s);
    },
    reset() {
      group.rotation.set(0, 0, 0);
      group.scale.setScalar(1);
    },
  };
}

/** Resolve one source to a manipulation surface, or null if it isn't live. */
function manipOf(get) {
  let view = null;
  try { view = get(); } catch { return null; }
  if (!view) return null;
  try {
    if (view.__manip?.active) return view.__manip;
    // No __manip (or not showing): fall back to the edit adapter's group.
    const edit = view.__edit;
    if (edit?.visible && edit.group) return genericManip(edit);
  } catch {
    // A half-torn-down renderer is simply not the live one.
  }
  return null;
}

/** The manipulation surface for whatever is currently on the pedestal. */
export function liveManip() {
  // What you summoned last is what you mean — if it's still showing.
  if (mostRecent) {
    const m = manipOf(mostRecent);
    if (m) return m;
  }
  for (const get of SOURCES) {
    const m = manipOf(get);
    if (m) return m;
  }
  return null;
}

/* -------- gesture -> manipulation -------- */
// Screen-space gesture deltas are normalized (0..1); these convert to radians.
const ROT_X = 3.2;
const ROT_Y = 2.0;

let lastToast = 0;
function hint(text) {
  const now = Date.now();
  if (now - lastToast < 4000) return; // never spam while a hand is moving
  lastToast = now;
  window.toast?.("info", text);
}

JBus.on("gesture.action", (g) => {
  const m = liveManip();
  if (!m || !g?.name) return;

  switch (g.name) {
    case "explode":
      if (m.setExplode) m.setExplode(1);
      else hint(`${m.kind === "molecule" ? "Molecules" : "This projection"} can't be taken apart, sir.`);
      break;

    case "fist":
      m.reset?.();
      break;

    case "pinch_move": {
      const dx = g.dx || 0;
      const dy = g.dy || 0;
      // Move the SELECTED part where that's supported; otherwise orbit.
      if (m.nudgeSelected && m.nudgeSelected(dx, dy)) break;
      m.rotate?.(dx * ROT_X, dy * ROT_Y);
      break;
    }

    case "spread":
      m.scaleBy?.(1 + (g.delta || 0));
      break;

    case "rotate":
      m.rotate?.(g.delta || 0, 0);
      break;

    case "point_tap":
      if (g.x != null) m.selectAt?.(g.x * innerWidth, g.y * innerHeight);
      break;

    case "swipe_left":
      m.cycle?.(-1);
      break;
    case "swipe_right":
      m.cycle?.(1);
      break;

    case "freeze":
      if (m.freezeToggle) m.freezeToggle();
      else if (m.setSpin) m.setSpin(!m.spin); // pause the ambient spin instead
      break;
  }
});

// Debug/verification hook: what would hands drive right now?
window.HoloControl = {
  get target() {
    const m = liveManip();
    return m ? { kind: m.kind, generic: !!m.generic } : null;
  },
  liveManip,
};
