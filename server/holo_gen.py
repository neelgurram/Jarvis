"""Project ANY object as a hologram — removes the 15-model ceiling.

The viewer shipped with a frozen library (ironman, pc, gpu, cpu, engine, rocket,
solar_system, heart, brain, molecule, dna, atom, drone, arc_reactor, turbine).
Anything else got an honest refusal, so "show me a sword" or "show me a
lighthouse" simply could not be answered.

Nothing new has to be rendered to fix that. ``design.js`` already draws an
arbitrary parts spec — selectable, labelled, explodable — it was just wired
only to the engineering design engine. This module reuses that renderer (and
``design.validate_spec``, which never raises) with a VISUAL brief instead of a
printable-part brief: recognisable silhouette and proportions first, real named
components second.

Zero new cost: it runs on the same free brain as everything else, and the
library still wins for the objects it already draws well.
"""
from __future__ import annotations

import logging

from .design import _extract_json, validate_spec
from .event_bus import bus

log = logging.getLogger("jarvis.holo_gen")

_SYSTEM = (
    "You are JARVIS's holographic projector. Build a RECOGNISABLE 3D model of "
    "whatever object the user names, from simple primitives, so it can be "
    "projected. Reply with STRICT JSON only — no prose, no markdown fences.\n\n"
    "SCHEMA:\n"
    '{"name": str, "summary": str,\n'
    ' "parts": [ {"id": str, "name": str, "function": str,\n'
    '   "shape": one of ["box","cylinder","cone","sphere","torus","tube","capsule",\n'
    '                    "revolve","extrude","taper"],\n'
    '   "size": number[]  (box:[x,y,z]; cylinder/cone/capsule:[r,h];\n'
    '                       sphere:[r]; torus:[majorR,minorR]; tube:[rOuter,rInner,h]),\n'
    '   "pos": [x,y,z], "rot": [x,y,z] (degrees), "color": "#rrggbb",\n'
    '   "group": str } ] }\n\n'
    "SHAPING — use these instead of stacking boxes wherever the real object has "
    "a curve or an outline. They are what make a model look like the thing:\n"
    '  "revolve": size = [[r,y],[r,y],...] — a profile spun around Y. Use for '
    "ANYTHING round: bottles, domes, vases, nozzles, helmets, wheels, hubs, "
    "goblets, shells. List the profile bottom to top.\n"
    '  "extrude": size = [depth, [x,y],[x,y],[x,y],...] — a closed outline given '
    "thickness. Use for flat shaped things: blades, brackets, fins, plates, "
    "hooks, arrowheads, name plates, any recognisable outline.\n"
    '  "taper": size = [rBase, rTip, length, curve 0-1] — a smooth tapering '
    "sweep. Use for horns, spikes, fangs, tails, claws, tapered nozzles — a "
    "cone is straight and these are not.\n\n"
    "RULES:\n"
    "- The SILHOUETTE matters most: someone must recognise the object instantly. "
    "Get overall proportions right before adding detail.\n"
    "- Prefer revolve/extrude/taper over box+cylinder whenever the real thing is "
    "curved or shaped. A sword blade is an EXTRUDE, not a thin box; a helmet is a "
    "REVOLVE, not a sphere; a horn is a TAPER, not a cone.\n"
    "- For a symmetric object, emit BOTH sides as separate parts with mirrored x "
    "(e.g. left_wing at x=-4 and right_wing at x=+4) so it reads as symmetric.\n"
    "- MAKE IT MOVE. If the real object moves, give the moving parts a `motion` "
    "clause — a static model of an engine is a diagram, one whose pistons pump "
    "is the thing itself. Only move what genuinely moves; a table leg does not.\n"
    '    {"kind":"spin","axis":"y","rpm":90}        wheels, rotors, turbines, drills\n'
    '    {"kind":"orbit","axis":"y","rpm":12,"radius":5}   moons, electrons, gears\n'
    '    {"kind":"oscillate","axis":"y","hz":2,"amp":1.5}  pistons, pumps, needles\n'
    '    {"kind":"swing","axis":"z","hz":0.6,"deg":30}     pendulums, legs, wings\n'
    '    {"kind":"pulse","hz":1.2,"amp":0.1}               hearts, reactors, cores\n'
    '    {"kind":"flow","axis":"x","hz":0.8,"amp":2}       belts, fluid along a path\n'
    '    {"kind":"open","axis":"x","hz":0.25,"deg":70}     hatches, canopies, jaws\n'
    "  Give parts that move together the SAME rate so they stay in step.\n"
    "- Units are CENTIMETERS, origin at the model centre, +Y is up. Keep the "
    "whole model inside roughly a 20 cm envelope; scale real objects to fit "
    "(a lighthouse and a pencil both end up ~20 cm).\n"
    "- Use 6-14 parts. Every part needs a real NAME and a one-line FUNCTION — "
    "these are shown to the user when they select it, so they must be true and "
    "specific ('Blade: the cutting edge', not 'Part 3').\n"
    "- `group` tags parts that belong together in the PLURAL ('blades', "
    "'legs', 'windows') so a whole class can be highlighted at once.\n"
    "- Position parts so they actually connect. Nothing floating detached.\n"
    "- Colour parts plausibly; vary them so the form reads clearly.\n"
    "Return ONLY the JSON object."
)


async def project(obj: str, router, extra: str = "") -> dict | None:
    """Generate and project a hologram of `obj`. Returns the spec, or None.

    Never raises: a failure here must degrade to an honest "I can't", never a
    fake projection.
    """
    name = (obj or "").strip()
    if not name or router is None:
        return None

    brief = f"Project a hologram of: {name}"
    if extra:
        brief += f"\nExtra detail from the user: {extra.strip()[:300]}"

    try:
        # FAST path, deliberately. This is a structured-JSON task, not a
        # reasoning one, and the deep path lets the model think at length
        # first: measured live, one attempt spent 58 s producing 9k tokens with
        # no JSON in them (the thinking ate the output budget) and the next took
        # 117 s across two 503s. Low thinking on the fast path built an
        # eleven-part shuttle in 16 s. A sketch a minute late is not a sketch.
        text, _tier = await router.generate(
            [{"role": "system", "content": _SYSTEM},
             {"role": "user", "content": brief}],
            path="fast",
        )
    except Exception:
        log.exception("holo_gen: generation failed for %r", name)
        return None

    raw = _extract_json(text)
    if raw is None:
        log.warning("holo_gen: no JSON in model reply for %r", name)
        return None

    spec = validate_spec(raw)  # never raises; drops/clamps anything malformed
    if not spec or not spec.get("parts"):
        log.warning("holo_gen: spec for %r had no usable parts", name)
        return None

    # Reuse the design renderer — selectable parts, explode, callouts, STL.
    await bus.publish("ui.open", {"panel": "hologram", "context": name})
    await bus.publish("design.model", {"spec": spec})
    log.info("holo_gen: projected %r with %d parts", spec.get("name"),
             len(spec["parts"]))
    return spec
