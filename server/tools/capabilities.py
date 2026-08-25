"""Capability tools — JARVIS's real abilities, exposed as a MENU for the model.

Everything here is already implemented somewhere in ``server/``: the molecular
lab, the making-simulator, the scenario physics rig, the design engine, the
teaching board, the researcher, the code lab, the DIY recipe book. Until now the
only way to reach them was a hand-written regex chain in ``conversation.py``,
which meant JARVIS could only act on phrasings someone had anticipated.

This module registers each of those capabilities as a tool in the shared registry
so the AGENT (server/agent.py) can pick them by reasoning instead of by pattern
match. NOTHING is reimplemented here — each handler publishes the exact bus topic
the existing engine already subscribes to.

Two honesty rules are baked in:

* Handlers ``await bus.publish``, and the bus awaits its subscribers, so a tool
  only returns once the engine has actually finished. "Done" means done.
* Engines announce their own results on ``chat.reply``. Handlers therefore report
  ``"presented": True``, which tells the agent the user has ALREADY heard the
  detail and it must not invent or restate the outcome.
"""
from __future__ import annotations

import logging

from . import register, registry

log = logging.getLogger("jarvis.tools.capabilities")

# Tools whose engine narrates its own result on chat.reply / the panels. The
# agent uses this as a hint to keep its closing line short; the authoritative
# check is the chat.reply counter in server/agent.py.
PRESENTING = {
    # filled in here
    "show_molecule", "fuse_elements", "run_simulation", "run_scenario",
    "design_model", "adjust_design", "show_process", "teach", "research",
    "run_code", "diy_recipe", "draw_whiteboard",
    # owned by the engines themselves
    "simulate", "rnd", "calculate", "whiteboard_draw",
}


def _register_if_absent(name: str, *args, aliases: tuple[str, ...] = (), **kwargs):
    """Register a fallback tool ONLY if the real engine has not claimed it.

    Several engines already publish a richer version of these tools (scenario's
    ``run_scenario`` returns the measured tension and safety factor; code_lab's
    ``run_code`` returns real stdout). Those must win — a generic fire-and-forget
    wrapper that only echoes its own arguments would make the model reason about
    nothing. The definitions here exist so the capability survives an engine that
    failed to start, not to replace one that did.
    """
    for existing in (name, *aliases):
        if existing in registry:
            log.info("capability %s: keeping engine tool %r", name, existing)
            return None
    return register(name, *args, **kwargs)


def _names(value) -> list[str]:
    """Coerce a names argument into a clean list of short strings."""
    if isinstance(value, str):
        value = [value]
    out: list[str] = []
    for item in value or []:
        name = str(item).strip(" .?!\"'")
        if name and len(name) < 60:
            out.append(name)
    return out[:6]


