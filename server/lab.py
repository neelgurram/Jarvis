"""Robotics / Digital-Twin Lab — simulated rover (master plan Phase 19).

A 20x20 metre room holds a fixed obstacle layout and a single rover digital
twin. Missions send the rover to a goal; a 5 Hz tick steers it, avoids
obstacles, drains battery, and streams "lab.telemetry" for the HUD overlay
(Phase 17 integration). Mission completion speaks a JARVIS line via "chat.reply".

Real-hardware path (documented for later, Phase 19 steps): swap this kinematic
tick for a ROS 2 bridge — subscribe to /odom and /battery topics for telemetry
and publish goal poses to a Nav2 action server running against a Gazebo world.
The bus contract emitted here (lab.telemetry / lab.state) stays unchanged, so
the client HUD needs no modification when the real twin comes online.
"""
from __future__ import annotations

import asyncio
import logging
import math
import time
from datetime import datetime

log = logging.getLogger("jarvis.lab")

ROOM = (20.0, 20.0)
# Fixed layout: a table, two crates, and a wall segment, each [x, y, w, h].
OBSTACLES = [
    [8.0, 9.0, 4.0, 2.0],    # table
    [3.0, 14.0, 1.5, 1.5],   # crate
    [15.0, 5.0, 1.5, 1.5],   # crate
    [12.0, 12.0, 0.5, 5.0],  # wall segment
]

TICK_DT = 0.2       # 5 Hz
CRUISE_SPEED = 1.2  # m/s
BATTERY_DRAIN = 0.05
ARRIVE_RADIUS = 0.4
INFLATE = 0.5


