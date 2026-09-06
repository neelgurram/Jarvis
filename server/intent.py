"""Intent classifier / mode router (master plan Phase 22).

Maps a request to: modules to open, routing path (fast/deep/live), a hologram
object if one is named, and a risk category if the action is dangerous.
Rule-based on purpose — instant, free, predictable. The LLM handles the words;
this handles the switchboard.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

# Objects the hologram viewer can build procedurally (client-side library).
OBJECT_LIBRARY = {
    "ironman": ["iron man", "ironman", "the suit", "mark seven", "mark 7",
                "iron man suit", "iron man armor", "the armor", "armour",
                "suit of armor", "the mark",
                # common Whisper mishearings
                "ornman", "orman suit", "iron men", "irun man", "arman suit"],
    "pc": ["pc", "computer", "desktop", "desktop pc", "how a pc works", "tower"],
    "gpu": ["gpu", "graphics card", "video card", "graphics processor", "graphics"],
    "cpu": ["cpu", "processor", "chip", "microchip", "microprocessor"],
    "engine": ["engine", "combustion", "piston", "motor", "v8", "car engine"],
    "rocket": ["rocket", "spacecraft", "launch vehicle", "spaceship",
               "space ship", "missile", "booster"],
    "solar_system": ["solar system", "planets", "orbit", "the sun and planets",
                     "sun and planets", "planetary system"],
    "heart": ["heart", "cardiac", "human heart"],
    "brain": ["brain", "neural", "neuron", "human brain", "the mind"],
    "molecule": ["molecule", "water molecule", "h2o", "chemistry"],
    "dna": ["dna", "double helix", "genome", "chromosome", "dna helix"],
    "atom": ["atom", "electron", "nucleus", "proton", "neutron", "subatomic"],
    "drone": ["drone", "quadcopter", "uav", "quadrotor"],
    "arc_reactor": ["arc reactor", "reactor", "power core"],
    "turbine": ["turbine", "jet engine", "turbofan", "turbojet", "jet turbine", "fan blade"],
}


def resolve_library_object(name: str) -> str | None:
    """Best library model id for an arbitrary object name, or None if we simply
    don't have a model for it. Exact id/alias first, then substring — kept
    conservative so junk never silently maps to the wrong model."""
    q = (name or "").lower().strip().rstrip(".!?")
    if not q:
        return None
    if q in OBJECT_LIBRARY:
        return q
    for oid, aliases in OBJECT_LIBRARY.items():
        if q == oid or q in aliases:
            return oid
    # substring pass: a request that CONTAINS an alias ("a big red rocket")
    for oid, aliases in OBJECT_LIBRARY.items():
        if any(f" {a} " in f" {q} " for a in aliases if len(a) > 2):
            return oid
    return None

MODULE_KEYWORDS = {
    "hologram": ["hologram", "3d", "show me", "model of", "in 3d", "explode"],
    "whiteboard": ["whiteboard", "draw", "diagram", "sketch", "board", "map out"],
    "tutor": ["teach", "quiz", "study", "learn", "tutor", "walk me through", "practice"],
    "smarthome": ["light", "lamp", "scene", "thermostat", "smart home", "automation"],
    "lab": ["lab", "robot", "rover", "simulation", "mission", "digital twin"],
    "budget": ["budget", "spending", "api usage", "how much have"],
    "memory": ["what do you remember", "what you remember", "your memory",
               "remember about me", "forget what you know", "stored facts"],
    "style": ["write like me", "in my style", "like neel", "my voice"],
}

LIVE_MARKERS = ["latest", "news", "today's", "current", "right now", "price of",
                "weather", "stock", "score", "happening"]

DEEP_MARKERS = ["write", "essay", "analyze", "design", "architect", "debug",
                "refactor", "research", "compare", "prove", "derive", "plan for",
                "strategy", "step by step"]

RISK_PATTERNS = {
    "delete": r"\b(delete|remove|erase|wipe|clear all)\b",
    "send": r"\b(send|email|message|post|publish)\b.*\b(to|it)\b",
    "purchase": r"\b(buy|purchase|order|pay)\b",
    "system": r"\b(shut ?down|restart|reboot|kill|terminate|format)\b",
}


# --- voice control of the live hologram (Phase 12: "work with it") ----------
# Patterns with a (?P<query>...) group get the captured part name injected
# into their data dict and "{query}" formatted into the reply.
_HOLO_PATTERNS: list[tuple[str, str, dict, str]] = [
    # Render mode + partial / per-part expansion (Phase 27). These sit ABOVE
    # the generic expand/reassemble verbs so the specific phrasing wins.
    (r"\bmake it (look )?(realistic|solid|real)\b",
     "hologram.command", {"action": "render_mode", "mode": "solid"},
     "Solid render, sir."),
    (r"\bmake it (look )?(holographic|a hologram|schematic)\b",
     "hologram.command", {"action": "render_mode", "mode": "holo"},
     "Holographic render, sir."),
    (r"\bexpand (it )?(a (little|bit)|slightly|halfway)\b",
     "hologram.command", {"action": "expand", "amount": 0.5},
     "Expanding it partway, sir."),
    (r"\b(?:expand|explode) (?:only |just )?the "
     r"(?P<query>[a-z0-9][a-z0-9 \-]{1,32}?)$",
     "hologram.command", {"action": "expand_part"},
     "Expanding the {query}, sir."),
    (r"\bpull the (?P<query>[a-z0-9][a-z0-9 \-]{1,32}?) (?:out|apart)\b",
     "hologram.command", {"action": "expand_part"},
     "Pulling the {query} out, sir."),
    (r"\bput the (?P<query>[a-z0-9][a-z0-9 \-]{1,32}?) back\b",
     "hologram.command", {"action": "collapse_part"},
     "Returning the {query}, sir."),
    (r"\b(expand|explode|blow .{0,12}apart|take .{0,12}apart|open it up|"
     r"spread it (out|apart)|expanded view)\b",
     "hologram.explode", {}, "Expanding the assembly, sir."),
    (r"\b(reassemble|collapse|put .{0,16}(back together|together)|close it up)\b",
     "hologram.reassemble", {}, "Reassembling."),
    (r"\b(stop|freeze|pause).{0,12}(spinn?|rotat)|\b(spinn?|rotat).{0,10}(stop|off)\b",
     "hologram.command", {"action": "spin_toggle"}, "Rotation toggled, sir."),
    (r"\bzoom in\b|\b(bigger|larger|scale .{0,6}up|enlarge)\b",
     "hologram.command", {"action": "zoom", "factor": 1.35}, "Enlarging."),
    (r"\bzoom out\b|\b(smaller|scale .{0,6}down|shrink)\b|\bshow (me )?everything\b|"
     r"\b(reset|back) .{0,8}view\b",
     "hologram.command", {"action": "unfocus"}, "Widening the view, sir."),
    (r"\b(next) (model|object|one)\b", "hologram.command", {"action": "cycle", "dirn": 1},
     "Next projection."),
    (r"\b(previous|last) (model|object|one)\b", "hologram.command",
     {"action": "cycle", "dirn": -1}, "Previous projection."),
    (r"\b(close|dismiss|end|kill) .{0,10}(projection|hologram)\b",
     "hologram.command", {"action": "close"}, "Closing the projection, sir."),
    # Bare "spin it" toggles the ambient spin; a quantified turn ("rotate it
    # 45 degrees") falls through to the LLM edit translator instead.
    (r"\b(spin|rotate) (it|the (model|hologram|projection))\b"
     r"(?!\s*(?:by\s+)?-?\d)(?!.{0,16}\bdegrees?\b)",
     "hologram.command", {"action": "spin_on"}, "Rotating."),
]

_HOLO_FOCUS = re.compile(
    r"\b(?:focus(?: in)? on|zoom in(?:to)? (?:on )?|center on|isolate)\s*"
    r"(?:the |that )?(?P<query>[a-z0-9][a-z0-9 \-]{1,32}?)\s*$"
)

_HOLO_HIGHLIGHT = re.compile(
    r"\b(?:highlight|point (?:at|to)|select|focus on|show me)\s+(?:the\s+)?"
    r"(?P<query>[a-z0-9][a-z0-9 \-]{1,32})\s*$"
)


def _names_whole_model(q: str, current_object: str | None) -> bool:
    """"Expand the suit" means the WHOLE model, not a part called "suit".

    With the projected object known, only ITS aliases count — "put the arc
    reactor back" while the suit is up is a per-part command even though the
    arc reactor is also a standalone library model.
    """
    if q in {"model", "hologram", "projection", "assembly", "view",
             "whole thing", "thing", "everything"}:
        return True
    if current_object:
        aliases = OBJECT_LIBRARY.get(current_object, ())
        return q in aliases or f"the {q}" in aliases
    return any(q == a or f"the {q}" == a
               for aliases in OBJECT_LIBRARY.values() for a in aliases)


def hologram_command(
    text: str, holo_active: bool, current_object: str | None = None
) -> tuple[str, dict, str] | None:
    """Map spoken hologram verbs to viewer commands. Returns (topic, data, reply)."""
    t = text.lower().strip().rstrip(".!?")
    for pattern, topic, data, reply in _HOLO_PATTERNS:
        m = re.search(pattern, t)
        if not m:
            continue
        payload = dict(data)
        q = (m.groupdict().get("query") or "").strip()
        if q:
            if (payload.get("action") in ("expand_part", "collapse_part")
                    and _names_whole_model(q, current_object)):
                continue  # let the whole-model verbs further down catch it
            payload["query"] = q
            reply = reply.format(query=q)
        return topic, payload, reply
    if holo_active:
        m = _HOLO_FOCUS.search(t)
        if m:
            q = m.group("query").strip()
            return ("hologram.command", {"action": "focus", "query": q},
                    f"Focusing on the {q}, sir.")
        m = _HOLO_HIGHLIGHT.search(t)
        if m:
            query = m.group("query").strip()
            # "show me the gpu" with a hologram open highlights the part —
            # unless it names a whole different model from the library, either
            # by an exact alias or a compound of one object's aliases
            # ("desktop pc" = "desktop" + "pc"), which must switch models.
            words = query.split()
            names_library_model = any(
                query in aliases or all(w in aliases for w in words)
                for aliases in OBJECT_LIBRARY.values()
            )
            if not names_library_model:
                return (
                    "hologram.command",
                    {"action": "highlight", "query": query},
                    f"Highlighting the {query}.",
                )
    return None


@dataclass
class Intent:
    path: str = "fast"                 # fast | deep | live
    modules: list[str] = field(default_factory=list)
    hologram_object: str | None = None
    risk: str | None = None
    wants_style_clone: bool = False


# Interrogatives are ALWAYS questions, even when they contain action verbs
# ("why did you project..."). Polite requests ("can you show me...") are
# commands, not questions.
_QUESTION_RE = re.compile(
    r"^\s*(why|what|how come|when|where|who|did you|didn't you|do you|are you|"
    r"is that|was that|explain why)\b",
    re.I,
)
_REQUEST_RE = re.compile(r"^\s*(can|could|would|will) you\b", re.I)

# Verbs that mean "put it on screen". Without one of these, an object name is
# just conversation.
_PROJECT_VERB_RE = re.compile(
    r"\b(show|pull up|project|display|bring up|put up|load up|render|"
    r"open|teach me|draw|sketch|give me a look|give me|get me|bring me|"
    r"let me see|i want to see|can i see|i'd like to see)\b",
    re.I,
)


def classify(text: str) -> Intent:
    t = text.lower().strip()
    intent = Intent()

    # A question ABOUT something is not a command to summon it: "why did you
    # project a desktop hologram?" must reach the brain, not the switchboard.
    is_question = bool(_QUESTION_RE.match(t)) and not _REQUEST_RE.match(t)
    # MENTIONING an object is not a command either ("the iron man suit looks
    # bad") — summoning requires an explicit projection verb.
    wants_projection = bool(_PROJECT_VERB_RE.search(t)) and not is_question

    for module, keywords in MODULE_KEYWORDS.items():
        if any(k in t for k in keywords):
            if module in ("hologram", "whiteboard") and not wants_projection:
                continue
            if is_question and module in ("smarthome", "lab"):
                continue
            intent.modules.append(module)

    if wants_projection:
        for obj_id, aliases in OBJECT_LIBRARY.items():
            if any(a in t for a in aliases):
                intent.hologram_object = obj_id
                if "hologram" not in intent.modules:
                    intent.modules.append("hologram")
                break

    # "Teach me X" opens the full teaching stack (plan Phase 22 compound flow).
    if "tutor" in intent.modules and intent.hologram_object:
        for m in ("whiteboard", "hologram"):
            if m not in intent.modules:
                intent.modules.append(m)

    # Questions never arm the risk gate: asking ABOUT deleting/ordering is not
    # an action ("what's a good way to remember the ORDER of the planets" must
    # not trip the purchase confirmation). Found by scripts/validate.py.
    if not is_question:
        for category, pattern in RISK_PATTERNS.items():
            if re.search(pattern, t):
                intent.risk = category
                break

    if any(m in t for m in LIVE_MARKERS):
        intent.path = "live"
    elif any(m in t for m in DEEP_MARKERS) or len(t) > 160:
        intent.path = "deep"

    intent.wants_style_clone = "style" in intent.modules
    return intent
