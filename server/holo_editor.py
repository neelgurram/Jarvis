"""Natural-language hologram editing (Phase 26) — LLM -> viewer command JSON.

The regex phrasebook in intent.py catches the fixed verbs ("explode it",
"zoom in"); everything else — "move the helmet to the left", "take off the
chest plate", "make it face me" — is translated by the fast local model into
exactly ONE command from the viewer's vocabulary.

Defensive by design: the model output is JSON-extracted, action-whitelisted,
and number-clamped. On any doubt ``translate`` returns None and the normal
chat path takes over — we never fake success.
"""
from __future__ import annotations

import json
import logging
import re

log = logging.getLogger("jarvis.holo_editor")

# Words that suggest the user wants to MANIPULATE the live projection.
# Checked by conversation.py before spending an LLM call on translation.
MANIP_RE = re.compile(
    r"\b(move|rotate|turn|spin|hide|remove|take off|show|put .{0,16}\bback\b|"
    r"face|straighten|tilt|flip|lift|raise|lower|drop|separate|bring|push|"
    r"pull|isolate|bigger|smaller|expand|collapse|realistic|solid|"
    r"holographic|schematic)\b",
    re.I,
)

_ALLOWED = {
    "move_part", "rotate_part", "hide_part", "show_all_parts",
    "rotate_model", "reset_layout",
    "expand_part", "collapse_part", "expand", "render_mode",
}

_SYSTEM = """You translate ONE spoken command about a 3D hologram into ONE JSON object.
Output ONLY the JSON object. No prose, no markdown, no explanation, no code fences.

Command vocabulary — pick exactly one shape:
{"action":"move_part","query":"<part>","dir":[x,y,z],"amount":0.4}
  Displace a named part. dir is view-space: [-1,0,0]=left, [1,0,0]=right,
  [0,1,0]=up, [0,-1,0]=down, [0,0,1]=toward the viewer, [0,0,-1]=away.
  amount: 0.2 subtle, 0.4 normal, 0.8 large.
{"action":"rotate_part","query":"<part>","axis":"x|y|z","degrees":90}
  Rotate a named part about its own center. y=turn left/right, x=tilt
  forward/back, z=roll sideways. degrees may be negative.
{"action":"hide_part","query":"<part>"}
  "take off / remove / hide <part>" — fades the part out.
{"action":"show_all_parts"}
  Bring back every hidden part.
{"action":"rotate_model","axis":"x|y|z","degrees":90}
  Turn the WHOLE model ("it", "the model", no part named).
{"action":"rotate_model","face":true}
  "face me" / "turn toward me" / "straighten it up".
{"action":"expand_part","query":"<part>","amount":0.6}
  "pull the <part> out" / "expand just the <part>" — separate ONE part from
  the assembly. amount: 0.3 subtle, 0.6 normal, 1.0 far.
{"action":"collapse_part","query":"<part>"}
  "put the <part> back" — return that one part to its assembled position.
{"action":"expand","amount":0.5}
  Partially expand the WHOLE assembly. amount: 0.3 slight, 0.5 halfway, 1.0 full.
{"action":"render_mode","mode":"solid"}
  "make it look real / realistic / solid" — switch to solid materials.
{"action":"render_mode","mode":"holo"}
  "make it holographic / a hologram / schematic again" — the glowing hologram look.
{"action":"reset_layout"}
  "put everything back" / "reset it" / "start over" — restores the pristine model.
{"action":"none"}
  The sentence is NOT a hologram edit (a question, chit-chat, a new topic).

"query" is the part name the user said ("helmet", "left arm", "side panel").

Examples:
User: move the helmet to the left
{"action":"move_part","query":"helmet","dir":[-1,0,0],"amount":0.4}
User: take off the helmet
{"action":"hide_part","query":"helmet"}
User: turn it 90 degrees
{"action":"rotate_model","axis":"y","degrees":90}
User: make it face me
{"action":"rotate_model","face":true}
User: put everything back
{"action":"reset_layout"}
User: hide the left arm
{"action":"hide_part","query":"left arm"}
User: lift the chest plate up a little
{"action":"move_part","query":"chest plate","dir":[0,1,0],"amount":0.25}
User: pull the helmet out
{"action":"expand_part","query":"helmet","amount":0.6}
User: expand just the chest
{"action":"expand_part","query":"chest","amount":0.6}
User: put the helmet back
{"action":"collapse_part","query":"helmet"}
User: make it look real
{"action":"render_mode","mode":"solid"}
User: make it a hologram again
{"action":"render_mode","mode":"holo"}
User: expand it slightly
{"action":"expand","amount":0.4}
User: what's the tallest mountain on earth
{"action":"none"}"""


