"""Smart-Home Command Center — simulated device layer (master plan Phase 18).

Per Phase 18 step: virtual/simulated devices come first, before any real
Home Assistant / Node-RED hardware bridge. All device, scene, and automation
state lives in memory here. Risky actions (unlocking the door, the all-off
scene) route through the Phase 8 safety layer for explicit confirmation.

Real-hardware path (documented for later): replace the in-memory `_devices`
mutations with Home Assistant REST/WebSocket calls, and drive `_automations`
from Node-RED flows — the bus contract published here stays identical.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime

from .safety import safety

log = logging.getLogger("jarvis.smarthome")


def _clamp(value, low: float, high: float, default: float = 0.0) -> float:
    """Coerce to a number and clamp into [low, high]; fall back on garbage input."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        v = default
    if v < low:
        return low
    if v > high:
        return high
    return v


class SmartHome:
    """Simulated smart-home command center (master plan Phase 18/18.5/18.7)."""

    def __init__(self, bus) -> None:
        self._bus = bus
        self._paused = False
        self._thermo_ts = time.time()

        self._devices: dict[str, dict] = {
            "desk_lamp": {"on": False, "brightness": 80},
            "ceiling_light": {"on": False, "brightness": 70},
            "thermostat": {"target_c": 21.5, "current_c": 21.5},
            "speaker": {"on": False, "volume": 20, "playing": None},
            "blinds": {"position": 100},
            "door_lock": {"locked": True},
            "coffee_maker": {"on": False, "brewing": False},
        }

        # Scene name -> device-mutation callable (master plan 18.5).
        self._scenes: dict[str, "callable"] = {
            "study_mode": self._scene_study_mode,
            "movie_night": self._scene_movie_night,
            "wake_up": self._scene_wake_up,
            "all_off": self._scene_all_off,
        }

        # Automations carry an internal "trigger" for the Phase 18.7 explain flow.
        self._automations: dict[str, dict] = {
            "evening_lights": {
                "enabled": True,
                "description": "After 19:00, bring the ceiling light up to 60 percent.",
                "trigger": "the local clock passing 19:00",
                "last_fired": None,
            },
            "study_focus": {
                "enabled": True,
                "description": "When study mode runs, pause speaker notifications for deep focus.",
                "trigger": "the study mode scene being executed",
                "last_fired": None,
            },
            "away_lock": {
                "enabled": True,
                "description": "When the all-off scene runs, lock the front door.",
                "trigger": "the all-off scene being executed",
                "last_fired": None,
            },
        }

        bus.subscribe("smarthome.command", self._on_command)
        # Announce initial state once, without blocking construction.
        bus.publish_soon("smarthome.state", self._state_payload())

    # -- command dispatch --------------------------------------------------
    async def _on_command(self, topic: str, data) -> None:
        if not isinstance(data, dict):
            return
        action = str(data.get("action", "")).lower()
        try:
            if action == "toggle":
                await self._do_toggle(data)
            elif action == "set":
                await self._do_set(data)
            elif action == "scene":
                await self._do_scene(data)
            elif action == "pause_automations":
                self._paused = True
            elif action == "resume_automations":
                self._paused = False
            elif action == "explain":
                await self._do_explain(data)
            elif action == "query":
                pass  # falls through to a fresh state publish
            else:
                return  # unknown action: nothing to change, nothing to publish

            self._check_time_automations()
            await self._publish_state()
        except Exception:
            log.exception("smarthome command failed: %r", data)

    async def _do_toggle(self, data: dict) -> None:
        name = str(data.get("device", ""))
        dev = self._devices.get(name)
        if dev is None:
            return
        if name == "door_lock":
            if dev["locked"]:
                ok = await safety.require_confirmation(
                    "automation",
                    "Unlock the front door",
                    "A toggle command requested unlocking the door lock.",
                )
                if not ok:
                    return
                dev["locked"] = False
            else:
                dev["locked"] = True
            return
        if name == "blinds":
            dev["position"] = 0 if dev["position"] > 50 else 100
            return
        if "on" in dev:
            dev["on"] = not dev["on"]
            if name == "coffee_maker":
                dev["brewing"] = dev["on"]
            if name == "speaker" and not dev["on"]:
                dev["playing"] = None

    async def _do_set(self, data: dict) -> None:
        name = str(data.get("device", ""))
        key = str(data.get("key", ""))
        value = data.get("value")
        dev = self._devices.get(name)
        if dev is None or key not in dev:
            return

        if name == "door_lock" and key == "locked":
            want = bool(value)
            if not want and dev["locked"]:
                ok = await safety.require_confirmation(
                    "automation",
                    "Unlock the front door",
                    "A set command requested unlocking the door lock.",
                )
                if not ok:
                    return
            dev["locked"] = want
            return

        if key in ("brightness", "volume", "position"):
            dev[key] = int(_clamp(value, 0, 100))
        elif key == "target_c":
            dev[key] = round(_clamp(value, 10.0, 30.0, default=21.0), 1)
        elif key == "on":
            dev[key] = bool(value)
            if name == "coffee_maker":
                dev["brewing"] = dev["on"]
            if name == "speaker" and not dev["on"]:
                dev["playing"] = None
        elif key == "playing":
            dev[key] = None if value in (None, "") else str(value)
        elif key == "brewing":
            dev[key] = bool(value)
        else:
            dev[key] = value

    async def _do_scene(self, data: dict) -> None:
        scene = str(data.get("scene", ""))
        run = self._scenes.get(scene)
        if run is None:
            return
        if scene == "all_off":
            ok = await safety.require_confirmation(
                "automation",
                "Run the all-off scene and lock up",
                "The all-off scene powers down every device and locks the front door.",
            )
            if not ok:
                await self._bus.publish(
                    "toast", {"level": "info", "text": "All-off scene cancelled, sir."}
                )
                return
        run()
        # Scene-triggered automations (master plan 18.7).
        if scene == "study_mode":
            self._fire_automation("study_focus")
        elif scene == "all_off":
            if self._fire_automation("away_lock"):
                self._devices["door_lock"]["locked"] = True

    async def _do_explain(self, data: dict) -> None:
        name = str(data.get("automation", ""))
        auto = self._automations.get(name)
        pretty = name.replace("_", " ")
        if auto is None:
            await self._bus.publish(
                "smarthome.explain",
                {"automation": name, "text": f"I have no automation named {pretty}, sir."},
            )
            return
        if auto["last_fired"]:
            when = datetime.fromtimestamp(auto["last_fired"]).strftime("%H:%M:%S")
            timing = f"It last fired at {when}"
        else:
            timing = "It has not fired yet this session"
        text = (
            f"The {pretty} automation is triggered by {auto['trigger']}, sir. "
            f"{auto['description']} {timing}."
        )
        await self._bus.publish(
            "smarthome.explain", {"automation": name, "text": text}
        )

    # -- scenes ------------------------------------------------------------
    def _scene_study_mode(self) -> None:
        self._devices["desk_lamp"].update(on=True, brightness=100)
        self._devices["ceiling_light"].update(on=True, brightness=40)
        self._devices["blinds"]["position"] = 0
        self._devices["thermostat"]["target_c"] = 21.0
        self._devices["speaker"].update(on=True, volume=20, playing="lo-fi focus")

    def _scene_movie_night(self) -> None:
        self._devices["desk_lamp"].update(on=False)
        self._devices["ceiling_light"].update(on=True, brightness=15)
        self._devices["blinds"]["position"] = 0
        self._devices["thermostat"]["target_c"] = 22.0
        self._devices["speaker"].update(on=True, volume=35, playing="ambient score")

    def _scene_wake_up(self) -> None:
        self._devices["desk_lamp"].update(on=True, brightness=60)
        self._devices["ceiling_light"].update(on=True, brightness=80)
        self._devices["blinds"]["position"] = 100
        self._devices["thermostat"]["target_c"] = 21.5
        self._devices["speaker"].update(on=True, volume=25, playing="morning jazz")
        self._devices["coffee_maker"].update(on=True, brewing=True)

    def _scene_all_off(self) -> None:
        self._devices["desk_lamp"].update(on=False)
        self._devices["ceiling_light"].update(on=False)
        self._devices["speaker"].update(on=False, playing=None)
        self._devices["blinds"]["position"] = 0
        self._devices["coffee_maker"].update(on=False, brewing=False)

    # -- automations -------------------------------------------------------
    def _fire_automation(self, name: str) -> bool:
        auto = self._automations.get(name)
        if not auto or not auto["enabled"] or self._paused:
            return False
        auto["last_fired"] = time.time()
        return True

    def _check_time_automations(self) -> None:
        """Simulate evening_lights by inspecting the clock on each command."""
        if self._paused:
            return
        auto = self._automations["evening_lights"]
        if not auto["enabled"]:
            return
        if datetime.now().hour >= 19:
            ceiling = self._devices["ceiling_light"]
            if not (ceiling["on"] and ceiling["brightness"] >= 60):
                ceiling.update(on=True, brightness=60)
                auto["last_fired"] = time.time()

    # -- state -------------------------------------------------------------
    def _drift_thermostat(self) -> None:
        """Lazily move current_c toward target_c based on elapsed wall time."""
        now = time.time()
        elapsed = max(0.0, now - self._thermo_ts)
        self._thermo_ts = now
        thermo = self._devices["thermostat"]
        gap = thermo["target_c"] - thermo["current_c"]
        if abs(gap) < 1e-3:
            thermo["current_c"] = round(float(thermo["target_c"]), 2)
            return
        step = 0.15 * elapsed  # roughly 0.15 C per second toward the setpoint
        if step >= abs(gap):
            thermo["current_c"] = round(float(thermo["target_c"]), 2)
        else:
            thermo["current_c"] = round(thermo["current_c"] + (step if gap > 0 else -step), 2)

    def _state_payload(self) -> dict:
        self._drift_thermostat()
        return {
            "devices": {k: dict(v) for k, v in self._devices.items()},
            "scenes": list(self._scenes.keys()),
            "automations": [
                {
                    "name": name,
                    "enabled": a["enabled"],
                    "description": a["description"],
                    "last_fired": a["last_fired"],
                }
                for name, a in self._automations.items()
            ],
            "paused": self._paused,
        }

    async def _publish_state(self) -> None:
        await self._bus.publish("smarthome.state", self._state_payload())
