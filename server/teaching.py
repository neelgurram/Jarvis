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

_SYSTEM = (
    "You are JARVIS preparing a lesson to TEACH on a whiteboard. Return STRICT "
    "JSON only — no prose, no markdown fences. The JSON object must have keys: "
    '"title" (short, <= 6 words), "intro" (1-2 spoken sentences introducing the '
    'topic, plain text), "key_concepts" (array of up to 6 objects each with '
    '"term" and "definition"; term <= 4 words, definition <= 14 words), '
    '"takeaways" (array of up to 6 short strings), "steps" (optional array of up '
    'to 6 short ordered strings for a process), and "diagram" (object with '
    '"type" one of "concept_map"|"flow"|"timeline"|"labeled", optional "center", '
    '"nodes" array of {"id","label"} where label <= 4 words, and "edges" array '
    'of {"from","to","label"?} referencing node ids). Keep every string tight — '
    "the board carries the detail, not long sentences. Output ONLY the JSON."
)


class Teaching:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        try:
            self.bus.subscribe("teach.request", self.on_request)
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
            await self._teach(subject, depth)
        except Exception:
            log.exception("teach failed for %r", subject)

    # ------------------------------------------------------------------ core

    async def _teach(self, subject: str, depth: int) -> None:
        lesson = await self._lesson(subject, depth)

        # 1) Speak the intro first — short; the board carries the detail.
        intro = str(lesson.get("intro", "")).strip() or (
            f"Let me walk you through {subject}, sir."
        )
        await self._speak(intro, ack=False)

        # 2) Build and publish the whiteboard op stream (progressive reveal).
        ops = self._build_ops(lesson)
        await self._draw(ops)

        # 3) A short spoken line as the concepts land (board carries the rest).
        concepts = lesson.get("key_concepts") or []
        if concepts:
            await self._speak(
                f"Key concepts are on the board, sir — {len(concepts)} of them.",
                ack=True,
            )

        if self.memory:
            try:
                self.memory.study_log_add(subject, "covered", "taught on whiteboard")
            except Exception:
                log.exception("study_log_add failed in teaching")

    # ------------------------------------------------------------------ LLM

    async def _lesson(self, subject: str, depth: int) -> dict:
        raw = ""
        if self.router:
            messages = [
                {"role": "system", "content": _SYSTEM},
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
                concepts.append({"term": term, "definition": definition})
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
        return {
            "title": title,
            "intro": intro,
            "key_concepts": concepts,
            "takeaways": takeaways,
            "steps": steps,
            "diagram": diagram,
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
            "key_concepts": [
                {
                    "term": "Definition",
                    "definition": f"The core idea behind {sub}.",
                },
                {
                    "term": "Why it matters",
                    "definition": f"Where {sub} is used in practice.",
                },
            ],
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

        concepts = lesson.get("key_concepts") or []
        takeaways = lesson.get("takeaways") or []
        steps = lesson.get("steps") or []
        diagram = lesson.get("diagram") or {}
        nodes = diagram.get("nodes") or []

        # Reserve the lower band for the diagram only if there is one.
        has_diagram = bool(nodes)
        text_bottom = 54 if has_diagram else 96

        # ---- LEFT COLUMN: KEY CONCEPTS ----
        if concepts:
            ops.append({"op": "section", "x": 4, "y": 8, "text": "KEY CONCEPTS"})
            n = len(concepts)
            top = 16
            span = max(0, text_bottom - top)
            gap = span / n if n else span
            for i, c in enumerate(concepts):
                y = top + gap * i
                ops.append(
                    {
                        "op": "concept",
                        "x": 4,
                        "y": min(text_bottom - 6, y),
                        "w": 42,
                        "term": str(c.get("term", ""))[:40],
                        "def": str(c.get("definition", ""))[:130],
                    }
                )

        # ---- RIGHT COLUMN: TAKEAWAYS (and optional STEPS) ----
        right_x = 52 if concepts else 6
        right_w = 44 if concepts else 88
        y_cursor = 8
        if takeaways:
            ops.append(
                {"op": "section", "x": right_x, "y": y_cursor, "text": "TAKEAWAYS"}
            )
            y_cursor += 8
            for t in takeaways:
                ops.append(
                    {
                        "op": "bullet",
                        "x": right_x,
                        "y": min(text_bottom - 4, y_cursor),
                        "w": right_w,
                        "text": str(t)[:110],
                        "check": True,
                    }
                )
                y_cursor += 7

        if steps and y_cursor < text_bottom - 12:
            ops.append(
                {"op": "section", "x": right_x, "y": y_cursor + 2, "text": "STEPS"}
            )
            y_cursor += 10
            for i, st in enumerate(steps):
                if y_cursor >= text_bottom - 4:
                    break
                ops.append(
                    {
                        "op": "bullet",
                        "x": right_x,
                        "y": y_cursor,
                        "w": right_w,
                        "text": f"{i + 1}. {str(st)[:90]}",
                        "check": False,
                    }
                )
                y_cursor += 7

        # ---- DIAGRAM (lower band) ----
        if has_diagram:
            ops.extend(self._diagram_ops(diagram, y0=60, y1=96))

        return ops

    def _diagram_ops(self, diagram: dict, y0: float, y1: float) -> list[dict]:
        dtype = diagram.get("type", "concept_map")
        nodes = diagram.get("nodes") or []
        edges = diagram.get("edges") or []
        if not nodes:
            return []

        ops: list[dict] = [
            {"op": "section", "x": 4, "y": y0 - 6, "text": "DIAGRAM"}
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
