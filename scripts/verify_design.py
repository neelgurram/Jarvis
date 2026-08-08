"""Throwaway verification for server/design.py over the live WS bus (port 8021).

Auth with PIN, then:
  1. design.request "design a web shooter that stores fluid and shoots it"
     -> a design.model with 6+ named functional parts,
        a design.result with fluid_launcher analysis (reservoir mL, exit velocity,
        range), and an actual /assets/models/exports/<slug>.stl URL that is
        fetched and confirmed to be a real (binary) STL.
  2. design.request "design a simple phone stand"
     -> a design.result with structural/generic analysis.
"""
import asyncio
import json
import struct
import sys
import urllib.request

import websockets

HOST = "127.0.0.1:8021"
URL = f"ws://{HOST}/ws"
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


async def run_design(ws, query, timeout=120.0):
    """Publish a design.request; gather design.model + design.result + reply."""
    await ws.send(json.dumps({"topic": "design.request", "data": {"query": query}}))
    got = {"model": None, "result": None, "reply": None}
    try:
        while True:
            raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
            msg = json.loads(raw)
            t, d = msg.get("topic"), msg.get("data", {})
            if t == "design.model":
                got["model"] = d
            elif t == "design.result":
                got["result"] = d
            elif t == "chat.reply" and d.get("tier") == "design":
                got["reply"] = d.get("text", "")
            if got["model"] and got["result"] and got["reply"]:
                break
    except asyncio.TimeoutError:
        pass
    return got


def fetch_stl(url):
    full = f"http://{HOST}{url}"
    with urllib.request.urlopen(full, timeout=15) as r:
        data = r.read()
    is_ascii = data[:5] == b"solid"
    ntri = None
    if len(data) >= 84:
        ntri = struct.unpack("<I", data[80:84])[0]
    binary_ok = len(data) == 84 + (ntri or 0) * 50 if ntri is not None else False
    return {"bytes": len(data), "ascii": is_ascii, "binary_ok": binary_ok,
            "triangles": ntri, "head": data[:24]}


async def main():
    results = {}
    async with websockets.connect(URL, max_size=16 * 1024 * 1024) as ws:
        assert await auth(ws), "AUTH FAILED"
        print("authenticated OK\n")

        # 1) web shooter -> fluid_launcher
        got = await run_design(ws, "design a web shooter that stores fluid and shoots it")
        model, result = got["model"], got["result"]
        print("==== WEB SHOOTER ====")
        parts = (model or {}).get("spec", {}).get("parts", []) if model else []
        print("design.model parts:", len(parts))
        for p in parts:
            print(f"    {p['id']:16s} {p['shape']:9s} {p.get('function','')[:44]}")
        if result:
            a = result.get("analysis", {})
            print("analysis type:", a.get("type"))
            for k, v in (a.get("metrics") or {}).items():
                print(f"    {k} = {v.get('value')} {v.get('units')}")
            print("stl_url:", result.get("stl_url"))
            print("reply:", got["reply"])
            stl = fetch_stl(result["stl_url"]) if result.get("stl_url") else None
            print("STL:", stl)
            results["web"] = {"parts": len(parts), "atype": a.get("type"),
                              "metrics": a.get("metrics", {}), "stl": stl}
        print()

        # 2) phone stand -> structural/generic
        got = await run_design(ws, "design a simple phone stand")
        model, result = got["model"], got["result"]
        print("==== PHONE STAND ====")
        parts = (model or {}).get("spec", {}).get("parts", []) if model else []
        print("design.model parts:", len(parts))
        if result:
            a = result.get("analysis", {})
            print("analysis type:", a.get("type"))
            for k, v in (a.get("metrics") or {}).items():
                print(f"    {k} = {v.get('value')} {v.get('units')}")
            print("stl_url:", result.get("stl_url"))
            print("reply:", got["reply"])
            results["stand"] = {"parts": len(parts), "atype": a.get("type"),
                                "stl_url": result.get("stl_url")}

    print("\n==== VERDICT ====")
    w = results.get("web") or {}
    s = results.get("stand") or {}
    wm = w.get("metrics", {})
    web_ok = (
        w.get("parts", 0) >= 6
        and w.get("atype") == "fluid_launcher"
        and "reservoir_volume" in wm and "exit_velocity" in wm and "ideal_range" in wm
        and bool(w.get("stl")) and w["stl"]["binary_ok"]
    )
    stand_ok = (
        s.get("parts", 0) >= 1
        and s.get("atype") in ("structural", "generic", "mechanism", "container")
    )
    print("web shooter: parts>=6:", w.get("parts", 0) >= 6,
          "| fluid_launcher:", w.get("atype") == "fluid_launcher",
          "| reservoir mL:", wm.get("reservoir_volume", {}).get("value"),
          "| exit m/s:", wm.get("exit_velocity", {}).get("value"),
          "| range m:", wm.get("ideal_range", {}).get("value"),
          "| STL ok:", bool(w.get("stl")) and w["stl"]["binary_ok"])
    print("phone stand: parts:", s.get("parts"), "| analysis:", s.get("atype"),
          "| stl:", s.get("stl_url"))

    ok = web_ok and stand_ok
    print("\nALL CHECKS PASS:", ok)
    sys.exit(0 if ok else 1)


asyncio.run(main())
