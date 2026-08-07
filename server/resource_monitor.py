"""Resource gate — the always-on system monitor (master plan 4.2, Phase 0/1).

Every Task Core module checks CPU, RAM, and battery before launching heavy work.
This service samples psutil defensively, broadcasts "telemetry.update" on a fixed
cadence for the HUD, and exposes gate_ok() so callers can defer or degrade a task
when the host is constrained. Thresholds come from Phase 0 step 6 (config.Settings).
"""
from __future__ import annotations

import asyncio
import logging
import time

import psutil

log = logging.getLogger("jarvis.resource")


class ResourceMonitor:
    """Idle-Core resource monitor and gate (master plan Phase 1, section 4.2)."""

    def __init__(self, bus, settings) -> None:
        self._bus = bus
        self._settings = settings
        self._task: asyncio.Task | None = None
        self._latest: dict | None = None
        # Prime the CPU counter so the first real sample measures an interval.
        try:
            psutil.cpu_percent(interval=None)
        except Exception:  # pragma: no cover - platform dependent
            log.debug("cpu_percent priming failed", exc_info=True)
        self._interval = 4.0
        bus.subscribe("telemetry.get", self._on_get)
        bus.subscribe("voice.mode", self._on_voice_mode)

    async def _on_voice_mode(self, topic, data) -> None:
        """Standby (Idle Core): slow the broadcast loop to a heartbeat."""
        self._interval = 30.0 if (data or {}).get("standby") else 4.0

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> None:
        """Begin the 4-second telemetry broadcast loop."""
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    def stop(self) -> None:
        """Cancel the broadcast loop cleanly (called from wiring.shutdown)."""
        if self._task is not None:
            self._task.cancel()
            self._task = None

    async def _loop(self) -> None:
        try:
            while True:
                snap = self.snapshot()
                await self._bus.publish("telemetry.update", snap)
                await asyncio.sleep(self._interval)
        except asyncio.CancelledError:
            pass
        except Exception:  # a monitor fault must never take JARVIS down
            log.exception("telemetry loop failed")

    # -- sampling ----------------------------------------------------------
    def _collect(self) -> dict:
        """Read raw CPU / RAM / battery metrics, each guarded independently."""
        try:
            cpu = float(psutil.cpu_percent(interval=None))
        except Exception:
            cpu = 0.0
        try:
            vm = psutil.virtual_memory()
            ram = float(vm.percent)
            ram_used_gb = round(vm.used / (1024 ** 3), 2)
            ram_total_gb = round(vm.total / (1024 ** 3), 2)
        except Exception:
            ram, ram_used_gb, ram_total_gb = 0.0, 0.0, 0.0

        battery: float | None = None
        plugged: bool | None = None
        try:
            fn = getattr(psutil, "sensors_battery", None)
            batt = fn() if fn is not None else None
            if batt is not None:
                battery = float(batt.percent)
                plugged = bool(batt.power_plugged)
        except Exception:
            battery, plugged = None, None

        return {
            "cpu": round(cpu, 1),
            "ram": round(ram, 1),
            "ram_used_gb": ram_used_gb,
            "ram_total_gb": ram_total_gb,
            "battery": round(battery, 1) if battery is not None else None,
            "plugged": plugged,
        }

    def _gate_check(self, m: dict) -> tuple[bool, str]:
        """Apply the Phase 0 thresholds to a metrics dict."""
        s = self._settings
        if m["cpu"] > s.cpu_gate_pct:
            return (
                False,
                f"CPU at {m['cpu']:.0f} percent, above the {s.cpu_gate_pct:.0f} percent ceiling",
            )
        if m["ram"] > s.ram_gate_pct:
            return (
                False,
                f"Memory at {m['ram']:.0f} percent, above the {s.ram_gate_pct:.0f} percent ceiling",
            )
        if (
            m["battery"] is not None
            and not m["plugged"]
            and m["battery"] < s.battery_gate_pct
        ):
            return (
                False,
                f"Battery at {m['battery']:.0f} percent and unplugged, below the "
                f"{s.battery_gate_pct:.0f} percent floor",
            )
        return True, "Resources nominal, sir."

    def snapshot(self) -> dict:
        """Return the current telemetry with derived NOMINAL/CONSTRAINED state."""
        m = self._collect()
        ok, _ = self._gate_check(m)
        m["state"] = "NOMINAL" if ok else "CONSTRAINED"
        m["ts"] = time.time()
        self._latest = m
        return m

    def gate_ok(self, module: str = "") -> tuple[bool, str]:
        """True if a heavy module may launch now; otherwise False plus a reason."""
        m = self._collect()
        ok, reason = self._gate_check(m)
        if not ok and module:
            reason = f"{module} deferred: {reason}"
        return ok, reason

    async def _on_get(self, topic: str, data) -> None:
        """Answer an on-demand telemetry request immediately."""
        try:
            await self._bus.publish("telemetry.update", self.snapshot())
        except Exception:
            log.exception("telemetry.get failed")
