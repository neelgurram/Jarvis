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
# The second half is the UNIVERSAL EDIT vocabulary (resize / recolour / add /
# delete / duplicate), which works on ANY subject on the pedestal — a design, a
# molecule, a library model, the sim rig.
MANIP_RE = re.compile(
    r"\b(move|rotate|turn|spin|hide|remove|take off|show|put .{0,16}\bback\b|"
    r"face|straighten|tilt|flip|lift|raise|lower|drop|separate|bring|push|"
    r"pull|isolate|bigger|smaller|expand|collapse|realistic|solid|"
    r"holographic|schematic|"
    r"larger|smaller|wider|thinner|longer|shorter|shrink|grow|enlarge|"
    r"scale|resize|double|halve|colou?r|paint|recolou?r|red|blue|green|"
    r"yellow|orange|purple|white|black|grey|gray|cyan|"
    r"add|delete|duplicate|copy|clone|another|rename|edit)\b",
    re.I,
)

_ALLOWED = {
    "move_part", "rotate_part", "hide_part", "show_all_parts",
    "rotate_model", "reset_layout",
    "expand_part", "collapse_part", "expand", "render_mode",
    # universal edit layer (client/js/ui/edit-mode.js)
    "set_color", "scale_part", "add_part", "delete_part", "duplicate_part",
    "select_part", "edit_mode",
}

# Spoken colour -> hex. Anything outside this table (or a literal #rrggbb) is
# rejected rather than guessed, so "make it teal-ish" honestly falls through.
_COLORS = {
    "red": "#ff4d5a", "crimson": "#ff4d5a", "scarlet": "#ff4d5a",
    "orange": "#ff9d2e", "amber": "#ffb84d", "gold": "#ffd166",
    "yellow": "#ffe14d", "green": "#3dffa0", "lime": "#8fff5a",
    "teal": "#2fd6c0", "cyan": "#4de8ff", "blue": "#3d6fff",
    "navy": "#1e3f9e", "purple": "#9b53ff", "violet": "#9b53ff",
    "magenta": "#ff4de8", "pink": "#ff8fc7", "white": "#eafcff",
    "silver": "#c8d8e4", "grey": "#8fa6b4", "gray": "#8fa6b4",
    "black": "#101820", "brown": "#a86b3c",
}

_SHAPES = ("box", "cylinder", "sphere", "cone", "torus")

# The edit layer's element picker (client/js/ui/edit-mode.js keeps the same set).
_ELEMENTS = ("H", "C", "N", "O", "F", "P", "S", "Cl")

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
{"action":"scale_part","query":"<part>","factor":1.4}
  "make the nozzle bigger / smaller / twice as wide / half the size".
  factor > 1 grows, < 1 shrinks. 1.3 = a bit bigger, 2.0 = double,
  0.7 = a bit smaller, 0.5 = half.
{"action":"set_color","query":"<part>","color":"red"}
  "change the reservoir to red" / "paint the frame blue" / "make the barrel gold".
  color is a PLAIN COLOUR WORD (red, blue, green, yellow, orange, purple,
  white, black, grey, cyan, teal, gold, amber, silver, pink, brown).
{"action":"add_part","shape":"cylinder"}
  "add a cylinder / put a box on it / give it another tube".
  shape is one of: box, cylinder, sphere, cone, torus.
  For a MOLECULE use {"action":"add_part","element":"O"} instead — element is a
  chemical symbol (H, C, N, O, F, P, S, Cl).
{"action":"delete_part","query":"<part>"}
  "delete that part" / "get rid of the bracket" / "remove the handle for good".
{"action":"duplicate_part","query":"<part>"}
  "duplicate the strut" / "make another one of those / copy the nozzle".
{"action":"select_part","query":"<part>"}
  "select the nozzle" / "pick the trigger" — highlights it for editing.
{"action":"edit_mode","on":true}
  "let me edit this" / "turn on edit mode". on=false to leave edit mode.
{"action":"none"}
  The sentence is NOT a hologram edit (a question, chit-chat, a new topic).

