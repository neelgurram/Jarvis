"""End-to-end check for hologram voice editing (Phases 26-27).

Connects to the running JARVIS server as a client and authenticates, then:

Section A — Phase 27 phrasebook verbs (instant, no LLM):
  "show me the iron man suit"  -> hologram.load {object: ironman}
  "make it realistic"          -> hologram.command {render_mode, mode: solid}
  "expand it"                  -> hologram.explode
  "expand just the helmet"     -> hologram.command {expand_part, query: helmet}
  "put the helmet back"        -> hologram.command {collapse_part, query: helmet}
  "collapse"                   -> hologram.reassemble

Section B — Phase 26 LLM edit translator (regression):
  PC hologram + three natural-language edits the regexes cannot handle.

Exit code 0 only if every case behaves. Usage: python scripts/holo_edit_e2e.py [pin]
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

# Plausible part names for the Iron Man GLTF model (viewer auto-groups meshes).
SUIT_PARTS = [
    "Helmet", "Faceplate", "Chest Plate", "Arc Reactor", "Back Plate",
    "Left Shoulder", "Right Shoulder", "Left Arm", "Right Arm",
    "Left Gauntlet", "Right Gauntlet", "Torso", "Waist",
    "Left Leg", "Right Leg", "Left Boot", "Right Boot",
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


async def say(ws, text: str, want_topic: str, timeout: float = 30.0):
    """Speak `text`; return (topic_arrived, topic_payload, chat.reply payload)."""
    await ws.send(json.dumps({"topic": "chat.user", "data": {"text": text}}))
    got = await recv_until(ws, {want_topic, "chat.reply"}, timeout=timeout)
    print(f'\nsaid: "{text}"')
    print(f"{want_topic:>18} ->", json.dumps(got.get(want_topic)))
    print(f'{"chat.reply":>18} ->', json.dumps(got.get("chat.reply")))
    return want_topic in got, got.get(want_topic), got.get("chat.reply")


async def main() -> int:
    failures: list[str] = []
    async with websockets.connect(URI) as ws:
        await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
        auth = await recv_until(ws, {"auth.result"}, timeout=10)
        if not auth.get("auth.result", {}).get("ok"):
            print("AUTH FAILED", auth)
            return 1
        print("authenticated")

        # ---------- Section A: Phase 27 phrasebook verbs (suit) ----------
        print("\n=== Section A: phrasebook verbs (iron man suit) ===")
        ok, load, _ = await say(ws, "show me the iron man suit", "hologram.load")
        if not ok or (load or {}).get("object") != "ironman":
            failures.append(f"suit did not load -> {load}")

        # Simulate viewer.js reporting the live parts list.
        await ws.send(json.dumps({
            "topic": "hologram.state",
            "data": {"object": "ironman", "exploded": False, "parts": SUIT_PARTS},
        }))
        await asyncio.sleep(0.3)  # let the bus deliver state before commands

        # (spoken text, expected topic, required data subset or None)
        cases_a = [
            ("make it realistic", "hologram.command",
             {"action": "render_mode", "mode": "solid"}),
            ("expand it", "hologram.explode", None),
            ("expand just the helmet", "hologram.command",
             {"action": "expand_part", "query": "helmet"}),
            ("put the helmet back", "hologram.command",
             {"action": "collapse_part", "query": "helmet"}),
            ("collapse", "hologram.reassemble", None),
        ]
        for text, want_topic, want_data in cases_a:
            ok, cmd, reply = await say(ws, text, want_topic, timeout=30)
            if not ok:
                failures.append(f'"{text}" -> no {want_topic} message')
            elif want_data is not None and (
                not isinstance(cmd, dict)
                or any(cmd.get(k) != v for k, v in want_data.items())
            ):
                failures.append(f'"{text}" -> {cmd} (wanted {want_data})')
            if not reply or not reply.get("text"):
                failures.append(f'"{text}" -> no spoken confirmation')

        # ---------- Section B: Phase 26 LLM translator (pc, regression) ----------
        print("\n=== Section B: LLM edit translator (pc) ===")
        # "pull up ..." rather than "show me ...": with the suit still live,
        # "show me" is also the highlight verb and depends on the compound-
        # alias check; "pull up" is unambiguously a projection verb.
        ok, load, _ = await say(ws, "pull up the desktop pc", "hologram.load")
        if not ok or (load or {}).get("object") != "pc":
            failures.append("pc did not load")

        await ws.send(json.dumps({
            "topic": "hologram.state",
            "data": {"object": "pc", "exploded": False, "parts": PC_PARTS},
        }))
        await asyncio.sleep(0.3)

        cases_b = [
            ("move the graphics card to the left", "move_part"),
            ("take off the side panel", "hide_part"),
            ("put everything back", "reset_layout"),
        ]
        for text, want in cases_b:
            ok, cmd, _ = await say(ws, text, "hologram.command", timeout=120)
            if not ok or not cmd or cmd.get("action") != want:
                failures.append(f'"{text}" -> {cmd} (wanted action {want})')

    print("\n" + ("ALL PASS" if not failures else "FAILURES:"))
    for f in failures:
        print(" -", f)
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
