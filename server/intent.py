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
    "pc": ["pc", "computer", "desktop", "how a pc works"],
    "gpu": ["gpu", "graphics card", "video card"],
    "cpu": ["cpu", "processor"],
    "engine": ["engine", "combustion", "piston"],
    "rocket": ["rocket", "spacecraft", "launch vehicle"],
    "solar_system": ["solar system", "planets", "orbit"],
    "heart": ["heart", "cardiac"],
    "brain": ["brain", "neural", "neuron"],
    "molecule": ["molecule", "water molecule", "h2o", "chemistry"],
    "dna": ["dna", "double helix", "genome"],
    "atom": ["atom", "electron", "nucleus"],
    "drone": ["drone", "quadcopter"],
    "arc_reactor": ["arc reactor", "reactor"],
    "turbine": ["turbine", "jet engine", "turbofan"],
}

MODULE_KEYWORDS = {
    "hologram": ["hologram", "3d", "show me", "model of", "in 3d", "explode"],
    "whiteboard": ["whiteboard", "draw", "diagram", "sketch", "board", "map out"],
    "tutor": ["teach", "quiz", "study", "learn", "tutor", "walk me through", "practice"],
    "smarthome": ["light", "lamp", "scene", "thermostat", "smart home", "automation"],
    "lab": ["lab", "robot", "rover", "simulation", "mission", "digital twin"],
    "budget": ["budget", "spending", "api usage", "how much have"],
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


@dataclass
class Intent:
    path: str = "fast"                 # fast | deep | live
    modules: list[str] = field(default_factory=list)
    hologram_object: str | None = None
    risk: str | None = None
    wants_style_clone: bool = False


def classify(text: str) -> Intent:
    t = text.lower().strip()
    intent = Intent()

    for module, keywords in MODULE_KEYWORDS.items():
        if any(k in t for k in keywords):
            intent.modules.append(module)

    for obj_id, aliases in OBJECT_LIBRARY.items():
        if any(a in t for a in aliases):
            intent.hologram_object = obj_id
            if "hologram" not in intent.modules and any(
                k in t for k in ["show", "hologram", "3d", "teach", "explain", "look at"]
            ):
                intent.modules.append("hologram")
            break

    # "Teach me X" opens the full teaching stack (plan Phase 22 compound flow).
    if "tutor" in intent.modules and intent.hologram_object:
        for m in ("whiteboard", "hologram"):
            if m not in intent.modules:
                intent.modules.append(m)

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
