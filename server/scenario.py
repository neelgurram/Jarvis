"""Watchable physics SCENARIOS — the swing/drop test the hologram acts out.

The user wants to *see* a question answered honestly: "if someone swings on this
strand, does it hold or snap?" This engine computes the REAL mechanics of that
scenario and publishes a compact ``sim.scenario`` event the client animates. The
pass/fail verdict is decided by the real numbers — never faked, never nudged to
make the animation prettier. The animation merely visualizes whatever the physics
already decided.

THE PHYSICS (all real, all documented in the published payload's steps):

  * Breaking force of a single round strand:
        break_force_N = tensile_strength_Pa(material) * A,   A = pi*(d/2)^2
    i.e. F = sigma_ultimate * cross_section. Straight from research_calc's
    MATERIALS_DB tensile values.

  * Peak tension at the BOTTOM of a swing, mass released from rest at angle_deg
    from the vertical on a rigid strand of length L:
        Energy:      v^2 = 2 g L (1 - cos theta)          (drop height L(1-cos theta))
        Newton @bottom: T - m g = m v^2 / L               (centripetal, upward net)
        =>           T_peak = m g (3 - 2 cos theta)
    This is exact for an ideal rigid pendulum. At theta = 90 deg (horizontal
    release) cos theta = 0 so T_peak = 3 m g — the classic "three g at the bottom".
    A pure vertical drop caught by the strand is the same energy bound in the
    limit and we report the horizontal-release (3 m g) figure as the hard case.

  * Verdict:  holds  = T_peak < break_force_N
              safety_factor = break_force_N / T_peak

If the caller does not name a strand diameter we size one honestly: pick the
research_calc strand_sizing diameter that carries the *design* load (weight with
a dynamic + safety margin) so the default strand is a realistic one a person
could actually swing on, then fall back to 3 mm. The chosen diameter is reported
so nothing is hidden.

Constructed in wiring.py as ScenarioEngine(memory, router, bus); also imported
defensively by simulation.py so every "make a web that holds me" run ends with a
real swing test playing on the stage.
"""
from __future__ import annotations

import logging
import math
import re

from . import research_calc as rc
from .event_bus import bus as _bus

log = logging.getLogger("jarvis.scenario")

G = rc.G  # standard gravity, m/s^2 (share the one constant)

# Sensible bounds so a wild request can't produce a nonsense scenario.
_DEFAULT_MASS_KG = 80.0
_DEFAULT_ANGLE_DEG = 75.0
_DEFAULT_LENGTH_M = 3.0
_DEFAULT_STRAND_MM = 3.0
_MIN_STRAND_MM = 0.05
_MAX_STRAND_MM = 50.0


def _f(v, fb: float) -> float:
    """Finite float or fallback."""
    try:
        x = float(v)
        return x if math.isfinite(x) else fb
    except (TypeError, ValueError):
        return fb


def _cross_section_m2(diameter_mm: float) -> float:
    """Area of a solid round strand, m^2, from its diameter in mm."""
    r = (max(0.0, diameter_mm) / 1000.0) / 2.0
    return math.pi * r * r