class Lab:
    """Simulated rover digital twin (master plan Phase 19)."""

    def __init__(self, bus) -> None:
        self._bus = bus
        self._room = list(ROOM)
        self._obstacles = [list(o) for o in OBSTACLES]
        self._task: asyncio.Task | None = None
        self._total_dist = 1.0
        self._avoiding = False
        self._rover = self._fresh_rover()
        bus.subscribe("lab.command", self._on_command)

    def _fresh_rover(self) -> dict:
        return {
            "pos": [2.0, 2.0],
            "heading": 45.0,
            "speed": 0.0,
            "battery": 100.0,
            "mission": None,
            "log": [],
        }

    # -- command dispatch --------------------------------------------------
    async def _on_command(self, topic: str, data) -> None:
        if not isinstance(data, dict):
            return
        action = str(data.get("action", "")).lower()
        try:
            if action == "start_mission":
                await self._start_mission(data.get("goal"))
            elif action == "stop":
                await self._stop_mission()
            elif action == "reset":
                await self._reset()
            elif action == "telemetry":
                await self._bus.publish("lab.telemetry", self._telemetry_payload())
        except Exception:
            log.exception("lab command failed: %r", data)

    async def _start_mission(self, goal) -> None:
        try:
            gx, gy = float(goal[0]), float(goal[1])
        except (TypeError, ValueError, IndexError):
            self._log("Malformed goal — mission rejected.")
            await self._bus.publish("lab.state", self._state_payload())
            return
        if not (0.0 <= gx <= self._room[0] and 0.0 <= gy <= self._room[1]):
            self._log(f"Goal ({gx:.1f}, {gy:.1f}) out of bounds — mission rejected.")
            await self._bus.publish("lab.state", self._state_payload())
            return

        self._cancel_task()
        px, py = self._rover["pos"]
        self._total_dist = max(0.001, math.hypot(gx - px, gy - py))
        self._avoiding = False
        self._rover["mission"] = {
            "goal": [round(gx, 2), round(gy, 2)],
            "status": "active",
            "progress": 0,
            "started": time.time(),
        }
        self._log(f"Mission started — navigating to ({gx:.1f}, {gy:.1f}).")
        await self._bus.publish("lab.state", self._state_payload())
        self._task = asyncio.create_task(self._tick_loop())

    async def _stop_mission(self) -> None:
        self._cancel_task()
        mission = self._rover["mission"]
        if mission and mission["status"] == "active":
            mission["status"] = "aborted"
            self._log("Mission aborted by operator.")
        self._rover["speed"] = 0.0
        await self._bus.publish("lab.state", self._state_payload())

    async def _reset(self) -> None:
        self._cancel_task()
        self._rover = self._fresh_rover()
        self._total_dist = 1.0
        self._avoiding = False
        self._log("Rover reset to home position.")
        await self._bus.publish("lab.state", self._state_payload())

    # -- simulation --------------------------------------------------------
    async def _tick_loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(TICK_DT)
                await self._step(TICK_DT)
                await self._bus.publish("lab.telemetry", self._telemetry_payload())
                mission = self._rover["mission"]
                if mission is None or mission["status"] != "active":
                    break
        except asyncio.CancelledError:
            pass
        except Exception:
            log.exception("lab tick loop failed")

    async def _step(self, dt: float) -> None:
        rover = self._rover
        mission = rover["mission"]
        if not mission or mission["status"] != "active":
            return

        if rover["battery"] <= 0.0:
            rover["battery"] = 0.0
            rover["speed"] = 0.0
            mission["status"] = "aborted"
            self._log("Battery depleted — mission aborted.")
            await self._bus.publish("lab.state", self._state_payload())
            return

        gx, gy = mission["goal"]
        x, y = rover["pos"]
        dx, dy = gx - x, gy - y
        dist = math.hypot(dx, dy)

        if dist <= ARRIVE_RADIUS:
            rover["pos"] = [round(gx, 3), round(gy, 3)]
            rover["speed"] = 0.0
            mission["status"] = "complete"
            mission["progress"] = 100
            self._log("Waypoint reached — objective complete.")
            await self._bus.publish("lab.state", self._state_payload())
            await self._bus.publish(
                "chat.reply",
                {
                    "text": "Mission complete, sir. The rover has reached its objective.",
                    "speak": True,
                    "tier": "lab",
                },
            )
            return

        # Steer heading toward the goal with a bounded turn rate.
        desired = math.degrees(math.atan2(dy, dx))
        rover["heading"] = self._steer(rover["heading"], desired, 25.0)
        speed = CRUISE_SPEED

        # Obstacle avoidance: probe the next step, veer 35 degrees and slow if blocked.
        rad = math.radians(rover["heading"])
        nx = x + math.cos(rad) * speed * dt
        ny = y + math.sin(rad) * speed * dt
        if self._blocked(nx, ny):
            if not self._avoiding:
                self._log("Obstacle detected — rerouting.")
            self._avoiding = True
            rover["heading"] = (rover["heading"] + 35.0) % 360.0
            speed *= 0.5
            rad = math.radians(rover["heading"])
            nx = x + math.cos(rad) * speed * dt
            ny = y + math.sin(rad) * speed * dt
            if self._blocked(nx, ny):
                nx, ny = x, y  # hold position rather than clip into the obstacle
        else:
            self._avoiding = False

        nx = min(max(nx, 0.0), self._room[0])
        ny = min(max(ny, 0.0), self._room[1])
        rover["pos"] = [round(nx, 3), round(ny, 3)]
        rover["speed"] = round(speed, 3)
        rover["battery"] = round(max(0.0, rover["battery"] - BATTERY_DRAIN), 3)

        progress = int(max(0.0, min(100.0, (1.0 - dist / self._total_dist) * 100.0)))
        mission["progress"] = progress

    @staticmethod
    def _steer(current: float, desired: float, max_turn: float) -> float:
        diff = (desired - current + 180.0) % 360.0 - 180.0
        if diff > max_turn:
            diff = max_turn
        elif diff < -max_turn:
            diff = -max_turn
        return (current + diff) % 360.0

    def _blocked(self, x: float, y: float) -> bool:
        for ox, oy, ow, oh in self._obstacles:
            if (ox - INFLATE) <= x <= (ox + ow + INFLATE) and (
                oy - INFLATE
            ) <= y <= (oy + oh + INFLATE):
                return True
        return False

    # -- helpers -----------------------------------------------------------
    def _log(self, msg: str) -> None:
        stamp = datetime.now().strftime("%H:%M:%S")
        logl = self._rover["log"]
        logl.append(f"{stamp}  {msg}")
        del logl[:-30]  # keep only the last 30 entries

    def _rover_snapshot(self) -> dict:
        r = self._rover
        mission = None
        if r["mission"] is not None:
            m = r["mission"]
            mission = {
                "goal": list(m["goal"]),
                "status": m["status"],
                "progress": m["progress"],
                "started": m["started"],
            }
        return {
            "pos": list(r["pos"]),
            "heading": round(float(r["heading"]), 1),
            "speed": r["speed"],
            "battery": r["battery"],
            "mission": mission,
            "log": list(r["log"]),
        }

    def _telemetry_payload(self) -> dict:
        return {
            "rover": self._rover_snapshot(),
            "obstacles": [list(o) for o in self._obstacles],
            "room": list(self._room),
        }

    def _state_payload(self) -> dict:
        return self._telemetry_payload()

    def _cancel_task(self) -> None:
        if self._task is not None and not self._task.done():
            self._task.cancel()
        self._task = None

    def stop(self) -> None:
        """Cancel the mission tick cleanly (called from wiring.shutdown)."""
        self._cancel_task()
