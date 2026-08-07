"""Neel writing-style clone (master plan Phase 25).

Sample vault commands arrive on the bus as "style.command"; state goes back
out as "style.state". Style extraction is pure heuristics over the stored
corpus — sentence rhythm, paragraph density, punctuation habits, distinctive
vocabulary, transitions, contractions — with retrieval over real samples as
style anchors (Phase 25 A-F). No LLM calls; the profile feeds the prompt.
"""
from __future__ import annotations

import json
import logging
import re
import time
from collections import Counter
from typing import Any

log = logging.getLogger("jarvis.style")

SAMPLE_KINDS = ("essay", "email", "message", "notes", "technical")

# Small built-in common-word list: distinctive vocabulary is what remains.
_COMMON_WORDS = frozenset(
    """a about after all also am an and any are as at be because been before
    being but by can could day did do does down each even few first for from
    get go going good got had has have he her here him his how i if in into
    is it its just know like little long made make many may me more most much
    my new no not now of off on one only or other our out over own people
    put said same say see she should so some such than that the their them
    then there these they thing think this those through time to too two under
    up us use used very was way we well were what when where which while who
    why will with word work would year you your""".split()
)

_TRANSITION_CANDIDATES = (
    "however", "honestly", "basically", "also", "so", "but", "actually",
    "though", "although", "still", "anyway", "instead", "meanwhile", "then",
    "therefore", "overall", "plus", "essentially", "ultimately", "really",
)

_WORD_RE = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
_PARAGRAPH_SPLIT_RE = re.compile(r"\n\s*\n")
_CONTRACTION_RE = re.compile(r"\b[A-Za-z]+'(?:s|t|re|ve|ll|d|m)\b", re.IGNORECASE)


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in _SENTENCE_SPLIT_RE.split(text) if s.strip()]


def _words(text: str) -> list[str]:
    return _WORD_RE.findall(text)


