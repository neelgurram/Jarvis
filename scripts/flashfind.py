"""Record the UI frame by frame while interacting, and find dark flashes.

A black box that appears for one or two frames is invisible to a screenshot and
invisible in review. Twice now it has been diagnosed from theory and twice the
theory was wrong, so this looks instead: CDP screencast captures every composited
frame while real mouse and keyboard events drive the UI, then each frame is
compared tile-by-tile against the running median. A tile that suddenly goes much
darker than it has ever been, and comes back, is the flash.

    python scripts/flashfind.py            # needs the server on :8020

Prints the frames and screen regions where it happened, and writes the worst
offenders out as PNGs to look at.
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_shot import _chrome, _free_port          # noqa: E402

W, H = 1280, 720
TILE = 80                     # analysis grid; a "black box" is many tiles wide
DARK_DROP = 42                # brightness fall (0-255) that counts as a flash


def _launch():
    port, profile = _free_port(), tempfile.mkdtemp(prefix="jflash_")
    proc = subprocess.Popen([
        _chrome(), "--headless=new", f"--remote-debugging-port={port}",
        f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
        "--hide-scrollbars", "--mute-audio", f"--window-size={W},{H}",
        "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "--disable-dev-shm-usage", "about:blank",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ws = ""
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(
                    f"http://127.0.0.1:{port}/json/list", timeout=1) as r:
                pages = [t for t in json.load(r) if t.get("type") == "page"]
            if pages:
                ws = pages[0]["webSocketDebuggerUrl"]
                break
        except Exception:
            time.sleep(0.3)
    return proc, profile, ws


def run() -> int:
    from websockets.sync.client import connect
    from PIL import Image
    import io

    proc, profile, ws_url = _launch()
    if not ws_url:
        print("could not start chrome")
        return 1

    frames: list[tuple[float, Image.Image]] = []
    try:
        with connect(ws_url, max_size=96 * 1024 * 1024) as ws:
            n = 0

            def send(method, params=None):
                nonlocal n
                n += 1
                ws.send(json.dumps({"id": n, "method": method, "params": params or {}}))
                return n

            def wait(ident, timeout=30):
                end = time.time() + timeout
                while time.time() < end:
                    msg = json.loads(ws.recv(timeout=max(0.1, end - time.time())))
                    if msg.get("id") == ident:
                        return msg
                    _stash(msg)
                return {}

            def _stash(msg):
                if msg.get("method") == "Page.screencastFrame":
                    p = msg["params"]
                    img = Image.open(io.BytesIO(base64.b64decode(p["data"]))).convert("L")
                    frames.append((time.time(), img.resize((W // 4, H // 4))))
                    send("Page.screencastFrameAck", {"sessionId": p["sessionId"]})

            def pump(seconds):
                end = time.time() + seconds
                while time.time() < end:
                    try:
                        _stash(json.loads(ws.recv(timeout=max(0.05, end - time.time()))))
                    except Exception:
                        break

            wait(send("Page.enable"))
            wait(send("Runtime.enable"))
            wait(send("Emulation.setDeviceMetricsOverride",
                      {"width": W, "height": H, "deviceScaleFactor": 1, "mobile": False}))
            wait(send("Page.addScriptToEvaluateOnNewDocument",
                      {"source": "try{sessionStorage.setItem('jarvis.pin','5858')}catch(e){}"}))
            wait(send("Page.navigate", {"url": "http://127.0.0.1:8020/"}))
            time.sleep(9)                      # let the boot sequence finish

            send("Page.startScreencast", {"format": "png", "quality": 80,
                                          "everyNthFrame": 1})
            pump(1.0)                          # a second of baseline

            def click(x, y):
                for kind in ("mousePressed", "mouseReleased"):
                    send("Input.dispatchMouseEvent",
                         {"type": kind, "x": x, "y": y, "button": "left",
                          "clickCount": 1})
                pump(0.7)

            def move(x, y):
                send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
                pump(0.45)

            # Real interactions, the ones a person actually does.
            move(6, 360)          # dock hot-zone: slides the rail in
            move(30, 300)         # hover a dock button
            click(30, 300)        # open a panel
            click(30, 340)        # open another
            move(640, 680)        # over the console
            click(640, 680)       # focus the command bar
            for ch in "hello":
                send("Input.dispatchKeyEvent", {"type": "char", "text": ch})
                pump(0.12)
            move(1090, 680)       # hover EXECUTE
            click(1090, 680)      # send
            pump(2.5)
            move(400, 200)        # back over the stage
            pump(1.0)
            send("Page.stopScreencast")
            pump(0.3)
    finally:
        proc.kill()
        proc.wait(timeout=10)
        shutil.rmtree(profile, ignore_errors=True)

    return analyse(frames)


def analyse(frames) -> int:
    from PIL import Image
    if len(frames) < 8:
        print(f"only {len(frames)} frames captured — nothing to analyse")
        return 1

    t0 = frames[0][0]
    gw, gh = frames[0][1].size
    tw = max(1, TILE // 4)
    cols, rows = gw // tw, gh // tw

    # Per-tile brightness for every frame.
    series: list[list[float]] = []
    for _t, img in frames:
        px = img.load()
        vals = []
        for r in range(rows):
            for c in range(cols):
                s = 0
                for y in range(r * tw, (r + 1) * tw, 2):
                    for x in range(c * tw, (c + 1) * tw, 2):
                        s += px[x, y]
                vals.append(s / max(1, (tw // 2) ** 2))
        series.append(vals)

    ntiles = cols * rows
    medians = []
    for i in range(ntiles):
        col = sorted(s[i] for s in series)
        medians.append(col[len(col) // 2])

    hits = []
    for fi, vals in enumerate(series):
        dark = [i for i in range(ntiles)
                if medians[i] - vals[i] > DARK_DROP and medians[i] > 25]
        if len(dark) >= 4:                      # a box, not a moving highlight
            hits.append((fi, len(dark), dark))

    print(f"frames captured : {len(frames)}")
    print(f"grid            : {cols}x{rows} tiles")
    print(f"flash frames    : {len(hits)}")
    if not hits:
        print("\nflashfind: no dark flashes detected")
        return 0

    out = os.path.join(tempfile.gettempdir(), "jarvis_flash")
    os.makedirs(out, exist_ok=True)
    hits.sort(key=lambda h: -h[1])
    for fi, count, dark in hits[:6]:
        secs = frames[fi][0] - t0
        rs = sorted({i // cols for i in dark})
        cs = sorted({i % cols for i in dark})
        print(f"  frame {fi:4d} at {secs:5.2f}s — {count} dark tiles, "
              f"rows {rs[0]}-{rs[-1]}, cols {cs[0]}-{cs[-1]}")
        frames[fi][1].resize((W // 2, H // 2)).save(
            os.path.join(out, f"flash_{fi:04d}.png"))
    print(f"\nworst frames written to {out}")
    print("flashfind: FLASHES DETECTED")
    return 2


if __name__ == "__main__":
    sys.exit(run())
