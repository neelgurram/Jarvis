"""STUDY — retrieval practice and spaced review, not re-reading.

The two best-evidenced study techniques are retrieval practice (make yourself
recall it) and spaced repetition (review just as it starts to fade). Re-reading
notes and highlighting — the things students actually do — are close to the
worst. So this does not re-explain: it ASKS, marks the answer, and schedules the
next sighting from how it went.

    study.command {action: review|answer|make|stats|skip, ...}
    study.state   {due, remaining, card, stats}

Cards come from three places, all of them things the user already produced:
  * a lecture the class assistant recorded (server/lecture.py)
  * a lesson JARVIS taught (server/teaching.py)
  * "quiz me on X" for anything else

HONESTY: grading is generous about wording and strict about substance — a right
idea in the wrong words is right, a confident wrong answer is wrong and gets
said so. Marking a wrong answer correct is the one failure that makes the whole
method worthless, because the card then leaves the rotation.
"""
from __future__ import annotations

import json
import logging
import re
import time

from .event_bus import bus

log = logging.getLogger("jarvis.study")

_MAKE_SYSTEM = (
    "You write flashcards for retrieval practice. Given source material, write "
    "questions that force the student to RECALL, not recognise.\n\n"
    "Reply with STRICT JSON only:\n"
    '{"cards": [{"q": str, "a": str}]}\n\n'
    "RULES:\n"
    "- 4 to 10 cards. One idea per card.\n"
    "- Ask for the THING, not about the material: 'What does ATP do in a cell?' "
    "not 'What did the lecture say about ATP?'.\n"
    "- The answer must be short enough to say out loud — one or two sentences.\n"
    "- Prefer why/how over what, wherever the source supports it: understanding "
    "beats recall of a label.\n"
    "- Only use what is IN the source. Never add outside facts.\n"
    "- No true/false and no multiple choice: they let you guess.\n"
    "Return ONLY the JSON object."
)

