"""Iterative DESIGN LOOP — "make it thinner and re-test", carried forward.

The user does not want a one-shot answer; they want to *iterate* on a design the
way an engineer does at a bench: run a test, then say "make it thinner", "try
Kevlar instead", "what if I'm 90 kg", "double the length", "make it stronger" —
and have JARVIS carry the LAST design forward, apply just that change, and RE-RUN
the same test. This engine is the memory + the delta-parser + the re-runner that
makes that conversation possible for ANY design (webs, cables, beams, ropes).

HOW IT WORKS
------------
1. REMEMBER CONTEXT. It listens on the bus to whatever test just ran and stores
   the last quantitative context per session:

       sim.scenario        -> a swing/drop scenario (material, mass, strand, angle...)
       simulation.result   -> a full making-sim; its performance.scenario is the
                              swing context, else the tensile performance is a
                              materials context
       research.result     -> an R&D calc; a load_case/strand_sizing chain is a
                              materials context

   Only the MOST RECENT context per session is kept.

2. ADJUST. On ``design.adjust`` {query, session} it parses the natural-language
   delta and applies it to the stored context, clamped to sane bounds:

       material swap   "use / try / with <material>"        -> rc.resolve_material
       mass            "what if I'm 90 kg", "for a 100 kg person",
                       "if I weigh 200 pounds"              -> mass_kg
       thinner/thicker "thinner" x0.7, "thicker" x1.4        -> strand_mm
       stronger        "make it stronger"                    -> thicker strand OR
                                                               a stronger material
       double/half     "double the length", "half the diameter",
                       "twice as long"                       -> x2 / x0.5
       by N% / by N mm "increase the length by 20%",
                       "make the strand 1 mm thicker"        -> dimension delta
       longer/shorter  "make it longer / shorter"            -> length_m
       angle           "swing harder", "from higher"         -> angle_deg toward 90

3. RE-RUN. With the adjusted context it calls the RIGHT engine again so the
   hologram/panel replays with the new numbers:

       scenario context  -> ScenarioEngine.run_swing(...)  (re-fires sim.scenario,
                            so the SWING HOLOGRAM replays with the new strand/mass)
       materials context -> rc.load_case + strand_sizing/compare_materials, then
                            publishes a research-style ``research.result`` panel

   It then speaks a JARVIS-style ``chat.reply`` (tier "design") comparing BEFORE
   vs AFTER ("Thinner strand, sir — 1.3 mm now. Safety factor drops from 5.2 to
   2.4, but it still holds."), and emits a ``design.iteration`` {before, after,
   change} event for the UI.

HONESTY: the numbers are the SAME real research_calc / scenario physics used
everywhere else — F = sigma*A for breaking force, m*g*(3-2cos theta) for peak
swing tension. Nothing here nudges a result to make the story nicer. If there is
no prior context it says so plainly rather than inventing a design.

Constructed in wiring.py as DesignLoop(memory, bus).
"""
from __future__ import annotations

import logging
import math
import re

from . import research_calc as rc
from .event_bus import bus as _bus

log = logging.getLogger("jarvis.design_loop")

# Sane bounds so a runaway "double it ten times" can't produce nonsense.
_MIN_STRAND_MM = 0.05
_MAX_STRAND_MM = 50.0
_MIN_MASS_KG = 1.0
_MAX_MASS_KG = 2000.0
_MIN_LENGTH_M = 0.1
_MAX_LENGTH_M = 200.0
_MIN_ANGLE_DEG = 0.0
_MAX_ANGLE_DEG = 90.0

# Multipliers for the qualitative dimension changes.
_THINNER = 0.7
_THICKER = 1.4
_LB_TO_KG = 0.45359237

# A weak->strong ladder for "make it stronger — try a better material". Ordered
# by ultimate tensile strength (real MATERIALS_DB values), so "stronger" steps
# up to the next genuinely stronger fiber the user is likely to accept.
_STRENGTH_LADDER = [
    "nylon66", "pet", "silk_worm", "spider_silk", "spider_dragline",
    "steel_wire", "aramid_general", "vectran", "cnt_fiber", "kevlar49",
    "dyneema", "carbon_fiber", "zylon",
]


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def _f(v, fb: float) -> float:
    try:
        x = float(v)
        return x if math.isfinite(x) else fb
    except (TypeError, ValueError):
        return fb