async def translate(text: str, part_names: list[str] | None, router) -> dict | None:
    """Translate a manipulation phrase to a viewer command dict, or None.

    None means: not translatable / model said "none" / anything failed —
    the caller must fall through to the normal chat path.
    """
    if router is None or not text:
        return None
    parts = ", ".join(str(p) for p in (part_names or [])[:40] if p)
    user = (
        f"Parts in the current hologram: {parts or 'unknown'}.\n"
        f"Command: {text.strip()}"
    )
    messages = [
        {"role": "system", "content": _SYSTEM},
        {"role": "user", "content": user},
    ]
    try:
        raw, tier = await router.generate(messages, path="fast")
    except Exception:
        log.exception("holo translate: router failed")
        return None
    cmd = _validate(_extract_json(raw or ""))
    if cmd:
        log.info("holo translate [%s]: %r -> %s", tier, text, cmd)
    else:
        log.info("holo translate [%s]: %r -> no command (raw=%r)", tier, text, (raw or "")[:200])
    return cmd


def confirmation(cmd: dict) -> str:
    """Terse deterministic confirmation — the LLM never narrates the viewer."""
    action = cmd.get("action")
    query = cmd.get("query", "part")
    if action == "move_part":
        return f"Moving the {query}, sir."
    if action == "rotate_part":
        return f"Rotating the {query}, sir."
    if action == "hide_part":
        return f"Removing the {query}, sir."
    if action == "show_all_parts":
        return "Restoring the hidden components, sir."
    if action == "rotate_model":
        return "Facing you, sir." if cmd.get("face") else "Rotating the model, sir."
    if action == "expand_part":
        return f"Pulling the {query} out, sir."
    if action == "collapse_part":
        return f"Returning the {query}, sir."
    if action == "expand":
        return "Expanding it partway, sir."
    if action == "render_mode":
        return ("Solid render, sir." if cmd.get("mode") == "solid"
                else "Holographic render, sir.")
    if action == "reset_layout":
        return "Putting everything back in order, sir."
    return "Done, sir."


# --------------------------------------------------------------- internals

def _extract_json(raw: str) -> dict | None:
    """First balanced {...} in the reply that parses as JSON, else None."""
    start = raw.find("{")
    while start != -1:
        depth = 0
        for i in range(start, len(raw)):
            ch = raw[i]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        obj = json.loads(raw[start : i + 1])
                        if isinstance(obj, dict):
                            return obj
                    except json.JSONDecodeError:
                        pass
                    break
        start = raw.find("{", start + 1)
    return None


def _num(value, default: float) -> float:
    try:
        v = float(value)
        if v != v or v in (float("inf"), float("-inf")):  # NaN/inf guard
            return default
        return v
    except (TypeError, ValueError):
        return default


def _validate(cmd: dict | None) -> dict | None:
    """Whitelist the action, require its fields, clamp every number."""
    if not isinstance(cmd, dict):
        return None
    action = cmd.get("action")
    if action not in _ALLOWED:
        return None  # includes "none" — deliberate fall-through to chat

    out: dict = {"action": action}

    if action in ("move_part", "rotate_part", "hide_part",
                  "expand_part", "collapse_part"):
        query = str(cmd.get("query", "")).strip()[:48]
        if not query:
            return None
        out["query"] = query

    if action == "expand_part":
        out["amount"] = max(0.1, min(1.5, _num(cmd.get("amount"), 0.6)))

    if action == "expand":
        out["amount"] = max(0.1, min(1.0, _num(cmd.get("amount"), 0.5)))

    if action == "render_mode":
        mode = str(cmd.get("mode", "")).strip().lower()
        if mode in ("solid", "real", "realistic"):
            out["mode"] = "solid"
        elif mode in ("holo", "hologram", "holographic", "schematic"):
            out["mode"] = "holo"
        else:
            return None

    if action == "move_part":
        direction = cmd.get("dir")
        if not (isinstance(direction, (list, tuple)) and len(direction) == 3):
            return None
        vec = [max(-1.0, min(1.0, _num(c, 0.0))) for c in direction]
        if not any(vec):
            return None
        out["dir"] = vec
        out["amount"] = max(0.1, min(1.5, _num(cmd.get("amount"), 0.4)))

    if action == "rotate_part" or (action == "rotate_model" and not cmd.get("face")):
        axis = str(cmd.get("axis", "y")).lower()
        out["axis"] = axis if axis in ("x", "y", "z") else "y"
        degrees = max(-360.0, min(360.0, _num(cmd.get("degrees"), 90.0)))
        out["degrees"] = degrees or 90.0

    if action == "rotate_model" and cmd.get("face"):
        out = {"action": "rotate_model", "face": True}

    return out
