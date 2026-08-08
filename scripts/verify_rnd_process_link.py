"""Focused verification: CASE 3 (process/how-is-it-made) + CASE 4 (design->sim
link) for unified R&D mode, one fresh WS connection per case (port 8021)."""
import asyncio
import json
import sys

import websockets

URL = "ws://127.0.0.1:8021/ws"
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


async def gather(ws, want, timeout, settle=2.5):
    seen = {t: [] for t in want}
    got_all = None
    loop = asyncio.get_event_loop()
    deadline = loop.time() + timeout
    try:
        while loop.time() < deadline:
            raw = await asyncio.wait_for(ws.recv(), timeout=max(0.1, deadline - loop.time()))
            msg = json.loads(raw)
            t, d = msg.get("topic"), msg.get("data", {})
            if t in seen:
                seen[t].append(d)
            if all(seen[k] for k in want) and got_all is None:
                got_all = loop.time()
            if got_all is not None and loop.time() - got_all >= settle:
                break
    except asyncio.TimeoutError:
        pass
    except Exception as exc:
        print(f"    (socket closed mid-gather: {type(exc).__name__})")
    return seen


async def case3():
    print("=" * 70)
    print("CASE 3: rnd.request 'how is spider silk made'  (process/creation)")
    print("=" * 70)
    async with websockets.connect(URL, max_size=16 * 1024 * 1024) as ws:
        assert await auth(ws)
        await ws.send(json.dumps({"topic": "rnd.request",
                                  "data": {"query": "how is spider silk made"}}))
        seen = await gather(
            ws, ["rnd.dispatch", "sim.process", "simulate.request", "molsim.show"],
            timeout=180.0, settle=3.0)
    routed = seen["rnd.dispatch"][-1].get("kind") if seen["rnd.dispatch"] else None
    print("routed_to:", routed)
    print("sim.process marker fired:", bool(seen["sim.process"]))
    print("simulate.request fired:", bool(seen["simulate.request"]))
    ms = seen["molsim.show"]
    print("molsim.show fired:", len(ms), "| animates:", [m.get("animate") for m in ms][:5])
    ok = (routed in ("process", "simulation")
          and (bool(seen["simulate.request"]) or bool(seen["sim.process"]))
          and bool(ms))
    print("CASE 3 PASS:", ok)
    return ok


async def case4():
    print("=" * 70)
    print("CASE 4: design a web shooter, THEN 'test the web it shoots' (link)")
    print("=" * 70)
    async with websockets.connect(URL, max_size=16 * 1024 * 1024) as ws:
        assert await auth(ws)
        # warmup: the design (so R&D remembers the produced material)
        await ws.send(json.dumps({"topic": "rnd.request",
                                  "data": {"query": "design a web shooter"}}))
        await gather(ws, ["design.model"], timeout=120.0, settle=1.0)
        # now test what it shoots
        await ws.send(json.dumps({"topic": "rnd.request",
                                  "data": {"query": "test the web it shoots"}}))
        seen = await gather(
            ws, ["scenario.request", "sim.scenario", "rnd.accuracy"],
            timeout=90.0, settle=2.5)
    print("scenario.request fired:", bool(seen["scenario.request"]))
    s = seen["sim.scenario"][-1] if seen["sim.scenario"] else {}
    print("sim.scenario material:", s.get("material"), "holds:", s.get("holds"),
          "peak_N:", s.get("peak_tension_N"), "break_N:", s.get("break_force_N"))
    sc = [p for p in seen["rnd.accuracy"] if p.get("kind") == "scenario"]
    if sc:
        p = sc[-1]
        print(f"rnd.accuracy(scenario): verdict={p.get('verdict')} score={p.get('score')}")
        for c in p.get("checks", []):
            mark = "PASS" if c.get("passed") is True else "FAIL" if c.get("passed") is False else "n/a"
            print(f"    [{mark}] {c.get('name')}: {c.get('detail')}")
    ok = (bool(seen["scenario.request"]) and s.get("material") == "spider_dragline")
    print("CASE 4 PASS:", ok)
    return ok


async def main():
    r3 = await case3()
    print()
    r4 = await case4()
    print("\n==== VERDICT ====")
    print("CASE 3 process:", r3)
    print("CASE 4 design->sim link:", r4)
    sys.exit(0 if (r3 and r4) else 1)


asyncio.run(main())
