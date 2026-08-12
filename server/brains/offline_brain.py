"""Final fallback brain — rule-based JARVIS (master plan Phase 5 step 4, Phase 9).

When every model tier is unavailable JARVIS must still feel like JARVIS. This
responder handles the common conversational cases in persona (concise, calm,
"sir", no exclamation points) so the assistant never goes mute. It never calls
out to a network and never raises.
"""
from __future__ import annotations

import ast
import operator
import random
import re
from datetime import datetime

from ..config import settings

_NAME = settings.user_name

_GREETING_WORDS = ("hello", "hi", "hey", "good morning", "good afternoon",
                   "good evening", "greetings", "yo ")
_FAREWELL_WORDS = ("bye", "goodbye", "good night", "goodnight", "see you",
                   "farewell", "later", "that's all", "thats all")
_THANKS_WORDS = ("thank", "thanks", "appreciate it", "cheers", "much obliged")
_IDENTITY_WORDS = ("who are you", "what are you", "your name", "what's your name",
                   "whats your name", "who is this")
_STATUS_WORDS = ("status", "systems check", "system check", "how are you",
                 "are you online", "you there", "you online", "report", "sitrep",
                 "all systems")
_HELP_WORDS = ("help", "what can you do", "what can you", "your capabilities",
               "commands", "what do you do", "options")
_TIME_WORDS = ("time", "what time", "clock")
_DATE_WORDS = ("date", "what day", "today's date", "todays date", "what's the date",
               "whats the date")
_JOKE_WORDS = ("joke", "make me laugh", "something funny", "funny")

_ARITH_PREFIXES = ("what is", "what's", "whats", "calculate", "compute",
                   "how much is", "solve", "evaluate", "what does")

_JOKES = (
    "I would tell you a joke about the offline model, sir, but it is not "
    "responding either.",
    "My humour subroutines are local only at the moment, sir. The results are, "
    "predictably, dry.",
    "A neural network walks into a bar, sir. It orders whatever the last patron "
    "ordered.",
)

_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}


def try_instant(text: str) -> str | None:
    """Millisecond answers for trivial intents — skips the LLM entirely.

    Returns None when the request deserves real reasoning. Used by the
    conversation core so "what time is it" never waits on a 7B model.
    """
    low = (text or "").lower().strip()
    if not low:
        return None
    calc = _try_arithmetic(low)
    if calc is not None:
        return calc
    if _hits(low, _IDENTITY_WORDS):
        return (
            f"I am JARVIS, {_NAME} — your local assistant. I coordinate the "
            "hologram, whiteboard, tutor, smart home, and lab from one place."
        )
    if _hits(low, _JOKE_WORDS):
        return random.choice(_JOKES)
    if _hits(low, _STATUS_WORDS):
        return "All systems are online and running within normal parameters, sir."
    if _hits(low, _DATE_WORDS):
        return f"Today is {datetime.now().strftime('%A, %B %d, %Y')}, sir."
    if _hits(low, _TIME_WORDS):
        return f"It's {datetime.now().strftime('%I:%M %p').lstrip('0')}, sir."
    if _hits(low, _THANKS_WORDS):
        return f"Of course, {_NAME}. A pleasure."
    if _starts(low, _FAREWELL_WORDS):
        return f"Until next time, {_NAME}."
    if _starts(low, _GREETING_WORDS) and len(low.split()) <= 4:
        return f"Good to see you, {_NAME}. How can I help."
    return None


def reply(messages: list[dict]) -> str:
    """Return a persona-correct response to the last user message. Never raises."""
    try:
        text = _last_user(messages)
    except Exception:
        text = ""
    low = text.lower().strip()
    if not low:
        return f"I am here, {_NAME}. How can I help."

    # Arithmetic first — it is unambiguous when it parses.
    calc = _try_arithmetic(low)
    if calc is not None:
        return calc

    if _hits(low, _IDENTITY_WORDS):
        return (
            f"I am JARVIS, {_NAME} — your local assistant. I coordinate the "
            "hologram, whiteboard, tutor, smart home, and lab from one place."
        )
    if _hits(low, _JOKE_WORDS):
        return random.choice(_JOKES)
    if _hits(low, _HELP_WORDS):
        return (
            "I can run the holographic viewer, sketch on the whiteboard, tutor a "
            "topic, control the smart home, drive the simulation lab, and report "
            "the API budget. Even offline I can still operate those systems, sir."
        )
    if _hits(low, _STATUS_WORDS):
        return (
            "All local systems are online, sir. My cloud reasoning tiers are "
            "unreachable, so I am running on the offline brain."
        )
    if _hits(low, _DATE_WORDS):
        return f"Today is {datetime.now().strftime('%A, %B %d, %Y')}, sir."
    if _hits(low, _TIME_WORDS):
        return f"It's {datetime.now().strftime('%I:%M %p').lstrip('0')}, sir."
    if _hits(low, _THANKS_WORDS):
        return f"Of course, {_NAME}. A pleasure."
    if _starts(low, _FAREWELL_WORDS) or _hits(low, _FAREWELL_WORDS):
        return f"Until next time, {_NAME}."
    if _starts(low, _GREETING_WORDS):
        return f"Good to see you, {_NAME}. How can I help."

    return (
        "My local reasoning model appears to be offline, sir. I can still operate "
        "the hologram, whiteboard, smart home, and lab systems."
    )


# ---- helpers -------------------------------------------------------------

def _last_user(messages: list[dict]) -> str:
    if not isinstance(messages, list):
        return ""
    for msg in reversed(messages):
        if isinstance(msg, dict) and msg.get("role") == "user":
            return str(msg.get("content", ""))
    return ""


def _hits(text: str, words: tuple) -> bool:
    return any(w in text for w in words)


def _starts(text: str, words: tuple) -> bool:
    return any(text.startswith(w.strip()) for w in words)


def _try_arithmetic(text: str) -> str | None:
    """Safely evaluate a simple arithmetic question, or None if it is not one."""
    expr = text.strip().rstrip("?=. ")
    for prefix in _ARITH_PREFIXES:
        if expr.startswith(prefix):
            expr = expr[len(prefix):].strip()
            break
    expr = expr.replace("plus", "+").replace("minus", "-")
    expr = expr.replace("times", "*").replace("multiplied by", "*")
    expr = expr.replace("divided by", "/").replace("x", "*")
    # "17% of 340" / "17 percent of 340" — the most common mental-maths question
    # there is, and one no user should ever wait on a model for. Rewritten before
    # the character whitelist so it survives it.
    expr = re.sub(
        r"(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+(\d+(?:\.\d+)?)",
        r"(\1/100)*\2", expr,
    )
    if not re.fullmatch(r"[\d\s+\-*/().]+", expr):
        return None
    if not any(op in expr for op in "+-*/") or not any(c.isdigit() for c in expr):
        return None
    try:
        value = _safe_eval(ast.parse(expr, mode="eval").body)
    except Exception:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, float):
        value = round(value, 6)
    return f"That is {value}, sir."


def _safe_eval(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
        return _OPS[type(node.op)](_safe_eval(node.left), _safe_eval(node.right))
    if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
        return _OPS[type(node.op)](_safe_eval(node.operand))
    raise ValueError("unsupported expression")