class DesignLoop:
    """Carry the last design forward, apply a natural-language change, re-run."""

    def __init__(self, memory=None, bus=None) -> None:
        self.memory = memory
        self.bus = bus or _bus
        # last quantitative context per session
        self._ctx: dict[str, dict] = {}
        for topic, handler in (
            ("sim.scenario", self.on_scenario),
            ("simulation.result", self.on_simulation),
            ("research.result", self.on_research),
            ("design.adjust", self.on_adjust),
        ):
            try:
                self.bus.subscribe(topic, handler)
            except Exception:
                log.exception("design loop failed to subscribe to %s", topic)
        try:
            self._register_tools()
        except Exception:
            log.exception("design loop tool registration failed")

    # ================================================================= REMEMBER
    # We store ONE dict per session with a "kind" so the re-runner knows which
    # engine to call. A re-run publishes its own sim.scenario/research.result,
    # which loops back through these handlers and refreshes the context — so the
    # NEXT adjustment naturally builds on the adjusted design. We guard against
    # storing our own re-run as "brand new" context by keeping the target/query
    # intact; the values simply update, which is exactly what we want.

    async def on_scenario(self, topic: str, data) -> None:
        if not isinstance(data, dict) or data.get("error"):
            return
        session = self._session(data)
        self._ctx[session] = {
            "kind": "scenario",
            "material_key": data.get("material") or "spider_dragline",
            "mass_kg": _f(data.get("mass_kg"), 80.0),
            "strand_mm": _f(data.get("strand_mm"), 3.0),
            "length_m": _f(data.get("length_m"), 3.0),
            "angle_deg": _f(data.get("angle_deg"), 75.0),
            "test_kind": str(data.get("type") or "swing"),
            "target": data.get("material_name") or "the strand",
            "last_query": "",
            # last verdict, for the before/after comparison
            "holds": data.get("holds"),
            "safety_factor": data.get("safety_factor"),
            "peak_tension_N": data.get("peak_tension_N"),
            "break_force_N": data.get("break_force_N"),
        }

    async def on_simulation(self, topic: str, data) -> None:
        if not isinstance(data, dict) or data.get("refused") or data.get("error"):
            return
        perf = data.get("performance")
        if not isinstance(perf, dict) or not perf.get("tested"):
            return
        session = self._session(data)
        scenario = perf.get("scenario") if isinstance(perf.get("scenario"), dict) else None
        if scenario:
            # a full swing scenario ran inside the sim — richest context
            self._ctx[session] = {
                "kind": "scenario",
                "material_key": scenario.get("material")
                or perf.get("material_key") or "spider_dragline",
                "mass_kg": _f(scenario.get("mass_kg") or perf.get("mass_kg"), 80.0),
                "strand_mm": _f(scenario.get("strand_mm"), 3.0),
                "length_m": _f(scenario.get("length_m"), 3.0),
                "angle_deg": _f(scenario.get("angle_deg"), 75.0),
                "test_kind": "swing",
                "target": data.get("target") or scenario.get("material_name") or "the design",
                "last_query": "",
                "holds": scenario.get("holds"),
                "safety_factor": scenario.get("safety_factor"),
                "peak_tension_N": scenario.get("peak_tension_N"),
                "break_force_N": scenario.get("break_force_N"),
            }
            return
        # no swing scenario — keep the tensile performance as a materials context
        self._ctx[session] = {
            "kind": "materials",
            "material_key": perf.get("material_key") or "spider_dragline",
            "mass_kg": _f(perf.get("mass_kg"), 80.0),
            "strand_mm": None,  # sized from the load, not user-fixed
            "length_m": 1.0,
            "angle_deg": None,
            "test_kind": "tensile",
            "target": data.get("target") or perf.get("material_name") or "the design",
            "last_query": "",
        }

    async def on_research(self, topic: str, data) -> None:
        """Reconstruct a materials context from an R&D calc that sized a strand
        for a load. We look for a load_case (gives mass) and/or a strand_sizing /
        compare_materials (gives the material) in the results list."""
        if not isinstance(data, dict):
            return
        results = data.get("results")
        if not isinstance(results, list) or not results:
            return
        mass_kg = None
        material_key = None
        length_m = 1.0
        strand_mm = None
        for r in results:
            if not isinstance(r, dict):
                continue
            fn = r.get("fn")
            args = r.get("args") if isinstance(r.get("args"), dict) else {}
            detail = r.get("detail") if isinstance(r.get("detail"), dict) else {}
            if fn == "load_case":
                mass_kg = _f(args.get("mass_kg"), mass_kg if mass_kg is not None else 80.0)
            elif fn in ("strand_sizing", "cable_stretch"):
                mk = rc.resolve_material(str(args.get("material_key", "")))
                if mk:
                    material_key = mk
                if fn == "cable_stretch":
                    length_m = _f(args.get("length_m"), length_m)
                    strand_mm = _f(args.get("diameter_mm"), strand_mm) if args.get("diameter_mm") is not None else strand_mm
                # the sizing may name a chosen diameter
                if detail.get("chosen_diameter_mm") is not None:
                    strand_mm = _f(detail.get("chosen_diameter_mm"), strand_mm)
            elif fn == "compare_materials":
                length_m = _f(args.get("length_m"), length_m)
        # only remember this as a design if it was actually a load-bearing calc
        if mass_kg is None and material_key is None:
            return
        session = self._session(data)
        self._ctx[session] = {
            "kind": "materials",
            "material_key": material_key or "kevlar49",
            "mass_kg": mass_kg if mass_kg is not None else 80.0,
            "strand_mm": strand_mm,
            "length_m": length_m,
            "angle_deg": None,
            "test_kind": "tensile",
            "target": (data.get("query") or "the design")[:60],
            "last_query": str(data.get("query", ""))[:120],
        }

    @staticmethod
    def _session(data: dict) -> str:
        return str(data.get("session", "default")) or "default"

    # =================================================================== ADJUST
    async def on_adjust(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        query = str(data.get("query", "")).strip()
        session = str(data.get("session", "default")) or "default"
        if not query:
            return
        try:
            await self.adjust(query, session)
        except Exception:
            log.exception("design loop adjust failed for query %r", query)
            await self._speak(
                "I hit a snag applying that change, sir — the last design is "
                "still intact, try phrasing the tweak another way."
            )

    async def adjust(self, query: str, session: str = "default") -> dict:
        ctx = self._ctx.get(session)
        if not ctx:
            msg = (
                "There's nothing to adjust yet, sir — give me a design to test "
                "first, then I'll carry it forward and apply your change."
            )
            await self._speak(msg)
            return {"error": "no_context", "message": msg}

        before = dict(ctx)
        after, change = self._apply_delta(dict(ctx), query)
        after["last_query"] = query[:120]

        if change is None:
            msg = (
                "I couldn't read a concrete change in that, sir. Try 'make it "
                "thinner', 'use Kevlar', 'what if I'm 90 kg', or 'double the length'."
            )
            await self._speak(msg)
            return {"error": "no_change", "message": msg}

        # RE-RUN with the adjusted context and gather the fresh numbers.
        if after.get("kind") == "scenario":
            rerun = await self._rerun_scenario(after, session)
        else:
            rerun = await self._rerun_materials(after, session)

        if rerun.get("error"):
            await self._speak(
                f"I applied '{change}', sir, but the re-test failed: {rerun['error']}."
            )
            return {"error": rerun["error"], "change": change}

        # The re-run republished sim.scenario/research.result, which refreshed the
        # stored context via the handlers above. Fold the fresh verdict numbers in.
        self._ctx[session] = {**after, **rerun.get("ctx_update", {})}

        spoken = self._compare_spoken(before, after, rerun, change)
        await self._speak(spoken)
        await self._publish("design.iteration", {
            "session": session,
            "change": change,
            "before": self._public(before),
            "after": self._public({**after, **rerun.get("ctx_update", {})}),
            "spoken": spoken,
        })
        if self.memory:
            try:
                self.memory.add_message("assistant", spoken, session)
            except Exception:
                log.exception("design loop: memory write failed")
        return {
            "change": change,
            "before": self._public(before),
            "after": self._public({**after, **rerun.get("ctx_update", {})}),
            "spoken": spoken,
        }

    # ---------------------------------------------------------- delta parser
    def _apply_delta(self, ctx: dict, query: str):
        """Parse ONE change out of free text and apply it to ctx in place.

        Returns (ctx, change_description|None). Only the first matching change
        class is applied so "make it thinner" doesn't also trip "stronger"; the
        order below is the precedence. Material swap is checked with the others
        because "try Kevlar and make it thinner" reasonably means both — but to
        keep each utterance one clean step we take the single most specific edit.
        """
        q = str(query or "").lower()

        # --- explicit numeric edits first (most specific) ---
        # "increase/decrease the <dim> by N% / by N mm". These helpers mutate ctx
        # in place and return just the change string (or None).
        edit = self._parse_explicit_edit(ctx, q)
        if edit:
            return ctx, edit

        # "double / half / twice the <dim>"
        mult = self._parse_multiplier_edit(ctx, q)
        if mult:
            return ctx, mult

        # --- mass ---
        mass_change = self._parse_mass(ctx, q)
        if mass_change:
            return ctx, mass_change

        # --- material swap ("use / try / with / instead <material>") ---
        mat_change = self._parse_material(ctx, q)
        if mat_change:
            return ctx, mat_change

        # --- qualitative thinner / thicker ---
        if re.search(r"\bthinner\b|\bthin it\b|\bnarrower\b|\bslimmer\b", q):
            return self._scale_strand(ctx, _THINNER)
        if re.search(r"\bthicker\b|\bfatter\b|\bwider\b|\bbeefier\b", q):
            return self._scale_strand(ctx, _THICKER)

        # --- longer / shorter ---
        if re.search(r"\blonger\b|\bextend\b", q):
            return self._scale_length(ctx, 1.4)
        if re.search(r"\bshorter\b|\bshorten\b", q):
            return self._scale_length(ctx, 0.7)

        # --- swing harder / from higher (angle up) ---
        if ctx.get("kind") == "scenario" and re.search(
            r"\bharder\b|\bfrom higher\b|\bhigher up\b|\bmore aggressive\b|"
            r"\bfull swing\b|\bhorizontal\b", q
        ):
            old = _f(ctx.get("angle_deg"), 75.0)
            new = _clamp(90.0 if "horizontal" in q else old + 10.0,
                         _MIN_ANGLE_DEG, _MAX_ANGLE_DEG)
            ctx["angle_deg"] = new
            return ctx, f"release angle {old:.0f} deg -> {new:.0f} deg"
        if ctx.get("kind") == "scenario" and re.search(
            r"\bgentler\b|\bsofter\b|\bless steep\b|\bfrom lower\b", q
        ):
            old = _f(ctx.get("angle_deg"), 75.0)
            new = _clamp(old - 10.0, _MIN_ANGLE_DEG, _MAX_ANGLE_DEG)
            ctx["angle_deg"] = new
            return ctx, f"release angle {old:.0f} deg -> {new:.0f} deg"

        # --- "make it stronger" — thicker strand OR a stronger material ---
        if re.search(r"\bstronger\b|\bhold more\b|\btougher\b|\bmore margin\b|"
                     r"\bmore robust\b|\bbeef it up\b|\bmake it hold\b", q):
            return self._make_stronger(ctx)
        if re.search(r"\bweaker\b|\blighter material\b|\bcheaper\b", q):
            # step DOWN the ladder — a weaker/cheaper material
            return self._step_material(ctx, direction=-1)

        return ctx, None

    def _parse_explicit_edit(self, ctx: dict, q: str):
        """'increase the length by 20%', 'make the strand 1 mm thicker',
        'decrease the diameter by 30 percent', 'the length by 0.5 m'. Mutates ctx
        in place; returns the change string or None."""
        # by N% (up/down inferred from increase/decrease/reduce/more/less)
        mpct = re.search(
            r"\b(increase|decrease|reduce|grow|shrink|raise|lower|drop|cut|up|down)?"
            r"[^.\n]*?\bby\s+([\d.]+)\s*(%|percent)", q)
        if mpct:
            direction = mpct.group(1) or ""
            pct = _f(mpct.group(2), 0.0) / 100.0
            sign = -1.0 if re.search(r"decrease|reduce|shrink|lower|drop|cut|down", direction) else 1.0
            factor = 1.0 + sign * pct
            dim = self._which_dim(q, ctx)
            return self._scale_dim(ctx, dim, factor,
                                   f"by {'-' if sign < 0 else '+'}{pct*100:.0f}%")[1]
        # by N mm / N m (absolute delta on a dimension)
        mabs = re.search(
            r"\b(increase|decrease|reduce|add|remove|thicker|thinner|longer|shorter|"
            r"raise|lower|by)\b[^.\n]*?\bby\s+([\d.]+)\s*(mm|cm|m)\b", q)
        if not mabs:
            mabs2 = re.search(r"\b([\d.]+)\s*(mm|cm|m)\s+(thicker|thinner|longer|shorter)\b", q)
            if mabs2:
                amt = _f(mabs2.group(1), 0.0)
                unit = mabs2.group(2)
                word = mabs2.group(3)
                sign = -1.0 if word in ("thinner", "shorter") else 1.0
                dim = "strand_mm" if word in ("thicker", "thinner") else "length_m"
                return self._add_dim(ctx, dim, sign * amt, unit)[1]
        if mabs:
            word = mabs.group(1)
            amt = _f(mabs.group(2), 0.0)
            unit = mabs.group(3)
            sign = -1.0 if re.search(r"decrease|reduce|remove|thinner|shorter|lower", word) else 1.0
            dim = self._which_dim(q, ctx)
            return self._add_dim(ctx, dim, sign * amt, unit)[1]
        return None

    def _parse_multiplier_edit(self, ctx: dict, q: str):
        """'double the length', 'halve the diameter', 'twice as long',
        'triple the strand'. Mutates ctx in place; returns the change string
        or None."""
        factor = None
        if re.search(r"\bdouble\b|\btwice\b|\b2x\b|\btwo times\b", q):
            factor = 2.0
        elif re.search(r"\btriple\b|\bthree times\b|\b3x\b", q):
            factor = 3.0
        elif re.search(r"\bhalf\b|\bhalve\b|\bhalved\b", q):
            factor = 0.5
        elif re.search(r"\bquarter\b|\bquartered\b", q):
            factor = 0.25
        if factor is None:
            return None
        dim = self._which_dim(q, ctx)
        label = {2.0: "double", 3.0: "triple", 0.5: "half", 0.25: "quarter"}.get(factor, f"x{factor}")
        return self._scale_dim(ctx, dim, factor, label)[1]

    def _parse_mass(self, ctx: dict, q: str):
        """'what if I'm 90 kg', 'for a 100 kg person', 'if I weigh 200 pounds'."""
        mkg = re.search(
            r"(?:i(?:'m| am|\s*weigh)?|for a|at|weigh(?:ing)?|person of|"
            r"someone)?\s*([\d.]+)\s*(kg|kilogram|kilo)s?\b", q)
        if mkg:
            new = _clamp(_f(mkg.group(1), ctx.get("mass_kg") or 80.0),
                         _MIN_MASS_KG, _MAX_MASS_KG)
            old = _f(ctx.get("mass_kg"), 80.0)
            ctx["mass_kg"] = new
            return f"mass {old:.0f} kg -> {new:.0f} kg"
        mlb = re.search(r"([\d.]+)\s*(lb|lbs|pound)s?\b", q)
        if mlb:
            new = _clamp(_f(mlb.group(1), 0.0) * _LB_TO_KG, _MIN_MASS_KG, _MAX_MASS_KG)
            old = _f(ctx.get("mass_kg"), 80.0)
            ctx["mass_kg"] = new
            return f"mass {old:.0f} kg -> {new:.0f} kg ({_f(mlb.group(1),0):.0f} lb)"
        return None

    def _parse_material(self, ctx: dict, q: str):
        """'use / try / with / switch to / instead <material>'. Only fires when a
        swap verb is present so a stray material word in a mass edit is ignored."""
        if not re.search(r"\b(use|try|with|switch to|swap|instead|make it out of|"
                          r"in|change to|to)\b", q):
            return None
        # scan for a named material (longest phrase wins, like scenario._find_material)
        mk = self._find_material(q)
        if not mk or mk == ctx.get("material_key"):
            return None
        old_name = rc.MATERIALS_DB.get(ctx.get("material_key"), {}).get("name", ctx.get("material_key"))
        new_name = rc.MATERIALS_DB.get(mk, {}).get("name", mk)
        ctx["material_key"] = mk
        return f"material {old_name} -> {new_name}"

    @staticmethod
    def _find_material(text: str) -> str | None:
        """Find a DB material anywhere in a phrase (alias table + names), longest
        phrase first. Mirrors scenario.ScenarioEngine._find_material so a swap in
        a full sentence resolves the same way the scenario engine would."""
        low = str(text or "").lower()
        if not low:
            return None
        candidates: list[tuple[str, str]] = []
        for alias, key in rc._MATERIAL_ALIASES.items():
            candidates.append((alias, key))
        for key, row in rc.MATERIALS_DB.items():
            candidates.append((key.replace("_", " "), key))
            candidates.append((str(row.get("name", "")).lower(), key))
        candidates.sort(key=lambda c: len(c[0]), reverse=True)
        for phrase, key in candidates:
            phrase = phrase.strip()
            if len(phrase) < 3:
                continue
            if re.search(r"\b" + re.escape(phrase) + r"\b", low):
                return key
        return None

    # ------------------------------------------------- dimension helpers
    @staticmethod
    def _which_dim(q: str, ctx: dict) -> str:
        """Which dimension does the phrase target? strand_mm, length_m, or a
        sensible default for the context kind."""
        if re.search(r"\b(strand|diameter|thickness|gauge|wire|width|thick)\b", q):
            return "strand_mm"
        if re.search(r"\b(length|long|span|distance|rope length|line)\b", q):
            return "length_m"
        # default: for a scenario a bare "double it" means the strand (the thing
        # under test); a materials context has no fixed strand, so length.
        return "strand_mm" if ctx.get("kind") == "scenario" else "length_m"

    def _scale_dim(self, ctx: dict, dim: str, factor: float, label: str):
        if dim == "strand_mm":
            return self._scale_strand(ctx, factor, label)
        return self._scale_length(ctx, factor, label)

    def _add_dim(self, ctx: dict, dim: str, amount: float, unit: str):
        # normalise the delta to the dimension's native unit
        if dim == "strand_mm":
            delta_mm = amount * (10.0 if unit == "cm" else 1000.0 if unit == "m" else 1.0)
            old = _f(ctx.get("strand_mm"), 3.0)
            new = _clamp(old + delta_mm, _MIN_STRAND_MM, _MAX_STRAND_MM)
            ctx["strand_mm"] = new
            return ctx, f"strand {old:.2f} mm -> {new:.2f} mm"
        delta_m = amount * (0.01 if unit == "cm" else 0.001 if unit == "mm" else 1.0)
        old = _f(ctx.get("length_m"), 3.0)
        new = _clamp(old + delta_m, _MIN_LENGTH_M, _MAX_LENGTH_M)
        ctx["length_m"] = new
        return ctx, f"length {old:.2f} m -> {new:.2f} m"

    def _scale_strand(self, ctx: dict, factor: float, label: str | None = None):
        old = ctx.get("strand_mm")
        if old is None:
            # a materials context had the strand auto-sized; seed from the sizing
            old = self._sized_strand(ctx)
        old = _f(old, 3.0)
        new = _clamp(old * factor, _MIN_STRAND_MM, _MAX_STRAND_MM)
        ctx["strand_mm"] = new
        tag = label or ("thinner" if factor < 1 else "thicker")
        return ctx, f"strand {old:.2f} mm -> {new:.2f} mm ({tag})"

    def _scale_length(self, ctx: dict, factor: float, label: str | None = None):
        old = _f(ctx.get("length_m"), 3.0)
        new = _clamp(old * factor, _MIN_LENGTH_M, _MAX_LENGTH_M)
        ctx["length_m"] = new
        tag = label or ("shorter" if factor < 1 else "longer")
        return ctx, f"length {old:.2f} m -> {new:.2f} m ({tag})"

    def _sized_strand(self, ctx: dict) -> float:
        """The auto-sized strand diameter for the current material+mass, so a
        'thinner/thicker' on a materials context has a real starting point."""
        try:
            design_N = float(rc.load_case(_f(ctx.get("mass_kg"), 80.0)).get("value") or 0.0)
            sized = rc.strand_sizing(design_N, ctx.get("material_key") or "kevlar49")
            d = float(sized.get("diameter_mm_at_ultimate") or 0.0)
            if d > 0:
                return math.ceil(d * 10.0) / 10.0
        except Exception:
            pass
        return 3.0

    def _make_stronger(self, ctx: dict):
        """'make it stronger' — prefer a thicker strand when one is fixed (a
        concrete, honest change to THIS design); otherwise step to a stronger
        material."""
        if ctx.get("strand_mm") is not None:
            return self._scale_strand(ctx, _THICKER, "stronger — thicker strand")
        return self._step_material(ctx, direction=+1, verb="stronger")

    def _step_material(self, ctx: dict, direction: int, verb: str = ""):
        """Move one rung along the strength ladder from the current material."""
        cur = ctx.get("material_key")
        ladder = _STRENGTH_LADDER
        try:
            idx = ladder.index(cur) if cur in ladder else None
        except ValueError:
            idx = None
        if idx is None:
            # current material isn't on the ladder — place it by tensile strength
            cur_sigma = rc.MATERIALS_DB.get(cur, {}).get("tensile_strength_Pa", 0.0)
            idx = 0
            for i, k in enumerate(ladder):
                if rc.MATERIALS_DB[k]["tensile_strength_Pa"] <= cur_sigma:
                    idx = i
        new_idx = _clamp(idx + direction, 0, len(ladder) - 1)
        new_idx = int(new_idx)
        new_key = ladder[new_idx]
        if new_key == cur:
            # already at the extreme — nudge the strand instead so SOMETHING changes
            if direction > 0:
                return self._scale_strand(ctx, _THICKER, "stronger — thicker strand")
            return self._scale_strand(ctx, _THINNER, "lighter — thinner strand")
        old_name = rc.MATERIALS_DB.get(cur, {}).get("name", cur)
        new_name = rc.MATERIALS_DB.get(new_key, {}).get("name", new_key)
        ctx["material_key"] = new_key
        tag = f"{verb} material" if verb else "material"
        return ctx, f"{tag} {old_name} -> {new_name}"

    # ==================================================================== RE-RUN
    async def _rerun_scenario(self, ctx: dict, session: str) -> dict:
        """Replay the swing/drop on the stage with the adjusted numbers by calling
        the scenario engine's run_swing — which re-fires sim.scenario, so the
        SWING HOLOGRAM animates the new design."""
        engine = self._scenario_engine()
        if engine is None:
            return {"error": "the swing-test engine is unavailable"}
        try:
            scenario = await engine.run_swing(
                material_key=ctx.get("material_key") or "spider_dragline",
                mass_kg=_f(ctx.get("mass_kg"), 80.0),
                angle_deg=_f(ctx.get("angle_deg"), 75.0),
                strand_mm=(None if ctx.get("strand_mm") is None
                           else _f(ctx.get("strand_mm"), 3.0)),
                length_m=_f(ctx.get("length_m"), 3.0),
                kind=str(ctx.get("test_kind") or "swing"),
                session=session,
            )
        except Exception as exc:
            log.exception("design loop: scenario re-run failed")
            return {"error": f"the swing test threw ({exc})"}
        if not isinstance(scenario, dict) or scenario.get("error"):
            return {"error": (scenario or {}).get("error", "no result")}
        return {
            "new": scenario,
            "ctx_update": {
                "strand_mm": scenario.get("strand_mm"),
                "holds": scenario.get("holds"),
                "safety_factor": scenario.get("safety_factor"),
                "peak_tension_N": scenario.get("peak_tension_N"),
                "break_force_N": scenario.get("break_force_N"),
            },
        }

    async def _rerun_materials(self, ctx: dict, session: str) -> dict:
        """Re-run the tensile sizing with the adjusted context and publish a fresh
        research.result panel (same shape research.py emits) so the R&D surface
        updates. Uses only real research_calc numbers."""
        material_key = rc.resolve_material(ctx.get("material_key") or "") or "kevlar49"
        mass_kg = _f(ctx.get("mass_kg"), 80.0)
        length_m = _f(ctx.get("length_m"), 1.0)
        strand_mm = ctx.get("strand_mm")

        lc = rc.load_case(mass_kg)
        design_N = float(lc.get("value") or 0.0)

        # If a specific strand diameter is fixed, report its factor of safety;
        # otherwise size the strand at the ultimate limit.
        if strand_mm is not None:
            sizing = rc.strand_sizing(design_N, material_key, diameter_mm=_f(strand_mm, 3.0))
        else:
            sizing = rc.strand_sizing(design_N, material_key)
        compare = rc.compare_materials(design_N, keys=None, length_m=length_m)

        material_name = rc.MATERIALS_DB.get(material_key, {}).get("name", material_key)
        d_ult = _f(sizing.get("diameter_mm_at_ultimate"), 0.0)
        fos = sizing.get("factor_of_safety")  # present only when a diameter was fixed
        holds = None
        if fos is not None:
            holds = bool(_f(fos, 0.0) >= 1.0)

        results = [
            {"fn": "load_case", "args": {"mass_kg": mass_kg}, "value": lc.get("value"),
             "units": lc.get("units", ""), "steps": lc.get("steps", []),
             "detail": {k: v for k, v in lc.items() if k not in ("value", "units", "steps")}},
            {"fn": "strand_sizing",
             "args": ({"load_N": round(design_N, 1), "material_key": material_key,
                       "diameter_mm": _f(strand_mm, 3.0)} if strand_mm is not None
                      else {"load_N": round(design_N, 1), "material_key": material_key}),
             "value": sizing.get("value"), "units": sizing.get("units", ""),
             "steps": sizing.get("steps", []),
             "detail": {k: v for k, v in sizing.items() if k not in ("value", "units", "steps")}},
            {"fn": "compare_materials",
             "args": {"load_N": round(design_N, 1), "length_m": length_m},
             "value": (compare.get("value") or [])[:6], "units": compare.get("units", ""),
             "steps": compare.get("steps", []),
             "detail": {"best_diameter": compare.get("best_diameter"),
                        "lightest": compare.get("lightest")}},
        ]
        conclusion = self._materials_conclusion(
            material_name, mass_kg, design_N, d_ult, strand_mm, fos, holds
        )
        query = f"{ctx.get('target', 'the design')} — {material_name} for {mass_kg:.0f} kg"
        await self._publish("research.result", {
            "query": query, "plan": {"intent": "design", "calls": [], "notes": "design iteration"},
            "results": results, "conclusion": conclusion, "session": session,
        })
        await self._publish("whiteboard.draw", {"ops": self._materials_board(
            material_name, mass_kg, design_N, d_ult, strand_mm, fos, holds, results)})
        return {
            "new": {"design_load_N": round(design_N, 1), "diameter_mm_at_ultimate": round(d_ult, 3),
                    "factor_of_safety": fos, "holds": holds, "material_name": material_name},
            "ctx_update": {"holds": holds, "safety_factor": fos},
        }

    @staticmethod
    def _materials_conclusion(material_name, mass_kg, design_N, d_ult, strand_mm, fos, holds) -> str:
        head = (f"Re-tested, sir. For {mass_kg:.0f} kg the design load is "
                f"{design_N:,.0f} newtons.")
        if strand_mm is not None and fos is not None:
            tail = (f" A {_f(strand_mm,3.0):.2f} mm {material_name} strand "
                    + (f"holds it with a safety factor of {_f(fos,0):.2f}x."
                       if holds else
                       f"is not enough — it can only take {_f(fos,0):.2f}x the load, so it fails."))
        else:
            tail = (f" A {material_name} strand needs about {d_ult:.2f} mm of "
                    "diameter at the ultimate limit to carry it.")
        return head + tail

    def _scenario_engine(self):
        """Prefer the ScenarioEngine already wired on the bus; else construct a
        lightweight bus-only one (same pattern simulation.py uses)."""
        try:
            from . import wiring
            if getattr(wiring, "scenario", None) is not None:
                return wiring.scenario
        except Exception:
            pass
        try:
            from .scenario import ScenarioEngine
            return ScenarioEngine(self.memory, None, self.bus)
        except Exception:
            log.exception("design loop: could not construct a scenario engine")
            return None

    # ================================================================ COMPARE OUT
    def _compare_spoken(self, before: dict, after: dict, rerun: dict, change: str) -> str:
        """A JARVIS-style before/after line built from the REAL new numbers."""
        upd = rerun.get("ctx_update", {})
        new = rerun.get("new", {})

        # scenario iteration: compare safety factor + verdict
        if after.get("kind") == "scenario":
            old_sf = self._sf_num(before.get("safety_factor"))
            new_sf = self._sf_num(upd.get("safety_factor"))
            old_holds = before.get("holds")
            new_holds = upd.get("holds")
            strand = _f(after.get("strand_mm"), _f(new.get("strand_mm"), 0.0))
            lead = f"{self._change_lead(change)}, sir — {strand:.2f} mm strand now."
            verdict = self._verdict_phrase(old_holds, new_holds, old_sf, new_sf)
            sf_line = self._sf_phrase(old_sf, new_sf)
            peak = new.get("peak_tension_N")
            peak_line = f" Peak tension is {_f(peak,0):,.0f} newtons." if peak else ""
            return f"{lead} {sf_line}{peak_line} {verdict}".strip()

        # materials iteration: compare diameter / FoS
        old_holds = before.get("holds")
        new_holds = upd.get("holds")
        old_sf = self._sf_num(before.get("safety_factor"))
        new_sf = self._sf_num(upd.get("safety_factor"))
        lead = f"{self._change_lead(change)}, sir."
        if new.get("factor_of_safety") is not None:
            sf_line = self._sf_phrase(old_sf, new_sf)
            verdict = self._verdict_phrase(old_holds, new_holds, old_sf, new_sf)
            return f"{lead} {sf_line} {verdict}".strip()
        d = _f(new.get("diameter_mm_at_ultimate"), 0.0)
        return (f"{lead} A {new.get('material_name','')} strand now needs about "
                f"{d:.2f} mm at the limit to carry the "
                f"{_f(new.get('design_load_N'),0):,.0f} N design load.")

    @staticmethod
    def _change_lead(change: str) -> str:
        """Turn a change string into a clean spoken lead:
          'strand 2.00 mm -> 1.40 mm (thinner)'        -> 'Thinner'
          'mass 80 kg -> 100 kg'                        -> 'Now at 100 kg'
          'material Kevlar-49 (aramid) -> Nylon-6,6 ...'-> 'Nylon-6,6 fiber it is'
          'release angle 75 deg -> 85 deg'             -> 'Swinging from 85 deg'
        """
        c = str(change).strip()
        # material swap: read the target material name
        if c.startswith("material ") or "material " in c[:20] and " -> " in c:
            after = c.split(" -> ", 1)[-1].strip()
            # keep it short — drop a trailing "(...)" qualifier
            after = re.sub(r"\s*\(.*\)$", "", after).strip() or after
            return f"{after} it is"
        # mass change: "mass 80 kg -> 100 kg (...)"
        if c.startswith("mass "):
            after = c.split(" -> ", 1)[-1].split("(")[0].strip()
            return f"Now at {after}"
        # angle change
        if c.startswith("release angle "):
            after = c.split(" -> ", 1)[-1].strip()
            return f"Swinging from {after}"
        # prefer a parenthetical tag if present ("thinner", "stronger — ...", "double")
        m = re.search(r"\(([^)]+)\)", c)
        if m:
            lead = m.group(1).strip()
            return lead[0].upper() + lead[1:]
        head = c.split(" ")[0]
        return head[0].upper() + head[1:] + " changed"

    @staticmethod
    def _sf_num(sf):
        if sf in (None, "inf"):
            return None
        try:
            return float(sf)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _sf_phrase(old_sf, new_sf) -> str:
        if old_sf is not None and new_sf is not None:
            if abs(old_sf - new_sf) < 0.01:
                return f"Safety factor holds at {new_sf:.2f}x."
            direction = "drops" if new_sf < old_sf else "rises"
            return f"Safety factor {direction} from {old_sf:.2f}x to {new_sf:.2f}x."
        if new_sf is not None:
            return f"Safety factor is {new_sf:.2f}x."
        return ""

    @staticmethod
    def _verdict_phrase(old_holds, new_holds, old_sf, new_sf) -> str:
        if new_holds is True and old_holds is False:
            return "It holds now."
        if new_holds is False and old_holds is True:
            return "But it snaps now."
        if new_holds is True:
            return "Still holds."
        if new_holds is False:
            return "It still fails."
        return ""

    @staticmethod
    def _public(ctx: dict) -> dict:
        """The externally interesting fields of a context (for design.iteration)."""
        return {
            "kind": ctx.get("kind"),
            "material_key": ctx.get("material_key"),
            "mass_kg": ctx.get("mass_kg"),
            "strand_mm": ctx.get("strand_mm"),
            "length_m": ctx.get("length_m"),
            "angle_deg": ctx.get("angle_deg"),
            "holds": ctx.get("holds"),
            "safety_factor": ctx.get("safety_factor"),
        }

    @staticmethod
    def _materials_board(material_name, mass_kg, design_N, d_ult, strand_mm, fos, holds, results):
        verdict = ("HOLDS" if holds else "FAILS") if holds is not None else "SIZED"
        ops = [
            {"op": "clear"},
            {"op": "title", "text": f"DESIGN ITERATION — {str(material_name).upper()[:34]}"},
            {"op": "section", "x": 4, "y": 10, "text": "DESIGN"},
            {"op": "bullet", "x": 4, "y": 15, "w": 44,
             "text": f"mass {mass_kg:.0f} kg -> design load {design_N:,.0f} N"[:60]},
            {"op": "bullet", "x": 4, "y": 20, "w": 44,
             "text": (f"strand fixed at {_f(strand_mm,3.0):.2f} mm" if strand_mm is not None
                      else f"strand at ultimate {d_ult:.2f} mm")[:60]},
            {"op": "concept", "x": 52, "y": 12, "w": 44, "term": verdict,
             "def": (f"safety factor {_f(fos,0):.2f}x" if fos is not None
                     else f"needs {d_ult:.2f} mm at the limit")[:120]},
            {"op": "section", "x": 4, "y": 40, "text": "WORKING"},
        ]
        y = 45.0
        for r in results:
            for s in (r.get("steps") or [])[:2]:
                if y > 92:
                    break
                ops.append({"op": "bullet", "x": 4, "y": y, "w": 92, "text": str(s)[:92]})
                y += 5.0
        return ops

    # ==================================================================== helpers
    async def _speak(self, text: str) -> None:
        await self._publish("chat.reply", {"text": text, "speak": True, "tier": "design"})

    async def _publish(self, topic: str, data: dict) -> None:
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("design loop publish failed for %s", topic)

    # ====================================================================== tools
    def _register_tools(self) -> None:
        from .tools import register

        loop_self = self

        async def adjust_design(args: dict):
            args = args if isinstance(args, dict) else {}
            query = str(args.get("query", "")).strip()
            if not query:
                return {"error": "no query"}
            session = str(args.get("session", "default")) or "default"
            out = await loop_self.adjust(query, session)
            if out.get("error"):
                return {"error": out["error"], "message": out.get("message", "")}
            return {
                "change": out.get("change"),
                "before": out.get("before"),
                "after": out.get("after"),
                "spoken": out.get("spoken"),
            }

        register(
            "adjust_design",
            "Carry the LAST tested design forward and apply an incremental change, "
            "then RE-RUN the test and animate it. Works for any design just tested "
            "(swing/drop scenarios, strands, cables, ropes, beams). Understands "
            "changes like 'make it thinner', 'try Kevlar instead', 'what if I'm "
            "90 kg', 'double the length', 'make it stronger', 'swing harder'. Says "
            "there is nothing to adjust yet if no design has been tested.",
            {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "the change to apply, in natural language"},
                    "session": {"type": "string", "description": "session id (default 'default')"},
                },
                "required": ["query"],
            },
            adjust_design,
        )
