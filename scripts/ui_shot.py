"""Screenshot the JARVIS client from headless Chrome.

Visual work needs a picture. The in-app browser pane does not always composite,
and `chrome --screenshot` fires at the load event — long before a WebGL scene
has settled. So this drives Chrome over the DevTools protocol and takes the shot
on a clock we control.

    python scripts/ui_shot.py out.png            # ambient, 6s settle
    python scripts/ui_shot.py out.png --wait 9
    python scripts/ui_shot.py out.png --js "JBus.emit('hologram.load',{id:'atom'})"

Exits non-zero with the reason if anything fails, so it is usable in a check.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

CHROME = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
]


def _chrome() -> str:
    for p in CHROME:
        if os.path.exists(p):
            return p
    for name in ("google-chrome", "chromium", "chrome"):
        p = shutil.which(name)
        if p:
            return p
    raise SystemExit("no Chrome/Edge found")


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def shot(url: str, out: str, wait: float = 6.0, js: str = "",
         width: int = 1280, height: int = 720, pin: str = "",
         js_timeout: float = 600.0) -> str:
    from websockets.sync.client import connect      # uvicorn already pulls this

    port, profile = _free_port(), tempfile.mkdtemp(prefix="jshot_")
    proc = subprocess.Popen([
        _chrome(), "--headless=new", f"--remote-debugging-port={port}",
        f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
        "--hide-scrollbars", "--mute-audio", f"--window-size={width},{height}",
        # SwiftShader: no GPU in a headless session, but WebGL must still work.
        "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "--disable-dev-shm-usage", "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    try:
        ws_url, deadline = "", time.time() + 30
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(
                        f"http://127.0.0.1:{port}/json/list", timeout=1) as r:
                    tabs = json.load(r)
                page = [t for t in tabs if t.get("type") == "page"]
                if page:
                    ws_url = page[0]["webSocketDebuggerUrl"]
                    break
            except Exception:
                time.sleep(0.3)
        if not ws_url:
            raise SystemExit("chrome devtools never came up")

        with connect(ws_url, max_size=64 * 1024 * 1024) as ws:
            n = 0

            def cmd(method, params=None, timeout=90):
                nonlocal n
                n += 1
                ws.send(json.dumps({"id": n, "method": method,
                                    "params": params or {}}))
                end = time.time() + timeout
                while time.time() < end:
                    msg = json.loads(ws.recv(timeout=end - time.time()))
                    if msg.get("id") == n:
                        if "error" in msg:
                            raise SystemExit(f"{method}: {msg['error']}")
                        return msg.get("result", {})
                raise SystemExit(f"{method}: timed out")

            cmd("Page.enable")
            cmd("Runtime.enable")
            cmd("Emulation.setDeviceMetricsOverride", {
                "width": width, "height": height,
                "deviceScaleFactor": 1, "mobile": False})
            # Capture page errors from the very first script. A module that
            # throws on import leaves no trace in a screenshot — the feature is
            # simply absent — so this is the difference between "it broke" and
            # a name and a line number.
            cmd("Page.addScriptToEvaluateOnNewDocument", {"source": (
                "window.__errs=[];"
                "addEventListener('error',e=>__errs.push("
                "  (e.message||'')+' @ '+(e.filename||'')+':'+(e.lineno||0)));"
                "addEventListener('unhandledrejection',e=>__errs.push("
                "  'unhandled: '+(e.reason&&e.reason.message||e.reason)));"
                "['error','warn'].forEach(k=>{const o=console[k];"
                "  console[k]=(...a)=>{__errs.push(k+': '+a.join(' '));o(...a)};});"
            )})
            if pin:
                # Seed the code BEFORE any script runs, or bus.js raises the
                # lock screen and we photograph a keypad instead of the stage.
                cmd("Page.addScriptToEvaluateOnNewDocument", {"source":
                    f"try{{sessionStorage.setItem('jarvis.pin',{pin!r})}}catch(e){{}}"})
            cmd("Page.navigate", {"url": url})
            time.sleep(wait)           # let the scene settle on a real clock
            if js:
                # A --js that awaits a whole lesson can run for minutes; the
                # default command timeout is sized for a page, not a workflow.
                got = cmd("Runtime.evaluate", {
                    "expression": js, "awaitPromise": True,
                    "returnByValue": True}, timeout=js_timeout)
                val = (got.get("result") or {}).get("value")
                if val is not None:
                    print(json.dumps(val, indent=2)[:4000], file=sys.stderr)
                time.sleep(3.5)
            got = cmd("Page.captureScreenshot", {"format": "png"})
            with open(out, "wb") as f:
                f.write(base64.b64decode(got["data"]))
        return out
    finally:
        proc.kill()
        proc.wait(timeout=10)
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--url", default="http://127.0.0.1:8020/?pin=5858")
    ap.add_argument("--wait", type=float, default=6.0)
    ap.add_argument("--js", default="")
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--height", type=int, default=720)
    ap.add_argument("--pin", default="5858")
    ap.add_argument("--js-timeout", type=float, default=600.0)
    a = ap.parse_args()
    print(shot(a.url, a.out, a.wait, a.js, a.width, a.height, a.pin,
           a.js_timeout))
    sys.exit(0)
