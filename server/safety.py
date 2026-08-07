"""Safety and permission layer (master plan Phase 8, Section 18).

No delete, send, purchase, or system-critical action executes from a single
ambiguous command. Risky actions publish a confirm.request to every client and
block until an explicit confirm.response arrives (or time out as DENIED).
Gestures alone can never confirm a risky action — voice or click only.
"""
from __future__ import annotations

import asyncio
import uuid

from .event_bus import bus

RISKY_CATEGORIES = {"delete", "send", "purchase", "system", "paid_api", "automation"}

# Whitelist: action names that never need confirmation.
SAFE_ACTIONS = {
    "open_panel", "hologram_load", "whiteboard_draw", "query_state",
    "telemetry", "quiz", "explain", "scene_preview",
}


class Safety:
    def __init__(self) -> None:
        self._pending: dict[str, asyncio.Future] = {}
        bus.subscribe("confirm.response", self._on_response)

    async def _on_response(self, topic: str, data) -> None:
        fut = self._pending.pop(data.get("id", ""), None)
        if fut and not fut.done():
            fut.set_result(bool(data.get("approved")))

    def assess(self, action: str, category: str | None) -> str:
        if action in SAFE_ACTIONS and category not in RISKY_CATEGORIES:
            return "allow"
        if category in RISKY_CATEGORIES:
            return "confirm"
        return "allow"

    async def require_confirmation(
        self, category: str, description: str, detail: str = "", timeout: float = 45.0
    ) -> bool:
        cid = uuid.uuid4().hex[:10]
        fut: asyncio.Future = asyncio.get_event_loop().create_future()
        self._pending[cid] = fut
        await bus.publish(
            "confirm.request",
            {"id": cid, "category": category, "description": description, "detail": detail},
        )
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            self._pending.pop(cid, None)
            await bus.publish(
                "toast",
                {"level": "warn", "text": f"Confirmation timed out — {description} cancelled."},
            )
            return False


safety = Safety()
