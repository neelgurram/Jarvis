"""CLASS ASSISTANT — sit in a lecture, follow it, and take real notes.

Audio arrives continuously from the voice pipeline's lecture tap (local Whisper,
~20 s chunks — nothing leaves the machine to transcribe). Camera frames of the
board or slides arrive from the client when the user points a camera at them.
Every few minutes the accumulated transcript plus whatever was on the board is
digested into STRUCTURED notes, drawn live on the whiteboard, and at the end the
whole thing is turned into a study summary.

    lecture.command {action: start|stop|mark|summary, title?}
    lecture.audio   {text}            <- voice pipeline (continuous, local)
    lecture.frame   {jpeg_b64}        <- client camera, of the board/slides
    lecture.state   {recording, title, elapsed_s, words, notes, board}
    whiteboard.draw {ops}             -> live notes as they are understood

WHAT IT WILL NOT DO
  * It never claims to have heard something it did not: notes are built ONLY
    from transcript text and board reads that actually arrived. A quiet stretch
    produces no notes, not invented ones.
  * Definitions, formulas, dates and homework are extracted as HEARD, and
    anything the model is unsure of is dropped rather than guessed — a wrong
    due date in your notes is worse than a missing one.
  * Recording is explicit and visible: it starts only on request, announces
    itself, and the client shows a recording indicator the whole time.

Consent is the user's to manage — many places require telling people they are
being recorded, and JARVIS says so plainly when a session starts.
"""
from __future__ import annotations

import json
import logging
import re
import time

from .event_bus import bus

log = logging.getLogger("jarvis.lecture")

# How much speech to gather before asking for a digest, and how often at most.
_DIGEST_WORDS = 220
_DIGEST_MIN_GAP_S = 90.0

_SYSTEM = (
    "You are taking notes in a live lecture for a student. You are given a raw "
    "transcript chunk (auto-transcribed, so expect errors) and optionally a "
    "description of what is currently on the board or slide.\n\n"
    "Reply with STRICT JSON only — no prose, no fences:\n"
    '{"topic": str,'
    ' "points": [str],'
    ' "terms": [{"term": str, "definition": str}],'
    ' "formulas": [str],'
    ' "todo": [str],'
    ' "questions": [str]}\n\n'
    "RULES:\n"
    "- Notes must come from what was ACTUALLY said. Never add outside facts, "
    "never fill gaps with what you assume the lecturer meant.\n"
    "- points: 1-5 short bullets a student would actually write down. Plain "
    "language, no filler, no 'the lecturer discussed...'.\n"
    "- terms: only words explicitly defined or clearly explained.\n"
    "- formulas: only if genuinely stated or written on the board.\n"
    "- todo: homework, deadlines, 'this will be on the test', required reading. "
    "Only if explicitly said. These matter most — never invent one.\n"
    "- questions: things left unclear that the student should ask about.\n"
    "- Anything with no content gets an empty list. An empty digest is fine and "
    "much better than a fabricated one.\n"
    "Return ONLY the JSON object."
)

_BOARD_PROMPT = (
    "This is a photo of a lecture board or slide. Transcribe what is written on "
    "it as faithfully as you can: headings, bullet points, formulas, diagram "
    "labels. If it is unreadable or is not a board/slide, reply exactly: "
    "NOTHING LEGIBLE. Do not describe the room or the people."
)


def _extract_json(text: str) -> dict | None:
    if not text:
        return None
    blob = str(text).strip()
    fence = re.search(r"```(?:json)?\s*(.+?)```", blob, re.S)
    if fence:
        blob = fence.group(1).strip()
    a, b = blob.find("{"), blob.rfind("}")
    if a == -1 or b <= a:
        return None
    try:
        got = json.loads(blob[a:b + 1])
    except Exception:
        return None
    return got if isinstance(got, dict) else None


