"""Throwaway verification for the UNIFIED R&D mode over the live WS bus (8021).

Auth with PIN, then fire three rnd.request cases and collect the bus traffic,
printing the rnd.accuracy payloads (esp. the scenario physics re-verification):

  1. rnd.request "design a web shooter"
       -> design.request fires + design.model (a real spec) + rnd.accuracy(design)
  2. rnd.request "test if kevlar holds me swinging"
       -> scenario.request + sim.scenario + rnd.accuracy(scenario) that
          INDEPENDENTLY recomputed peak tension / break force and confirmed holds
  3. rnd.request "how is spider silk made"
       -> a process/creation step fires (simulate.request + molsim.show assemble)
  4. (design->sim link) rnd.request "design a web shooter" then
     rnd.request "test the web it shoots" -> scenario on spider_dragline
"""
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


async def _gather(ws, want_topics, timeout, settle, extra_sends=None):
    """Gather bus traffic on an OPEN socket until all want_topics seen (+settle
    drain) or timeout. Tolerates a mid-run close by returning what we have."""
    seen = {t: [] for t in want_topics}
    got_all_at = None
    loop = asyncio.get_event_loop()
    deadline = loop.time() + timeout
    try:
        while loop.time() < deadline:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=max(0.1, deadline - loop.time()))
            except asyncio.TimeoutError:
                break
            msg = json.loads(raw)
            t, d = msg.get("topic"), msg.get("data", {})
            if t in seen:
                seen[t].append(d)
            if all(seen[k] for k in want_topics) and got_all_at is None:
                got_all_at = loop.time()
            if got_all_at is not None and loop.time() - got_all_at >= settle:
                break
    except Exception as exc:  # connection reset mid-run — return partial
        print(f"    (socket closed mid-gather: {type(exc).__name__})")
    return seen


async def run_case(query, want_topics, timeout=120.0, settle=2.5, warmup=None):
    """Open a FRESH connection, optionally send a warmup request first (e.g. the
    design that a follow-up test depends on), then fire the rnd.request and
    gather. A fresh socket per case keeps one dropped connection from aborting
    the whole verification."""
    async with websockets.connect(URL, max_size=16 * 1024 * 1024) as ws:
        assert await auth(ws), "AUTH FAILED"
        if warmup is not None:
            # fire the warmup request and drain until we see its marker topics
            w_query, w_want, w_to = warmup
            await ws.send(json.dumps({"topic": "rnd.request", "data": {"query": w_query}}))
            await _gather(ws, w_want, w_to, 1.0)
        await ws.send(json.dumps({"topic": "rnd.request", "data": {"query": query}}))
        return await _gather(ws, want_topics, timeout, settle)


def show_accuracy(tag, payloads):
    if not payloads:
        print(f"[{tag}] NO rnd.accuracy received")
        return None
    p = payloads[-1]
    print(f"[{tag}] rnd.accuracy: verdict={p.get('verdict')} score={p.get('score')} "
          f"kind={p.get('kind')} subject={p.get('subject')!r}")
    print(f"    summary: {p.get('summary')}")
    for c in p.get("checks", []):
        pv = c.get("passed")
        mark = "PASS" if pv is True else "FAIL" if pv is False else "n/a "
        print(f"    [{mark}] {c.get('name')}: {c.get('detail')}")
    return p