# ---------------------------------------------------------------------------
# The pure physics — a standalone function so it is trivially testable and the
# ScenarioEngine, simulation.py, and the tool all share ONE implementation.
# ---------------------------------------------------------------------------
def compute_swing(
    material_key: str,
    mass_kg: float,
    angle_deg: float = _DEFAULT_ANGLE_DEG,
    strand_mm: float | None = None,
    length_m: float = _DEFAULT_LENGTH_M,
    kind: str = "swing",
) -> dict:
    """Compute the real swing/drop scenario. Returns a plain dict (the payload
    published as ``sim.scenario``) or an ``{"error": ...}`` dict for a bad material.

    No I/O, no bus — pure. ScenarioEngine.run_swing wraps this and publishes.
    """
    mk = rc.resolve_material(material_key)
    if mk is None:
        return {
            "error": f"unknown material: {material_key!r}",
            "known": sorted(rc.MATERIALS_DB.keys()),
        }
    m = rc.MATERIALS_DB[mk]
    sigma = float(m["tensile_strength_Pa"])
    material_name = m["name"]

    mass_kg = max(0.0, _f(mass_kg, _DEFAULT_MASS_KG))
    # angle from vertical: 0 = hanging straight down (no swing), 90 = horizontal
    # release (the hard case, 3mg). Clamp to [0, 90]; >90 would lift the strand
    # slack, which a rigid-pendulum tension model does not represent honestly.
    angle_deg = min(90.0, max(0.0, _f(angle_deg, _DEFAULT_ANGLE_DEG)))
    length_m = max(0.1, _f(length_m, _DEFAULT_LENGTH_M))

    # --- choose a strand diameter ---
    strand_note = ""
    if strand_mm is None:
        # Size a realistic strand for the DESIGN load (weight * dynamic * safety),
        # so the default is one a person could actually swing on. Fall back to a
        # 3 mm default if sizing is unavailable for any reason.
        try:
            design_N = float(rc.load_case(mass_kg).get("value") or 0.0)
            sized = rc.strand_sizing(design_N, mk)
            d = float(sized.get("diameter_mm_at_ultimate") or 0.0)
            if d > 0:
                # round up to a clean 0.1 mm so it's a strand you'd actually spin
                chosen = math.ceil(d * 10.0) / 10.0
                strand_mm = min(_MAX_STRAND_MM, max(_MIN_STRAND_MM, chosen))
                strand_note = (
                    f"strand auto-sized to {strand_mm:.2f} mm — the diameter that "
                    f"carries the {design_N:,.0f} N design load (weight x dynamic x "
                    "safety) at the ultimate limit"
                )
            else:
                strand_mm = _DEFAULT_STRAND_MM
                strand_note = f"strand defaulted to {strand_mm:.1f} mm"
        except Exception:  # sizing must never break the physics
            strand_mm = _DEFAULT_STRAND_MM
            strand_note = f"strand defaulted to {strand_mm:.1f} mm"
    else:
        strand_mm = min(_MAX_STRAND_MM, max(_MIN_STRAND_MM, _f(strand_mm, _DEFAULT_STRAND_MM)))
        strand_note = f"strand fixed at {strand_mm:.2f} mm as requested"

    # --- breaking force: F = sigma * A ---
    area = _cross_section_m2(strand_mm)
    break_force_N = sigma * area

    # --- peak tension at the bottom of the arc ---
    theta = math.radians(angle_deg)
    cos_t = math.cos(theta)
    peak_tension_N = mass_kg * G * (3.0 - 2.0 * cos_t)
    # supporting quantities for an honest, watchable readout
    static_weight_N = mass_kg * G
    drop_height_m = length_m * (1.0 - cos_t)
    v_bottom = math.sqrt(max(0.0, 2.0 * G * drop_height_m))
    g_at_bottom = peak_tension_N / static_weight_N if static_weight_N > 0 else 0.0

    holds = bool(peak_tension_N < break_force_N)
    safety_factor = (break_force_N / peak_tension_N) if peak_tension_N > 0 else float("inf")

    verb = "drop" if kind == "drop" else "swing"
    label = (
        f"{material_name} {verb} test — {mass_kg:.0f} kg from {angle_deg:.0f} deg"
    )

    steps = [
        f"Material: {material_name} — ultimate tensile {sigma/1e6:,.0f} MPa.",
        f"Strand: d = {strand_mm:.2f} mm -> area A = pi*(d/2)^2 = {area:.3e} m^2. "
        f"({strand_note})",
        f"Breaking force = sigma * A = {sigma:.3e} Pa * {area:.3e} m^2 = "
        f"{break_force_N:,.0f} N.",
        f"Release from {angle_deg:.0f} deg on a {length_m:.1f} m strand: drop height "
        f"L(1-cos) = {drop_height_m:.2f} m, speed at bottom v = sqrt(2 g h) = "
        f"{v_bottom:.2f} m/s.",
        f"Peak tension at the bottom = m g (3 - 2 cos theta) = {mass_kg:.0f} * "
        f"{G:.3f} * (3 - 2*{cos_t:.3f}) = {peak_tension_N:,.0f} N "
        f"(that is {g_at_bottom:.2f}x the {mass_kg:.0f} kg static weight).",
        (
            f"Verdict: peak {peak_tension_N:,.0f} N < break {break_force_N:,.0f} N -> "
            f"HOLDS, safety factor {safety_factor:.2f}x."
            if holds else
            f"Verdict: peak {peak_tension_N:,.0f} N >= break {break_force_N:,.0f} N -> "
            f"SNAPS, it can only take {safety_factor:.2f}x the peak."
        ),
    ]

    sf_out = round(safety_factor, 3) if math.isfinite(safety_factor) else "inf"
    return {
        "type": verb,
        "material": mk,
        "material_name": material_name,
        "mass_kg": round(mass_kg, 2),
        "strand_mm": round(strand_mm, 3),
        "length_m": round(length_m, 2),
        "angle_deg": round(angle_deg, 1),
        "peak_tension_N": round(peak_tension_N, 1),
        "break_force_N": round(break_force_N, 1),
        "static_weight_N": round(static_weight_N, 1),
        "drop_height_m": round(drop_height_m, 3),
        "speed_bottom_ms": round(v_bottom, 3),
        "g_at_bottom": round(g_at_bottom, 3),
        "holds": holds,
        "safety_factor": sf_out,
        "label": label,
        "steps": steps,
    }


