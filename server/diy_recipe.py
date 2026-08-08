"""Practical DIY recipes — "how do I actually make this with cheap store stuff?"

The research/simulation engines answer with real industrial or lab routes
(recombinant spidroin, wet-spinning). That is correct science and completely
useless when the user is standing in a CVS. This module answers the OTHER
question: what can you buy for a few dollars, and what do you do with it —
with an honest note on how close it gets to the real thing.

Curated, tested-in-public DIY formulas only. Never invents chemistry, never
suggests anything hazardous to mix (see BLOCK list).
"""
from __future__ import annotations

import logging
import re

log = logging.getLogger("jarvis.diy")

# Household/pharmacy chemistry that must never be suggested together.
_UNSAFE = re.compile(
    r"\b(bleach|ammonia|chlorine|drain cleaner|hydrogen peroxide \d{2}|"
    r"acid \+|explosive|thermite|chloroform)\b", re.I
)

# name -> recipe. Each: ingredients (with where to buy + rough price),
# steps, result, honest_limit.
RECIPES: dict[str, dict] = {
    "web_fluid": {
        "title": "Sticky web fluid (PVA/borax slime-fiber)",
        "ingredients": [
            "White PVA school glue (Elmer's) — CVS/Target, about 4 dollars",
            "Borax powder (20 Mule Team) or contact-lens solution with boric acid "
            "+ a pinch of baking soda — about 5 dollars",
            "Warm water",
            "Optional: cornstarch to thicken, food colouring",
        ],
        "steps": [
            "Mix 100 millilitres of PVA glue with 50 millilitres of warm water.",
            "Dissolve half a teaspoon of borax in 100 millilitres of warm water "
            "(or use 2 tablespoons of contact solution plus a pinch of baking soda).",
            "Add the borax water to the glue a few drops at a time while stirring.",
            "Stop as soon as it pulls into a stringy mass — too much borax makes it "
            "brittle instead of stretchy.",
            "Knead it for a minute. Pull a strand: it should draw into a long fibre.",
            "Load it into a syringe or squeeze bottle to shoot a strand.",
        ],
        "result": "A stretchy, sticky polymer strand that behaves like movie webbing "
                  "and can be drawn several feet.",
        "honest_limit": "This is cross-linked PVA, not silk protein. It is fun and "
                        "genuinely stringy, but it holds maybe a few hundred grams — "
                        "nowhere near your body weight. Nothing you can buy at a "
                        "pharmacy will hold a person.",
        "aliases": ["web fluid", "webbing", "spider web fluid", "spiderman web",
                    "web shooter fluid", "spider silk at home", "sticky web"],
    },
    "strong_cord": {
        "title": "A cord that actually holds you (buy, don't brew)",
        "ingredients": [
            "Braided Dyneema or Kevlar cord, 2 millimetres — hardware store or "
            "online, about 15 dollars for 10 metres",
            "Or 550 paracord (7-strand) — about 10 dollars",
            "Carabiner rated 20 kilonewtons — about 10 dollars",
        ],
        "steps": [
            "Pick 2 millimetre Dyneema: rated well past 200 kilograms.",
            "Never trust knots at full rating — a knot costs you up to half the "
            "strength. Use a proper splice or a rated carabiner.",
            "Load-test it well below your body weight first, with the cord low to "
            "the ground and nothing under it.",
        ],
        "result": "A real line that genuinely holds a person.",
        "honest_limit": "This is the honest answer to a load-bearing web: buy "
                        "engineered fibre. Home chemistry cannot match it.",
        "aliases": ["strong rope", "cord that holds me", "load bearing rope"],
    },
    "slime": {
        "title": "Basic slime",
        "ingredients": [
            "PVA glue — about 4 dollars",
            "Contact-lens solution (boric acid) + baking soda — about 5 dollars",
        ],
        "steps": [
            "100 millilitres glue, half a teaspoon baking soda, stir.",
            "Add contact solution a teaspoon at a time until it stops sticking to "
            "the bowl.",
            "Knead for a minute.",
        ],
        "result": "Classic stretchy slime.",
        "honest_limit": "Purely a toy.",
        "aliases": ["slime", "goo", "putty"],
    },
    "bioplastic": {
        "title": "Cornstarch bioplastic",
        "ingredients": [
            "Cornstarch — grocery store, about 3 dollars",
            "White vinegar, glycerin (pharmacy, about 4 dollars), water",
        ],
        "steps": [
            "Mix 1 tablespoon cornstarch, 4 tablespoons water, 1 teaspoon vinegar, "
            "1 teaspoon glycerin.",
            "Heat gently while stirring until it thickens and turns translucent.",
            "Pour onto parchment and shape; let it dry for two days.",
        ],
        "result": "A flexible, biodegradable plastic sheet you can cut and mould.",
        "honest_limit": "Brittle when fully dry and not water-resistant.",
        "aliases": ["bioplastic", "homemade plastic", "biodegradable plastic"],
    },
    "adhesive": {
        "title": "Strong household adhesive",
        "ingredients": [
            "Cyanoacrylate super glue — CVS, about 4 dollars",
            "Baking soda (as a filler/accelerator) — about 2 dollars",
        ],
        "steps": [
            "Apply super glue to the joint.",
            "Dust baking soda over it: it cures instantly and hardens into a "
            "rigid filled bond.",
            "Build up in thin layers rather than one thick pour.",
        ],
        "result": "A rigid, gap-filling bond stronger than glue alone.",
        "honest_limit": "Brittle under impact; not structural.",
        "aliases": ["strong glue", "adhesive", "super glue mix"],
    },
}


