"""Study Tutor engine (master plan Phase 20).

Makes JARVIS teach rather than merely answer: multi-depth explanations, Socratic
questioning, adaptive quizzes, review of struggled topics, and study-plan
generation. Every action renders to the tutor surface through "tutor.content" and
records study continuity via the memory layer (Phase 3 study-continuity memory),
so later sessions know what has been covered and where Neel struggled. memory and
router may be absent — every path degrades gracefully rather than raising.
"""
from __future__ import annotations

import json
import logging
import re

from .event_bus import bus as _bus

log = logging.getLogger("jarvis.tutor")


class Tutor:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        self.sessions: dict[str, dict] = {}
        try:
            self.bus.subscribe("tutor.command", self.on_command)
        except Exception:
            log.exception("tutor failed to subscribe to tutor.command")

    # ------------------------------------------------------------------ helpers

    def _session(self, topic: str) -> dict:
        key = (topic or "").lower()
        sess = self.sessions.get(key)
        if sess is None:
            sess = {"topic": topic, "history": [], "questions": [], "last_question": ""}
            self.sessions[key] = sess
        return sess

    def _log(self, topic: str, status: str, detail: str = "") -> None:
        if not self.memory:
            return
        try:
            self.memory.study_log_add(topic, status, detail)
        except Exception:
            log.exception("study_log_add failed")

    async def _publish_content(self, payload: dict) -> None:
        try:
            await self.bus.publish("tutor.content", payload)
        except Exception:
            log.exception("tutor.content publish failed")

    async def _spoken(self, text: str, tier: str = "tutor") -> None:
        try:
            await self.bus.publish(
                "chat.reply", {"text": text, "speak": True, "tier": tier}
            )
        except Exception:
            log.exception("tutor chat.reply publish failed")

    async def _generate(self, system: str, user: str, path: str = "fast") -> str:
        """Call the tiered router with a tailored system prompt; return plain text."""
        if not self.router:
            return ""
        messages = [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ]
        try:
            result = await self.router.generate(messages, path=path)
        except Exception:
            log.exception("router.generate failed in tutor")
            return ""
        if isinstance(result, (tuple, list)):
            return str(result[0]).strip() if result else ""
        return str(result).strip()

    @staticmethod
    def _struggled_topics(summary) -> list[str]:
        """Extract struggled-topic names from whatever shape study_summary returns."""
        topics: list[str] = []
        if isinstance(summary, dict):
            struggled = summary.get("struggled")
            if isinstance(struggled, list):
                for item in struggled:
                    topics.append(
                        str(item.get("topic")) if isinstance(item, dict) else str(item)
                    )
            else:
                for name, value in summary.items():
                    status = value if isinstance(value, str) else ""
                    if isinstance(value, dict):
                        status = str(value.get("status", ""))
                    if "strugg" in status.lower():
                        topics.append(str(name))
        elif isinstance(summary, list):
            for item in summary:
                if isinstance(item, dict):
                    if "strugg" in str(item.get("status", "")).lower():
                        topics.append(str(item.get("topic", "")))
                else:
                    topics.append(str(item))
        return [t for t in (t.strip() for t in topics) if t]

    # ------------------------------------------------------------------ router

    async def on_command(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        action = str(data.get("action", "")).strip().lower()
        try:
            if action == "explain":
                await self._explain(data)
            elif action == "socratic":
                await self._socratic(data)
            elif action == "socratic_answer":
                await self._socratic_answer(data)
            elif action == "quiz":
                await self._quiz(data)
            elif action == "quiz_result":
                await self._quiz_result(data)
            elif action == "review":
                await self._review(data)
            elif action == "plan":
                await self._plan(data)
        except Exception:
            log.exception("tutor action failed: %s", action)

    # ------------------------------------------------------------------ actions

    async def _explain(self, data: dict) -> None:
        """Multi-depth explanation (Phase 20 step 1)."""
        topic = str(data.get("topic", "")).strip()
        if not topic:
            return
        try:
            depth = int(data.get("depth", 1))
        except (TypeError, ValueError):
            depth = 1
        depth = min(3, max(1, depth))

        sizing = {
            1: "Answer in 3 sentences maximum.",
            2: "Answer in roughly 150 words.",
            3: (
                "Give a deep dive of roughly 400 words, structured as a spoken "
                "explanation with a clear beginning, middle, and end."
            ),
        }[depth]
        system = (
            "You are JARVIS teaching Neel. Explain the topic clearly as plain "
            "spoken text: no markdown, no bullet symbols, no headings, no emoji. "
            "Calm and precise. " + sizing
        )
        text = await self._generate(
            system, f"Explain: {topic}", path="deep" if depth == 3 else "fast"
        )
        if not text:
            text = f"I was unable to reach my reasoning core to explain {topic}, sir."

        sess = self._session(topic)
        sess["history"].append({"role": "explain", "depth": depth, "text": text})
        self._log(topic, "covered", f"explained depth {depth}")
        await self._publish_content(
            {"kind": "explanation", "topic": topic, "depth": depth, "text": text}
        )
        # Teach on the whiteboard too: the EXPLAIN button (and any voice explain
        # that reaches the tutor) now produces the full progressive-reveal
        # lesson, not just text. The teaching engine speaks its own intro, so we
        # skip the generic spoken line here to avoid talking over it.
        try:
            await self.bus.publish(
                "teach.request", {"topic": topic, "depth": depth}
            )
        except Exception:
            log.exception("tutor failed to fire teach.request")
            await self._spoken("On the board now, sir.")

    async def _socratic(self, data: dict) -> None:
        """One guiding question that builds on session history (Phase 20 step 2)."""
        topic = str(data.get("topic", "")).strip()
        if not topic:
            return
        sess = self._session(topic)
        prior = "; ".join(sess.get("questions", [])) or "none yet"
        system = (
            "You are JARVIS in Socratic tutoring mode. Ask exactly ONE short "
            "guiding question that leads Neel to discover the answer himself. Do "
            "not reveal the answer. Plain spoken text only, no markdown. Build on "
            "the prior questions without repeating them."
        )
        user = (
            f"Topic: {topic}. Prior questions asked: {prior}. "
            "Ask the next single guiding question."
        )
        question = (await self._generate(system, user, path="fast")).strip()
        if not question:
            question = f"What do you already understand about {topic}, sir?"

        sess.setdefault("questions", []).append(question)
        sess["last_question"] = question
        sess["history"].append({"role": "socratic", "question": question})
        self._log(topic, "covered", "socratic")
        await self._publish_content(
            {"kind": "socratic", "topic": topic, "question": question}
        )
        await self._spoken("Consider this, sir.")

    async def _socratic_answer(self, data: dict) -> None:
        """Evaluate the learner's answer briefly, then ask the next question."""
        topic = str(data.get("topic", "")).strip()
        answer = str(data.get("answer", "")).strip()
        if not topic:
            return
        sess = self._session(topic)
        last_q = sess.get("last_question", "")
        system = (
            "You are JARVIS in Socratic tutoring mode. Briefly evaluate Neel's "
            "answer in one sentence, then ask ONE new guiding question that "
            "advances his understanding. Do not give away the full answer. Plain "
            "spoken text only, no markdown."
        )
        user = (
            f"Topic: {topic}. Question asked: {last_q}. Neel's answer: {answer}. "
            "Evaluate briefly, then ask the next question."
        )
        reply = (await self._generate(system, user, path="fast")).strip()
        if not reply:
            reply = "A reasonable start, sir. What follows from that?"

        sess.setdefault("questions", []).append(reply)
        sess["last_question"] = reply
        sess["history"].append(
            {"role": "socratic_answer", "answer": answer, "reply": reply}
        )
        self._log(topic, "covered", "socratic answer")
        await self._publish_content(
            {"kind": "socratic", "topic": topic, "question": reply}
        )
        await self._spoken("Let us continue, sir.")

    async def _quiz(self, data: dict) -> None:
        """Three multiple-choice questions as strict JSON (Phase 20 step 4)."""
        topic = str(data.get("topic", "")).strip()
        if not topic:
            return
        system = (
            "You are JARVIS building a quiz. Produce EXACTLY 3 multiple-choice "
            "questions about the topic as strict JSON: a single JSON array of 3 "
            'objects, each with keys "q" (string), "choices" (array of exactly 4 '
            'strings), "answer" (integer 0-3 for the correct choice index), and '
            '"why" (short string explaining the correct answer). Output ONLY the '
            "JSON array, with no prose and no markdown fences."
        )
        raw = await self._generate(system, f"Topic: {topic}", path="fast")
        questions = self._parse_quiz(raw, topic)

        self._session(topic)["history"].append(
            {"role": "quiz", "count": len(questions)}
        )
        self._log(topic, "covered", "quiz issued")
        await self._publish_content(
            {"kind": "quiz", "topic": topic, "questions": questions}
        )
        await self._spoken("Your quiz is ready, sir.")

    @staticmethod
    def _parse_quiz(raw: str, topic: str) -> list[dict]:
        """Extract the first JSON array; fall back to one generic question."""
        fallback = [
            {
                "q": f"Which statement best reflects a key idea about {topic}?",
                "choices": [
                    f"{topic} can be understood through its core principles.",
                    f"{topic} has no underlying structure.",
                    f"{topic} cannot be studied or explained.",
                    f"{topic} is purely random with no patterns.",
                ],
                "answer": 0,
                "why": "Grasping a topic's core principles is the foundation for understanding it.",
            }
        ]
        if not raw:
            return fallback
        match = re.search(r"\[.*\]", raw, re.DOTALL)
        if not match:
            return fallback
        try:
            parsed = json.loads(match.group(0))
        except (ValueError, TypeError):
            return fallback
        if not isinstance(parsed, list):
            return fallback

        clean: list[dict] = []
        for item in parsed:
            if not isinstance(item, dict):
                continue
            q = str(item.get("q", "")).strip()
            choices = item.get("choices", [])
            if not q or not isinstance(choices, list) or len(choices) != 4:
                continue
            try:
                answer = int(item.get("answer", 0))
            except (TypeError, ValueError):
                answer = 0
            clean.append(
                {
                    "q": q,
                    "choices": [str(c) for c in choices],
                    "answer": min(3, max(0, answer)),
                    "why": str(item.get("why", "")).strip(),
                }
            )
        return clean or fallback

    async def _quiz_result(self, data: dict) -> None:
        """Record quiz performance and speak a one-line assessment."""
        topic = str(data.get("topic", "")).strip()
        if not topic:
            return
        try:
            correct = int(data.get("correct", 0))
        except (TypeError, ValueError):
            correct = 0
        try:
            total = int(data.get("total", 0))
        except (TypeError, ValueError):
            total = 0
        ratio = (correct / total) if total > 0 else 0.0
        status = "struggled" if ratio < 0.7 else "covered"

        self._log(topic, status, f"{correct}/{total}")
        await self._publish_content(
            {
                "kind": "quiz_result",
                "topic": topic,
                "correct": correct,
                "total": total,
                "status": status,
            }
        )
        if status == "struggled":
            line = f"You scored {correct} of {total} on {topic}, sir. We should revisit it."
        else:
            line = f"You scored {correct} of {total} on {topic}, sir. Well handled."
        await self._spoken(line)

    async def _review(self, data: dict) -> None:
        """Resurface previously struggled topics (Phase 20 step 5)."""
        topics: list[str] = []
        if self.memory:
            try:
                topics = self._struggled_topics(self.memory.study_summary())
            except Exception:
                log.exception("study_summary failed")
        await self._publish_content({"kind": "review", "topics": topics})
        if topics:
            await self._spoken(f"Topics to revisit, sir: {', '.join(topics[:5])}.")
        else:
            await self._spoken("Nothing outstanding to review, sir.")

    async def _plan(self, data: dict) -> None:
        """Generate a 5-step study plan grounded in study history (Phase 20 step 6)."""
        goal = str(data.get("goal", "")).strip() or "general study progress"
        context = ""
        if self.memory:
            try:
                struggled = self._struggled_topics(self.memory.study_summary())
                if struggled:
                    context = (
                        " Focus especially on previously struggled topics: "
                        + ", ".join(struggled[:5])
                        + "."
                    )
            except Exception:
                log.exception("study_summary failed")
        system = (
            "You are JARVIS generating a focused study plan. Produce EXACTLY 5 "
            "concise, actionable steps as a strict JSON array of 5 short strings. "
            "Output ONLY the JSON array, with no prose and no markdown."
        )
        raw = await self._generate(system, f"Goal: {goal}.{context}", path="deep")
        steps = self._parse_steps(raw, goal)
        await self._publish_content({"kind": "plan", "goal": goal, "steps": steps})
        await self._spoken("Your study plan is on the board, sir.")

    @staticmethod
    def _parse_steps(raw: str, goal: str) -> list[str]:
        """Parse a JSON array of steps; fall back to numbered lines, then defaults."""
        fallback = [
            f"Clarify your objective for {goal}.",
            "Review the core concepts and definitions.",
            "Work through two or three practice problems.",
            "Take a short quiz to find weak spots.",
            "Revisit the weakest area and summarize it in your own words.",
        ]
        if not raw:
            return fallback
        match = re.search(r"\[.*\]", raw, re.DOTALL)
        if match:
            try:
                parsed = json.loads(match.group(0))
                steps = [str(s).strip() for s in parsed if str(s).strip()]
                if steps:
                    return steps[:5]
            except (ValueError, TypeError):
                pass
        lines = [
            re.sub(r"^\s*(?:\d+[.)]|[-*])\s*", "", ln).strip()
            for ln in raw.splitlines()
        ]
        steps = [ln for ln in lines if ln]
        return steps[:5] if steps else fallback
