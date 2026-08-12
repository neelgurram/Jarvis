"""Persist what the UNIVERSAL EDIT LAYER changed (client/js/ui/edit-mode.js).

The browser owns the editing; this owns the durable half. On ``edit.save``
{kind, name, slug, spec} we:

  * DESIGN   -> re-validate the edited spec through server/design.py, re-export
                a real STL, and republish ``design.result`` so the DOWNLOAD STL
                button points at the EDITED geometry, not the original.
  * anything -> write the spec as JSON under DATA_DIR/edits/<slug>-<ts>.json so
                the edit survives a reload, and report the path back.

HONESTY: the reply says exactly what happened. If the STL re-export fails we
say the JSON was kept and the STL was not rebuilt — we never claim a file that
does not exist. Nothing here re-runs the physics: an edited design has NOT been
re-analysed, and the reply says so.
"""
from __future__ import annotations

import json
import logging
import re
import time

from .config import DATA_DIR

log = logging.getLogger("jarvis.edit_save")

_EDITS_DIR = DATA_DIR / "edits"
_MAX_BYTES = 2_000_000  # a hand edit is kilobytes; anything bigger is a bug


def _slug(text: str) -> str:
    out = re.sub(r"[^a-z0-9]+", "_", str(text or "").lower()).strip("_")
    return out[:60] or "edit"


class EditStore:
    def __init__(self, bus=None) -> None:
        self.bus = bus
        if bus is not None:
            try:
                bus.subscribe("edit.save", self.on_save)
            except Exception:
                log.exception("edit store failed to subscribe to edit.save")

    async def on_save(self, topic: str, data) -> None:
        try:
            await self.save(data or {})
        except Exception:
            log.exception("edit.save failed")
            await self._reply(False, "I could not persist that edit, sir — see the log.")

    async def save(self, data: dict) -> dict:
        kind = str(data.get("kind") or "unknown")
        name = str(data.get("name") or kind)
        spec = data.get("spec")
        if not isinstance(spec, dict):
            await self._reply(False, "That subject handed me no saveable spec.")
            return {"ok": False}

        blob = json.dumps(spec, default=str)
        if len(blob) > _MAX_BYTES:
            await self._reply(False, "That edit is too large to store.")
            return {"ok": False}

        slug = _slug(data.get("slug") or name)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        path = None
        try:
            _EDITS_DIR.mkdir(parents=True, exist_ok=True)
            path = _EDITS_DIR / f"{slug}-{stamp}.json"
            path.write_text(
                json.dumps({"kind": kind, "name": name, "spec": spec},
                           indent=2, default=str),
                encoding="utf-8",
            )
        except Exception:
            log.exception("edit.save: writing %s failed", path)
            path = None

        stl_url = ""
        stl_note = ""
        if kind == "design":
            stl_url, stl_note = await self._reexport_design(spec, slug)

        if stl_url:
            message = (f"Saved {name} — STL re-exported from your edits. "
                       "Note: the edited geometry has NOT been re-analysed.")
        elif path is not None:
            message = f"Saved {name} to {path.name}." + (f" {stl_note}" if stl_note else "")
        else:
            message = "I could not write the edit to disk, sir."

        await self._reply(bool(path or stl_url), message,
                          path=str(path) if path else "", stl_url=stl_url, kind=kind)
        return {"ok": bool(path or stl_url), "path": str(path or ""), "stl_url": stl_url}

    async def _reexport_design(self, spec: dict, slug: str) -> tuple[str, str]:
        """Validate + tessellate the EDITED design spec into a fresh STL."""
        try:
            from .design import analyze, export_stl, validate_spec
        except Exception:
            log.exception("edit.save: design engine unavailable")
            return "", "The design engine is not loaded, so no STL was rebuilt."
        try:
            clean = validate_spec(spec)
            if not clean:
                return "", "The edited spec did not validate, so no STL was rebuilt."
            _path, url = export_stl(clean, f"{slug}-edited")
        except Exception:
            log.exception("edit.save: STL re-export failed")
            return "", "The STL re-export failed; the JSON was kept."

        # Republish so the live DOWNLOAD STL button follows the edit.
        try:
            result = {
                "name": clean.get("name", ""),
                "summary": clean.get("summary", ""),
                "analysis": analyze(clean),
                "parts": [{"id": p["id"], "name": p["name"], "function": p["function"]}
                          for p in clean.get("parts", [])],
                "stl_url": url,
                "caveats": ("Geometry edited by hand in EDIT MODE. The numbers "
                            "below are re-derived from the edited primitives; "
                            "nothing here validates that the device works."),
            }
            await self._publish("design.result", result)
        except Exception:
            log.exception("edit.save: republish failed")
        return url, ""

    async def _reply(self, ok: bool, message: str, **extra) -> None:
        await self._publish("edit.saved", {"ok": ok, "message": message, **extra})
        await self._publish("toast", {"level": "info" if ok else "warn", "text": message})

    async def _publish(self, topic: str, data: dict) -> None:
        if self.bus is not None:
            await self.bus.publish(topic, data)
