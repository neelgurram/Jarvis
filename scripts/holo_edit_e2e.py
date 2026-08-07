"""End-to-end check for natural-language hologram editing (Phase 26).

Connects to the running JARVIS server as a client, authenticates, loads the
PC hologram, reports the parts list the way viewer.js now does, then speaks
three manipulation phrases and prints every hologram.command / chat.reply
that comes back. Exit code 0 only if all three translate correctly.

Usage:  python scripts/holo_edit_e2e.py [pin]
"""
from __future__ import annotations

import asyncio
import json
import sys
import time

import websockets

URI = "ws://127.0.0.1:8020/ws"
PIN = sys.argv[1] if len(sys.argv) > 1 else "5858"

# What viewer.js publishes for the procedural PC model.
PC_PARTS = [
    "Chassis Frame", "Tempered Glass Panel", "Front Mesh Panel", "Motherboard",
    "CPU", "Cooler Cold Plate", "Heat Pipes", "Cooler Fin Stack", "Cooler Fan",
    "RAM Stick", "RAM Stick", "Chipset Heatsink", "M.2 NVMe SSD", "VRM Bank",
    "24-pin ATX Connector", "8-pin EPS Connector", "SATA Ports",
    "Rear I/O Block", "PCIe x16 Slot", "GPU Board", "GPU Shroud & Heatsink",
    "GPU Fan", "GPU Fan", "Power Supply", "Intake Fan", "Exhaust Fan",
    "Front I/O", "2.5-inch SSD",
]


async def recv_until(ws, topics: set[str], timeout: float = 90.0) -> dict:
    """Collect the first message for each topic in `topics` (ignores others)."""
    got: dict[str, dict] = {}
    deadline = time.monotonic() + timeout
    while set(topics) - set(got):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
        except asyncio.TimeoutError:
            break
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            continue
        topic = msg.get("topic", "")
        if topic in topics and topic not in got:
            got[topic] = msg.get("data")
    return got


async def main() -> int:
    failures: list[str] = []
    async with websockets.connect(URI) as ws:
        await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
        auth = await recv_until(ws, {"auth.result"}, timeout=10)
        if not auth.get("auth.result", {}).get("ok"):
            print("AUTH FAILED", auth)
            return 1
        print("authenticated")

        # 1. Load the PC hologram by voice.
        await ws.send(json.dumps(
            {"topic": "chat.user", "data": {"text": "show me the desktop pc"}}))
        got = await recv_until(ws, {"hologram.load", "chat.reply"}, timeout=30)
        print("hologram.load  ->", json.dumps(got.get("hologram.load")))
        print("chat.reply     ->", json.dumps(got.get("chat.reply")))
        if (got.get("hologram.load") or {}).get("object") != "pc":
            failures.append("pc did not load")

        # 2. Simulate viewer.js reporting the live parts list.
        await ws.send(json.dumps({
            "topic": "hologram.state",
            "data": {"object": "pc", "exploded": False, "parts": PC_PARTS},
        }))
        await asyncio.sleep(0.3)  # let the bus deliver state before commands

        # 3. Three natural-language edits the regex phrasebook cannot handle.
        cases = [
            ("move the graphics card to the left", "move_part"),
            ("take off the side panel", "hide_part"),
            ("put everything back", "reset_layout"),
        ]
        for text, want in cases:
            await ws.send(json.dumps(
                {"topic": "chat.user", "data": {"text": text}}))
            got = await recv_until(ws, {"hologram.command", "chat.reply"}, timeout=120)
            cmd = got.get("hologram.command")
            reply = got.get("chat.reply")
            print(f'\nsaid: "{text}"')
            print("hologram.command ->", json.dumps(cmd))
            print("chat.reply       ->", json.dumps(reply))
            if not cmd or cmd.get("action") != want:
                failures.append(f'"{text}" -> {cmd} (wanted action {want})')

    print("\n" + ("ALL PASS" if not failures else "FAILURES:"))
    for f in failures:
        print(" -", f)
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
