"""Drive JARVIS over the WebSocket like a real user and print what actually happened.

Usage:  python scripts/drive_agent.py [port] [case ...]

Connects, authenticates, sends each phrasing on "chat.user", and prints every
event that comes back (agent steps, engine topics, replies) with timings. This is
the "verify like a user" harness — it checks the RESULT, not that a topic fired.
"""
from __future__ import annotations

import asyncio
import json
import sys
import time

import websockets

PIN = "5858"

CASES = {
    "a": "make me a web fluid I can actually make at home and then test if it holds me",
    "b": "show me caffeine and then compare it to aspirin",
    "c": "design something to hold my phone on my desk and check it's strong enough",
    "d": "what's 17% of 340",
    "e": ("ok so i've been thinking, i want to make something that shoots a "
          "strand, like spiderman, figure out what it'd actually be made of and "
          "then check if it could hold someone my size, i'm like 75 kilos"),
    "f": "show me caffeine",
    "g": "what time is it",
    "h": "who are you and what can you actually do",
    "i": "fuse hydrogen and oxygen",
    "j": "teach me how a jet engine works",
    "k": "how do i make slime with stuff from cvs",
}

INTERESTING = (
    "agent.step", "chat.reply", "chat.ack", "chat.thinking", "molsim.show",
    "molecule.", "sim.", "simulation.", "scenario.", "design.", "rnd.",
    "research.", "code.", "whiteboard.draw", "hologram.load", "ui.open",
    "toast",
)


async def drive(port: int, keys: list[str], settle: float = 25.0) -> None:
    uri = f"ws://127.0.0.1:{port}/ws"
    async with websockets.connect(uri, max_size=None) as ws:
        await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("topic") == "auth.result":
                print("auth:", msg["data"])
                if not msg["data"].get("ok"):
                    return
                break

        for key in keys:
            text = CASES[key]
            print("\n" + "=" * 78)
            print(f"[{key}] USER: {text}")
            print("=" * 78)
            t0 = time.time()
            await ws.send(json.dumps({"topic": "chat.user", "data": {
                "text": text, "session": f"drive_{key}"}}))
            last = time.time()
            while time.time() - last < settle:
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=2.0)
                except asyncio.TimeoutError:
                    continue
                msg = json.loads(raw)
                topic, data = msg.get("topic", ""), msg.get("data")
                if not any(topic.startswith(p) for p in INTERESTING):
                    continue
                last = time.time()
                dt = f"{time.time() - t0:6.1f}s"
                if topic == "agent.step":
                    print(f"{dt}  STEP {data.get('phase'):5} {data.get('tool')} "
                          f"ok={data.get('ok')} args={json.dumps(data.get('args'))[:160]}")
                elif topic == "chat.reply":
                    print(f"{dt}  REPLY [{data.get('tier')}] speak="
                          f"{data.get('speak')} tools={data.get('tools')}")
                    print(f"        {data.get('text')}")
                elif topic == "chat.ack":
                    print(f"{dt}  ACK   {data.get('text')}")
                else:
                    blob = json.dumps(data, default=str)
                    print(f"{dt}  {topic}: {blob[:220]}")


if __name__ == "__main__":
    args = sys.argv[1:]
    port = int(args[0]) if args and args[0].isdigit() else 8023
    keys = [a for a in args if a in CASES] or list(CASES)
    asyncio.run(drive(port, keys))
