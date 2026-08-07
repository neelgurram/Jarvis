"""Tool registry — unified tool-registration and dispatch (master plan Phase 4).

Phase 4 gives JARVIS the ability to take actions, not just talk. Every module
(hologram, whiteboard, smart home, lab, tutor) registers its callable actions
here through one schema: name, human description, JSON-schema parameters, an async
handler, and a risk category. Safe tools run immediately; risky tools route
through the Phase 8 safety layer for confirmation before the handler executes.
catalog() emits OpenAI-style function specs so a future Grok tool-calling loop
can consume the very same registry (Phase 4 step 4).
"""
from __future__ import annotations

import inspect
import logging
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

log = logging.getLogger("jarvis.tools")

ToolHandler = Callable[[dict], Awaitable[Any]]

RISK_LEVELS = ("safe", "delete", "send", "purchase", "system", "automation")


@dataclass
class Tool:
    """A single registered action.

    risk is one of RISK_LEVELS; anything other than "safe" requires an explicit
    Phase 8 confirmation before dispatch will run the handler.
    """

    name: str
    description: str
    params: dict  # JSON-schema object describing the arguments
    handler: ToolHandler  # async callable(args: dict) -> Any
    risk: str = "safe"


registry: dict[str, Tool] = {}


def register(
    name: str,
    description: str,
    params: dict,
    handler: ToolHandler,
    risk: str = "safe",
) -> Tool:
    """Register (or replace) a tool in the global registry (Phase 4 step 3)."""
    if not isinstance(name, str) or not name:
        raise ValueError("tool name must be a non-empty string")
    if risk not in RISK_LEVELS:
        risk = "safe"
    if not isinstance(params, dict):
        params = {"type": "object", "properties": {}}
    tool = Tool(
        name=name,
        description=str(description),
        params=params,
        handler=handler,
        risk=risk,
    )
    registry[name] = tool
    return tool


async def dispatch(name: str, args: dict | None = None) -> dict:
    """Execute a registered tool by name.

    Returns {"ok": True, "result": ...} on success, or {"ok": False, "error": ...}
    on any failure. Risky tools (risk != "safe") must clear a Phase 8 safety
    confirmation first; a denied confirmation is a clean, non-exceptional failure.
    """
    tool = registry.get(name)
    if tool is None:
        return {"ok": False, "error": f"unknown tool: {name}"}
    if not isinstance(args, dict):
        args = {}

    if tool.risk != "safe":
        try:
            from ..safety import safety

            approved = await safety.require_confirmation(
                tool.risk, f"Tool {name}", str(args)
            )
        except Exception:
            log.exception("safety confirmation failed for tool %s", name)
            return {"ok": False, "error": "safety layer unavailable"}
        if not approved:
            return {"ok": False, "error": "confirmation denied"}

    try:
        result = tool.handler(args)
        if inspect.isawaitable(result):
            result = await result
        return {"ok": True, "result": result}
    except Exception as exc:  # a faulty tool must never crash the caller
        log.exception("tool %s failed", name)
        return {"ok": False, "error": str(exc)}


def catalog() -> list[dict]:
    """OpenAI-style function specs for future Grok tool-calling (Phase 4 step 4)."""
    specs: list[dict] = []
    for tool in registry.values():
        params = tool.params if isinstance(tool.params, dict) else {}
        if "type" not in params:
            params = {"type": "object", "properties": params}
        specs.append(
            {
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": params,
                },
            }
        )
    return specs