async def main():
    out = {}

    # 1) DESIGN
    print("=" * 70)
    print("CASE 1: rnd.request 'design a web shooter'")
    print("=" * 70)
    seen = await run_case(
        "design a web shooter",
        ["rnd.dispatch", "design.request", "design.model", "rnd.accuracy"],
    )
    print("routed_to:", (seen["rnd.dispatch"][-1].get("kind") if seen["rnd.dispatch"] else None))
    print("design.request fired:", bool(seen["design.request"]))
    print("design.model fired:", bool(seen["design.model"]),
          "| parts:", len((seen["design.model"][-1].get("spec", {}).get("parts", []))
                          if seen["design.model"] else []))
    out["design_acc"] = show_accuracy("DESIGN", seen["rnd.accuracy"])
    out["design_routed"] = (seen["rnd.dispatch"][-1].get("kind")
                            if seen["rnd.dispatch"] else None)
    out["design_req"] = bool(seen["design.request"])
    out["design_model"] = bool(seen["design.model"])
    print()

    # 2) SCENARIO (physical hold test)
    print("=" * 70)
    print("CASE 2: rnd.request 'test if kevlar holds me swinging'")
    print("=" * 70)
    seen = await run_case(
        "test if kevlar holds me swinging",
        ["rnd.dispatch", "scenario.request", "sim.scenario", "rnd.accuracy"],
    )
    print("routed_to:", (seen["rnd.dispatch"][-1].get("kind") if seen["rnd.dispatch"] else None))
    print("scenario.request fired:", bool(seen["scenario.request"]))
    s = seen["sim.scenario"][-1] if seen["sim.scenario"] else {}
    print("sim.scenario:", {k: s.get(k) for k in
          ("material", "mass_kg", "strand_mm", "angle_deg",
           "peak_tension_N", "break_force_N", "holds", "safety_factor")})
    sc_acc = [p for p in seen["rnd.accuracy"] if p.get("kind") == "scenario"]
    out["scenario_acc"] = show_accuracy("SCENARIO", sc_acc or seen["rnd.accuracy"])
    out["scenario_routed"] = (seen["rnd.dispatch"][-1].get("kind")
                              if seen["rnd.dispatch"] else None)
    out["scenario_req"] = bool(seen["scenario.request"])
    out["sim_scenario"] = s
    print()

    # 3) PROCESS (how is it made)
    print("=" * 70)
    print("CASE 3: rnd.request 'how is spider silk made'")
    print("=" * 70)
    seen = await run_case(
        "how is spider silk made",
        ["rnd.dispatch", "simulate.request", "molsim.show"],
        timeout=150.0,
    )
    print("routed_to:", (seen["rnd.dispatch"][-1].get("kind") if seen["rnd.dispatch"] else None))
    print("simulate.request fired:", bool(seen["simulate.request"]))
    ms = list(seen["molsim.show"])
    print("molsim.show frames fired:", len(ms),
          "| animates:", [m.get("animate") for m in ms][:4])
    out["process_routed"] = (seen["rnd.dispatch"][-1].get("kind")
                             if seen["rnd.dispatch"] else None)
    out["process_sim_req"] = bool(seen["simulate.request"])
    out["process_show"] = bool(ms)
    print()

    # 4) DESIGN -> SIM LINK  (warmup design, same socket, then test what it shoots)
    print("=" * 70)
    print("CASE 4: design a web shooter, THEN 'test the web it shoots'")
    print("=" * 70)
    seen = await run_case(
        "test the web it shoots",
        ["scenario.request", "sim.scenario", "rnd.accuracy"], timeout=90.0,
        warmup=("design a web shooter", ["design.model"], 90.0),
    )
    s = seen["sim.scenario"][-1] if seen["sim.scenario"] else {}
    print("scenario.request fired:", bool(seen["scenario.request"]))
    print("sim.scenario material:", s.get("material"), "holds:", s.get("holds"),
          "peak_N:", s.get("peak_tension_N"), "break_N:", s.get("break_force_N"))
    sc_acc = [p for p in seen["rnd.accuracy"] if p.get("kind") == "scenario"]
    show_accuracy("DESIGN->SIM LINK", sc_acc or seen["rnd.accuracy"])
    out["link_material"] = s.get("material")
    out["link_scenario_req"] = bool(seen["scenario.request"])

    print("\n" + "=" * 70)
    print("VERDICT")
    print("=" * 70)
    c1 = (out.get("design_routed") == "design" and out.get("design_req")
          and out.get("design_model") and out.get("design_acc") is not None)
    sacc = out.get("scenario_acc") or {}
    holds_check = next((c for c in sacc.get("checks", [])
                        if "verdict matches" in c.get("name", "")), None)
    c2 = (out.get("scenario_routed") == "scenario" and out.get("scenario_req")
          and out.get("sim_scenario", {}).get("holds") is True
          and holds_check is not None and holds_check.get("passed") is True)
    c3 = (out.get("process_routed") in ("process", "simulation")
          and out.get("process_sim_req") and out.get("process_show"))
    c4 = (out.get("link_scenario_req")
          and out.get("link_material") == "spider_dragline")
    print("CASE 1 design + accuracy: ", c1)
    print("CASE 2 scenario + physics re-verify: ", c2)
    print("CASE 3 process/creation step fired: ", c3)
    print("CASE 4 design->sim link (spider_dragline):", c4)
    ok = c1 and c2 and c3 and c4
    print("\nALL CHECKS PASS:", ok)
    sys.exit(0 if ok else 1)


asyncio.run(main())
