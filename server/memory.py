"""Persistent memory layer (master plan Phase 3).

SQLite-backed canonical memory on the host: conversation history (session
memory), durable facts and preferences (long-term memory), study continuity
for tutor mode, whiteboard saves, the Neel writing-sample vault, and the
derived style profile. One database file, WAL mode, safe for use from the
event-loop thread and background threads alike.
"""
from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

log = logging.getLogger("jarvis.memory")

try:  # user name for the context block; degrade gracefully if config moves
    from .config import settings

    _USER_NAME = settings.user_name
except Exception:  # pragma: no cover - defensive fallback
    _USER_NAME = "Neel"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    session TEXT NOT NULL,
    role    TEXT NOT NULL,
    text    TEXT NOT NULL,
    ts      REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages (session, id);
CREATE TABLE IF NOT EXISTS facts (
    kind  TEXT NOT NULL,
    key   TEXT NOT NULL,
    value TEXT NOT NULL,
    ts    REAL NOT NULL,
    UNIQUE (kind, key)
);
CREATE TABLE IF NOT EXISTS study_log (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    topic  TEXT NOT NULL,
    status TEXT NOT NULL,
    note   TEXT NOT NULL DEFAULT '',
    ts     REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS review_cards (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    topic      TEXT NOT NULL,
    question   TEXT NOT NULL,
    answer     TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT '',
    ease       REAL NOT NULL DEFAULT 2.5,
    interval_d REAL NOT NULL DEFAULT 0,
    due        REAL NOT NULL,
    reps       INTEGER NOT NULL DEFAULT 0,
    lapses     INTEGER NOT NULL DEFAULT 0,
    ts         REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS boards (
    name     TEXT PRIMARY KEY,
    ops_json TEXT NOT NULL,
    ts       REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS style_samples (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    ts   REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""

# --- lightweight fact extraction (Phase 3 step: long-term memory writes) ----
_NAME_RE = re.compile(r"\bmy name is\s+([A-Za-z][A-Za-z'\- ]{1,40})", re.IGNORECASE)
_CALL_ME_RE = re.compile(r"\bcall me\s+([A-Za-z][A-Za-z'\- ]{1,40})", re.IGNORECASE)
_PREF_RE = re.compile(
    r"\bi\s+(?:really\s+)?(prefer|like|love|enjoy|hate|dislike)\s+([^.,;!?\n]{2,80})",
    re.IGNORECASE,
)
_REMEMBER_RE = re.compile(r"\bremember(?:\s+that)?\s+([^\n]{3,240})", re.IGNORECASE)

# CORRECTIONS. Being told you are wrong is the highest-signal thing a user ever
# says, and nothing was learning from it — you could correct the same mistake
# every day forever. Captured as durable guidance so it reaches later prompts.
# Deliberately narrow: it needs an explicit correction opener, so ordinary
# disagreement ("no thanks", "not now") never becomes a permanent rule.
_CORRECTION_RE = re.compile(
    r"\b(?:no[,.]?\s+(?:i\s+meant|it'?s|that'?s\s+(?:not|wrong)|actually)|"
    r"that'?s\s+(?:not\s+right|wrong|incorrect)|"
    r"i\s+(?:didn'?t|did\s+not)\s+(?:mean|say|ask)|"
    r"actually[,]?\s+(?:i\s+meant|it'?s)|"
    r"wrong[,.]?\s+(?:i\s+meant|it'?s)|"
    r"not\s+what\s+i\s+(?:meant|asked)|"
    r"stop\s+(?:saying|doing|calling)(?:\s+me)?)\b[,: ]*(?P<fix>[^\n]{0,200})",
    re.IGNORECASE,
)

# Standing instructions — "from now on...", "I want you to always..." — these
# are how Neel tunes JARVIS by voice, and they must stick forever.
# A DURABLE instruction needs an explicit forever-marker. A bare "I want you to
# explain photosynthesis" is a ONE-TIME request, not a standing rule — capturing
# those as permanent instructions (injected into every future prompt) is what
# made JARVIS jam "speak only about CVS, GLUE, web, fluid" into unrelated answers.
_INSTRUCTION_TRIGGER = re.compile(
    r"\bfrom now on\b|\bgoing forward\b|\bin the future\b|\bevery time\b|"
    r"\bfrom here on\b|\bpermanently\b|\byou should always\b|"
    r"\balways (?:answer|reply|respond|call me|speak|use|remember|address)\b|"
    r"\bwhenever i (?:ask|say|talk|speak)\b",
    re.IGNORECASE,
)
_INSTRUCTION_RE = re.compile(
    r"\b(?:from now on[, ]*|going forward[, ]*|in the future[, ]*|"
    r"from here on[, ]*|every time[, ]*|whenever i (?:ask|say)[^,]*[, ]*|"
    r"you should always|always|permanently)\s+"
    r"(?:i (?:want|need) you to\s+)?([^\n]{4,200})",
    re.IGNORECASE,
)

_PREF_VERBS = {
    "prefer": "prefers",
    "like": "likes",
    "love": "loves",
    "enjoy": "enjoys",
    "hate": "hates",
    "dislike": "dislikes",
}

_STOP_TAIL = {"and", "but", "so", "the", "a", "an", "by", "for", "to", "of"}


def _clean_capture(raw: str, max_words: int = 5) -> str:
    """Trim a regex capture to a tidy fact fragment."""
    words = raw.strip(" .,!?;:'\"-").split()
    while words and words[-1].lower() in _STOP_TAIL:
        words.pop()
    return " ".join(words[:max_words]).strip()


class Memory:
    """Local persistent memory store (master plan Phase 3)."""

    def __init__(self, db_path: Path) -> None:
        db_path = Path(db_path)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(str(db_path), check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        with self._lock:
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.executescript(_SCHEMA)
            self._db.commit()
        log.info("memory online at %s", db_path)

    # ---------------------------------------------------------------- session
    def add_message(self, role: str, text: str, session: str = "default") -> None:
        """Append one conversation turn to session memory."""
        if not text:
            return
        with self._lock:
            self._db.execute(
                "INSERT INTO messages (session, role, text, ts) VALUES (?, ?, ?, ?)",
                (str(session), str(role), str(text), time.time()),
            )
            self._db.commit()

    def recent_messages(self, session: str, n: int = 10) -> list[dict]:
        """Last n user/assistant turns, oldest first, as chat-API messages."""
        with self._lock:
            rows = self._db.execute(
                "SELECT role, text FROM messages WHERE session = ? "
                "AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?",
                (str(session), max(0, int(n))),
            ).fetchall()
        return [{"role": r["role"], "content": r["text"]} for r in reversed(rows)]

    # ------------------------------------------------------- long-term facts
    def remember_fact(self, kind: str, key: str, value: Any) -> None:
        """Upsert one durable fact (UNIQUE on kind+key)."""
        if not kind or not key:
            return
        if not isinstance(value, str):
            value = json.dumps(value, default=str)
        with self._lock:
            self._db.execute(
                "INSERT INTO facts (kind, key, value, ts) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (kind, key) DO UPDATE SET value = excluded.value, "
                "ts = excluded.ts",
                (str(kind), str(key), value, time.time()),
            )
            self._db.commit()

    def forget(self, kind: str, key: str) -> None:
        """Delete one durable fact."""
        with self._lock:
            self._db.execute(
                "DELETE FROM facts WHERE kind = ? AND key = ?", (str(kind), str(key))
            )
            self._db.commit()

    def get_facts(self, kind: str | None = None) -> list[dict]:
        """All facts, optionally filtered by kind, newest first."""
        with self._lock:
            if kind is None:
                rows = self._db.execute(
                    "SELECT kind, key, value, ts FROM facts ORDER BY ts DESC"
                ).fetchall()
            else:
                rows = self._db.execute(
                    "SELECT kind, key, value, ts FROM facts WHERE kind = ? "
                    "ORDER BY ts DESC",
                    (str(kind),),
                ).fetchall()
        return [dict(r) for r in rows]

    def recall(self, query: str, limit: int = 5) -> list[dict]:
        """Retrieve facts whose key or value matches the query (LIKE)."""
        if not query:
            return []
        escaped = (
            str(query).replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_")
        )
        pattern = f"%{escaped}%"
        with self._lock:
            rows = self._db.execute(
                "SELECT kind, key, value, ts FROM facts "
                "WHERE key LIKE ? ESCAPE '\\' OR value LIKE ? ESCAPE '\\' "
                "ORDER BY ts DESC LIMIT ?",
                (pattern, pattern, max(1, int(limit))),
            ).fetchall()
        return [dict(r) for r in rows]

    def context_block(self, session: str) -> str:
        """Compact system-prompt block: standing instructions + durable facts."""
        all_facts = [f for f in self.get_facts() if not f["kind"].startswith("style_")]
        instructions = [f for f in all_facts if f["kind"] == "instruction"]
        facts = [f for f in all_facts if f["kind"] != "instruction"]

        prefix = ""
        if instructions:
            instructions.sort(key=lambda f: -f["ts"])
            lines = "; ".join(f["value"] for f in instructions[:6])[:400]
            prefix = (
                f"Standing instructions from {_USER_NAME} — follow these in every "
                f"reply: {lines}.\n"
            )
        if not facts:
            return prefix.strip()
        items: list[str] = []
        # Identity first so the model always knows who it is speaking with.
        facts.sort(key=lambda f: (f["kind"] != "identity", -f["ts"]))
        for f in facts:
            if f["kind"] == "identity":
                item = f"{f['key'].replace('_', ' ')} is {f['value']}"
            elif f["kind"] == "preference":
                item = f["value"]
            else:
                item = f"{f['key']}: {f['value']}" if f["key"] != f["value"] else f["value"]
            items.append(item)
        block = f"Known about {_USER_NAME}: "
        parts: list[str] = []
        for item in items:
            candidate = block + "; ".join(parts + [item]) + "."
            if len(candidate) > 600:
                break
            parts.append(item)
        if not parts:
            return prefix.strip()
        return (prefix + block + "; ".join(parts) + ".").strip()

    def observe(self, text: str, session: str) -> None:
        """Lightweight fact extraction from user text; never raises."""
        try:
            if not text or not isinstance(text, str):
                return
            is_instruction = bool(_INSTRUCTION_TRIGGER.search(text))
            m = _NAME_RE.search(text)
            if m and not is_instruction:
                name = _clean_capture(m.group(1), max_words=3)
                if name:
                    self.remember_fact("identity", "name", name)
            m = _CALL_ME_RE.search(text)
            if m and not is_instruction:
                name = _clean_capture(m.group(1), max_words=3)
                if name:
                    self.remember_fact("identity", "preferred name", name)
            for verb, obj in _PREF_RE.findall(text):
                phrase = _clean_capture(obj, max_words=8)
                if phrase and len(phrase) > 1:
                    clause = f"{_PREF_VERBS[verb.lower()]} {phrase}"
                    self.remember_fact("preference", phrase.lower()[:48], clause)
            m = _REMEMBER_RE.search(text)
            if m:
                note = m.group(1).strip(" .!?")
                if len(note) > 2:
                    self.remember_fact("note", note.lower()[:48], note[:240])
            # A correction is the highest-signal thing the user ever says.
            m = _CORRECTION_RE.search(text)
            if m:
                fix = _clean_capture(m.group("fix") or "", max_words=24)
                if fix and len(fix) > 3:
                    self.remember_fact(
                        "correction", fix.lower()[:48],
                        f"Corrected me: {fix[:200]}",
                    )
            if is_instruction:
                m = _INSTRUCTION_RE.search(text)
                if m:
                    instruction = m.group(1).strip(" .!?")
                    if len(instruction) > 3:
                        self.remember_fact(
                            "instruction", instruction.lower()[:48], instruction[:200]
                        )
        except Exception:
            log.exception("observe failed on user text")

    # ----------------------------------------------------------- preferences
    def set_pref(self, key: str, value: Any) -> None:
        """Store a preference as JSON in the kv table."""
        with self._lock:
            self._db.execute(
                "INSERT INTO kv (key, value) VALUES (?, ?) "
                "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                (f"pref:{key}", json.dumps(value, default=str)),
            )
            self._db.commit()

    def get_pref(self, key: str, default: Any = None) -> Any:
        """Read a preference from the kv table; default when absent or bad."""
        with self._lock:
            row = self._db.execute(
                "SELECT value FROM kv WHERE key = ?", (f"pref:{key}",)
            ).fetchone()
        if row is None:
            return default
        try:
            return json.loads(row["value"])
        except (json.JSONDecodeError, TypeError):
            return default

    # ------------------------------------------------------ study continuity
    def study_log_add(self, topic: str, status: str, note: str = "") -> None:
        """Record a tutor-mode event ('covered', 'struggled', ...)."""
        if not topic:
            return
        with self._lock:
            self._db.execute(
                "INSERT INTO study_log (topic, status, note, ts) VALUES (?, ?, ?, ?)",
                (str(topic), str(status), str(note), time.time()),
            )
            self._db.commit()

    # ------------------------------------------------------- review cards
    # Spaced repetition (SM-2 family). Retrieval practice and spaced review are
    # the two best-evidenced study techniques there are; re-reading notes is
    # one of the worst. So JARVIS quizzes rather than re-explains, and brings
    # each item back exactly when it is about to fade.
    def card_add(self, topic: str, question: str, answer: str,
                 source: str = "") -> bool:
        """Add a card unless an identical question already exists."""
        q = (question or "").strip()
        a = (answer or "").strip()
        if not q or not a:
            return False
        now = time.time()
        with self._lock:
            dup = self._db.execute(
                "SELECT 1 FROM review_cards WHERE question = ? LIMIT 1", (q,)
            ).fetchone()
            if dup:
                return False
            self._db.execute(
                "INSERT INTO review_cards (topic, question, answer, source, due, ts)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (str(topic)[:120], q[:500], a[:800], str(source)[:120], now, now),
            )
            self._db.commit()
        return True

    def cards_due(self, limit: int = 12, topic: str | None = None) -> list[dict]:
        """Cards ready for review, soonest-due first."""
        now = time.time()
        with self._lock:
            if topic:
                rows = self._db.execute(
                    "SELECT * FROM review_cards WHERE due <= ? AND topic LIKE ?"
                    " ORDER BY due ASC LIMIT ?",
                    (now, f"%{topic}%", max(1, int(limit))),
                ).fetchall()
            else:
                rows = self._db.execute(
                    "SELECT * FROM review_cards WHERE due <= ? ORDER BY due ASC"
                    " LIMIT ?", (now, max(1, int(limit))),
                ).fetchall()
        return [dict(r) for r in rows]

    def card_grade(self, card_id: int, correct: bool, easy: bool = False) -> dict:
        """Reschedule a card from how it went. Returns the updated row.

        Wrong answers go back to the start of the ladder — the point of the
        method is that forgetting resets the clock, otherwise a card you keep
        failing drifts out of sight.
        """
        with self._lock:
            row = self._db.execute(
                "SELECT * FROM review_cards WHERE id = ?", (int(card_id),)
            ).fetchone()
            if not row:
                return {}
            ease = float(row["ease"] or 2.5)
            interval = float(row["interval_d"] or 0)
            reps = int(row["reps"] or 0)
            lapses = int(row["lapses"] or 0)

            if not correct:
                lapses += 1
                reps = 0
                interval = 0.007          # ~10 minutes: see it again this session
                ease = max(1.3, ease - 0.2)
            else:
                reps += 1
                ease = min(2.8, ease + (0.15 if easy else 0.0))
                if reps == 1:
                    interval = 1.0
                elif reps == 2:
                    interval = 3.0
                else:
                    interval = min(365.0, interval * ease)
            due = time.time() + interval * 86400
            self._db.execute(
                "UPDATE review_cards SET ease=?, interval_d=?, due=?, reps=?,"
                " lapses=? WHERE id=?",
                (ease, interval, due, reps, lapses, int(card_id)),
            )
            self._db.commit()
            row = self._db.execute(
                "SELECT * FROM review_cards WHERE id = ?", (int(card_id),)
            ).fetchone()
        return dict(row) if row else {}

    def card_stats(self) -> dict:
        now = time.time()
        with self._lock:
            total = self._db.execute(
                "SELECT COUNT(*) AS n FROM review_cards").fetchone()["n"]
            due = self._db.execute(
                "SELECT COUNT(*) AS n FROM review_cards WHERE due <= ?",
                (now,)).fetchone()["n"]
            learned = self._db.execute(
                "SELECT COUNT(*) AS n FROM review_cards WHERE reps >= 3"
            ).fetchone()["n"]
            weak = self._db.execute(
                "SELECT topic, SUM(lapses) AS l FROM review_cards"
                " GROUP BY topic HAVING l > 0 ORDER BY l DESC LIMIT 5"
            ).fetchall()
        return {"total": total, "due": due, "learned": learned,
                "weak_topics": [{"topic": r["topic"], "lapses": r["l"]} for r in weak]}

    def study_summary(self) -> dict:
        """Per-topic counts of covered/struggled entries for tutor continuity."""
        with self._lock:
            rows = self._db.execute(
                "SELECT topic, status, COUNT(*) AS n FROM study_log "
                "GROUP BY topic, status"
            ).fetchall()
        topics: dict[str, dict[str, int]] = {}
        for r in rows:
            entry = topics.setdefault(r["topic"], {"covered": 0, "struggled": 0})
            status = r["status"]
            if status in entry:
                entry[status] += r["n"]
            else:
                entry[status] = r["n"]
        return {"topics": topics}

    # ------------------------------------------------------ whiteboard saves
    def save_board(self, name: str, ops: list) -> None:
        """Persist a whiteboard as its ordered op list (Phase 7 save/resume)."""
        if not name:
            return
        with self._lock:
            self._db.execute(
                "INSERT INTO boards (name, ops_json, ts) VALUES (?, ?, ?) "
                "ON CONFLICT (name) DO UPDATE SET ops_json = excluded.ops_json, "
                "ts = excluded.ts",
                (str(name), json.dumps(list(ops), default=str), time.time()),
            )
            self._db.commit()

    def load_board(self, name: str) -> list | None:
        """Load a saved whiteboard's op list, or None when absent."""
        with self._lock:
            row = self._db.execute(
                "SELECT ops_json FROM boards WHERE name = ?", (str(name),)
            ).fetchone()
        if row is None:
            return None
        try:
            ops = json.loads(row["ops_json"])
            return ops if isinstance(ops, list) else None
        except (json.JSONDecodeError, TypeError):
            return None

    def list_boards(self) -> list[str]:
        """Names of all saved whiteboards, most recent first."""
        with self._lock:
            rows = self._db.execute(
                "SELECT name FROM boards ORDER BY ts DESC"
            ).fetchall()
        return [r["name"] for r in rows]

    # -------------------------------------------- style vault (Phase 25 A/B)
    def add_style_sample(self, kind: str, text: str) -> int:
        """Store one real Neel writing sample; returns its row id."""
        with self._lock:
            cur = self._db.execute(
                "INSERT INTO style_samples (kind, text, ts) VALUES (?, ?, ?)",
                (str(kind), str(text), time.time()),
            )
            self._db.commit()
            return int(cur.lastrowid or 0)

    def get_style_samples(self, kind: str | None = None) -> list[dict]:
        """All writing samples, optionally filtered by kind, oldest first."""
        with self._lock:
            if kind is None:
                rows = self._db.execute(
                    "SELECT id, kind, text, ts FROM style_samples ORDER BY id"
                ).fetchall()
            else:
                rows = self._db.execute(
                    "SELECT id, kind, text, ts FROM style_samples WHERE kind = ? "
                    "ORDER BY id",
                    (str(kind),),
                ).fetchall()
        return [dict(r) for r in rows]

    def delete_style_sample(self, sample_id: int) -> None:
        """Remove one writing sample by id."""
        try:
            sample_id = int(sample_id)
        except (TypeError, ValueError):
            return
        with self._lock:
            self._db.execute("DELETE FROM style_samples WHERE id = ?", (sample_id,))
            self._db.commit()

    def set_style_profile(self, profile: dict) -> None:
        """Store the derived Neel style profile (kv, JSON)."""
        with self._lock:
            self._db.execute(
                "INSERT INTO kv (key, value) VALUES (?, ?) "
                "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                ("style_profile", json.dumps(dict(profile), default=str)),
            )
            self._db.commit()

    def get_style_profile(self) -> dict | None:
        """Load the derived style profile, or None when never analyzed."""
        with self._lock:
            row = self._db.execute(
                "SELECT value FROM kv WHERE key = ?", ("style_profile",)
            ).fetchone()
        if row is None:
            return None
        try:
            profile = json.loads(row["value"])
        except (json.JSONDecodeError, TypeError):
            return None
        return profile if isinstance(profile, dict) and profile else None

    # ---------------------------------------------------------------- close
    def close(self) -> None:
        """Close the underlying database connection."""
        with self._lock:
            self._db.close()
