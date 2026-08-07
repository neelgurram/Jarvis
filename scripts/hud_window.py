"""Always-on-top HUD window shell for JARVIS (master plan Phase 17, overlay mode).

Opens the JARVIS web client in a small (420x300) frameless, always-on-top,
transparent-ish desktop window using pywebview, so the HUD floats over the
normal desktop like a suit operating system readout.

By default it loads:

    http://localhost:8020/?hud=1

The full client renders fine at this size — chat.js/hud.js need no special
``?hud=1`` handling; the flag exists so future styling can key off it.

Usage:
    python scripts/hud_window.py                       # default localhost host
    python scripts/hud_window.py http://victus:8020    # explicit host
    JARVIS_URL=http://100.64.0.7:8020 python scripts/hud_window.py

Requires:
    pip install pywebview

Behavior notes:
- The window parks itself in the bottom-right corner of the primary screen
  when screen geometry is available, otherwise pywebview centers it.
- ``easy_drag`` is enabled: click-drag anywhere on the window body to move it.
- True per-pixel transparency depends on the platform backend; if the backend
  rejects it, the shell retries once as a normal opaque window so the HUD
  still comes up.
"""
from __future__ import annotations

import os
import sys

WIDTH = 420
HEIGHT = 300
DEFAULT_URL = "http://localhost:8020"


def hud_url() -> str:
    """Resolve the client URL (argv > JARVIS_URL env > default) with ?hud=1."""
    base = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("JARVIS_URL", DEFAULT_URL)
    base = base.strip().rstrip("/")
    if "?" in base:
        return base + "&hud=1"
    return base + "/?hud=1"


def main() -> int:
    try:
        import webview
    except ImportError:
        print("pywebview is not installed — the JARVIS HUD window shell needs it.")
        print("Install it with:")
        print("    pip install pywebview")
        return 1

    url = hud_url()

    # Park in the bottom-right corner if we can read the primary screen size.
    x = y = None
    try:
        screen = webview.screens[0]
        x = max(0, int(screen.width) - WIDTH - 24)
        y = max(0, int(screen.height) - HEIGHT - 96)
    except Exception:
        pass  # unknown geometry — pywebview will center the window

    kwargs = dict(
        width=WIDTH,
        height=HEIGHT,
        x=x,
        y=y,
        frameless=True,
        on_top=True,
        easy_drag=True,
    )

    print(f"JARVIS HUD shell → {url}")
    try:
        webview.create_window("JARVIS HUD", url, transparent=True, **kwargs)
        webview.start()
    except Exception as exc:
        # Transparency (or another window flag) is unsupported on this backend;
        # fall back to a plain opaque overlay so the HUD still appears.
        print(f"Transparent window unavailable ({exc}); opening opaque HUD instead.")
        webview.create_window("JARVIS HUD", url, **kwargs)
        webview.start()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
