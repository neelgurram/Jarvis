// Explode planning (Phase 27) — pure math, zero imports, headless-testable
// (scripts/verify_explode.mjs). Turns a list of part placements into sensible
// exploded-view vectors for GLB models:
//   - directions are predominantly horizontal-radial from the model's
//     vertical axis, with mild y-separation by height band (top parts drift
//     up, bottom parts down); on-axis parts split vertically instead
//   - magnitude is proportional to part size and to how far from the axis the
//     part sits (surface parts travel farther)
//   - small parts don't scatter: they cluster with their nearest large part
//     and inherit its direction + travel (rigid cluster)
//   - a FIT GUARANTEE scales every offset so the fully-exploded bounding
//     sphere is at most MAX_EXPAND_RATIO x the assembled one
//   - `stage` (0 inner .. 1 outer) staggers the motion: parts nearer the
//     surface travel first (consumed by Exploder.offsetOf)

export const MAX_EXPAND_RATIO = 1.9;
export const STAGGER = 0.35; // fraction of the scrub spent staggering starts
export const LEADER_VOLUME_FRACTION = 0.05; // vs the largest part

/**
 * parts: [{ id, pos:[x,y,z], size:[sx,sy,sz], volume }]
 * Returns [{ id, dir:[x,y,z] (unit), dist, stage 0..1, leader: id|null }]
 * (same order as the input; dist NOT yet fit-clamped — see fitDistScale).
 */
export function planExplode(parts) {
  if (!Array.isArray(parts) || !parts.length) return [];

  // Height span from every placement; volume rank for leader selection.
  let minY = Infinity, maxY = -Infinity, maxVol = 0;
  for (const p of parts) {
    minY = Math.min(minY, p.pos[1] - p.size[1] / 2);
    maxY = Math.max(maxY, p.pos[1] + p.size[1] / 2);
    maxVol = Math.max(maxVol, p.volume || 0);
  }
  const spanY = Math.max(1e-9, maxY - minY);

  // Leaders: big enough to own a direction. Everything else follows one.
  const leaders = [];
  parts.forEach((p, i) => {
    if ((p.volume || 0) >= maxVol * LEADER_VOLUME_FRACTION) leaders.push(i);
  });
  if (!leaders.length) {
    let biggest = 0;
    parts.forEach((p, i) => {
      if ((p.volume || 0) > (parts[biggest].volume || 0)) biggest = i;
    });
    leaders.push(biggest);
  }
  const leaderSet = new Set(leaders);

  // Vertical axis from the LEADERS only — tiny off-center decorations must
  // not skew the body axis (a gem on the chest would bend every direction).
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const i of leaders) {
    const p = parts[i];
    minX = Math.min(minX, p.pos[0]); maxX = Math.max(maxX, p.pos[0]);
    minZ = Math.min(minZ, p.pos[2]); maxZ = Math.max(maxZ, p.pos[2]);
  }
  const ax = (minX + maxX) / 2, az = (minZ + maxZ) / 2;
  let maxRadial = 0;
  for (const i of leaders) {
    const p = parts[i];
    maxRadial = Math.max(maxRadial, Math.hypot(p.pos[0] - ax, p.pos[2] - az));
  }

  const out = new Array(parts.length).fill(null);

  for (const i of leaders) {
    const p = parts[i];
    const rx = p.pos[0] - ax, rz = p.pos[2] - az;
    const rlen = Math.hypot(rx, rz);
    const ny = (p.pos[1] - minY) / spanY; // 0 bottom .. 1 top
    let dx, dy, dz;
    if (rlen > Math.max(1e-6, maxRadial * 0.12)) {
      // Horizontal-radial with mild height-band lift/drop.
      dx = rx / rlen;
      dz = rz / rlen;
      dy = (ny - 0.5) * 0.8;
    } else {
      // On the axis (helmet, spine, base): split vertically, nudge forward.
      dx = rlen > 1e-9 ? (rx / rlen) * 0.25 : 0;
      dz = rlen > 1e-9 ? (rz / rlen) * 0.25 : 0.35;
      dy = ny >= 0.5 ? 1 : -1;
    }
    const n = Math.hypot(dx, dy, dz) || 1;
    const maxDim = Math.max(p.size[0], p.size[1], p.size[2]);
    const rNorm = maxRadial > 1e-9 ? rlen / maxRadial : 0;
    out[i] = {
      id: p.id,
      dir: [dx / n, dy / n, dz / n],
      dist: (0.22 + maxDim * 0.55) * (0.75 + 0.5 * rNorm),
      stage: rNorm, // outer/surface parts travel first + farther
      leader: null,
    };
  }

  // Followers ride their nearest leader — proximity clusters move rigidly.
  parts.forEach((p, i) => {
    if (leaderSet.has(i)) return;
    let best = leaders[0], bd = Infinity;
    for (const li of leaders) {
      const q = parts[li];
      const d =
        (p.pos[0] - q.pos[0]) ** 2 +
        (p.pos[1] - q.pos[1]) ** 2 +
        (p.pos[2] - q.pos[2]) ** 2;
      if (d < bd) { bd = d; best = li; }
    }
    const l = out[best];
    out[i] = {
      id: p.id,
      dir: l.dir.slice(),
      dist: l.dist,
      stage: l.stage,
      leader: parts[best].id,
    };
  });

  return out;
}