"query" is the part name the user said ("helmet", "left arm", "side panel",
"nozzle", "reservoir"). Use "it" when the user clearly means the CURRENT
selection ("delete that part", "make that bigger").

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
User: make the nozzle bigger
{"action":"scale_part","query":"nozzle","factor":1.4}
User: make the reservoir twice as big
{"action":"scale_part","query":"reservoir","factor":2.0}
User: shrink that part a little
{"action":"scale_part","query":"it","factor":0.8}
User: change the reservoir to red
{"action":"set_color","query":"reservoir","color":"red"}
User: paint the frame blue
{"action":"set_color","query":"frame","color":"blue"}
User: add a cylinder
{"action":"add_part","shape":"cylinder"}
User: stick a sphere on there
{"action":"add_part","shape":"sphere"}
User: add an oxygen
{"action":"add_part","element":"O"}
User: delete that part
{"action":"delete_part","query":"it"}
User: get rid of the bracket
{"action":"delete_part","query":"bracket"}
User: duplicate the strut
{"action":"duplicate_part","query":"strut"}
User: select the trigger
{"action":"select_part","query":"trigger"}
User: let me edit this
{"action":"edit_mode","on":true}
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
    if action == "scale_part":
        factor = cmd.get("factor", 1.0)
        if factor >= 1.9:
            return f"Doubling the {query}, sir."
        if factor >= 1.0:
            return f"Enlarging the {query}, sir."
        if factor <= 0.55:
            return f"Halving the {query}, sir."
        return f"Shrinking the {query}, sir."
    if action == "set_color":
        return f"Recolouring the {query}, sir."
    if action == "add_part":
        if cmd.get("element"):
            return f"Adding an {cmd['element']} atom, sir."
        return f"Adding a {cmd.get('shape', 'part')}, sir."
    if action == "delete_part":
        return f"Deleting the {query}, sir."
    if action == "duplicate_part":
        return f"Duplicating the {query}, sir."
    if action == "select_part":
        return f"Selected the {query}, sir."
    if action == "edit_mode":
        return "Edit mode on, sir." if cmd.get("on", True) else "Leaving edit mode, sir."
    return "Done, sir."


def _color(value) -> str | None:
    """A spoken colour word or a literal #rrggbb — anything else is refused."""
    text = str(value or "").strip().lower()
    if not text:
        return None
    if re.fullmatch(r"#[0-9a-f]{6}", text):
        return text
    if re.fullmatch(r"#[0-9a-f]{3}", text):
        return "#" + "".join(c * 2 for c in text[1:])
    for word, hexv in _COLORS.items():
        if re.search(rf"\b{word}\b", text):
            return hexv
    return None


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
                  "expand_part", "collapse_part",
                  "scale_part", "set_color", "delete_part",
                  "duplicate_part", "select_part"):
        query = str(cmd.get("query", "")).strip()[:48]
        if not query:
            return None
        out["query"] = query

    if action == "scale_part":
        factor = _num(cmd.get("factor"), 1.35)
        if factor <= 0:
            return None
        out["factor"] = max(0.05, min(20.0, factor))
        if abs(out["factor"] - 1.0) < 0.02:
            return None  # a no-op scale is not a command — fall through to chat

    if action == "set_color":
        color = _color(cmd.get("color"))
        if not color:
            return None  # unknown colour word: say so rather than guess
        out["color"] = color

    if action == "add_part":
        element = str(cmd.get("element", "")).strip()
        element = element[:1].upper() + element[1:].lower()
        if element in _ELEMENTS:
            out["element"] = element
        else:
            shape = str(cmd.get("shape", "")).strip().lower()
            aliases = {"cube": "box", "block": "box", "ball": "sphere",
                       "tube": "cylinder", "pipe": "cylinder", "ring": "torus",
                       "donut": "torus", "doughnut": "torus"}
            shape = aliases.get(shape, shape)
            if shape not in _SHAPES:
                return None
            out["shape"] = shape

    if action == "edit_mode":
        out["on"] = bool(cmd.get("on", True))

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
