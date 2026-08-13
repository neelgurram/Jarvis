"""Built-in tool set (master plan Phase 4).

Registers the always-available tools every JARVIS install ships with: opening UI
panels, loading holograms, driving the whiteboard, issuing smart-home and lab
commands, recording durable memories, and reporting live status, budget, and
time. Each handler either publishes onto the event bus or reads a wiring
singleton. Both the registry and wiring are imported lazily (registry at module
top, wiring inside the handlers) so this module never joins an import cycle at
startup. Every built-in here is safe risk — none performs an irreversible action.
"""
from __future__ import annotations

import logging
import time

from . import register, registry

log = logging.getLogger("jarvis.tools.builtin")


def wire(bus) -> None:
    """Register the built-in tools against the shared event bus."""

    async def open_panel(args: dict):
        panel = str((args or {}).get("panel", "")).strip()
        if not panel:
            return {"opened": None}
        await bus.publish(
            "ui.open", {"panel": panel, "context": (args or {}).get("context", "")}
        )
        return {"opened": panel}

    async def hologram_load(args: dict):
        from ..intent import OBJECT_LIBRARY, resolve_library_object

        obj = str((args or {}).get("object", "")).strip()
        if not obj:
            return {"loaded": None}
        rid = resolve_library_object(obj)
        if not rid:
            # Not in the hand-built library — BUILD one instead of refusing.
            # The renderer takes an arbitrary parts spec, so the only thing that
            # was ever missing is the spec itself.
            from .. import wiring
            from ..holo_gen import project

            spec = await project(obj, wiring.router,
                                 str((args or {}).get("detail", "")))
            if spec:
                return {
                    "loaded": obj,
                    "generated": True,
                    "parts": [p.get("name") for p in spec.get("parts", [])],
                    "hint": ("Projected a generated model. Say so plainly — it "
                             "is built from primitives, not a scanned replica."),
                }
            # Generation failed: stay honest, never fake a projection.
            return {
                "loaded": None,
                "error": f"Could not build a model of '{obj}'.",
                "available": sorted(OBJECT_LIBRARY.keys()),
                "hint": ("Tell the user you couldn't build that one, name the "
                         "closest model you DO have, or ask for more detail. "
                         "For a real chemical or element use show_molecule."),
            }
        payload = {"object": rid, "source": "tool"}
        elem = str((args or {}).get("element", "")).strip()
        if rid == "atom" and elem:
            payload["element"] = elem
        await bus.publish("hologram.load", payload)
        return {"loaded": rid}

    async def whiteboard_draw(args: dict):
        ops = (args or {}).get("ops", [])
        if not isinstance(ops, list):
            ops = []
        await bus.publish("whiteboard.draw", {"ops": ops})
        return {"ops": len(ops)}

    async def smarthome_command(args: dict):
        payload = {
            k: v
            for k, v in (args or {}).items()
            if k in ("action", "device", "scene", "key", "value")
        }
        await bus.publish("smarthome.command", payload)
        return {"dispatched": payload.get("action")}

    async def lab_mission(args: dict):
        goal = (args or {}).get("goal", [0, 0])
        if not (isinstance(goal, (list, tuple)) and len(goal) == 2):
            goal = [0, 0]
        await bus.publish(
            "lab.command", {"action": "start_mission", "goal": list(goal)}
        )
        return {"mission": "start", "goal": list(goal)}

    async def remember(args: dict):
        key = str((args or {}).get("key", "")).strip()
        value = (args or {}).get("value", "")
        if not key:
            return {"stored": False}
        from .. import wiring

        if wiring.memory:
            try:
                wiring.memory.remember_fact("user", key, value)
            except Exception:
                log.exception("remember_fact failed")
                return {"stored": False}
        return {"stored": True, "key": key}

    async def get_status(args: dict):
        from .. import wiring

        try:
            return await wiring.status_snapshot()
        except Exception:
            log.exception("status snapshot failed")
            return {"name": "JARVIS"}

    async def get_budget(args: dict):
        from .. import wiring

        if wiring.budget:
            try:
                return wiring.budget.status()
            except Exception:
                log.exception("budget status failed")
        return {"available": None}

    async def get_time(args: dict):
        return time.strftime("%A %B %d, %Y, %I:%M %p", time.localtime()).strip()

    register(
        "open_panel",
        "Open a JARVIS UI panel (chat, hologram, whiteboard, tutor, budget, lab, smarthome).",
        {
            "type": "object",
            "properties": {"panel": {"type": "string"}},
            "required": ["panel"],
        },
        open_panel,
    )
    register(
        "hologram_load",
        "Project a 3D hologram of ANY object. Hand-built models exist for "
        "ironman, pc, gpu, cpu, engine, rocket, solar_system, heart, brain, "
        "molecule, dna, atom, drone, arc_reactor, turbine (synonyms like "
        "'spaceship'->rocket resolve automatically); ANYTHING ELSE is generated "
        "on the spot from primitives, so 'a sword', 'a lighthouse' or 'a "
        "skateboard' all work — just call it. For an ATOM pass element (e.g. "
        "'hydrogen') to build the real protons/neutrons/electrons; for any other "
        "real chemical use show_molecule. Pass `detail` when the user specified "
        "something particular. If it returns an error, relay that honestly — "
        "never claim a projection appeared.",
        {
            "type": "object",
            "properties": {
                "object": {"type": "string"},
                "element": {
                    "type": "string",
                    "description": "Element name when object='atom', e.g. 'hydrogen'.",
                },
                "detail": {
                    "type": "string",
                    "description": "Any specifics the user asked for (style, "
                                   "colour, configuration).",
                },
            },
            "required": ["object"],
        },
        hologram_load,
    )
    register(
        "whiteboard_draw",
        "Draw or annotate on the whiteboard with a list of drawing operations.",
        {
            "type": "object",
            "properties": {
                "ops": {"type": "array", "items": {"type": "object"}}
            },
            "required": ["ops"],
        },
        whiteboard_draw,
    )
    register(
        "smarthome_command",
        "Issue a smart-home command: toggle a device, run a scene, or set a value.",
        {
            "type": "object",
            "properties": {
                "action": {"type": "string"},
                "device": {"type": "string"},
                "scene": {"type": "string"},
                "key": {"type": "string"},
                "value": {},
            },
            "required": ["action"],
        },
        smarthome_command,
    )
    register(
        "lab_mission",
        "Start a digital-twin lab mission toward a goal coordinate [x, y].",
        {
            "type": "object",
            "properties": {
                "goal": {
                    "type": "array",
                    "items": {"type": "number"},
                    "minItems": 2,
                    "maxItems": 2,
                }
            },
            "required": ["goal"],
        },
        lab_mission,
    )
    register(
        "remember",
        "Store a durable fact about the user in long-term memory.",
        {
            "type": "object",
            "properties": {
                "key": {"type": "string"},
                "value": {"type": "string"},
            },
            "required": ["key", "value"],
        },
        remember,
    )
    register(
        "get_status",
        "Report a live snapshot of JARVIS subsystems.",
        {"type": "object", "properties": {}},
        get_status,
    )
    register(
        "get_budget",
        "Report remaining paid-API budget for the current month.",
        {"type": "object", "properties": {}},
        get_budget,
    )
    register(
        "get_time",
        "Report the current local date and time.",
        {"type": "object", "properties": {}},
        get_time,
    )

    log.info("built-in tools registered (%d)", len(registry))