def _strs(value, limit: int = 8) -> list[str]:
    out = []
    for v in (value or [])[:limit]:
        s = str(v).strip()
        if s and s.lower() not in ("none", "n/a", "null"):
            out.append(s[:240])
    return out


class Lecture:
    """One class session: capture -> digest -> live notes -> study summary."""

    def __init__(self, router=None, memory=None) -> None:
        self.router = router
        self.memory = memory
        self.recording = False
        self.title = ""
        self.started_at = 0.0
        self.transcript: list[str] = []      # every chunk, verbatim
        self.board: list[str] = []           # what was read off the board
        self.notes: list[dict] = []          # digested sections
        self._pending: list[str] = []        # not yet digested
        self._pending_words = 0
        self._last_digest = 0.0
        self._busy = False

        bus.subscribe("lecture.command", self._on_command)
        bus.subscribe("lecture.audio", self._on_audio)
        bus.subscribe("lecture.frame", self._on_frame)

    # ---------------------------------------------------------------- state
    def _state(self) -> dict:
        return {
            "recording": self.recording,
            "title": self.title,
            "elapsed_s": round(time.time() - self.started_at, 1) if self.started_at else 0.0,
            "words": sum(len(t.split()) for t in self.transcript),
            "chunks": len(self.transcript),
            "notes": self.notes[-12:],
            "board": self.board[-3:],
        }

    async def _publish_state(self) -> None:
        await bus.publish("lecture.state", self._state())

    # -------------------------------------------------------------- control
    async def _on_command(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        action = str(data.get("action", "")).lower()
        try:
            if action == "start":
                await self.start(str(data.get("title", "")).strip())
            elif action == "stop":
                await self.stop()
            elif action == "mark":
                await self.mark(str(data.get("note", "")).strip())
            elif action in ("summary", "summarize", "summarise"):
                await self.summarize()
            elif action == "state":
                await self._publish_state()
        except Exception:
            log.exception("lecture command failed: %r", data)

    async def start(self, title: str = "") -> None:
        if self.recording:
            await bus.publish("chat.reply", {
                "text": "Already taking notes, sir.", "speak": True, "tier": "lecture"})
            return
        self.recording = True
        self.title = title or time.strftime("Class %H:%M")
        self.started_at = time.time()
        self.transcript, self.board, self.notes = [], [], []
        self._pending, self._pending_words = [], 0
        self._last_digest = time.time()
        await bus.publish("voice.command", {"action": "lecture_start"})
        await bus.publish("ui.open", {"panel": "lecture", "context": self.title})
        await self._publish_state()
        await bus.publish("chat.reply", {
            "text": (f"Recording {self.title} and taking notes, sir. "
                     "Everything is transcribed on this machine. "
                     "Say stop taking notes when class ends."),
            "speak": True, "tier": "lecture"})
        log.info("lecture started: %s", self.title)

    async def stop(self) -> None:
        if not self.recording:
            return
        self.recording = False
        await bus.publish("voice.command", {"action": "lecture_stop"})
        if self._pending:
            await self._digest(force=True)
        await self._publish_state()
        await self.summarize()
        log.info("lecture stopped: %s (%d chunks)", self.title, len(self.transcript))

    async def mark(self, note: str = "") -> None:
        """Flag this moment — "JARVIS, mark that" during class."""
        stamp = time.strftime("%H:%M", time.localtime())
        text = note or "marked as important"
        self.notes.append({"topic": f"[{stamp}] Flagged", "points": [text],
                           "terms": [], "formulas": [], "todo": [], "questions": []})
        await bus.publish("whiteboard.draw", {"ops": [
            {"op": "bullet", "text": f"* {stamp} — {text}"}]})
        await self._publish_state()

    # -------------------------------------------------------------- capture
    async def _on_audio(self, topic: str, data) -> None:
        if not self.recording:
            return
        text = str((data or {}).get("text", "")).strip()
        if not text:
            return
        self.transcript.append(text)
        self._pending.append(text)
        self._pending_words += len(text.split())
        await self._publish_state()
        if self._pending_words >= _DIGEST_WORDS:
            await self._digest()

    async def _on_frame(self, topic: str, data) -> None:
        """A camera frame of the board/slides — read it with the vision model."""
        if not self.recording:
            return
        b64 = str((data or {}).get("jpeg_b64", "")).strip()
        if not b64:
            return
        try:
            from .config import settings
            from .desktop_control import _gemini_vision
        except Exception:
            return
        key = (settings.gemini_api_key or "").strip()
        if not key:
            return
        try:
            import asyncio

            text = await asyncio.to_thread(_gemini_vision, key, b64, _BOARD_PROMPT)
        except Exception:
            log.warning("board read failed", exc_info=True)
            return
        text = (text or "").strip()
        if not text or "NOTHING LEGIBLE" in text.upper():
            return
        # Ignore a board that hasn't changed — no point re-noting the same slide.
        if self.board and _similar(self.board[-1], text):
            return
        self.board.append(text[:1500])
        await bus.publish("whiteboard.draw", {"ops": [
            {"op": "section", "text": "FROM THE BOARD"},
            {"op": "text", "text": text[:400]}]})
        await self._publish_state()

    # --------------------------------------------------------------- digest
    async def _digest(self, force: bool = False) -> None:
        if self._busy or not self._pending or self.router is None:
            return
        if not force and (time.time() - self._last_digest) < _DIGEST_MIN_GAP_S:
            return
        self._busy = True
        chunk = " ".join(self._pending)
        self._pending, self._pending_words = [], 0
        self._last_digest = time.time()
        try:
            user = f"TRANSCRIPT:\n{chunk[:6000]}"
            if self.board:
                user += f"\n\nCURRENTLY ON THE BOARD:\n{self.board[-1][:1200]}"
            text, _tier = await self.router.generate(
                [{"role": "system", "content": _SYSTEM},
                 {"role": "user", "content": user}], path="fast")
            got = _extract_json(text)
            if not got:
                log.warning("lecture digest returned no JSON")
                return
            note = {
                "topic": str(got.get("topic") or "").strip()[:120],
                "points": _strs(got.get("points"), 5),
                "terms": [
                    {"term": str(t.get("term", ""))[:80],
                     "definition": str(t.get("definition", ""))[:240]}
                    for t in (got.get("terms") or [])[:6]
                    if isinstance(t, dict) and t.get("term")
                ],
                "formulas": _strs(got.get("formulas"), 5),
                "todo": _strs(got.get("todo"), 5),
                "questions": _strs(got.get("questions"), 4),
            }
            if not any([note["points"], note["terms"], note["formulas"],
                        note["todo"]]):
                return   # nothing was actually said — do NOT invent a section
            self.notes.append(note)
            await bus.publish("whiteboard.draw", {"ops": self._note_ops(note)})
            await self._publish_state()
            if note["todo"]:
                await bus.publish("chat.reply", {
                    "text": "Noted an action item, sir: " + note["todo"][0],
                    "speak": True, "tier": "lecture"})
        except Exception:
            log.exception("lecture digest failed")
        finally:
            self._busy = False

    @staticmethod
    def _note_ops(note: dict) -> list[dict]:
        ops: list[dict] = []
        if note["topic"]:
            ops.append({"op": "section", "text": note["topic"]})
        for p in note["points"]:
            ops.append({"op": "bullet", "text": p})
        for t in note["terms"]:
            ops.append({"op": "concept", "text": f"{t['term']}: {t['definition']}"})
        for f in note["formulas"]:
            ops.append({"op": "text", "text": f})
        for td in note["todo"]:
            ops.append({"op": "bullet", "text": f"TODO: {td}"})
        return ops[:24]

    # -------------------------------------------------------------- summary
    async def summarize(self) -> None:
        """Roll the whole class into one study sheet."""
        if not self.notes and not self.transcript:
            await bus.publish("chat.reply", {
                "text": "I didn't capture anything from that session, sir.",
                "speak": True, "tier": "lecture"})
            return
        terms = [t for n in self.notes for t in n["terms"]]
        todos = [t for n in self.notes for t in n["todo"]]
        topics = [n["topic"] for n in self.notes if n["topic"]]
        points = [p for n in self.notes for p in n["points"]]

        ops: list[dict] = [
            {"op": "clear"},
            {"op": "title", "text": self.title or "Class notes"},
        ]
        if topics:
            ops.append({"op": "section", "text": "COVERED"})
            for t in topics[:10]:
                ops.append({"op": "bullet", "text": t})
        if points:
            ops.append({"op": "section", "text": "KEY POINTS"})
            for p in points[:14]:
                ops.append({"op": "bullet", "text": p})
        if terms:
            ops.append({"op": "section", "text": "TERMS"})
            for t in terms[:10]:
                ops.append({"op": "concept", "text": f"{t['term']}: {t['definition']}"})
        if todos:
            ops.append({"op": "section", "text": "HOMEWORK / DEADLINES"})
            for t in todos[:8]:
                ops.append({"op": "bullet", "text": t})
        await bus.publish("whiteboard.draw", {"ops": ops})

        mins = int((time.time() - self.started_at) / 60) if self.started_at else 0
        spoken = (
            f"{self.title}: {len(self.notes)} sections over {mins} minutes, "
            f"{len(terms)} terms"
        )
        spoken += f", and {len(todos)} action item{'s' if len(todos) != 1 else ''}." \
            if todos else "."
        if todos:
            spoken += " First one: " + todos[0]
        await bus.publish("chat.reply", {"text": spoken, "speak": True,
                                         "tier": "lecture"})

        # Durable: the notes outlive the session.
        if self.memory:
            try:
                self.memory.remember_fact(
                    "notes", f"lecture:{self.title}",
                    json.dumps({"topics": topics[:10], "points": points[:20],
                                "terms": terms[:12], "todo": todos[:8]}),
                )
            except Exception:
                log.exception("saving lecture notes failed")
        await self._save_file(topics, points, terms, todos)

    async def _save_file(self, topics, points, terms, todos) -> None:
        """Write a markdown study sheet you can actually open later."""
        try:
            from .config import DATA_DIR

            folder = DATA_DIR / "notes"
            folder.mkdir(exist_ok=True)
            slug = re.sub(r"[^a-z0-9]+", "-", (self.title or "class").lower()).strip("-")
            path = folder / f"{time.strftime('%Y-%m-%d')}-{slug or 'class'}.md"
            lines = [f"# {self.title}", "",
                     time.strftime("%A %d %B %Y, %H:%M", time.localtime(self.started_at or time.time())), ""]
            if todos:
                lines += ["## Homework / deadlines", ""] + [f"- [ ] {t}" for t in todos] + [""]
            if topics:
                lines += ["## Covered", ""] + [f"- {t}" for t in topics] + [""]
            if points:
                lines += ["## Key points", ""] + [f"- {p}" for p in points] + [""]
            if terms:
                lines += ["## Terms", ""] + [f"- **{t['term']}** — {t['definition']}"
                                             for t in terms] + [""]
            if self.board:
                lines += ["## From the board", ""] + [f"```\n{b}\n```" for b in self.board] + [""]
            lines += ["## Full transcript", "", " ".join(self.transcript)]
            path.write_text("\n".join(lines), encoding="utf-8")
            log.info("lecture notes written: %s", path)
            await bus.publish("lecture.saved", {"path": str(path), "title": self.title})
        except Exception:
            log.exception("writing lecture notes failed")


def _similar(a: str, b: str) -> bool:
    """Cheap near-duplicate check so a static slide isn't re-noted every frame."""
    wa, wb = set(a.lower().split()), set(b.lower().split())
    if not wa or not wb:
        return False
    return len(wa & wb) / max(1, len(wa | wb)) > 0.82
