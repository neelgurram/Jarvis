"""Whiteboard persistence (Phase 21 step 4) — boards saved into memory.

Client contract:
  -> whiteboard.command {action: "save"|"list"|"load", name, ops}
  <- whiteboard.boards {boards: [names]}
  <- whiteboard.board {name, ops}
"""
from __future__ import annotations

import logging

log = logging.getLogger("jarvis.whiteboard")


class WhiteboardStore:
    def __init__(self, memory, bus) -> None:
        self._memory = memory
        self._bus = bus
        bus.subscribe("whiteboard.command", self._on_command)

    async def _on_command(self, topic, data) -> None:
        if not isinstance(data, dict) or self._memory is None:
            return
        action = str(data.get("action", "")).lower()
        try:
            if action == "save":
                name = str(data.get("name", "") or "untitled").strip()[:60]
                ops = data.get("ops")
                if isinstance(ops, list):
                    self._memory.save_board(name, ops)
                    await self._bus.publish(
                        "toast", {"level": "info", "text": f"Board '{name}' saved, sir."}
                    )
                    await self._publish_list()
            elif action == "list":
                await self._publish_list()
            elif action == "load":
                name = str(data.get("name", "")).strip()
                ops = self._memory.load_board(name)
                if ops is not None:
                    await self._bus.publish("whiteboard.board", {"name": name, "ops": ops})
        except Exception:
            log.exception("whiteboard.command failed")

    async def _publish_list(self) -> None:
        await self._bus.publish(
            "whiteboard.boards", {"boards": self._memory.list_boards()}
        )
