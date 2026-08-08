"""Throwaway verification for server/scenario.py over the live WS bus (port 8021).

Auth with PIN, then:
  1. scenario.request "test someone swinging on a kevlar strand at 80 kg"  -> HOLDS
  2. scenario.request a thin nylon/silk case                                -> SNAPS
  3. simulate.request "simulate making spider silk that holds me swinging"  -> a
     sim.scenario must fire as part of the pipeline.
Collects sim.scenario + chat.reply(tier=scenario) and prints the real numbers.
"""
import asyncio
import json
import sys

import websockets

URL = "ws://127.0.0.1:8021/ws"
PIN = "5858"


async def auth(ws):
    # server sends auth.required or auth.result first
    first = json.loads(await ws.recv())
    if first.get("topic") == "auth.result" and first.get("data", {}).get("ok"):
        return True
    await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
    while True:
        msg = json.loads(await ws.recv())
        if msg.get("topic") == "auth.result":
            return bool(msg.get("data", {}).get("ok"))


async def collect(ws, publish_topic, publish_data, want="sim.scenario", timeout=25.0):
    """Publish a request, then gather bus traffic until we see `want` (or time out)."""
    await ws.send(json.dumps({"topic": publish_topic, "data": publish_data}))
    got = {"scenario": None, "replies": []}
    try:
        while True:
            raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
            msg = json.loads(raw)
            t, d = msg.get("topic"), msg.get("data", {})
            if t == "sim.scenario":
                got["scenario"] = d
                # keep listening briefly for the accompanying reply
            elif t == "chat.reply" and d.get("tier") == "scenario":
                got["replies"].append(d.get("text", ""))
            if got["scenario"] is not None and got["replies"]:
                break
    except asyncio.TimeoutError:
        pass
    return got


def summarize(tag, s):
    if not s:
        print(f"[{tag}] NO sim.scenario received")
        return None
    print(f"[{tag}] sim.scenario:")
    for k in ("type", "material", "material_name", "mass_kg", "strand_mm",
              "angle_deg", "peak_tension_N", "break_force_N", "holds",
              "safety_factor"):
        print(f"    {k} = {s.get(k)}")
    return s


async def main():
    results = {}
    async with websockets.connect(URL, max_size=8 * 1024 * 1024) as ws:
        assert await auth(ws), "AUTH FAILED"
        print("authenticated OK\n")

        # 1) kevlar swing @ 80 kg -> holds
        got = await collect(
            ws, "scenario.request",
            {"query": "test someone swinging on a kevlar strand at 80 kg"},
        )
        s = summarize("kevlar swing 80kg", got["scenario"])
        for r in got["replies"]:
            print(f"    reply: {r}")
        results["kevlar"] = s
        print()

        # 2) a failing case: thin nylon strand
        got = await collect(
            ws, "scenario.request",
            {"query": "swing test on a 1 mm nylon strand at 80 kg"},
        )
        s = summarize("nylon 1mm swing 80kg", got["scenario"])
        for r in got["replies"]:
            print(f"    reply: {r}")
        results["nylon"] = s
        print()

        # 3) full simulation must fire a sim.scenario
        await ws.send(json.dumps({
            "topic": "simulate.request",
            "data": {"query": "simulate making spider silk that holds me swinging"},
        }))
        fired = None
        try:
            deadline = asyncio.get_event_loop().time() + 90.0
            while asyncio.get_event_loop().time() < deadline:
                raw = await asyncio.wait_for(ws.recv(), timeout=90.0)
                msg = json.loads(raw)
                if msg.get("topic") == "sim.scenario":
                    fired = msg.get("data", {})
                    break
        except asyncio.TimeoutError:
            pass
        s = summarize("FULL SIM -> auto swing", fired)
        results["sim_scenario_fired"] = bool(fired)

    print("\n==== VERDICT ====")
    k = results.get("kevlar") or {}
    n = results.get("nylon") or {}
    print("kevlar holds:", k.get("holds"), "| peak_N:", k.get("peak_tension_N"),
          "break_N:", k.get("break_force_N"), "SF:", k.get("safety_factor"))
    print("nylon  holds:", n.get("holds"), "| peak_N:", n.get("peak_tension_N"),
          "break_N:", n.get("break_force_N"), "SF:", n.get("safety_factor"))
    print("full-sim swing fired:", results.get("sim_scenario_fired"))

    ok = (k.get("holds") is True and n.get("holds") is False
          and results.get("sim_scenario_fired") is True)
    print("\nALL CHECKS PASS:", ok)
    sys.exit(0 if ok else 1)


asyncio.run(main())
