"""One-shot live verification of the free deep-reasoning tier (local-deep).

Connects to the running host over WebSocket, authenticates, then:
  1. asks a deep question  -> expects tier "local-deep" (times the answer)
  2. asks "what time is it" -> expects tier "instant"
  3. simple chat            -> expects tier "local"

Usage: python scripts/verify_deep_tier.py [port]
"""
from __future__ import annotations

import asyncio
import json
import sys
import time

import websockets

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8020
PIN = "5858"
URL = f"ws://127.0.0.1:{PORT}/ws"


async def ask(ws, text: str, timeout: float = 320.0) -> tuple[str, float, str]:
    """Send chat.user, return (tier, seconds, reply_head) of the next chat.reply."""
    start = time.perf_counter()
    await ws.send(json.dumps({"topic": "chat.user", "data": {"text": text}}))
    while True:
        raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
        msg = json.loads(raw)
        if msg.get("topic") == "chat.ack":
            print(f"   ack after {time.perf_counter() - start:.2f}s: "
                  f"{msg['data'].get('text', '')!r}")
        if msg.get("topic") == "chat.reply":
            took = time.perf_counter() - start
            data = msg.get("data") or {}
            return data.get("tier", "?"), took, str(data.get("text", ""))[:160]


async def main() -> int:
    async with websockets.connect(URL, max_size=8 * 1024 * 1024) as ws:
        await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
        while True:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
            if msg.get("topic") == "auth.result":
                if not (msg.get("data") or {}).get("ok"):
                    print("AUTH FAILED"); return 1
                break
        # Drain the greeting/hello burst briefly.
        try:
            while True:
                await asyncio.wait_for(ws.recv(), timeout=2.0)
        except asyncio.TimeoutError:
            pass

        failures = 0
        tests = [
            ("analyze the tradeoffs between interpreters and compilers in depth",
             "local-deep"),
            ("what time is it", "instant"),
            ("hello, how are you today?", "local"),
        ]
        for text, want in tests:
            print(f"\n>> {text!r}  (expect tier={want})")
            tier, took, head = await ask(ws, text)
            ok = tier == want
            failures += 0 if ok else 1
            print(f"   tier={tier} took={took:.2f}s {'PASS' if ok else 'FAIL'}")
            print(f"   reply: {head!r}")
        print(f"\n{'ALL PASS' if failures == 0 else f'{failures} FAILURE(S)'}")
        return failures


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