def _num(value, fallback: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


def wire(bus) -> None:
    """Register every capability tool against the shared event bus."""

    # ---------------------------------------------------------- chemistry
    async def show_molecule(args: dict):
        names = _names((args or {}).get("names"))
        if not names:
            return {"ok": False, "error": "no molecule names given"}
        await bus.publish("molecule.request", {"names": names})
        return {"ok": True, "presented": True, "projected": names}

    async def fuse_elements(args: dict):
        names = _names((args or {}).get("names"))
        if len(names) < 2:
            return {"ok": False, "error": "fusing needs at least two names"}
        await bus.publish("fuse.request", {"names": names})
        return {"ok": True, "presented": True, "fused": names}

    # ------------------------------------------------------- R&D engines
    async def run_simulation(args: dict):
        query = str((args or {}).get("query", "")).strip()
        if not query:
            return {"ok": False, "error": "no simulation query given"}
        await bus.publish(
            "simulate.request",
            {"query": query, "session": (args or {}).get("session", "default")},
        )
        return {"ok": True, "presented": True, "simulated": query}

    async def simulate_impact(args: dict):
        """Physical EVENTS — a punch, a crash, a fall. Neither the making
        simulator (materials) nor the scenario rig (strands) covered these, so
        the agent had no honest option and improvised."""
        from ..impact_sim import collision, fall, strike

        args = args or {}
        event = str(args.get("event", "")).lower().strip()
        try:
            if event in ("collision", "crash", "impact_two_body"):
                res = collision(
                    _num(args.get("mass_kg"), 1000.0), _num(args.get("speed_ms"), 15.0),
                    _num(args.get("mass2_kg"), 0.0), _num(args.get("speed2_ms"), 0.0),
                    contact_ms=_num(args.get("contact_ms"), 100.0),
                    elastic=bool(args.get("elastic")),
                )
            elif event in ("fall", "drop", "landing"):
                res = fall(_num(args.get("mass_kg"), 80.0),
                           _num(args.get("height_m"), 2.0),
                           contact_ms=_num(args.get("contact_ms"), 100.0))
            else:
                res = strike(
                    event or "punch",
                    mass_kg=args.get("mass_kg"), speed_ms=args.get("speed_ms"),
                    contact_ms=args.get("contact_ms"),
                    target=str(args.get("target", "head")),
                )
        except Exception:
            log.exception("impact sim failed")
            return {"ok": False, "error": "impact simulation failed"}

        # A SIMULATION IS VISUAL. This publish is what actually plays the event
        # on the stage (client/js/stage/sim/impact.js); without it the user gets
        # a calculation, not a simulation.
        await bus.publish("sim.impact", res)
        res = dict(res)
        res["shown_on_screen"] = True
        res["hint"] = ("The simulation is now PLAYING on the hologram stage. "
                       "Tell the user to look at it, then give the key numbers "
                       "and the caveat.")
        return {"ok": True, **res}

    async def rnd_mode(args: dict):
        """R&D mode was the ONE engine with no tool: it could only ever be
        reached by its own regex branch, so the agent was unable to choose it."""
        query = str((args or {}).get("query", "")).strip()
        if not query:
            return {"ok": False, "error": "no R&D question given"}
        await bus.publish("ui.open", {"panel": "rnd", "context": query})
        await bus.publish(
            "rnd.request",
            {"query": query, "session": (args or {}).get("session", "default")},
        )
        return {"ok": True, "presented": True, "researched": query}

    async def run_scenario(args: dict):
        args = args or {}
        query = str(args.get("query", "")).strip()
        if not query:
            kind = str(args.get("type", "swing")).strip().lower()
            kind = kind if kind in ("swing", "drop", "pull") else "swing"
            material = str(args.get("material", "") or "spider silk").strip()[:40]
            mass = _num(args.get("mass_kg"), 80.0)
            angle = _num(args.get("angle_deg"), 45.0)
            query = (
                f"{kind} test on {material} with a {mass:g} kg person "
                f"at {angle:g} degrees"
            )
        await bus.publish(
            "scenario.request",
            {"query": query, "session": args.get("session", "default")},
        )
        return {"ok": True, "presented": True, "tested": query}

    async def design_model(args: dict):
        query = str((args or {}).get("query", "")).strip()
        if not query:
            return {"ok": False, "error": "no design brief given"}
        await bus.publish(
            "design.request",
            {"query": query, "session": (args or {}).get("session", "default")},
        )
        return {"ok": True, "presented": True, "designed": query}

    async def adjust_design(args: dict):
        query = str((args or {}).get("query", "")).strip()
        if not query:
            return {"ok": False, "error": "no adjustment described"}
        await bus.publish(
            "design.adjust",
            {"query": query, "session": (args or {}).get("session", "default")},
        )
        return {"ok": True, "presented": True, "adjusted": query}

    async def show_process(args: dict):
        """Play the 'how it is made' animation for a named material/fiber."""
        args = args or {}
        target = str(args.get("target", "")).strip()
        if not target:
            return {"ok": False, "error": "no target named"}
        material = str(args.get("material", "")).strip() or None
        from .. import wiring

        if wiring.simulation is not None:
            payload = await wiring.simulation.show_process(target, material)
            return {"ok": True, "presented": True, "process": payload.get("label")}
        # Simulation engine absent — the full pipeline is the honest fallback.
        await bus.publish(
            "simulate.request",
            {"query": f"how is {target} made", "session": args.get("session", "default"),
             "show_process": True},
        )
        return {"ok": True, "presented": True, "process": target}

    # -------------------------------------------------- teaching + research
    async def teach(args: dict):
        args = args or {}
        topic = str(args.get("topic", "")).strip(" .?!")
        if not topic:
            return {"ok": False, "error": "no topic given"}
        depth = int(_num(args.get("depth"), 2))
        depth = min(3, max(1, depth))
        await bus.publish("ui.open", {"panel": "whiteboard", "context": topic})
        await bus.publish("teach.request", {"topic": topic, "depth": depth})
        return {"ok": True, "presented": True, "taught": topic, "depth": depth}

    async def draw_whiteboard(args: dict):
        ops = (args or {}).get("ops")
        if not isinstance(ops, list) or not ops:
            return {"ok": False, "error": "no drawing operations given"}
        ops = [op for op in ops if isinstance(op, dict)][:40]
        await bus.publish("ui.open", {"panel": "whiteboard", "context": ""})
        await bus.publish("whiteboard.draw", {"ops": ops})
        return {"ok": True, "presented": True, "ops": len(ops)}

    async def research(args: dict):
        query = str((args or {}).get("query", "")).strip()
        if not query:
            return {"ok": False, "error": "no research question given"}
        await bus.publish(
            "research.request",
            {"query": query, "session": (args or {}).get("session", "default")},
        )
        return {"ok": True, "presented": True, "researched": query}

    async def run_code(args: dict):
        args = args or {}
        code = str(args.get("code") or args.get("query") or "").strip()
        if not code:
            return {"ok": False, "error": "no code or task given"}
        language = str(args.get("language", "python")).strip().lower() or "python"
        await bus.publish(
            "code.request",
            {"query": code, "language": language,
             "session": args.get("session", "default")},
        )
        return {"ok": True, "presented": True, "language": language}

    async def diy_recipe(args: dict):
        query = str((args or {}).get("query", "")).strip()
        if not query:
            return {"ok": False, "error": "no recipe request given"}
        await bus.publish(
            "diy.request",
            {"query": query, "session": (args or {}).get("session", "default")},
        )
        return {"ok": True, "presented": True, "recipe_for": query}

    # ------------------------------------------------------------ registry
    register(
        "show_molecule",
        "Project the REAL 3D structure of one or more chemicals, molecules or "
        "elements on the hologram stage (resolved through PubChem, so any real "
        "chemical name works). Use for 'show me caffeine', 'what does aspirin "
        "look like', or to compare two molecules side by side.",
        {
            "type": "object",
            "properties": {
                "names": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Chemical names, e.g. ['caffeine','aspirin'].",
                }
            },
            "required": ["names"],
        },
        show_molecule,
    )
    register(
        "fuse_elements",
        "Bond or react two or more elements/molecules together and show the "
        "resulting structure forming. Use for 'fuse hydrogen and oxygen', "
        "'what happens if I combine X and Y'.",
        {
            "type": "object",
            "properties": {
                "names": {"type": "array", "items": {"type": "string"}}
            },
            "required": ["names"],
        },
        fuse_elements,
    )
    _register_if_absent(
        "run_simulation",
        "Run the MAKING-simulator: work out how a MATERIAL OR SUBSTANCE would "
        "actually be manufactured, build it, animate the synthesis, and report "
        "real properties. Use ONLY for 'simulate making web fluid', 'synthesise "
        "a stronger polymer', 'how would I actually make this'. "
        "DO NOT use it for an EVENT — a punch, a fight, a crash, a fall, a "
        "person doing something — it cannot simulate those and will answer about "
        "a material instead, which looks like a confident answer to a question "
        "nobody asked. Use simulate_impact for events.",
        {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "The full request, in the user's own words.",
                }
            },
            "required": ["query"],
        },
        run_simulation,
        aliases=("simulate",),  # simulation.py's own tool returns real results
    )
    _register_if_absent(
        "simulate_impact",
        "PLAY a physical EVENT on the hologram stage and get its real mechanics "
        "back: a punch, kick or slap; a collision or car crash; a fall or "
        "landing. The user SEES the event animate, then hears the result — "
        "asking for a simulation always means asking to watch something, not "
        "just to be given figures. Returns energy, impulse, average and peak "
        "force, and deceleration in g, with its assumptions stated. USE THIS "
        "whenever the user asks to simulate something HAPPENING (people "
        "fighting, things colliding, someone falling) — run_simulation is only "
        "for how a MATERIAL is manufactured and must not be used for events. "
        "Say it is now playing on the stage, give the key numbers, and state "
        "plainly that it is rigid-body mechanics, not an injury model.",
        {
            "type": "object",
            "properties": {
                "event": {
                    "type": "string",
                    "description": "punch|jab|cross|hook|kick|slap|headbutt "
                                   "|collision|crash|fall",
                },
                "mass_kg": {"type": "number",
                            "description": "Effective striking mass, or body 1 mass."},
                "speed_ms": {"type": "number"},
                "contact_ms": {"type": "number",
                               "description": "Contact/stopping time in ms."},
                "mass2_kg": {"type": "number", "description": "Collision: body 2."},
                "speed2_ms": {"type": "number"},
                "height_m": {"type": "number", "description": "Fall height."},
                "elastic": {"type": "boolean"},
                "target": {"type": "string", "description": "head|jaw|body|torso"},
            },
            "required": ["event"],
        },
        simulate_impact,
    )
    _register_if_absent(
        "rnd_mode",
        "Open R&D mode: rigorous research-grade analysis of a material, "
        "structure or engineering question, with real figures, sourced data and "
        "an accuracy check. Use for deep 'is this actually possible', "
        "'what would it really take', or material-comparison questions that "
        "deserve more than a conversational answer.",
        {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "The full request, in the user's own words.",
                }
            },
            "required": ["query"],
        },
        rnd_mode,
        aliases=("rnd",),  # rnd_mode.py's own tool wins if the engine started
    )
    _register_if_absent(
        "run_scenario",
        "Run a WATCHABLE physics test on a material and report pass/fail with "
        "real numbers: a person swinging on a strand, a drop test, a pull test. "
        "Use whenever the user asks whether something would hold them, take "
        "their weight, or survive a load.",
        {
            "type": "object",
            "properties": {
                "material": {
                    "type": "string",
                    "description": "Material to test, e.g. 'spider silk', 'kevlar', 'steel'.",
                },
                "mass_kg": {"type": "number", "description": "Load mass in kg (default 80)."},
                "angle_deg": {"type": "number", "description": "Swing angle from vertical (default 45)."},
                "type": {
                    "type": "string",
                    "enum": ["swing", "drop", "pull"],
                    "description": "Kind of test (default swing).",
                },
                "query": {
                    "type": "string",
                    "description": "Optional free-text description instead of the fields above.",
                },
            },
        },
        run_scenario,
    )
    _register_if_absent(
        "design_model",
        "Design a functional, part-labelled 3D model of a physical object from a "
        "description, run first-order physics on it, and export a printable STL. "
        "Use for 'design me a phone stand', 'model a web shooter', 'make a "
        "bracket that holds X'.",
        {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "What to design, including any constraints.",
                }
            },
            "required": ["query"],
        },
        design_model,
    )
    _register_if_absent(
        "adjust_design",
        "Change the LAST design or test and re-run it — thinner, stronger, a "
        "different material, a different weight. Only valid as a follow-up.",
        {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "The change to apply."}
            },
            "required": ["query"],
        },
        adjust_design,
    )
    register(
        "show_process",
        "Animate how a named material or fiber is manufactured — the spinning, "
        "drawing and winding stages. Use for 'show me how spider silk is made'.",
        {
            "type": "object",
            "properties": {
                "target": {"type": "string", "description": "What is being made."},
                "material": {"type": "string", "description": "Optional material name."},
            },
            "required": ["target"],
        },
        show_process,
    )
    register(
        "teach",
        "Give a narrated whiteboard lesson on a topic: key concepts, takeaways "
        "and a diagram, drawn as it is explained, with the subject projected in "
        "3D beside it. Use for 'teach me X', 'explain how X works', and for any "
        "science concept question — chemistry especially — where the user needs "
        "to SEE it broken into parts rather than hear a paragraph. Prefer this "
        "over answering in prose whenever the question is about how or why "
        "something works.",
        {
            "type": "object",
            "properties": {
                "topic": {"type": "string"},
                "depth": {
                    "type": "integer",
                    "description": "1 quick, 2 normal, 3 thorough.",
                },
            },
            "required": ["topic"],
        },
        teach,
    )
    _register_if_absent(
        "draw_whiteboard",
        "Draw directly on the whiteboard with explicit operations, e.g. "
        '[{"op":"clear"},{"op":"title","text":"PLAN"},'
        '{"op":"bullet","x":8,"y":25,"text":"step one"}]. Use when you want to '
        "show a list or sketch yourself rather than run a full lesson.",
        {
            "type": "object",
            "properties": {
                "ops": {"type": "array", "items": {"type": "object"}}
            },
            "required": ["ops"],
        },
        draw_whiteboard,
        aliases=("whiteboard_draw",),  # the built-in already covers this
    )
    register(
        "research",
        "Research a factual or engineering question properly and present sourced "
        "findings with numbers. Use for materials data, comparisons, feasibility "
        "questions — anything where being right matters more than being fast.",
        {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
        research,
    )
    _register_if_absent(
        "run_code",
        "Write and actually EXECUTE code in the sandboxed code lab, then report "
        "what it produced. Use for real computation, data work, or when the user "
        "asks for a program or script.",
        {
            "type": "object",
            "properties": {
                "code": {
                    "type": "string",
                    "description": "The task to implement, or the code itself.",
                },
                "language": {"type": "string", "enum": ["python", "node"]},
            },
            "required": ["code"],
        },
        run_code,
    )
    register(
        "diy_recipe",
        "Produce a practical, buy-it-and-make-it recipe: what to buy from a "
        "normal shop, the steps, and an honest note on what it cannot do. Use "
        "whenever the user wants to actually make something at home.",
        {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
        diy_recipe,
    )

    log.info("capability tools registered (%d presenting)", len(PRESENTING))
