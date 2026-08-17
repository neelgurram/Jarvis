// THEME — the whole look in one place, switchable at runtime.
//
// JARVIS was cyan everywhere, with the palette hardcoded in three unrelated
// places: CSS tokens for the DOM chrome, THREE.Color literals in the orb, and
// more literals in the environment shader. Changing the look meant editing all
// three and hoping they agreed.
//
// SOLAR is the reference look — a fiery amber core on a deep starfield, the
// arc-reactor palette rather than the hologram-blue one. ICE is the original
// cyan, kept intact because it is a genuinely different mood, not a worse one.
//
// The 3D side reads `T` (numeric hex, for THREE), the DOM side reads the
// data-theme attribute (CSS variables). One switch drives both.

const THEMES = {
  solar: {
    name: "SOLAR",
    // orb states: core colour, hot accent, how much it churns, halo, ring speed
    states: {
      // Hot and saturated: the reference is a furnace, not a lamp. Glow runs
      // high because the ember cloud is thousands of small additive points —
      // individually dim, so the sum has to be driven hard to read as fire.
      idle:      { color: 0xff7a10, accent: 0xffd070, energy: 0.34, glow: 1.05, ring: 1.0 },
      listening: { color: 0xffa828, accent: 0xfff0cc, energy: 0.55, glow: 1.25, ring: 1.6 },
      thinking:  { color: 0xff5a08, accent: 0xffc850, energy: 1.00, glow: 1.40, ring: 3.2 },
      speaking:  { color: 0xff9418, accent: 0xfffbe8, energy: 0.80, glow: 1.55, ring: 2.1 },
    },
    deepAccent: 0xff4d2a,     // deep-tier tint
    grid: 0x8a4a12,           // floor structure
    glow: 0xff9a2e,           // floor pool
    star: 0xffd9a0,           // starfield
    fog: 0x060301,            // backdrop — near black, faintly warm
    starCount: 5200,   // the screen should read as deep space, not a few dots
    hot: 0xfff6e2,        // white-hot centre
    floor: 0.10,          // deep space has no floor; a whisper of one only
    // NEBULA: the reference is not a smooth ball. It is a granular cloud of
    // glowing embers with three bright orbital loops through it and a white
    // point at the centre — an atom drawn as a star cluster.
    orbStyle: "blob",
    ringColor: 0xffd76a,  // loops read BRIGHTER than the cloud they cross
    cloudColor: 0xff7a14,
    cloudDensity: 6.0,    // x the base particle budget
  },
  ice: {
    name: "ICE",
    states: {
      idle:      { color: 0x4de8ff, accent: 0xbff4ff, energy: 0.14, glow: 0.42, ring: 1.0 },
      listening: { color: 0x58ffb1, accent: 0xd8ffe8, energy: 0.42, glow: 0.70, ring: 1.5 },
      thinking:  { color: 0x4de8ff, accent: 0x9d7cff, energy: 0.95, glow: 0.82, ring: 3.2 },
      speaking:  { color: 0x7cebff, accent: 0xfff0c8, energy: 0.66, glow: 1.00, ring: 2.0 },
    },
    deepAccent: 0xc08cff,
    grid: 0x1fa8c9,
    glow: 0x4de8ff,
    star: 0xbff4ff,
    fog: 0x04101f,
    starCount: 1600,
    hot: 0xeafcff,
    floor: 0.55,
    orbStyle: "sphere",   // the original: a solid lit ball
    ringColor: 0x7cebff,
    cloudColor: 0x4de8ff,
    cloudDensity: 1.0,
  },
};

const KEY = "jarvis.theme";
// ICE is the original look — a cyan glowing sphere. SOLAR (amber) and the
// styles built for it stay available, but this is the default again.
let active = "ice";
try {
  const saved = localStorage.getItem(KEY);
  if (saved && THEMES[saved]) active = saved;
} catch { /* private mode — fall back to the default */ }

// Live palette. Modules hold a reference to THIS object, and set() mutates it
// in place, so a theme switch reaches everything without re-importing.
export const T = { ...THEMES[active] };

// ORB STYLE OVERRIDE, for judging them side by side instead of shipping one at
// a time and asking "better?". Four are implemented and they are genuinely
// different objects, not tunings of each other:
//   nebula   an ember cloud with orbital filaments
//   star     a burning sphere inside a molten halo
//   reactor  a machined arc-reactor assembly, hard edges and discrete parts
//   sphere   the original solid lit ball
// ?orb=<name> for one look, and it sticks until changed so a reload keeps it.
export const ORB_STYLES = ["blob", "atom", "nebula", "star", "reactor", "sphere"];
// Not sticky. Persisting the last ?orb= meant a style tried once stayed pinned
// forever, and the theme's own choice could never come back without clearing
// storage — which is exactly the trap you do not want on a default.
try {
  const want = new URLSearchParams(location.search).get("orb");
  if (want && ORB_STYLES.includes(want)) T.orbStyle = want;
  localStorage.removeItem("jarvis.orbStyle");
} catch { /* private mode — the theme default stands */ }

const listeners = [];

/** Run fn now and on every later theme change. */
export function onTheme(fn) {
  listeners.push(fn);
  try { fn(T); } catch (e) { console.error("[theme]", e); }
}

export function setTheme(name) {
  if (!THEMES[name] || name === activeName()) return false;
  active = name;
  Object.assign(T, THEMES[name]);
  document.documentElement.setAttribute("data-theme", name);
  try { localStorage.setItem(KEY, name); } catch { /* ignore */ }
  for (const fn of listeners) {
    try { fn(T); } catch (e) { console.error("[theme]", e); }
  }
  return true;
}

export function activeName() { return active; }
export function themeNames() { return Object.keys(THEMES); }

document.documentElement.setAttribute("data-theme", active);

// Voice/server route: "switch to the ice theme".
import("./bus.js").then(({ JBus }) => {
  JBus.on("ui.theme", (d) => {
    const name = String(d?.name || "").toLowerCase();
    if (setTheme(name)) window.toast?.("info", `${THEMES[name].name} palette.`);
  });
}).catch(() => { /* bus not up yet: the panel switch still works */ });

window.JarvisTheme = { set: setTheme, get: activeName, list: themeNames };
