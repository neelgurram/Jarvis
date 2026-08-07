"""Budget governor — hard monthly caps on all paid APIs (master plan Phase 5).

Every paid call must pass ``can_spend`` first and be booked with ``record``.
Caps are $5.00 per calendar month, per API, never pooled, and reset on day 1.
State persists to ``DATA_DIR/budget.json`` so the caps survive restarts and a
crash can never silently forget prior spend.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Any

from .config import BUDGET_CAPS, DATA_DIR, settings

log = logging.getLogger("jarvis.budget")

_APIS = ("grok", "perplexity", "gen3d")


class BudgetGovernor:
    """Tracks and enforces the per-API monthly spending caps (Phase 5)."""

    def __init__(self, bus) -> None:
        self.bus = bus
        self.path = DATA_DIR / "budget.json"
        self.state: dict[str, Any] = self._load()
        self._check_rollover()  # a restart across a month boundary resets here
        bus.subscribe("budget.get", self._on_get)

    # ---- persistence -----------------------------------------------------

    @staticmethod
    def _current_month() -> str:
        return datetime.now().strftime("%Y-%m")

    def _default_state(self) -> dict[str, Any]:
        return {
            "month": self._current_month(),
            "spend": {api: 0.0 for api in _APIS},
            "warned": [],
            "log": [],
        }

    def _load(self) -> dict[str, Any]:
        try:
            with open(self.path, "r", encoding="utf-8") as fh:
                raw = json.load(fh)
        except (FileNotFoundError, json.JSONDecodeError, OSError, ValueError):
            return self._default_state()

        # Merge defensively — a corrupt or partial file must not crash startup.
        state = self._default_state()
        if isinstance(raw, dict):
            if isinstance(raw.get("month"), str):
                state["month"] = raw["month"]
            spend = raw.get("spend")
            if isinstance(spend, dict):
                for api in _APIS:
                    try:
                        state["spend"][api] = float(spend.get(api, 0.0))
                    except (TypeError, ValueError):
                        state["spend"][api] = 0.0
            warned = raw.get("warned")
            if isinstance(warned, list):
                state["warned"] = [w for w in warned if w in _APIS]
            logentries = raw.get("log")
            if isinstance(logentries, list):
                state["log"] = [e for e in logentries if isinstance(e, dict)][-50:]
        return state

    def _save(self) -> None:
        try:
            tmp = self.path.with_suffix(".json.tmp")
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(self.state, fh, indent=2)
            tmp.replace(self.path)
        except OSError:
            log.exception("budget: could not persist state")

    def _check_rollover(self) -> None:
        """Zero every counter when the calendar month changes (Phase 5 step 6)."""
        month = self._current_month()
        if self.state.get("month") != month:
            log.info("budget: month rollover %s -> %s, resetting all caps",
                     self.state.get("month"), month)
            self.state = self._default_state()
            self.state["month"] = month
            self._save()

    # ---- public API ------------------------------------------------------

    def can_spend(self, api: str, est_cost: float = 0.01) -> tuple[bool, str]:
        """Return (allowed, reason). Never permit a call that would breach the cap."""
        self._check_rollover()
        cap = BUDGET_CAPS.get(api)
        if cap is None:
            return False, f"There is no budget line for {api}, sir."
        try:
            est = max(0.0, float(est_cost))
        except (TypeError, ValueError):
            est = 0.01
        spent = float(self.state["spend"].get(api, 0.0))
        if spent + est > cap:
            return (
                False,
                f"The {api} budget is spent for this month — "
                f"${spent:.2f} of ${cap:.2f}, sir.",
            )
        return True, ""

    def record(self, api: str, cost: float, note: str = "") -> None:
        """Book a paid call: add spend, log it, persist, and broadcast status."""
        self._check_rollover()
        if api not in self.state["spend"]:
            self.state["spend"][api] = 0.0
        try:
            amount = max(0.0, float(cost))
        except (TypeError, ValueError):
            amount = 0.0

        self.state["spend"][api] = round(self.state["spend"][api] + amount, 6)
        self.state["log"].append(
            {
                "api": api,
                "cost": round(amount, 6),
                "note": str(note)[:200],
                "ts": datetime.now().isoformat(timespec="seconds"),
            }
        )
        self.state["log"] = self.state["log"][-50:]

        cap = BUDGET_CAPS.get(api)
        if cap and self.state["spend"][api] >= cap * settings.budget_warn_fraction \
                and api not in self.state["warned"]:
            self.state["warned"].append(api)
            self._save()
            self._emit(
                "toast",
                {
                    "level": "warn",
                    "text": (
                        f"Sir, the {api} budget has reached 80 percent — "
                        f"${self.state['spend'][api]:.2f} of ${cap:.2f}."
                    ),
                },
            )
        else:
            self._save()

        self._emit("budget.update", self.status())

    def reset_api(self, api: str) -> None:
        """Zero one API's month-to-date spend (dev tool for cap simulations)."""
        self._check_rollover()
        if api in self.state["spend"]:
            self.state["spend"][api] = 0.0
            self.state["warned"] = [w for w in self.state.get("warned", []) if w != api]
            self.state["log"] = [
                e for e in self.state.get("log", []) if e.get("api") != api
            ]
            self._save()
            self._emit("budget.update", self.status())

    def status(self) -> dict[str, Any]:
        """Dashboard snapshot: per-API spend/remaining plus days until reset."""
        self._check_rollover()
        apis: dict[str, Any] = {}
        for name, cap in BUDGET_CAPS.items():
            spent = float(self.state["spend"].get(name, 0.0))
            remaining = max(0.0, cap - spent)
            pct = round(spent / cap * 100.0, 1) if cap else 0.0
            apis[name] = {
                "spent": round(spent, 4),
                "cap": cap,
                "remaining": round(remaining, 4),
                "pct": pct,
            }
        return {
            "month": self.state["month"],
            "days_until_reset": self._days_until_reset(),
            "apis": apis,
            "log": self.state["log"][-15:],
        }

    # ---- helpers ---------------------------------------------------------

    @staticmethod
    def _days_until_reset() -> int:
        now = datetime.now()
        if now.month == 12:
            nxt = datetime(now.year + 1, 1, 1)
        else:
            nxt = datetime(now.year, now.month + 1, 1)
        return (nxt.date() - now.date()).days

    def _emit(self, topic: str, data: Any) -> None:
        try:
            self.bus.publish_soon(topic, data)
        except Exception:  # emitting must never break a spend record
            log.exception("budget: failed to publish %s", topic)

    async def _on_get(self, topic: str, data) -> None:
        """Answer 'budget.get' with the current dashboard on 'budget.update'."""
        try:
            await self.bus.publish("budget.update", self.status())
        except Exception:
            log.exception("budget: failed to answer budget.get")