class StyleClone:
    """Corpus vault, style extraction, and style-prompt builder (Phase 25)."""

    def __init__(self, memory: Any, bus: Any) -> None:
        self._memory = memory
        self._bus = bus
        bus.subscribe("style.command", self._on_command)

    # ------------------------------------------------------------ bus handler
    async def _on_command(self, topic: str, data: Any) -> None:
        """Handle style.command from clients; never raises on bad input."""
        try:
            if not isinstance(data, dict):
                data = {}
            action = str(data.get("action", "")).strip().lower()
            if self._memory is None:
                await self._bus.publish(
                    "style.state",
                    {"profile": None, "samples": [], "feedback_count": 0,
                     "error": "memory offline"},
                )
                return
            if action == "add_sample":
                text = str(data.get("text", "") or "").strip()
                kind = str(data.get("kind", "") or "").strip().lower()
                if kind not in SAMPLE_KINDS:
                    kind = "notes"
                if text:
                    self._memory.add_style_sample(kind, text)
                    self.analyze()
            elif action == "delete_sample":
                self._memory.delete_style_sample(data.get("id"))
                self.analyze()
            elif action == "analyze":
                self.analyze()
            elif action == "feedback":
                self._store_feedback(data)
            elif action != "list":
                log.info("unknown style.command action: %r", action)
            await self._bus.publish("style.state", self._snapshot())
        except Exception:
            log.exception("style.command handler failed")

    def _store_feedback(self, data: dict) -> None:
        """Phase 25.F correction loop: store the signal and before/after delta."""
        signal = str(data.get("signal", "") or "").strip()
        if not signal:
            return
        payload = {
            "signal": signal,
            "before": str(data.get("before", "") or "")[:1000],
            "after": str(data.get("after", "") or "")[:1000],
            "ts": time.time(),
        }
        key = f"fb_{int(time.time() * 1000)}"
        self._memory.remember_fact("style_feedback", key, json.dumps(payload))

    def _snapshot(self) -> dict:
        """Current corpus, profile, and feedback count for style.state."""
        samples = self._memory.get_style_samples()
        return {
            "profile": self._memory.get_style_profile() or None,
            "samples": [
                {"id": s["id"], "kind": s["kind"], "preview": s["text"][:90],
                 "ts": s["ts"]}
                for s in samples
            ],
            "feedback_count": len(self._memory.get_facts("style_feedback")),
        }

    # -------------------------------------------------- analysis (Phase 25.B)
    def analyze(self) -> dict | None:
        """Derive the Neel style profile from all stored samples. Heuristic only."""
        if self._memory is None:
            return None
        samples = self._memory.get_style_samples()
        if not samples:
            self._memory.set_style_profile({})
            return None

        sentence_lengths: list[int] = []
        paragraph_sentence_counts: list[int] = []
        paragraph_word_counts: list[int] = []
        word_freq: Counter[str] = Counter()
        transition_counts: Counter[str] = Counter()
        kind_counts: Counter[str] = Counter()
        total_words = 0
        question_count = 0
        em_dash = semicolon = parenthetical = exclamation = contractions = 0

        for sample in samples:
            text = sample["text"]
            kind_counts[sample["kind"]] += 1
            for paragraph in _PARAGRAPH_SPLIT_RE.split(text):
                paragraph = paragraph.strip()
                if not paragraph:
                    continue
                sents = _sentences(paragraph)
                paragraph_sentence_counts.append(len(sents))
                paragraph_word_counts.append(len(_words(paragraph)))
                for sent in sents:
                    n = len(_words(sent))
                    if n:
                        sentence_lengths.append(n)
                    if sent.rstrip().endswith("?"):
                        question_count += 1
            words_lower = [w.lower() for w in _words(text)]
            total_words += len(words_lower)
            word_freq.update(
                w for w in words_lower if len(w) >= 3 and w not in _COMMON_WORDS
            )
            for t in _TRANSITION_CANDIDATES:
                c = len(re.findall(rf"\b{t}\b", text, re.IGNORECASE))
                if c:
                    transition_counts[t] += c
            em_dash += text.count("—") + text.count("--")
            semicolon += text.count(";")
            parenthetical += text.count("(")
            exclamation += text.count("!")
            contractions += len(_CONTRACTION_RE.findall(text))

        n_sent = len(sentence_lengths)
        avg_sentence = sum(sentence_lengths) / n_sent if n_sent else 0.0
        variance = (
            sum((x - avg_sentence) ** 2 for x in sentence_lengths) / n_sent
            if n_sent
            else 0.0
        )
        per_1000 = 1000.0 / total_words if total_words else 0.0
        n_para = len(paragraph_sentence_counts)

        profile = {
            "samples": len(samples),
            "kinds": dict(kind_counts),
            "total_words": total_words,
            "avg_sentence_words": round(avg_sentence, 1),
            "sentence_length_variance": round(variance, 1),
            "avg_paragraph_sentences": round(
                sum(paragraph_sentence_counts) / n_para, 1
            ) if n_para else 0.0,
            "avg_paragraph_words": round(
                sum(paragraph_word_counts) / n_para, 1
            ) if n_para else 0.0,
            "per_1000_words": {
                "em_dash": round(em_dash * per_1000, 1),
                "semicolon": round(semicolon * per_1000, 1),
                "parenthetical": round(parenthetical * per_1000, 1),
                "exclamation": round(exclamation * per_1000, 1),
                "contractions": round(contractions * per_1000, 1),
            },
            "question_rate": round(question_count / n_sent, 3) if n_sent else 0.0,
            "distinctive_words": [w for w, _ in word_freq.most_common(10)],
            "transitions": [t for t, _ in transition_counts.most_common(6)],
            "analyzed_ts": time.time(),
        }
        self._memory.set_style_profile(profile)
        return profile

    # ---------------------------------------- prompt builder (Phase 25.C/D/E)
    def style_prompt(self, request_text: str) -> str:
        """System-prompt block: profile + up to 3 relevant samples as anchors."""
        samples = self._memory.get_style_samples() if self._memory else []
        if not samples:
            return (
                "Style note: the Neel style corpus is empty, so no imitation is "
                "possible yet. Write the requested text plainly and clearly in a "
                "neutral voice. At the end, mention briefly that adding real "
                "writing samples through the style panel will let future drafts "
                "match Neel's own voice. Label the output: Draft (no style "
                "samples yet)."
            )

        profile = (self._memory.get_style_profile() if self._memory else None) or (
            self.analyze() or {}
        )
        anchors = self._relevant_samples(request_text, samples, limit=3)

        lines = ["You are ghostwriting as Neel. Match his real writing style."]
        if profile:
            p1000 = profile.get("per_1000_words", {})
            lines.append(
                "Neel style profile: sentences average "
                f"{profile.get('avg_sentence_words', 0)} words "
                f"(variance {profile.get('sentence_length_variance', 0)}); "
                f"paragraphs average {profile.get('avg_paragraph_sentences', 0)} "
                "sentences. "
                f"Per 1000 words: em-dashes {p1000.get('em_dash', 0)}, "
                f"semicolons {p1000.get('semicolon', 0)}, "
                f"parentheticals {p1000.get('parenthetical', 0)}, "
                f"exclamations {p1000.get('exclamation', 0)}, "
                f"contractions {p1000.get('contractions', 0)}. "
                f"Question rate: {profile.get('question_rate', 0)}."
            )
            if profile.get("transitions"):
                lines.append(
                    "Preferred transitions: " + ", ".join(profile["transitions"]) + "."
                )
            if profile.get("distinctive_words"):
                lines.append(
                    "Distinctive vocabulary: "
                    + ", ".join(profile["distinctive_words"]) + "."
                )
        if anchors:
            lines.append("Style anchors, real writing by Neel:")
            for s in anchors:
                excerpt = " ".join(s["text"].split())[:450]
                lines.append(f"[{s['kind']}] {excerpt}")
        corrections = self._recent_feedback_signals(limit=5)
        if corrections:
            lines.append(
                "Correction signals Neel has given on past drafts — apply them: "
                + "; ".join(corrections) + "."
            )
        lines.append(
            "Instructions: imitate the sentence rhythm, paragraph density, "
            "punctuation habits, transitions, and vocabulary shown above. Do not "
            "exaggerate any single habit, and do not copy the anchors verbatim. "
            "Begin the output with the label: Draft in Neel's style."
        )
        block = "\n".join(lines)
        return block[:2500]

    def _recent_feedback_signals(self, limit: int = 5) -> list[str]:
        """Phase 25.F step 9: fold accumulated correction signals into prompts."""
        if self._memory is None:
            return []
        try:
            facts = self._memory.get_facts("style_feedback")
        except Exception:
            return []
        signals: list[str] = []
        for fact in sorted(facts, key=lambda f: f.get("ts", 0), reverse=True)[:limit]:
            try:
                signals.append(json.loads(fact["value"]).get("signal", ""))
            except (json.JSONDecodeError, KeyError, TypeError):
                continue
        return [s for s in signals if s]

    @staticmethod
    def _relevant_samples(
        request_text: str, samples: list[dict], limit: int = 3
    ) -> list[dict]:
        """Rank samples by keyword overlap with the request; recency breaks ties."""
        request_words = {
            w.lower()
            for w in _words(request_text or "")
            if len(w) >= 3 and w.lower() not in _COMMON_WORDS
        }

        def score(sample: dict) -> tuple[int, float]:
            sample_words = {
                w.lower() for w in _words(sample["text"]) if len(w) >= 3
            }
            return (len(request_words & sample_words), sample.get("ts", 0.0))

        ranked = sorted(samples, key=score, reverse=True)
        return ranked[:limit]