class ScenarioEngine:
    """Turns a swing/drop request into REAL physics + a watchable ``sim.scenario``.

    Subscribes to ``scenario.request`` {query, session} and exposes ``run_swing``
    for the simulation pipeline to call directly. Registers a ``run_scenario`` tool.
    """

    def __init__(self, memory=None, router=None, bus=None) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        try:
            self.bus.subscribe("scenario.request", self.on_request)
        except Exception:
            log.exception("scenario failed to subscribe to scenario.request")
        try:
            self._register_tools()
        except Exception:
            log.exception("scenario tool registration failed")

    # ------------------------------------------------------------------ bus in
    async def on_request(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        query = str(data.get("query", "")).strip()
        session = str(data.get("session", "default")) or "default"
        if not query:
            return
        try:
            await self.run_query(query, session)
        except Exception:
            log.exception("scenario pipeline failed for query %r", query)

    # ------------------------------------------------------------------ parse + run
    async def run_query(self, query: str, session: str = "default") -> dict:
        """Parse a natural-language swing/drop request and run it."""
        parsed = self.parse(query)
        return await self.run_swing(
            material_key=parsed["material_key"],
            mass_kg=parsed["mass_kg"],
            angle_deg=parsed["angle_deg"],
            strand_mm=parsed.get("strand_mm"),
            length_m=parsed["length_m"],
            kind=parsed["kind"],
            session=session,
        )

    @staticmethod
    def _find_material(text: str) -> str | None:
        """Find a named material anywhere in a phrase. Checks the alias table and
        each DB key/name for a word-boundary match, longest name first so
        'mild steel' wins over 'steel'. Returns a MATERIALS_DB key or None."""
        low = str(text or "").lower()
        if not low:
            return None
        candidates: list[tuple[str, str]] = []
        # aliases (e.g. "kevlar" -> "kevlar49", "spider silk" -> "spider_silk")
        for alias, key in rc._MATERIAL_ALIASES.items():
            candidates.append((alias, key))
        # DB keys as spaced words (e.g. "spider dragline") and their names
        for key, row in rc.MATERIALS_DB.items():
            candidates.append((key.replace("_", " "), key))
            candidates.append((str(row.get("name", "")).lower(), key))
        # longest phrase first so specific names beat generic substrings
        candidates.sort(key=lambda c: len(c[0]), reverse=True)
        for phrase, key in candidates:
            phrase = phrase.strip()
            if len(phrase) < 3:
                continue
            if re.search(r"\b" + re.escape(phrase) + r"\b", low):
                return key
        return None

    @staticmethod
    def parse(query: str, default_material: str | None = None) -> dict:
        """Extract {kind, material_key, mass_kg, angle_deg, strand_mm, length_m}
        from free text. 'swing test / test it swinging / someone swinging on it /
        drop test / can I swing on it' -> a swing (or drop) scenario."""
        q = str(query or "").lower()

        # kind: drop vs swing
        kind = "drop" if re.search(r"\bdrop\b", q) else "swing"

        # mass: "80 kg", "80kg", "at 80 kilograms", or "person"/"me" -> default
        mass_kg = _DEFAULT_MASS_KG
        m = re.search(r"([\d.]+)\s*(?:kg|kilogram|kilo)", q)
        if m:
            mass_kg = _f(m.group(1), _DEFAULT_MASS_KG)
        else:
            mlb = re.search(r"([\d.]+)\s*(?:lb|lbs|pound)", q)
            if mlb:
                mass_kg = _f(mlb.group(1), _DEFAULT_MASS_KG) * 0.45359237

        # angle from vertical, if the user gives one; else default hard-ish swing
        angle_deg = _DEFAULT_ANGLE_DEG
        ma = re.search(r"([\d.]+)\s*(?:deg|degree)", q)
        if ma:
            angle_deg = _f(ma.group(1), _DEFAULT_ANGLE_DEG)
        elif "horizontal" in q:
            angle_deg = 90.0

        # explicit strand diameter, if named ("2 mm strand", "3mm")
        strand_mm = None
        md = re.search(r"([\d.]+)\s*mm", q)
        if md:
            strand_mm = _f(md.group(1), _DEFAULT_STRAND_MM)

        # strand length, if named ("on a 4 m strand", "5 meter rope")
        length_m = _DEFAULT_LENGTH_M
        ml = re.search(r"([\d.]+)\s*(?:m\b|meter|metre)", q)
        if ml:
            length_m = _f(ml.group(1), _DEFAULT_LENGTH_M)

        # material: scan the phrase for any named material (rc.resolve_material only
        # matches a bare name, so a full sentence needs a token/substring scan).
        material_key = ScenarioEngine._find_material(q) \
            or (rc.resolve_material(default_material) if default_material else None) \
            or "spider_dragline"  # the flagship demo default

        return {
            "kind": kind,
            "material_key": material_key,
            "mass_kg": mass_kg,
            "angle_deg": angle_deg,
            "strand_mm": strand_mm,
            "length_m": length_m,
        }

    # ------------------------------------------------------------------ core
    async def run_swing(
        self,
        material_key: str,
        mass_kg: float,
        angle_deg: float = _DEFAULT_ANGLE_DEG,
        strand_mm: float | None = None,
        length_m: float = _DEFAULT_LENGTH_M,
        kind: str = "swing",
        session: str = "default",
    ) -> dict:
        """Compute the real scenario, publish sim.scenario + chat.reply + whiteboard,
        and RETURN the scenario dict (so simulation.py can read holds/fail).
        """
        scenario = compute_swing(
            material_key=material_key,
            mass_kg=mass_kg,
            angle_deg=angle_deg,
            strand_mm=strand_mm,
            length_m=length_m,
            kind=kind,
        )
        if scenario.get("error"):
            await self._speak(
                f"I couldn't run that swing test, sir — {scenario['error']}."
            )
            return scenario

        # 1) the animation payload — the client swings/drops the mass and shows
        # the strand hold or snap, driven entirely by these real numbers.
        await self._publish("sim.scenario", scenario)

        # 2) spoken verdict, JARVIS-style, honest
        await self._publish(
            "chat.reply",
            {"text": self._spoken(scenario), "speak": True, "tier": "scenario"},
        )

        # 3) whiteboard summary of the numbers
        await self._publish(
            "whiteboard.draw", {"ops": self._whiteboard_ops(scenario)}
        )

        if self.memory:
            try:
                self.memory.add_message("assistant", self._spoken(scenario), session)
            except Exception:
                log.exception("scenario: memory write failed")

        return scenario

    # ------------------------------------------------------------------ text
    @staticmethod
    def _spoken(s: dict) -> str:
        verb = "drop" if s.get("type") == "drop" else "swing"
        peak = s.get("peak_tension_N", 0.0)
        brk = s.get("break_force_N", 0.0)
        mat = s.get("material_name", "the strand")
        sf = s.get("safety_factor")
        if s.get("holds"):
            tail = (
                f"the {mat} strand sees {peak:,.0f} newtons and it holds — "
                f"a safety factor of {sf}x."
            )
        else:
            tail = (
                f"the {mat} strand sees {peak:,.0f} newtons against a breaking force "
                f"of {brk:,.0f}, and it snaps."
            )
        return f"Running the {verb} test, sir. At the bottom of the arc {tail}"

    @staticmethod
    def _whiteboard_ops(s: dict) -> list[dict]:
        verb = "DROP" if s.get("type") == "drop" else "SWING"
        holds = s.get("holds")
        verdict = "HOLDS" if holds else "SNAPS"
        ops: list[dict] = [
            {"op": "clear"},
            {"op": "title", "text": f"{verb} TEST — {str(s.get('material_name','')).upper()[:34]}"},
            {"op": "section", "x": 4, "y": 10, "text": "SETUP"},
            {"op": "bullet", "x": 4, "y": 15, "w": 44,
             "text": f"mass {s.get('mass_kg','?')} kg, release {s.get('angle_deg','?')} deg"[:60]},
            {"op": "bullet", "x": 4, "y": 20, "w": 44,
             "text": f"strand {s.get('strand_mm','?')} mm, length {s.get('length_m','?')} m"[:60]},
            {"op": "bullet", "x": 4, "y": 25, "w": 44,
             "text": f"speed at bottom {s.get('speed_bottom_ms','?')} m/s"[:60]},
            {"op": "section", "x": 52, "y": 10, "text": "FORCES"},
            {"op": "bullet", "x": 52, "y": 15, "w": 44,
             "text": f"peak tension {s.get('peak_tension_N','?'):,.0f} N"[:60]
             if isinstance(s.get("peak_tension_N"), (int, float)) else "peak tension ?"},
            {"op": "bullet", "x": 52, "y": 20, "w": 44,
             "text": f"break force {s.get('break_force_N','?'):,.0f} N"[:60]
             if isinstance(s.get("break_force_N"), (int, float)) else "break force ?"},
            {"op": "concept", "x": 52, "y": 26, "w": 44,
             "term": verdict,
             "def": f"safety factor {s.get('safety_factor','?')}x"[:120]},
            {"op": "section", "x": 4, "y": 40, "text": "WORKING"},
        ]
        y = 45.0
        for step in (s.get("steps") or [])[:6]:
            ops.append({"op": "bullet", "x": 4, "y": y, "w": 92, "text": str(step)[:92]})
            y += 6.0
        return ops

    # ------------------------------------------------------------------ helpers
    async def _speak(self, text: str) -> None:
        await self._publish(
            "chat.reply", {"text": text, "speak": True, "tier": "scenario"}
        )

    async def _publish(self, topic: str, data: dict) -> None:
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("scenario publish failed for %s", topic)

    # ------------------------------------------------------------------ tools
    def _register_tools(self) -> None:
        from .tools import register

        engine = self

        async def run_scenario(args: dict):
            args = args if isinstance(args, dict) else {}
            material = str(args.get("material", "") or "").strip()
            if not material:
                material = "spider_dragline"
            mass_kg = _f(args.get("mass_kg"), _DEFAULT_MASS_KG)
            angle_deg = _f(args.get("angle_deg"), _DEFAULT_ANGLE_DEG)
            kind = str(args.get("type", "swing") or "swing").strip().lower()
            if kind not in ("swing", "drop"):
                kind = "swing"
            strand = args.get("strand_mm")
            strand_mm = _f(strand, _DEFAULT_STRAND_MM) if strand is not None else None
            length_m = _f(args.get("length_m"), _DEFAULT_LENGTH_M)
            s = await engine.run_swing(
                material_key=material,
                mass_kg=mass_kg,
                angle_deg=angle_deg,
                strand_mm=strand_mm,
                length_m=length_m,
                kind=kind,
                session=str(args.get("session", "default")),
            )
            if s.get("error"):
                return {"error": s["error"], "known": s.get("known", [])}
            return {
                "material": s.get("material"),
                "material_name": s.get("material_name"),
                "mass_kg": s.get("mass_kg"),
                "strand_mm": s.get("strand_mm"),
                "angle_deg": s.get("angle_deg"),
                "peak_tension_N": s.get("peak_tension_N"),
                "break_force_N": s.get("break_force_N"),
                "holds": s.get("holds"),
                "safety_factor": s.get("safety_factor"),
            }

        register(
            "run_scenario",
            "Run a REAL swing or drop test on a strand of a material and animate it: "
            "computes peak pendulum tension m*g*(3-2cos(angle)) at the bottom of the "
            "arc versus the strand's breaking force (tensile strength x cross-section), "
            "then plays a hologram of it holding or snapping. Example: 'test someone "
            "swinging on a kevlar strand at 80 kg'.",
            {
                "type": "object",
                "properties": {
                    "material": {"type": "string", "description": "material name/key, e.g. kevlar, spider_dragline, nylon"},
                    "mass_kg": {"type": "number", "description": "swinger mass in kg (default 80)"},
                    "angle_deg": {"type": "number", "description": "release angle from vertical, 0-90 (default 75; 90 = horizontal, the 3g case)"},
                    "strand_mm": {"type": "number", "description": "strand diameter in mm; omit to auto-size a realistic strand"},
                    "type": {"type": "string", "enum": ["swing", "drop"], "description": "swing or drop test"},
                },
                "required": ["material"],
            },
            run_scenario,
        )
