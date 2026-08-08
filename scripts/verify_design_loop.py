"""Throwaway verification for server/design_loop.py over the live WS bus (8021).

Auth with PIN, then exercise the iterative loop the master spec demands:

  1. scenario.request "test 80 kg swinging on a kevlar strand"  -> baseline sim.scenario
  2. design.adjust   "make it thinner"        -> a NEW sim.scenario, smaller strand_mm,
                                                 lower safety factor
  3. design.adjust   "what if I weigh 100 kg" -> higher peak tension than step 2

Collects sim.scenario + chat.reply(tier=design/scenario) and prints the real
before/after numbers, then asserts the deltas.
"""
import asyncio
import json
import os
import sys

import websockets

_PORT = os.getenv("JARVIS_VERIFY_PORT", "8021")
URL = f"ws://127.0.0.1:{_PORT}/ws"
PIN = "5858"


async def auth(ws):
    first = json.loads(await ws.recv())
    if first.get("topic") == "auth.result" and first.get("data", {}).get("ok"):
        return True
    await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
    while True:
        msg = json.loads(await ws.recv())
        if msg.get("topic") == "auth.result":
            return bool(msg.get("data", {}).get("ok"))


async def collect(ws, topic, data, timeout=30.0):
    """Publish a request; gather until a sim.scenario AND a design/scenario reply
    arrive (or time out). Returns the LAST sim.scenario + all design replies."""
    await ws.send(json.dumps({"topic": topic, "data": data}))
    got = {"scenario": None, "replies": [], "iteration": None}
    saw_reply = False
    try:
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
            msg = json.loads(raw)
            t, d = msg.get("topic"), msg.get("data", {})
            if t == "sim.scenario":
                got["scenario"] = d
            elif t == "design.iteration":
                got["iteration"] = d
            elif t == "chat.reply" and d.get("tier") in ("design", "scenario"):
                got["replies"].append(d.get("text", ""))
                saw_reply = True
            if got["scenario"] is not None and saw_reply:
                # give a beat for a trailing iteration event, then stop
                break
    except asyncio.TimeoutError:
        pass
    return got


def show(tag, s):
    if not s:
        print(f"[{tag}] NO sim.scenario")
        return None
    print(f"[{tag}] material={s.get('material')} strand={s.get('strand_mm')}mm "
          f"mass={s.get('mass_kg')}kg peak={s.get('peak_tension_N')}N "
          f"break={s.get('break_force_N')}N holds={s.get('holds')} "
          f"SF={s.get('safety_factor')}")
    return s


async def main():
    async with websockets.connect(URL, max_size=8 * 1024 * 1024) as ws:
        assert await auth(ws), "AUTH FAILED"
        print("authenticated OK\n")

        # 1) baseline
        g0 = await collect(ws, "scenario.request",
                           {"query": "test 80 kg swinging on a kevlar strand"})
        base = show("baseline", g0["scenario"])
        for r in g0["replies"]:
            print("   reply:", r)
        print()

        # 2) make it thinner
        g1 = await collect(ws, "design.adjust", {"query": "make it thinner"})
        thin = show("thinner", g1["scenario"])
        for r in g1["replies"]:
            print("   reply:", r)
        print()

        # 3) what if I weigh 100 kg
        g2 = await collect(ws, "design.adjust", {"query": "what if I weigh 100 kg"})
        heavy = show("100 kg", g2["scenario"])
        for r in g2["replies"]:
            print("   reply:", r)
        print()

    print("==== VERDICT ====")
    ok = True
    if not (base and thin and heavy):
        print("FAIL: missing a sim.scenario somewhere")
        sys.exit(1)

    thinner_ok = float(thin["strand_mm"]) < float(base["strand_mm"])
    sf_drop_ok = float(thin["safety_factor"]) < float(base["safety_factor"])
    mass_ok = float(heavy["mass_kg"]) == 100.0
    tension_up_ok = float(heavy["peak_tension_N"]) > float(thin["peak_tension_N"])

    print(f"thinner strand ({base['strand_mm']} -> {thin['strand_mm']} mm):", thinner_ok)
    print(f"safety factor dropped ({base['safety_factor']} -> {thin['safety_factor']}):", sf_drop_ok)
    print(f"mass now 100 kg:", mass_ok)
    print(f"peak tension rose ({thin['peak_tension_N']} -> {heavy['peak_tension_N']} N):", tension_up_ok)

    ok = thinner_ok and sf_drop_ok and mass_ok and tension_up_ok
    print("\nALL CHECKS PASS:", ok)
    sys.exit(0 if ok else 1)


asyncio.run(main())
