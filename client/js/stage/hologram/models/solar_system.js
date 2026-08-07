// Solar system — orrery schematic. Eight planets in correct order with
// stylized relative sizes, Keplerian orbit speeds (w ∝ r^-1.5), a dashed
// datum ring per orbit, Saturn + Uranus ring systems, Earth's Moon, the four
// Galilean moons, Titan, and an asteroid-belt point field. Sun shimmers.
import * as THREE from "three";
import { part, textSprite, schematicFrame, schematicRing, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("solar_system", "Solar System", () => {
  const g = new THREE.Group();
  const pivots = [];   // { pivot, speed }
  const moonPivs = []; // { pivot, speed }
  const spins = [];    // { mesh, rate }

  // ---- the Sun (amber — the one genuinely hot thing here) ----
  const sun = part(new THREE.SphereGeometry(0.26, 20, 16), {
    id: "sun", name: "Sun", color: 0xffb84d, dir: [0, 1, 0],
    blurb: "A G-type main-sequence star holding 99.8% of the system's mass. Its core fuses 600 million tons of hydrogen into helium every second.",
  });
  g.add(sun);
  const corona = part(new THREE.SphereGeometry(0.36, 16, 12), {
    id: "corona", name: "Solar Corona", color: 0xffb84d, dir: [0, 1, 0],
    blurb: "The Sun's outer atmosphere — mysteriously hotter than the surface, over a million degrees versus 5,500°C below. It boils off as the solar wind.",
  });
  g.add(corona);

  // ---- planets ----
  const PLANETS = [
    { id: "mercury", name: "Mercury", r: 0.42, size: 0.035, spin: 0.25, color: 0x7cebff,
      blurb: "Smallest planet, racing around the Sun in 88 days. With no atmosphere to hold heat, days hit 430°C and nights fall to −180°C." },
    { id: "venus", name: "Venus", r: 0.56, size: 0.055, spin: 0.1, color: 0x4de8ff,
      blurb: "Nearly Earth's twin in size, but a runaway greenhouse effect keeps its surface at 460°C — hot enough to melt lead. It spins backwards." },
    { id: "earth", name: "Earth", r: 0.72, size: 0.058, spin: 1.0, color: 0x4de8ff, tag: "EARTH",
      blurb: "The only known world with liquid surface water and life. Its orbit defines 1 AU — the yardstick of the habitable zone." },
    { id: "mars", name: "Mars", r: 0.88, size: 0.045, spin: 0.95, color: 0x7cebff,
      blurb: "Half Earth's size with a thin CO2 atmosphere. Dry riverbeds and water-formed minerals show it was once warm and wet." },
    { id: "jupiter", name: "Jupiter", r: 1.22, size: 0.15, spin: 2.2, color: 0x1fa8c9, tag: "JUPITER",
      blurb: "More massive than every other planet combined. Its gravity shepherds the asteroid belt and deflects comets away from the inner system." },
    { id: "saturn", name: "Saturn", r: 1.5, size: 0.13, spin: 2.0, color: 0x4de8ff, tag: "SATURN",
      blurb: "The least dense planet — it would float in water. Equatorial winds reach 1,800 km/h beneath those rings." },
    { id: "uranus", name: "Uranus", r: 1.74, size: 0.085, spin: 1.4, color: 0x7cebff,
      blurb: "An ice giant knocked 98° onto its side, probably by an ancient collision. Each pole gets 42 years of daylight, then 42 of night." },
    { id: "neptune", name: "Neptune", r: 1.95, size: 0.082, spin: 1.5, color: 0x1fa8c9,
      blurb: "The windiest world known — supersonic gusts near 2,100 km/h. It was found by mathematics before telescopes: its pull on Uranus gave it away." },
  ];

  const planetMeshes = {};
  PLANETS.forEach((p, i) => {
    g.add(schematicRing(p.r, 0)); // dashed orbit datum
    const pivot = new THREE.Group();
    pivot.rotation.y = i * 2.4; // spread the starting phases
    g.add(pivot);
    const m = part(new THREE.SphereGeometry(p.size, 16, 12), {
      id: p.id, name: p.name, color: p.color, blurb: p.blurb,
      pos: [p.r, 0, 0], dir: [1, 0, 0], // explode: peel outward along its own radius
    });
    pivot.add(m);
    planetMeshes[p.id] = { mesh: m, pivot, def: p };
    pivots.push({ pivot, speed: 0.55 / Math.pow(p.r, 1.5) }); // Kepler-ish
    spins.push({ mesh: m, rate: p.spin });
    if (p.tag) {
      const tag = textSprite(p.tag, 0.16);
      tag.position.set(p.r, p.size + 0.16, 0);
      pivot.add(tag); // rides along with the planet
    }
  });

  // ---- ring systems (on the pivot, so they orbit but do not wobble with spin) ----
  const satRings = part(new THREE.TorusGeometry(0.21, 0.05, 8, 40), {
    id: "saturn_rings", name: "Saturn's Rings", color: 0x7cebff,
    rot: [Math.PI / 2 - 0.45, 0.15, 0], dir: [0, 1, 0],
    blurb: "Billions of ice fragments from dust grains to house-sized boulders — 280,000 km wide, yet on average only about ten meters thick.",
  });
  satRings.scale.set(1, 1, 0.3);
  satRings.position.set(1.5, 0, 0);
  planetMeshes.saturn.pivot.add(satRings);

  const uraRing = part(new THREE.TorusGeometry(0.13, 0.01, 6, 36), {
    id: "uranus_rings", name: "Rings of Uranus", color: 0x1fa8c9,
    rot: [0.25, 0, 1.35], dir: [0, 1, 0],
    blurb: "Thirteen narrow, charcoal-dark rings, discovered in 1977 when they briefly blocked a star's light. They orbit over the tipped planet's poles.",
  });
  uraRing.position.set(1.74, 0, 0);
  planetMeshes.uranus.pivot.add(uraRing);

  // ---- moons: pivot-in-pivot so they orbit their planet as it orbits the Sun ----
  const addMoon = (planetId, def) => {
    const host = planetMeshes[planetId];
    if (!host) return;
    const mp = new THREE.Group();
    mp.position.set(host.def.r, 0, 0);
    mp.rotation.y = (def.d * 37) % (Math.PI * 2);
    host.pivot.add(mp);
    const m = part(new THREE.SphereGeometry(def.size, 10, 8), {
      id: def.id, name: def.name, color: 0x9fdcec, blurb: def.blurb,
      pos: [def.d, 0, 0], dir: [1, 0, 0],
    });
    mp.add(m);
    moonPivs.push({ pivot: mp, speed: def.w });
  };
  addMoon("earth", { id: "moon", name: "The Moon", d: 0.11, size: 0.018, w: 6.0,
    blurb: "Earth's oversized moon, born from a giant impact. Its pull stabilizes Earth's axial tilt and drives the tides that shaped early life." });
  addMoon("jupiter", { id: "io", name: "Io", d: 0.2, size: 0.016, w: 5.2,
    blurb: "The most volcanically active body in the solar system, kneaded like dough by Jupiter's tides. Hundreds of active volcanoes resurface it constantly." });
  addMoon("jupiter", { id: "europa", name: "Europa", d: 0.25, size: 0.014, w: 3.6,
    blurb: "An ice shell over a saltwater ocean holding twice Earth's water — one of the most promising places to look for life beyond Earth." });
  addMoon("jupiter", { id: "ganymede", name: "Ganymede", d: 0.3, size: 0.02, w: 2.7,
    blurb: "The largest moon in the solar system — bigger than Mercury — and the only moon that generates its own magnetic field." });
  addMoon("jupiter", { id: "callisto", name: "Callisto", d: 0.36, size: 0.018, w: 1.9,
    blurb: "The most heavily cratered world known: a 4-billion-year-old surface preserving the record of the early solar system's bombardment." });
  addMoon("saturn", { id: "titan", name: "Titan", d: 0.24, size: 0.016, w: 2.2,
    blurb: "Saturn's giant moon, wrapped in a thick nitrogen atmosphere with lakes of liquid methane — the only other world with rain and rivers." });

  // ---- asteroid belt: selectable band + decorative rubble points ----
  const belt = part(new THREE.TorusGeometry(1.02, 0.05, 6, 48), {
    id: "belt", name: "Asteroid Belt", color: 0x1fa8c9,
    rot: [Math.PI / 2, 0, 0], dir: [0, -1, 0],
    blurb: "Millions of rocky leftovers that Jupiter's gravity never let gather into a planet. Their combined mass is less than the Moon's.",
  });
  belt.scale.set(1, 1, 0.25);
  g.add(belt);
  const rubble = [];
  for (let i = 0; i < 340; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 0.94 + Math.random() * 0.16;
    rubble.push(Math.cos(a) * r, (Math.random() - 0.5) * 0.045, Math.sin(a) * r);
  }
  const beltGeo = new THREE.BufferGeometry();
  beltGeo.setAttribute("position", new THREE.Float32BufferAttribute(rubble, 3));
  g.add(new THREE.Points(beltGeo, new THREE.PointsMaterial({
    color: 0x1fa8c9, size: 0.02, transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  })));

  // ---- schematic layer ----
  g.add(schematicFrame(2.1, 1.1));
  g.add(dimensionLine([0.03, 0.03, 0], [0.72, 0.03, 0]));    // 1 AU — Sun to Earth
  g.add(dimensionLine([-0.03, 0.03, 0], [-1.95, 0.03, 0]));  // 30 AU — Sun to Neptune
  g.add(dimensionLine([0.66, 0.03, 0.66], [0.78, 0.03, 0.78])); // belt width
  const tagSol = textSprite("SOL", 0.2);
  tagSol.position.set(0, 0.55, 0);
  g.add(tagSol);
  const tagBelt = textSprite("ASTEROID BELT", 0.16);
  tagBelt.position.set(0.74, 0.12, 0.74);
  g.add(tagBelt);

  g.scale.setScalar(0.6);

  return {
    group: g,
    animate(dt, t) {
      const d = Number.isFinite(dt) ? dt : 0;
      const tt = Number.isFinite(t) ? t : 0;
      for (const p of pivots) p.pivot.rotation.y += d * p.speed;   // orbits
      for (const m of moonPivs) m.pivot.rotation.y += d * m.speed; // moon orbits
      for (const s of spins) s.mesh.rotation.y += d * s.rate;      // axial spin
      // solar shimmer
      const boost = 0.35 + Math.sin(tt * 1.8) * 0.28 + Math.sin(tt * 4.7) * 0.08;
      if (sun.material?.uniforms?.uBoost) sun.material.uniforms.uBoost.value = boost;
      if (corona.material?.uniforms?.uBoost)
        corona.material.uniforms.uBoost.value = 0.15 + Math.sin(tt * 1.8 + 1.3) * 0.12;
      corona.rotation.y -= d * 0.1;
    },
  };
});