/**
 * Fit guarantee: the scalar f (0 < f <= 1) to multiply every plan dist by so
 * the fully-exploded bounding sphere stays within maxRatio x the assembled
 * one. Exact per-part quadratic solve, min over parts.
 * Returns { f, r0: assembledRadius, r1: explodedRadius AFTER applying f }.
 */
export function fitDistScale(parts, plan, maxRatio = MAX_EXPAND_RATIO) {
  if (!parts.length || parts.length !== plan.length) return { f: 1, r0: 0, r1: 0 };

  // Assembled sphere about the placement bbox center.
  const mins = [Infinity, Infinity, Infinity], maxs = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    for (let k = 0; k < 3; k++) {
      mins[k] = Math.min(mins[k], p.pos[k]);
      maxs[k] = Math.max(maxs[k], p.pos[k]);
    }
  }
  const c = [(mins[0] + maxs[0]) / 2, (mins[1] + maxs[1]) / 2, (mins[2] + maxs[2]) / 2];
  const radiusOf = (p) =>
    0.5 * Math.hypot(p.size[0], p.size[1], p.size[2]); // half bbox diagonal

  let r0 = 0;
  for (const p of parts) {
    const h = Math.hypot(p.pos[0] - c[0], p.pos[1] - c[1], p.pos[2] - c[2]);
    r0 = Math.max(r0, h + radiusOf(p));
  }
  if (r0 < 1e-9) return { f: 1, r0: 0, r1: 0 };

  // Per part: need |h + u*s*f| <= K with K = maxRatio*r0 - partRadius.
  // s^2 f^2 + 2(h.u)s f + (|h|^2 - K^2) = 0 -> f = (-h.u + sqrt((h.u)^2 - |h|^2 + K^2)) / s
  let f = 1;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], q = plan[i];
    const s = q.dist;
    if (!(s > 1e-9)) continue;
    const h = [p.pos[0] - c[0], p.pos[1] - c[1], p.pos[2] - c[2]];
    const u = q.dir;
    const K = maxRatio * r0 - radiusOf(p);
    if (K <= 0) { f = 0; break; }
    const hu = h[0] * u[0] + h[1] * u[1] + h[2] * u[2];
    const hh = h[0] * h[0] + h[1] * h[1] + h[2] * h[2];
    const disc = hu * hu - hh + K * K;
    if (disc <= 0) continue; // numerically impossible per derivation; skip
    const fi = (-hu + Math.sqrt(disc)) / s;
    if (fi < f) f = fi;
  }
  f = Math.max(0, Math.min(1, f));

  let r1 = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], q = plan[i];
    const ex = p.pos[0] + q.dir[0] * q.dist * f - c[0];
    const ey = p.pos[1] + q.dir[1] * q.dist * f - c[1];
    const ez = p.pos[2] + q.dir[2] * q.dist * f - c[2];
    r1 = Math.max(r1, Math.hypot(ex, ey, ez) + radiusOf(p));
  }
  return { f, r0, r1 };
}
