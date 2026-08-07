"""Proactive Context Engine (master plan Phase 7).

Reminders, routine awareness, and study-continuity nudges — JARVIS anticipates
needs instead of only reacting.

Persistence and restarts
------------------------
- Reminders persist as durable facts (kind="reminder", value JSON
  {"message", "fire_at"}) and are re-armed by ``_restore()`` at construction.
  The asyncio sleep timers themselves are in-process only; the persisted fact
  is what survives. A reminder that came due while JARVIS was offline fires
  once at startup with an "offline" preamble when it is less than 12 hours
  overdue; anything older is dropped silently.
- The once-per-day gates for the study nudge and the routine observation are
  persisted preferences (kv table), so they survive restarts. The 4-second
  post-greeting delay before a study nudge is in-process only — a restart
  simply re-evaluates on the next client.hello.

Quiet hours
-----------
No proactive speech between 23:00 and 08:00 local time (overridable via
``settings.quiet_start`` / ``settings.quiet_end`` when those attributes
exist; nothing is added to config.py). Reminders that fire inside quiet hours
are still delivered as text and toast, but with speak=False — the user asked
for them, so they are not dropped. Study nudges are skipped outright during
quiet hours. Routine observations are toast-only (never spoken), so quiet
hours do not gate them.

Routine awareness data source
-----------------------------
memory.py exposes no message-histogram accessor, so routine awareness derives
from study-log data only: via a ``memory.get_study_log()`` method when one
exists, else through a short-lived read-only SQLite connection to
``settings.db_path`` (mode=ro URI — never writes, never touches Memory's own
connection). When neither source yields data the check is a silent no-op.
At most one non-spoken observation toast per calendar day.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Coroutine

log = logging.getLogger("jarvis.proactive")

_MISSED_GRACE_S = 12 * 3600.0
_NUDGE_DELAY_S = 4.0
_STUDY_RECENT_DAYS = 3.0
_ROUTINE_WINDOW_DAYS = 7.0
_ROUTINE_MIN_DISTINCT_DAYS = 3

_NUDGE_PREF_KEY = "proactive_last_nudge_date"
_ROUTINE_PREF_KEY = "proactive_last_routine_date"

# ------------------------------------------------------------ parsing helpers
_UNIT_PAT = r"(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)"

_REL_RE = re.compile(
    rf"\bin\s+(?P<qty>a|an|\d+(?:\.\d+)?)\s*(?P<unit>{_UNIT_PAT})\b",
    re.IGNORECASE,
)
_AT_RE = re.compile(
    r"\bat\s+(?P<h>\d{1,2})(?::(?P<m>\d{2}))?\s*(?P<ampm>a\.?m\.?|p\.?m\.?)?\b",
    re.IGNORECASE,
)
_TIMER_RE = re.compile(
    rf"\b(?:set|start)\s+(?:a\s+)?timer\s+for\s+"
    rf"(?P<qty>a|an|\d+(?:\.\d+)?)\s*(?P<unit>{_UNIT_PAT})\b"
    rf"(?:\s+for\s+(?P<what>.+))?",
    re.IGNORECASE,
)
_FILLER_LEAD_RE = re.compile(
    r"^(?:hey\s+|ok(?:ay)?\s+)?(?:jarvis\s*[,.!]*\s*)?(?:please\s+)?"
    r"(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?",
    re.IGNORECASE,
)
_REMIND_LEAD_RE = re.compile(
    r"^remind\s+me\s*(?:to\s+|that\s+|about\s+)?", re.IGNORECASE
)
_TRAIL_PLEASE_RE = re.compile(r"\bplease\b\s*$", re.IGNORECASE)


def _unit_seconds(unit: str) -> float:
    u = unit.lower()
    if u.startswith("sec"):
        return 1.0
    if u.startswith("min"):
        return 60.0
    return 3600.0  # hour / hours / hr / hrs


def _qty(raw: str) -> float:
    if raw.lower() in ("a", "an"):
        return 1.0
    return float(raw)


def _clean_message(fragment: str) -> str:
    """Strip wake words, politeness, and reminder scaffolding from a fragment."""
    msg = re.sub(r"\s+", " ", fragment).strip()
    msg = _FILLER_LEAD_RE.sub("", msg, count=1)
    msg = _REMIND_LEAD_RE.sub("", msg, count=1)
    msg = _TRAIL_PLEASE_RE.sub("", msg)
    return msg.strip(" ,.!?;:-")


def _resolve_clock(hour: int, minute: int, ampm: str | None, now: float) -> float | None:
    """Epoch for the next occurrence of hour:minute (today, else tomorrow)."""
    if ampm:
        marker = ampm.replace(".", "").lower()[:1]
        if not 1 <= hour <= 12:
            return None
        hour = hour % 12 + (12 if marker == "p" else 0)
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    lt = time.localtime(now)
    try:
        candidate = time.mktime(
            (lt.tm_year, lt.tm_mon, lt.tm_mday, hour, minute, 0, 0, 0, -1)
        )
    except (OverflowError, ValueError):
        return None
    if candidate <= now + 1.0:
        candidate += 86400.0
    return candidate


def parse_reminder(text: Any) -> tuple[str, float] | None:
    """Parse natural reminder phrasing into (message, fire_at_epoch).

    Handles "remind me to X in N minutes/hours/seconds", "remind me in N
    minutes to X", "remind me to X at 5:30(pm)" / "at 17:30" (today, or
    tomorrow if that time has passed), and "set a timer for N minutes
    (for X)" — message "Timer" when no purpose is given. Filler such as
    "hey jarvis", "please", and "can you" is stripped. Returns None when
    no time is parseable. Pure function; never raises on bad input.
    """
    try:
        if not isinstance(text, str):
            return None
        raw = text.strip()
        if not raw:
            return None
        now = time.time()

        m = _TIMER_RE.search(raw)
        if m:
            fire_at = now + _qty(m.group("qty")) * _unit_seconds(m.group("unit"))
            what = _clean_message(m.group("what") or "")
            return (what or "Timer", fire_at)

        m = _REL_RE.search(raw)
        if m:
            fire_at = now + _qty(m.group("qty")) * _unit_seconds(m.group("unit"))
            message = _clean_message(raw[: m.start()] + " " + raw[m.end():])
            return (message or "Reminder", fire_at)

        for m in _AT_RE.finditer(raw):
            # A bare hour with neither minutes nor am/pm ("meet at 5 corners")
            # is too ambiguous — require one of the two.
            if m.group("m") is None and m.group("ampm") is None:
                continue
            fire_at = _resolve_clock(
                int(m.group("h")), int(m.group("m") or 0), m.group("ampm"), now
            )
            if fire_at is None:
                continue
            message = _clean_message(raw[: m.start()] + " " + raw[m.end():])
            return (message or "Reminder", fire_at)

        return None
    except Exception:
        log.exception("parse_reminder failed on %r", text)
        return None


class Proactive:
    """Phase 7 proactive engine: reminders, study nudges, routine awareness.

    Constructed by wiring as ``Proactive(bus, memory, settings)`` inside the
    running event loop; ``memory`` may be None (reminders then live only for
    the current process). Construction re-arms persisted reminders.
    """

    def __init__(self, bus: Any, memory: Any, settings: Any) -> None:
        self._bus = bus
        self._memory = memory
        self._settings = settings
        self._reminders: dict[str, dict[str, Any]] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        try:
            bus.subscribe("memory.command", self._on_memory_command)
            bus.subscribe("client.hello", self._on_client_hello)
        except Exception:
            log.exception("proactive bus subscription failed")
        try:
            self._restore()
        except Exception:
            log.exception("proactive restore failed")
        log.info("proactive engine online (%d reminders restored)", len(self._reminders))

    # ------------------------------------------------------------- reminders
    def schedule(self, message: Any, fire_at: Any) -> str:
        """Persist and arm one reminder; returns its id."""
        rid = uuid.uuid4().hex[:10]
        text = str(message).strip() or "Reminder"
        try:
            when = float(fire_at)
        except (TypeError, ValueError):
            when = time.time()  # malformed time: surface it now, not never
        self._reminders[rid] = {"message": text, "fire_at": when}
        if self._memory is not None:
            try:
                self._memory.remember_fact(
                    "reminder", rid, {"message": text, "fire_at": when}
                )
            except Exception:
                log.exception("reminder %s failed to persist", rid)
        self._arm(rid, text, when, missed=False)
        return rid

    def cancel_all(self) -> int:
        """Cancel every pending reminder; returns how many were dropped."""
        ids = set(self._reminders)
        for task in list(self._tasks.values()):
            try:
                task.cancel()
            except Exception:
                pass
        self._tasks.clear()
        self._reminders.clear()
        if self._memory is not None:
            try:
                for fact in self._memory.get_facts("reminder") or []:
                    key = fact.get("key")
                    if key:
                        ids.add(key)
                        self._memory.forget("reminder", key)
            except Exception:
                log.exception("cancel_all: persisted reminders not fully cleared")
        return len(ids)

    def list_pending(self) -> list[dict[str, Any]]:
        """Pending reminders as [{message, fire_at}], soonest first."""
        pending = [
            {"message": r.get("message", ""), "fire_at": r.get("fire_at", 0.0)}
            for r in self._reminders.values()
        ]
        pending.sort(key=lambda r: r["fire_at"])
        return pending

    def _restore(self) -> None:
        """Reload persisted reminders and re-arm their timers.

        Called at construction (inside the running loop, so create_task is
        safe). Future reminders re-arm normally; ones that came due while
        offline fire once with an offline preamble when less than 12 hours
        overdue, and are dropped silently otherwise.
        """
        if self._memory is None:
            return
        try:
            facts = self._memory.get_facts("reminder") or []
        except Exception:
            log.exception("restore: get_facts failed")
            return
        now = time.time()
        for fact in facts:
            rid = str(fact.get("key") or "")
            if not rid:
                continue
            try:
                value = fact.get("value")
                data = json.loads(value) if isinstance(value, str) else dict(value or {})
                message = str(data.get("message") or "Reminder")
                fire_at = float(data["fire_at"])
            except Exception:
                log.warning("restore: dropping malformed reminder %s", rid)
                self._forget(rid)
                continue
            if fire_at > now:
                self._reminders[rid] = {"message": message, "fire_at": fire_at}
                self._arm(rid, message, fire_at, missed=False)
            elif now - fire_at <= _MISSED_GRACE_S:
                self._reminders[rid] = {"message": message, "fire_at": fire_at}
                self._arm(rid, message, fire_at, missed=True)
            else:
                self._forget(rid)  # stale beyond the grace window

    def _arm(self, rid: str, message: str, fire_at: float, missed: bool) -> None:
        task = self._spawn(self._run_reminder(rid, message, fire_at, missed))
        if task is not None:
            self._tasks[rid] = task

    async def _run_reminder(
        self, rid: str, message: str, fire_at: float, missed: bool
    ) -> None:
        cancelled = False
        try:
            delay = fire_at - time.time()
            if delay > 0:
                await asyncio.sleep(delay)
            body = message.rstrip(" .!?")
            if missed:
                text = f"Sir, while systems were offline, a reminder came due: {body}."
            else:
                text = f"Sir, a reminder: {body}."
            speak = not self._quiet_hours()
            await self._bus.publish(
                "chat.reply", {"text": text, "speak": speak, "tier": "proactive"}
            )
            await self._bus.publish(
                "toast", {"level": "info", "text": f"Reminder: {body}"}
            )
        except asyncio.CancelledError:
            cancelled = True
        except Exception:
            log.exception("reminder %s failed to fire", rid)
        finally:
            self._reminders.pop(rid, None)
            self._tasks.pop(rid, None)
            if not cancelled:  # cancel_all clears persistence itself
                self._forget(rid)

    def _forget(self, rid: str) -> None:
        if self._memory is None:
            return
        try:
            self._memory.forget("reminder", rid)
        except Exception:
            log.exception("forget reminder %s failed", rid)

    # ------------------------------------------------------------ bus handlers
    async def _on_memory_command(self, topic: str, data: Any) -> None:
        try:
            if isinstance(data, dict) and data.get("action") == "list_reminders":
                await self._bus.publish(
                    "memory.state", {"reminders": self.list_pending()}
                )
        except Exception:
            log.exception("memory.command handler failed")

    async def _on_client_hello(self, topic: str, data: Any) -> None:
        try:
            self._maybe_nudge()
        except Exception:
            log.exception("study nudge check failed")
        try:
            await self._maybe_routine_observation()
        except Exception:
            log.exception("routine awareness check failed")

    # ----------------------------------------------- study-continuity nudge
    def _maybe_nudge(self) -> None:
        """Queue at most one study-continuity nudge per calendar day."""
        if self._memory is None or self._quiet_hours():
            return
        today = time.strftime("%Y-%m-%d")
        try:
            if self._memory.get_pref(_NUDGE_PREF_KEY) == today:
                return
        except Exception:
            return
        topic = self._recent_study_topic()
        if not topic:
            return
        try:
            self._memory.set_pref(_NUDGE_PREF_KEY, today)
        except Exception:
            log.exception("nudge date failed to persist")
        self._spawn(self._nudge_later(topic))

    async def _nudge_later(self, topic: str) -> None:
        try:
            await asyncio.sleep(_NUDGE_DELAY_S)  # let the greeting finish
            if self._quiet_hours():
                return
            await self._bus.publish(
                "chat.reply",
                {
                    "text": (
                        f"Sir, you were working on {topic} recently. "
                        "Shall we continue where you left off?"
                    ),
                    "speak": True,
                    "tier": "proactive",
                },
            )
        except asyncio.CancelledError:
            pass
        except Exception:
            log.exception("study nudge failed")

    def _recent_study_topic(self) -> str | None:
        """Most recently touched study topic within the last 3 days, or None."""
        rows = self._study_rows(_STUDY_RECENT_DAYS)
        if not rows:
            return None
        return max(rows, key=lambda r: r[1])[0]

    # --------------------------------------------------- routine awareness
    async def _maybe_routine_observation(self) -> None:
        """Emit at most one non-spoken routine observation per calendar day.

        Data source is the study log only (see module docstring): memory.py
        offers no message-histogram accessor, so recurring work patterns are
        inferred from study sessions — a topic appearing on three or more
        distinct days within the last week. No clean data: silent no-op.
        """
        if self._memory is None:
            return
        today = time.strftime("%Y-%m-%d")
        try:
            if self._memory.get_pref(_ROUTINE_PREF_KEY) == today:
                return
        except Exception:
            return
        rows = self._study_rows(_ROUTINE_WINDOW_DAYS)
        if not rows:
            return
        days_by_topic: dict[str, set[str]] = {}
        for topic, ts in rows:
            day = time.strftime("%Y-%m-%d", time.localtime(ts))
            days_by_topic.setdefault(topic, set()).add(day)
        topic, days = max(days_by_topic.items(), key=lambda kv: len(kv[1]))
        if len(days) < _ROUTINE_MIN_DISTINCT_DAYS:
            return
        try:
            self._memory.set_pref(_ROUTINE_PREF_KEY, today)
        except Exception:
            log.exception("routine date failed to persist")
        await self._bus.publish(
            "toast",
            {
                "level": "info",
                "text": (
                    f"Routine noted, sir: {topic} has come up on "
                    f"{len(days)} of the last 7 days."
                ),
            },
        )

    def _study_rows(self, days: float) -> list[tuple[str, float]]:
        """(topic, ts) study-log entries newer than `days` days; [] on any fault.

        Prefers a ``memory.get_study_log()`` accessor when one exists; falls
        back to a short-lived read-only SQLite connection to settings.db_path.
        Never writes, never raises.
        """
        cutoff = time.time() - days * 86400.0
        getter = getattr(self._memory, "get_study_log", None)
        if callable(getter):
            try:
                out: list[tuple[str, float]] = []
                for row in getter() or []:
                    if not isinstance(row, dict):
                        continue
                    topic = row.get("topic")
                    ts = row.get("ts")
                    if topic and isinstance(ts, (int, float)) and ts >= cutoff:
                        out.append((str(topic), float(ts)))
                return out
            except Exception:
                log.exception("get_study_log failed")
                return []
        try:
            db_path = Path(getattr(self._settings, "db_path", ""))
            if not str(db_path) or not db_path.exists():
                return []
            uri = db_path.resolve().as_uri() + "?mode=ro"
            con = sqlite3.connect(uri, uri=True, timeout=1.0)
            try:
                cur = con.execute(
                    "SELECT topic, ts FROM study_log WHERE ts >= ? "
                    "ORDER BY ts DESC LIMIT 500",
                    (cutoff,),
                )
                return [(str(t), float(ts)) for t, ts in cur.fetchall()]
            finally:
                con.close()
        except Exception:
            log.debug("read-only study_log query unavailable", exc_info=True)
            return []

    # ---------------------------------------------------------------- helpers
    def _quiet_hours(self, now: float | None = None) -> bool:
        """True inside the no-proactive-speech window (default 23:00–08:00)."""
        try:
            start = int(getattr(self._settings, "quiet_start", 23))
            end = int(getattr(self._settings, "quiet_end", 8))
        except (TypeError, ValueError):
            start, end = 23, 8
        if start == end:
            return False
        hour = time.localtime(time.time() if now is None else now).tm_hour
        if start < end:
            return start <= hour < end
        return hour >= start or hour < end

    def _spawn(self, coro: Coroutine) -> asyncio.Task | None:
        """create_task on the running loop; degrade without raising."""
        try:
            return asyncio.get_running_loop().create_task(coro)
        except RuntimeError:
            try:
                return asyncio.get_event_loop().create_task(coro)
            except Exception:
                log.error("no event loop available; proactive task dropped")
                coro.close()
                return None