_GRADE_SYSTEM = (
    "You are marking a spoken answer against a reference answer.\n\n"
    "Reply with STRICT JSON only:\n"
    '{"correct": true|false, "missing": str, "note": str}\n\n'
    "RULES:\n"
    "- Judge SUBSTANCE, not wording. Different words for the right idea is "
    "CORRECT. Synonyms, paraphrase and partial phrasing are all fine.\n"
    "- If the core idea is missing or wrong, it is INCORRECT — say so plainly. "
    "Marking a wrong answer correct removes the card from rotation and defeats "
    "the whole method.\n"
    "- 'missing': the one thing they left out, in a few words. Empty if nothing.\n"
    "- 'note': one short sentence of teaching, only if it helps. No praise.\n"
    "Return ONLY the JSON object."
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


class Study:
    """Review sessions over the spaced-repetition deck."""

    def __init__(self, memory=None, router=None) -> None:
        self.memory = memory
        self.router = router
        self.queue: list[dict] = []
        self.current: dict | None = None
        self.session = {"asked": 0, "right": 0}
        bus.subscribe("study.command", self._on_command)
        bus.subscribe("lecture.saved", self._on_lecture_saved)

    # ---------------------------------------------------------------- state
    async def _publish(self) -> None:
        stats = self.memory.card_stats() if self.memory else {}
        await bus.publish("study.state", {
            "card": {"question": self.current["question"], "topic": self.current["topic"]}
            if self.current else None,
            "remaining": len(self.queue),
            "asked": self.session["asked"],
            "right": self.session["right"],
            "stats": stats,
        })

    async def _say(self, text: str) -> None:
        await bus.publish("chat.reply",
                          {"text": text, "speak": True, "tier": "study"})

    # -------------------------------------------------------------- commands
    async def _on_command(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        action = str(data.get("action", "")).lower()
        try:
            if action in ("review", "start"):
                await self.review(str(data.get("topic", "")).strip() or None)
            elif action == "answer":
                await self.answer(str(data.get("text", "")))
            elif action == "make":
                await self.make_cards(str(data.get("source", "")),
                                      str(data.get("topic", "")) or "notes")
            elif action == "skip":
                await self.next_card(skipped=True)
            elif action == "stats":
                await self.stats()
        except Exception:
            log.exception("study command failed: %r", data)

    # ---------------------------------------------------------------- review
    async def review(self, topic: str | None = None) -> None:
        if not self.memory:
            return
        self.queue = self.memory.cards_due(limit=15, topic=topic)
        self.session = {"asked": 0, "right": 0}
        if not self.queue:
            stats = self.memory.card_stats()
            if not stats.get("total"):
                await self._say(
                    "Nothing to review yet, sir. Record a class or ask me to "
                    "teach you something and I'll build the deck as we go."
                )
            else:
                await self._say(
                    f"Nothing is due, sir — all {stats['total']} cards are "
                    "resting. Coming back too early is wasted effort."
                )
            await self._publish()
            return
        await bus.publish("ui.open", {"panel": "study", "context": topic or ""})
        await self._say(f"{len(self.queue)} due, sir. First one.")
        await self.next_card()

    async def next_card(self, skipped: bool = False) -> None:
        if skipped and self.current:
            self.queue.append(self.current)   # back of the line, not discarded
        self.current = self.queue.pop(0) if self.queue else None
        if not self.current:
            await self.finish()
            return
        await self._publish()
        await self._say(self.current["question"])

    async def answer(self, text: str) -> None:
        """Mark a spoken answer and reschedule the card."""
        if not self.current:
            return
        card, said = self.current, (text or "").strip()
        if not said:
            return
        correct, missing, note = await self._grade(card, said)

        self.session["asked"] += 1
        self.session["right"] += 1 if correct else 0
        if self.memory:
            self.memory.card_grade(card["id"], correct)
            self.memory.study_log_add(card.get("topic", ""),
                                      "correct" if correct else "wrong", said[:200])

        if correct:
            line = "Correct."
            if missing:
                line += f" Worth adding: {missing}."
        else:
            line = f"Not quite. {card['answer']}"
            if note:
                line += f" {note}"
            # RELEARN IN THIS SESSION. The next scheduled sighting is minutes
            # away, which may be after you have stopped — and getting something
            # wrong and never being asked again is the one outcome that teaches
            # nothing. Put it a few places back so it returns once you have had
            # to hold other material in between.
            if card not in self.queue:
                self.queue.insert(min(2, len(self.queue)), card)
        await self._say(line)
        await self.next_card()

    async def _grade(self, card: dict, said: str) -> tuple[bool, str, str]:
        """Grade by substance. Without a brain, fall back to a token overlap
        check rather than silently marking everything correct."""
        if self.router is None:
            ref = set(re.findall(r"[a-z]{4,}", card["answer"].lower()))
            got = set(re.findall(r"[a-z]{4,}", said.lower()))
            hit = len(ref & got) / max(1, len(ref))
            return hit >= 0.5, "", ""
        try:
            out, _tier = await self.router.generate([
                {"role": "system", "content": _GRADE_SYSTEM},
                {"role": "user", "content":
                    f"QUESTION: {card['question']}\n"
                    f"REFERENCE ANSWER: {card['answer']}\n"
                    f"STUDENT SAID: {said}"},
            ], path="fast")
            got = _extract_json(out) or {}
            return (bool(got.get("correct")),
                    str(got.get("missing") or "")[:160],
                    str(got.get("note") or "")[:200])
        except Exception:
            log.exception("grading failed")
            return False, "", ""

    async def finish(self) -> None:
        a, r = self.session["asked"], self.session["right"]
        if not a:
            await self._publish()
            return
        stats = self.memory.card_stats() if self.memory else {}
        line = f"Done, sir — {r} of {a}."
        weak = (stats.get("weak_topics") or [])
        if weak and r < a:
            line += f" {weak[0]['topic']} is the one fighting you."
        nxt = stats.get("total", 0) - stats.get("due", 0)
        if nxt > 0:
            line += " The rest come back when they're about to fade."
        await self._say(line)
        await self._publish()

    # ----------------------------------------------------------- making cards
    async def make_cards(self, source: str, topic: str = "notes") -> int:
        """Turn source material into cards. Returns how many were added."""
        source = (source or "").strip()
        if not source or self.router is None or not self.memory:
            return 0
        try:
            out, _t = await self.router.generate([
                {"role": "system", "content": _MAKE_SYSTEM},
                {"role": "user", "content": f"TOPIC: {topic}\n\nSOURCE:\n{source[:6000]}"},
            ], path="fast")
        except Exception:
            log.exception("card generation failed")
            return 0
        got = _extract_json(out) or {}
        added = 0
        for c in (got.get("cards") or [])[:12]:
            if not isinstance(c, dict):
                continue
            if self.memory.card_add(topic, str(c.get("q", "")), str(c.get("a", "")),
                                    source="auto"):
                added += 1
        if added:
            log.info("study: %d cards from %s", added, topic)
        return added

    async def _on_lecture_saved(self, topic: str, data) -> None:
        """A class just ended — build the deck from it automatically.

        This is the moment the material is freshest and the student is least
        likely to do it themselves.
        """
        path = str((data or {}).get("path", ""))
        title = str((data or {}).get("title", "")) or "class"
        if not path:
            return
        try:
            from pathlib import Path

            text = Path(path).read_text(encoding="utf-8", errors="replace")
        except Exception:
            return
        added = await self.make_cards(text, title)
        if added:
            await self._say(
                f"I've made {added} review cards from {title}, sir. "
                "Say review my cards when you want them."
            )

    async def stats(self) -> None:
        if not self.memory:
            return
        s = self.memory.card_stats()
        if not s.get("total"):
            await self._say("The deck is empty, sir.")
            return
        line = (f"{s['total']} cards, {s['due']} due now, "
                f"{s['learned']} you've got solid.")
        weak = s.get("weak_topics") or []
        if weak:
            line += f" Weakest: {weak[0]['topic']}."
        await self._say(line)
        await self._publish()
