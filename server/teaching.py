"""Whiteboard-driven teaching engine (Phase 20 — the TEACH layer).

When Neel asks JARVIS to *explain* something, JARVIS does not merely reply with
text: he TEACHES on the holographic whiteboard. This module turns a topic into a
structured lesson (title, key concepts, takeaways, an optional step sequence, and
a diagram) and then translates that lesson into an ordered WHITEBOARD OP STREAM
that renders with progressive reveal — a title, a KEY CONCEPTS section with a
labeled box per concept, a TAKEAWAYS checklist, and a clean node/arrow diagram.
He narrates alongside via "chat.reply" / "chat.ack".

Design rules honoured here (master plan: graceful fallback):
  * router and memory may be absent — every path degrades, never raises.
  * The LLM is asked for STRICT JSON; parsing is defensive (first {...}, validate,
    cap sizes) with a sensible fallback lesson so the board is never blank.
  * Coordinates live in the board's 0-100 virtual space; layout is computed
    server-side in simple columns/grids so nothing overlaps.

Subscribes to the dedicated topic "teach.request" {topic, depth?} so it can be
driven by voice/chat routing and by the Tutor's EXPLAIN action without ever
touching conversation.py.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re

from .event_bus import bus as _bus

log = logging.getLogger("jarvis.teaching")

# ---- lesson size caps (defensive against a chatty model) -------------------
MAX_CONCEPTS = 6
MAX_TAKEAWAYS = 6
MAX_STEPS = 6
MAX_NODES = 8
MAX_EDGES = 12
# Above this many concepts a two-line box cannot be given enough
# vertical clearance, and they render as one-line rows instead.
CONCEPT_BOX_LIMIT = 4
# How the board's 0-100 space maps to rendered text, measured off the client:
# a 52-character step in a 24-unit column renders as two lines, so about 1.05
# characters per horizontal unit. One line of body text is ~3.1 units tall.
# Erring high here is what let takeaways wrap to three lines in a two-line
# budget, so the estimate is deliberately conservative.
CHARS_PER_UNIT = 1.05
LINE_UNITS = 3.5


def _trim(text: str, cap: int) -> str:
    """Shorten to `cap` on a word boundary. Trimming a few words is a normal
    whiteboard compromise; letting the row run into the one below it is not."""
    text = str(text or "")
    if len(text) <= cap:
        return text
    cut = text[:cap].rstrip()
    space = cut.rfind(" ")
    if space > cap * 0.6:
        cut = cut[:space]
    return cut.rstrip(" ,;:.") + "..."


# ---- lesson pacing ---------------------------------------------------------
# A beat is one thing written plus the sentence or two said about it. These
# bound the wait when there is no TTS to tell us when the line actually ended:
# WORDS_PER_S is roughly Piper's rate, and the floor/ceiling stop a three-word
# beat from feeling clipped or a runaway line from stalling the lesson.
WORDS_PER_S = 2.8
MIN_BEAT_S = 1.2
MAX_BEAT_S = 9.0
BEAT_GAP_S = 0.45

_SYSTEM = (
    "You are JARVIS, an EXCELLENT teacher. Teach the topic the way the best "
    "teachers do: start from what the student already knows, use a plain everyday "
    "ANALOGY, build up step by step, and keep language simple (a bright 14-year-old "
    "should follow it). Avoid jargon; when a technical term is unavoidable, define "
    "it in a few plain words.\n\n"
    "CRITICAL — you are speaking OUT LOUD while writing on a whiteboard, one idea "
    "at a time. You are NOT writing an essay. Every spoken field is a short beat "
    "of TALK between two things you write: two or three sentences at most, never a "
    "paragraph. The student hears these one after another with pauses, so each one "
    "must stand on its own and hand off to the next.\n\n"
    "Return STRICT JSON only — no prose, no markdown fences. Keys: "
    '"title" (short, <= 6 words), '
    '"intro" (2-3 spoken sentences that HOOK the student and give the big picture '
    "in plain language), "
    '"analogy" (one sentence: \"It is like ...\" — a concrete everyday comparison), '
    '"key_concepts" (array of up to 6 objects, each with "term" (<= 4 words), '
    '"definition" (<= 16 PLAIN words — this is what gets WRITTEN on the board) and '
    '"say" (2-3 sentences you SPEAK to teach that one idea — the teaching, not the '
    "definition read aloud; use it to explain WHY it matters or connect it back to "
    'the analogy)), '
    '"takeaways" (array of up to 6 short strings — the things to remember), '
    '"steps" (optional array of up to 6 short ordered strings for a process), '
    '"diagram" (object with "type" one of "concept_map"|"flow"|"timeline"|'
    '"labeled", optional "center", "nodes" array of {"id","label"} label <= 4 '
    'words, "edges" array of {"from","to","label"?}), '
    '"check" (ONE question you ask the student at the end to check they actually '
    "understood — it must require them to explain or apply the idea, never a "
    'yes/no question), "check_answer" (the answer you are listening for, one or '
    'two sentences), and '
    '"visuals" (array of 1 to 4 things to PROJECT AS HOLOGRAMS so the lesson is '
    "visual. THIS MUST NEVER BE EMPTY — every lesson gets something to look at. "
    "Use real chemical/molecule names (e.g. \"water\", \"glucose\", "
    "\"caffeine\", \"DNA\") or one of these 3D models when relevant: "
    "pc, gpu, cpu, engine, rocket, solar_system, heart, brain, atom, dna, "
    "molecule, drone, arc_reactor, turbine, ironman. Choose visuals that truly "
    "help SEE the idea). "
    "Keep every string tight — the board and holograms carry the detail. "
    "Output ONLY the JSON."
)

# Deterministic last resort for the visual guarantee. The prompt demands a
# visual and the model almost always gives one, but "almost always" is not a
# guarantee, and a lesson with nothing to look at is the thing being fixed.
_VISUAL_HINTS: tuple[tuple[str, str], ...] = (
    ("solar system", "solar_system"), ("planet", "solar_system"),
    ("orbit", "solar_system"), ("gravity", "solar_system"),
    ("atom", "atom"), ("electron", "atom"), ("proton", "atom"),
    ("neutron", "atom"), ("nucleus", "atom"), ("quantum", "atom"),
    ("periodic", "atom"), ("isotope", "atom"), ("radioactiv", "atom"),
    ("dna", "dna"), ("gene", "dna"), ("chromosome", "dna"),
    ("heredity", "dna"), ("rna", "dna"), ("protein synth", "dna"),
    ("heart", "heart"), ("blood", "heart"), ("circulat", "heart"),
    ("cardiac", "heart"), ("artery", "heart"), ("pulse", "heart"),
    ("brain", "brain"), ("neuron", "brain"), ("nerve", "brain"),
    ("memory", "brain"), ("cognit", "brain"), ("psycholog", "brain"),
    ("engine", "engine"), ("piston", "engine"), ("combustion", "engine"),
    ("thermodynam", "engine"), ("carnot", "engine"),
    ("rocket", "rocket"), ("thrust", "rocket"), ("propuls", "rocket"),
    ("orbital mech", "rocket"), ("space", "rocket"),
    ("turbine", "turbine"), ("wind power", "turbine"), ("jet", "turbine"),
    ("aerodynam", "turbine"), ("fluid", "turbine"),
    ("drone", "drone"), ("flight", "drone"), ("lift", "drone"),
    ("gpu", "gpu"), ("graphics", "gpu"), ("shader", "gpu"),
    ("cpu", "cpu"), ("processor", "cpu"), ("transistor", "cpu"),
    ("logic gate", "cpu"), ("binary", "cpu"), ("assembly", "cpu"),
    ("comput", "pc"), ("hardware", "pc"), ("motherboard", "pc"),
    ("operating system", "pc"), ("network", "pc"), ("software", "pc"),
    ("algorithm", "cpu"), ("program", "cpu"), ("code", "cpu"),
    ("reactor", "arc_reactor"), ("fusion", "arc_reactor"),
    ("fission", "atom"), ("nuclear", "atom"),
    ("molecul", "molecule"), ("bond", "molecule"), ("chemi", "molecule"),
    ("reaction", "molecule"), ("acid", "molecule"), ("organic", "molecule"),
)

# 3D-model ids the hologram viewer can load directly (everything else is treated
# as a chemical name and resolved by molsim/PubChem).
_LIBRARY_IDS = {
    "pc", "gpu", "cpu", "engine", "rocket", "solar_system", "heart", "brain",
    "atom", "dna", "molecule", "drone", "arc_reactor", "turbine", "ironman",
}


class Teaching:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        # Multiplier on every inter-beat pause. Tests set it to 0 to run the
        # whole lesson instantly; nothing else should touch it.
        self.pace = 1.0
        self._spoke = asyncio.Event()
        self.pending_check: dict | None = None
        try:
            self.bus.subscribe("teach.request", self.on_request)
            self.bus.subscribe("voice.speaking_end", self._on_speaking_end)
        except Exception:
            log.exception("teaching failed to subscribe to teach.request")

    # ------------------------------------------------------------------ bus in

    async def on_request(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        subject = str(data.get("topic", "")).strip()
        if not subject:
            return
        try:
            depth = int(data.get("depth", 2))
        except (TypeError, ValueError):
            depth = 2
        depth = min(3, max(1, depth))
        try:
            await self._teach(subject, depth, simpler=bool(data.get("simpler")))
        except Exception:
            log.exception("teach failed for %r", subject)

    # ------------------------------------------------------------------ core

    async def _teach(self, subject: str, depth: int, simpler: bool = False) -> None:
        lesson = await self._lesson(subject, depth, simpler)

        # PROJECT FIRST. The visual is up before the talking starts, so the
        # student has the thing in front of them while it is being explained
        # rather than after. This is never skipped — see _show_visuals.
        await self._show_visuals(lesson.get("visuals"), subject)

        # Then teach in BEATS: write something, say something, pause. The board
        # grows under the narration the way a teacher fills one as they go. The
        # old path drew the entire finished board in one publish and spoke one
        # summary line over it, which is a handout, not a lesson.
        for beat in self._beats(lesson, subject):
            if beat.get("ops"):
                await self._draw(beat["ops"])
            say = beat.get("say", "").strip()
            if say:
                await self._say_and_wait(say)

        # Finally: check they actually got it. A lesson that ends with "any
        # questions?" teaches nothing — the student has to produce the idea.
        check = str(lesson.get("check", "")).strip()
        if check:
            answer = str(lesson.get("check_answer", "")).strip()
            self.pending_check = {"topic": subject, "question": check,
                                  "answer": answer}
            await self._say_and_wait(check)
            # The question outlives the lesson. Filing it as a card means the
            # thing he was just taught comes back a day later and is graded for
            # real by study.py, instead of the check being a rhetorical flourish
            # that nobody ever marks.
            if self.memory and answer:
                try:
                    self.memory.card_add(subject, check, answer, source="teach")
                except Exception:
                    log.exception("could not file the check question as a card")
            await self.bus.publish("teach.check", self.pending_check)

        if self.memory:
            try:
                self.memory.study_log_add(subject, "covered", "taught on whiteboard")
            except Exception:
                log.exception("study_log_add failed in teaching")

    # ------------------------------------------------------------- visuals

    @staticmethod
    def _visual_fallback(subject: str) -> str:
        """Something to look at, derived from the subject, when the model gave
        us nothing. Longest hint wins so "solar system" beats "system"."""
        low = f" {subject.lower()} "
        best = chosen = ""
        for needle, model in _VISUAL_HINTS:
            if needle in low and len(needle) > len(best):
                best, chosen = needle, model
        return chosen

    async def _show_visuals(self, visuals, subject: str = "") -> None:
        """Project up to 4 holograms for the lesson. Library ids load the 3D
        model; everything else is treated as a chemical and rendered by molsim.

        A lesson ALWAYS gets a visual. If the model returned none, the subject
        is matched against the model library, and failing that it is handed to
        molsim — which resolves real names via PubChem and degrades quietly if
        the subject is not a chemical.
        """
        names = [str(v).strip() for v in (visuals or []) if str(v).strip()] \
            if isinstance(visuals, list) else []
        if not names and subject:
            # Real substances named in the topic beat the hint map, which can
            # only offer the generic `molecule` model. A lesson on why salt
            # dissolves in water should show salt and water, not a stock
            # caffeine molecule captioned "chemistry".
            try:
                from . import explain

                names = explain.species_in(subject)
            except Exception:
                log.exception("species lookup failed")
                names = []
        if not names and subject:
            hint = self._visual_fallback(subject)
            names = [hint] if hint else [subject]

        chems = []
        for name in names[:4]:
            key = name.lower().replace(" ", "_")
            if key not in _LIBRARY_IDS:
                # The model asks for the thing, not the asset id — "jet engine",
                # "human heart", "a CPU die". Try the hint map before handing it
                # to the molecule renderer, which can only answer for real
                # chemicals and otherwise says "I couldn't build a structure for
                # that, sir" — an apology in place of the visual.
                key = self._visual_fallback(name) or key
            if key in _LIBRARY_IDS:
                await self.bus.publish("hologram.load", {"object": key, "source": "teach"})
            else:
                chems.append(name)
        if chems:
            # molecule.request renders several real structures side by side.
            # QUIETLY: asked to show a molecule, announcing it is the answer,
            # but inside a lesson "Here is the molecular structure of water,
            # sir" lands between the hook and the analogy and breaks the one
            # thing a lesson depends on — the thread. The narration that
            # follows introduces it properly.
            await self.bus.publish("molecule.request",
                                   {"names": chems, "quiet": True})

    # ------------------------------------------------------------------ LLM

    @staticmethod
    def _brief(subject: str, simpler: bool) -> str:
        """The lesson prompt for THIS subject.

        The base prompt teaches well in general and still loses people on
        chemistry, because chemistry's working vocabulary reads as elementary
        from the inside — `ion`, `mole` and `polar` feel like plain words to a
        model in a way they are not to a student. server/explain.py holds the
        subject briefs; they are appended rather than replacing anything, so a
        subject with no profile is taught exactly as before.
        """
        parts = [_SYSTEM]
        try:
            from . import explain

            parts.extend(explain.notes(subject))
            if simpler:
                parts.append(explain.SIMPLER_NOTE)
        except Exception:
            log.exception("could not load the explain brief")
        return "\n\n".join(parts)

    async def _lesson(self, subject: str, depth: int,
                      simpler: bool = False) -> dict:
        raw = ""
        if self.router:
            messages = [
                {"role": "system", "content": self._brief(subject, simpler)},
                {"role": "user", "content": f"Teach this topic: {subject}"},
            ]
            path = "deep" if depth >= 3 else "fast"
            try:
                result = await self.router.generate(messages, path=path)
                raw = result[0] if isinstance(result, (tuple, list)) else result
                raw = str(raw or "")
            except Exception:
                log.exception("router.generate failed in teaching")
                raw = ""
        lesson = self._parse(raw)
        return lesson if lesson else self._fallback(subject)

    @staticmethod
    def _extract_json(raw: str):
        """Return the first balanced {...} object parsed from raw, or None."""
        if not raw:
            return None
        start = raw.find("{")
        if start < 0:
            return None
        depth = 0
        in_str = False
        esc = False
        for i in range(start, len(raw)):
            ch = raw[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    blob = raw[start : i + 1]
                    try:
                        return json.loads(blob)
                    except (ValueError, TypeError):
                        return None
        return None

    def _parse(self, raw: str) -> dict | None:
        obj = self._extract_json(raw)
        if not isinstance(obj, dict):
            return None

        def s(v, cap=120):
            return (str(v) if v is not None else "").strip()[:cap]

        title = s(obj.get("title"), 60)
        intro = s(obj.get("intro"), 300)

        concepts: list[dict] = []
        for c in obj.get("key_concepts") or []:
            if not isinstance(c, dict):
                continue
            term = s(c.get("term"), 40)
            definition = s(c.get("definition"), 130)
            if term:
                concepts.append({"term": term, "definition": definition,
                                 "say": s(c.get("say"), 400)})
            if len(concepts) >= MAX_CONCEPTS:
                break

        takeaways: list[str] = []
        for t in obj.get("takeaways") or []:
            tt = s(t, 110)
            if tt:
                takeaways.append(tt)
            if len(takeaways) >= MAX_TAKEAWAYS:
                break

        steps: list[str] = []
        for st in obj.get("steps") or []:
            ss = s(st, 90)
            if ss:
                steps.append(ss)
            if len(steps) >= MAX_STEPS:
                break

        diagram = self._parse_diagram(obj.get("diagram"))

        # Require at least something teachable; otherwise fall back.
        if not (concepts or takeaways or diagram.get("nodes")):
            return None
        visuals: list[str] = []
        for v in obj.get("visuals") or []:
            vv = s(v, 40)
            if vv:
                visuals.append(vv)
            if len(visuals) >= 4:
                break

        return {
            "title": title,
            "intro": intro,
            "analogy": s(obj.get("analogy"), 200),
            "key_concepts": concepts,
            "takeaways": takeaways,
            "steps": steps,
            "diagram": diagram,
            "visuals": visuals,
            "check": s(obj.get("check"), 240),
            "check_answer": s(obj.get("check_answer"), 300),
        }

    def _parse_diagram(self, raw) -> dict:
        if not isinstance(raw, dict):
            return {"type": "concept_map", "center": "", "nodes": [], "edges": []}

        def s(v, cap=60):
            return (str(v) if v is not None else "").strip()[:cap]

        dtype = s(raw.get("type"), 20).lower()
        if dtype not in ("concept_map", "flow", "timeline", "labeled"):
            dtype = "concept_map"

        nodes: list[dict] = []
        ids: set[str] = set()
        for n in raw.get("nodes") or []:
            if not isinstance(n, dict):
                continue
            nid = s(n.get("id"), 40)
            label = s(n.get("label") or n.get("text"), 40)
            if not nid:
                nid = label
            if not nid or nid in ids:
                continue
            ids.add(nid)
            nodes.append({"id": nid, "label": label or nid})
            if len(nodes) >= MAX_NODES:
                break

        edges: list[dict] = []
        for e in raw.get("edges") or []:
            if not isinstance(e, dict):
                continue
            fr = s(e.get("from"), 40)
            to = s(e.get("to"), 40)
            if fr in ids and to in ids and fr != to:
                edge = {"from": fr, "to": to}
                lbl = s(e.get("label"), 30)
                if lbl:
                    edge["label"] = lbl
                edges.append(edge)
            if len(edges) >= MAX_EDGES:
                break

        return {
            "type": dtype,
            "center": s(raw.get("center"), 40),
            "nodes": nodes,
            "edges": edges,
        }

    @staticmethod
    def _fallback(subject: str) -> dict:
        """A minimal, always-valid lesson so the board is never blank."""
        sub = subject.strip()[:60] or "the topic"
        return {
            "title": sub[:40],
            "intro": f"My reasoning core is offline, sir, but here is the shape of {sub}.",
            "analogy": "",
            "key_concepts": [
                {
                    "term": "Definition",
                    "definition": f"The core idea behind {sub}.",
                    "say": f"Start with what {sub} actually is, sir.",
                },
                {
                    "term": "Why it matters",
                    "definition": f"Where {sub} is used in practice.",
                    "say": "Then where you would actually meet it.",
                },
            ],
            "check": f"In your own words, sir — what is {sub} for?",
            "check_answer": "",
            "visuals": [],
            "takeaways": [
                f"{sub} rests on a few core principles.",
                "Understand the parts, then how they connect.",
            ],
            "steps": [],
            "diagram": {
                "type": "concept_map",
                "center": sub[:24],
                "nodes": [
                    {"id": "core", "label": sub[:20]},
                    {"id": "parts", "label": "Parts"},
                    {"id": "uses", "label": "Uses"},
                ],
                "edges": [
                    {"from": "core", "to": "parts"},
                    {"from": "core", "to": "uses"},
                ],
            },
        }

    # ------------------------------------------------------------------ layout

    def _build_ops(self, lesson: dict) -> list[dict]:
        """Translate a lesson into an ordered whiteboard op stream.

        Layout (0-100 virtual space):
          * title band at the very top (op:"title")
          * LEFT COLUMN  (x ~ 4..48): KEY CONCEPTS section + a concept box each
          * RIGHT COLUMN (x ~ 52..96): TAKEAWAYS checklist (+ optional STEPS)
          * DIAGRAM occupies the lower band (y ~ 58..96) across the full width
        Everything is spaced so boxes and text never overlap.
        """
        ops: list[dict] = [{"op": "clear"}]

        title = lesson.get("title") or "LESSON"
        ops.append({"op": "title", "text": str(title).upper()[:60]})

        analogy = str(lesson.get("analogy", "")).strip()
        if analogy:
            ops.append({"op": "text", "x": 6, "y": 6, "text": analogy[:200],
                        "size": 13})
        head = 12 if analogy else 8      # both columns start below the analogy

        concepts = lesson.get("key_concepts") or []
        takeaways = lesson.get("takeaways") or []
        steps = lesson.get("steps") or []
        diagram = lesson.get("diagram") or {}
        nodes = diagram.get("nodes") or []

        # Reserve the lower band for the diagram only if there is one.
        has_diagram = bool(nodes)
        text_bottom = 58 if has_diagram else 94

        # ---- COLUMNS ----
        # KEY CONCEPTS, STEPS and TAKEAWAYS each get their OWN column. Sharing
        # one column meant the row pitch had to shrink to fit both lists, and at
        # eleven rows in forty units of height the TAKEAWAYS header printed on
        # top of the last step. Three narrow columns beat two crowded ones: each
        # list gets the full height, so the pitch stays legible.
        columns: list[tuple[str, list[dict]]] = []
        if concepts:
            # A concept BOX is two lines tall. Past four of them the column
            # cannot give each one enough clearance and the boxes grow into each
            # other. Rather than drop concepts — the board must never silently
            # lose content — they degrade to one-line rows that still carry the
            # term AND the definition.
            boxed = len(concepts) <= CONCEPT_BOX_LIMIT
            columns.append(("KEY CONCEPTS", [
                {"op": "concept",
                 "term": str(c.get("term", ""))[:40],
                 "def": str(c.get("definition", ""))[:130]}
                if boxed else
                {"op": "bullet", "check": False,
                 "term": str(c.get("term", ""))[:40],
                 "text": f"{str(c.get('term', ''))[:40]} — "
                         f"{str(c.get('definition', ''))[:110]}"}
                for c in concepts
            ]))
        if steps:
            columns.append(("STEPS", [
                {"op": "bullet", "text": f"{i + 1}. {str(st)[:90]}", "check": False}
                for i, st in enumerate(steps)
            ]))
        if takeaways:
            columns.append(("TAKEAWAYS", [
                {"op": "bullet", "text": str(t)[:110], "check": True}
                for t in takeaways
            ]))

        if columns:
            # Widths are WEIGHTED, not equal. A concept box holds a term and a
            # definition; at an even third of the board the definition wrapped
            # to three lines and each box grew into the one below it. Giving
            # that column the extra width buys the height back.
            # Concepts carry a term AND a definition on every row, boxed or
            # not, so that column is always the widest — otherwise the
            # definitions trim away to nothing.
            weights = [1.7 if _h == "KEY CONCEPTS" else 1.0
                       for _h, items in columns]
            gutter = 4
            usable = 92 - gutter * (len(columns) - 1)
            total_w = sum(weights)
            top = head + 6
            span = max(6.0, text_bottom - top - 2)

            x = 4.0
            for (header, items), weight in zip(columns, weights):
                width = usable * weight / total_w
                ops.append({"op": "section", "x": round(x, 2), "y": head,
                            "text": header})
                # Pitch has to know about WRAPPING. Spacing rows evenly by count
                # alone put a two-line step 6.3 units below the one above it,
                # which is less than two lines tall — so the columns read fine
                # for short text and printed over themselves for long text. Room
                # is budgeted per row from how many lines that row will occupy,
                # and text is trimmed to the budget rather than allowed to spill.
                lines_each = max(1, int(span / max(1, len(items)) // LINE_UNITS))
                cap = max(24, int(lines_each * width * CHARS_PER_UNIT))
                pitch = min(12.0, span / max(1, len(items)))
                for i, item in enumerate(items):
                    item = dict(item)
                    if item["op"] == "concept":
                        item["def"] = _trim(item["def"],
                                            max(20, cap - len(item["term"])))
                    else:
                        item["text"] = _trim(item["text"], cap)
                    ops.append({**item, "x": round(x, 2),
                                "y": round(top + pitch * i, 2),
                                "w": round(width, 2)})
                x += width + gutter

        # ---- DIAGRAM (lower band) ----
        if has_diagram:
            ops.extend(self._diagram_ops(diagram, y0=68, y1=97))

        return ops

    # --------------------------------------------------------------- beats

    def _beats(self, lesson: dict, subject: str = "") -> list[dict]:
        """Split the finished board into an ordered [{ops, say}] lesson.

        The layout still comes from _build_ops — the positions are computed for
        the whole board at once, so nothing collides — but the ops are handed
        out a few at a time with the narration that belongs to each group. That
        is the difference between watching a teacher work and being handed a
        completed sheet.
        """
        ops = self._build_ops(lesson)
        concepts = lesson.get("key_concepts") or []
        steps = lesson.get("steps") or []
        # term -> the spoken teaching line for that concept
        say_for = {
            str(c.get("term", "")).strip(): str(c.get("say", "")).strip()
            for c in concepts if isinstance(c, dict)
        }

        beats: list[dict] = []
        pending: list[dict] = []      # section headers wait for what they head
        step_i = 0

        def narrate(group: list[dict]) -> str:
            """What to say over a group that has no line of its own."""
            kinds = {o.get("op") for o in group}
            if "node" in kinds:
                return "And that is how they connect, sir."
            if "bullet" in kinds:
                return "Those are the ones to hold on to, sir."
            return ""

        def flush(say: str = "") -> None:
            nonlocal pending
            if pending or say:
                beats.append({"ops": pending, "say": say})
                pending = []

        for op in ops:
            kind = op.get("op")
            # A new section heading starts a new part of the board. Without this
            # the takeaway list and the whole diagram piled up and landed in one
            # publish at the end — the exact handout the beats exist to avoid.
            if kind == "section" and pending:
                flush(narrate(pending))
            pending.append(op)

            if kind == "title":
                # Beat 1: the board has a title, JARVIS gives the hook.
                intro = str(lesson.get("intro", "")).strip() or \
                    f"Let me walk you through {subject or 'this'}, sir."
                flush(intro)
            elif kind == "text":
                # The analogy, written up. Said on its own so it lands.
                flush(str(lesson.get("analogy", "")).strip())
            elif kind == "concept":
                term = str(op.get("term", "")).strip()
                flush(say_for.get(term) or str(op.get("def", "")).strip())
            elif kind == "bullet":
                text = str(op.get("text", ""))
                term = str(op.get("term", "")).strip()
                if term:                              # a CONCEPT rendered as a row
                    flush(say_for.get(term) or text)
                elif re.match(r"^\d+\.", text):       # a STEP: walked one by one
                    said = steps[step_i] if step_i < len(steps) else ""
                    step_i += 1
                    flush(str(said))
                # takeaways accumulate and are spoken together, below

        # Whatever is left: the takeaway list or the diagram, whichever came last.
        if pending:
            flush(narrate(pending))
        return beats

    async def _say_and_wait(self, text: str) -> None:
        """Say one beat, then wait for it to finish before writing the next.

        Publishing every line at once makes the whole lesson arrive as a wall
        of text with the board already complete underneath it. Real TTS ends
        with voice.speaking_end; when there is no TTS that event never comes,
        so the word-count estimate is the backstop and also, conveniently, about
        how long the line takes to read.
        """
        self._spoke.clear()
        await self._speak(text, ack=False)
        if self.pace <= 0:
            return
        words = len(text.split())
        budget = min(MAX_BEAT_S, max(MIN_BEAT_S, words / WORDS_PER_S + 0.6))
        try:
            await asyncio.wait_for(self._spoke.wait(), timeout=budget * self.pace)
        except asyncio.TimeoutError:
            return          # no TTS, or it overran — the estimate stands in
        await asyncio.sleep(BEAT_GAP_S * self.pace)   # the pause after a point

    async def _on_speaking_end(self, topic: str, data) -> None:
        self._spoke.set()

    def _diagram_ops(self, diagram: dict, y0: float, y1: float) -> list[dict]:
        dtype = diagram.get("type", "concept_map")
        nodes = diagram.get("nodes") or []
        edges = diagram.get("edges") or []
        if not nodes:
            return []

        ops: list[dict] = [
            {"op": "section", "x": 4, "y": y0 - 3, "text": "DIAGRAM"}
        ]
        positioned = self._layout_diagram(dtype, diagram, nodes, y0, y1)
        for nid, (x, y, label) in positioned.items():
            shape = (
                "ellipse"
                if (dtype == "concept_map" and nid == diagram.get("_center_id"))
                else "box"
            )
            ops.append(
                {"op": "node", "id": nid, "x": x, "y": y, "text": label, "shape": shape}
            )
        for e in edges:
            fr, to = e.get("from"), e.get("to")
            if fr in positioned and to in positioned:
                arrow = {"op": "arrow", "from": fr, "to": to}
                if e.get("label"):
                    arrow["label"] = str(e["label"])[:30]
                ops.append(arrow)
        return ops

    @staticmethod
    def _layout_diagram(dtype: str, diagram: dict, nodes: list, y0: float, y1: float):
        """Position nodes in the lower band without overlap. Returns
        {id: (x, y, label)}."""
        import math

        mid = (y0 + y1) / 2
        pos: dict[str, tuple] = {}
        n = len(nodes)

        if dtype in ("flow", "timeline"):
            # Horizontal chain across the band.
            xs_lo, xs_hi = 10, 90
            for i, node in enumerate(nodes):
                x = xs_lo if n == 1 else xs_lo + (xs_hi - xs_lo) * i / (n - 1)
                pos[node["id"]] = (x, mid, node["label"])
            return pos

        if dtype == "labeled":
            # Two rows, left to right.
            per_row = max(1, (n + 1) // 2)
            for i, node in enumerate(nodes):
                row = i // per_row
                col = i % per_row
                x = 12 + (76 / max(1, per_row - 1 if per_row > 1 else 1)) * col
                y = y0 + 6 + (y1 - y0 - 12) * (row / max(1, 1))
                pos[node["id"]] = (min(92, x), min(y1 - 4, y), node["label"])
            return pos

        # concept_map — radial around a hub.
        center = diagram.get("center", "").strip().lower()
        center_id = None
        for node in nodes:
            if center and (
                node["label"].strip().lower() == center
                or node["id"].strip().lower() == center
            ):
                center_id = node["id"]
                break
        if center_id is None:
            center_id = nodes[0]["id"]
        diagram["_center_id"] = center_id

        cx, cy = 50, mid
        pos[center_id] = (cx, cy, next(nd["label"] for nd in nodes if nd["id"] == center_id))
        spokes = [nd for nd in nodes if nd["id"] != center_id]
        m = len(spokes)
        rx, ry = 34, (y1 - y0) / 2 - 4
        for i, node in enumerate(spokes):
            ang = (-90 + (360 / m) * i) * math.pi / 180 if m else 0
            x = cx + math.cos(ang) * rx
            y = cy + math.sin(ang) * ry
            pos[node["id"]] = (
                min(94, max(6, x)),
                min(y1 - 3, max(y0 + 3, y)),
                node["label"],
            )
        return pos

    # ------------------------------------------------------------------ bus out

    async def _draw(self, ops: list[dict]) -> None:
        try:
            await self.bus.publish("whiteboard.draw", {"ops": ops})
        except Exception:
            log.exception("whiteboard.draw publish failed")

    async def _speak(self, text: str, ack: bool = False) -> None:
        topic = "chat.ack" if ack else "chat.reply"
        payload = {"text": text}
        if not ack:
            payload.update({"speak": True, "tier": "tutor"})
        try:
            await self.bus.publish(topic, payload)
        except Exception:
            log.exception("teaching speak publish failed")