def find_recipe(query: str) -> dict | None:
    """Match a request to a curated DIY recipe. None if we have no honest one."""
    q = (query or "").lower()
    best = None
    best_len = 0
    for key, rec in RECIPES.items():
        for alias in rec["aliases"] + [key.replace("_", " ")]:
            if alias in q and len(alias) > best_len:
                best, best_len = rec, len(alias)
    return best


def wants_diy(text: str) -> bool:
    """True when the user is asking for a practical, buy-it-and-make-it answer."""
    t = (text or "").lower()
    cheap = re.search(
        r"\b(cvs|walgreens|walmart|target|store|shop|pharmacy|grocery|home ?depot|"
        r"cheap|cheaply|budget|at home|household|diy|kitchen|amazon)\b", t)
    make = re.search(
        r"\b(make|build|create|mix|recipe|ingredients|buy|get|how do i|how can i|"
        r"what do i need)\b", t)
    return bool(cheap and make)


def format_reply(rec: dict) -> str:
    """A SHORT spoken answer: what to buy, what to do, and the honest limit."""
    buys = ", ".join(i.split(" — ")[0] for i in rec["ingredients"][:3])
    return (f"{rec['title']}. Buy {buys}. {rec['steps'][0]} "
            f"{rec['honest_limit'].split('.')[0]}. Full steps are on the board.")


def whiteboard_ops(rec: dict) -> list:
    """A clean, readable recipe page."""
    ops = [
        {"op": "clear"},
        {"op": "title", "text": rec["title"].upper()},
        {"op": "section", "x": 6, "y": 17, "text": "WHAT TO BUY"},
    ]
    y = 25
    for ing in rec["ingredients"][:5]:
        ops.append({"op": "bullet", "x": 8, "y": y, "w": 84, "text": ing, "check": True})
        y += 7
    ops.append({"op": "section", "x": 6, "y": y + 3, "text": "STEPS"})
    y += 11
    for i, step in enumerate(rec["steps"][:6], 1):
        ops.append({"op": "bullet", "x": 8, "y": y, "w": 84, "text": f"{i}. {step}"})
        y += 7
    ops.append({"op": "section", "x": 6, "y": y + 3, "text": "HONEST LIMIT"})
    ops.append({"op": "text", "x": 8, "y": y + 11, "text": rec["honest_limit"], "size": 3.4})
    return ops


class DIYRecipes:
    """Answers 'how do I make this cheaply' with a real shopping list."""

    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus
        bus.subscribe("diy.request", self.on_request)

    async def on_request(self, topic, data) -> None:
        query = str((data or {}).get("query", ""))
        session = (data or {}).get("session", "default")
        if _UNSAFE.search(query):
            await self._say("I won't mix those, sir — that combination is genuinely "
                            "dangerous.")
            return
        rec = find_recipe(query)
        if rec is None:
            await self._fallback(query, session)
            return
        await self.bus.publish("whiteboard.draw", {"ops": whiteboard_ops(rec)})
        await self._say(format_reply(rec))
        await self.bus.publish("diy.result", {
            "title": rec["title"], "ingredients": rec["ingredients"],
            "steps": rec["steps"], "result": rec["result"],
            "honest_limit": rec["honest_limit"],
        })

    async def _fallback(self, query: str, session: str) -> None:
        """No curated recipe: ask the model for a SHORT practical one, or admit it."""
        if not self.router:
            await self._say("I don't have a store-bought recipe for that, sir.")
            return
        prompt = (
            "Give a practical DIY recipe using items from a pharmacy, grocery, or "
            "hardware store. Reply in EXACTLY this form, nothing else:\n"
            "BUY: <3-5 items with rough prices>\n"
            "DO: <3-5 short numbered steps>\n"
            "LIMIT: <one sentence on how it falls short of the real thing>\n"
            "Never suggest mixing bleach, ammonia, or anything hazardous. If there "
            "is no safe household version, reply exactly: NONE.\n"
            f"Request: {query}"
        )
        try:
            text, _ = await self.router.generate(
                [{"role": "user", "content": prompt}], path="deep")
        except Exception:
            await self._say("I couldn't work out a store-bought version, sir.")
            return
        if "none" in text.strip().lower()[:6] or _UNSAFE.search(text):
            await self._say("There's no safe way to make that from store supplies, sir.")
            return
        buy = _section(text, "BUY")
        do = _section(text, "DO")
        limit = _section(text, "LIMIT")
        ops = [
            {"op": "clear"},
            {"op": "title", "text": "DIY RECIPE"},
            {"op": "section", "x": 6, "y": 18, "text": "WHAT TO BUY"},
            {"op": "text", "x": 8, "y": 27, "text": buy[:300], "size": 3.6},
            {"op": "section", "x": 6, "y": 45, "text": "STEPS"},
            {"op": "text", "x": 8, "y": 54, "text": do[:400], "size": 3.6},
            {"op": "section", "x": 6, "y": 76, "text": "HONEST LIMIT"},
            {"op": "text", "x": 8, "y": 84, "text": limit[:200], "size": 3.4},
        ]
        await self.bus.publish("whiteboard.draw", {"ops": ops})
        first_step = do.split("\n")[0][:110] if do else ""
        await self._say(f"Buy {buy[:90]}. {first_step} Details on the board.")

    async def _say(self, text: str) -> None:
        if self.memory:
            try:
                self.memory.add_message("assistant", text, "default")
            except Exception:
                pass
        await self.bus.publish(
            "chat.reply", {"text": text, "speak": True, "tier": "diy"})


def _section(text: str, label: str) -> str:
    m = re.search(rf"{label}\s*:?\s*(.+?)(?=\n[A-Z]{{2,}}\s*:|\Z)", text, re.S | re.I)
    return m.group(1).strip() if m else ""
