"""Load the client in a real browser and fail on any error.

Two bugs this session were modules that simply never loaded: a backtick inside a
comment inside a GLSL template literal, which closes the string and turns the
rest of the file into garbage. `node --check` parses both files happily — the
token stream stays valid — so the only symptom is a feature quietly missing.
One of them took out five modules at once.

A screenshot cannot show you an import that never ran. This can.

    python scripts/smoke.py                 # needs the server on :8020

Exits non-zero and prints the errors if the page logs anything at all.
"""
from __future__ import annotations

import sys

from ui_shot import shot          # same directory


CHECKS = """(async () => {
  // Exercise the paths that actually build DOM and shaders, so a module that
  // failed to import shows up as a missing global rather than passing quietly.
  JBus.emitLocal('ui.open', {panel: 'whiteboard', context: ''});
  JBus.emitLocal('chat.say', {text: 'Smoke test line one.', tier: 'test'});
  JBus.emitLocal('chat.say', {text: 'Holding line.', filler: true});
  JBus.emitLocal('hologram.load', {object: 'atom'});
  await new Promise(r => setTimeout(r, 2500));
  return {
    errors: window.__errs || [],
    stageSized: (document.getElementById('stage-canvas') || {}).width > 0,
    panels: document.querySelectorAll('.panel').length,
    subs: document.querySelectorAll('#transcript .sub').length,
  };
})()"""


def main() -> int:
    import json
    import tempfile
    import os

    out = os.path.join(tempfile.gettempdir(), "jarvis_smoke.png")
    # shot() prints the evaluated result to stderr; capture it by re-running the
    # expression through the same channel and parsing what comes back.
    import io
    import contextlib

    buf = io.StringIO()
    with contextlib.redirect_stderr(buf):
        shot("http://127.0.0.1:8020/", out, wait=9.0, js=CHECKS, pin="5858")
    raw = buf.getvalue().strip()
    try:
        result = json.loads(raw)
    except Exception:
        print("smoke: could not read the page result\n" + raw[:800])
        return 1

    errors = result.get("errors") or []
    print(f"stage sized : {result.get('stageSized')}")
    print(f"panels open : {result.get('panels')}")
    print(f"transcript  : {result.get('subs')} bubbles")
    print(f"errors      : {len(errors)}")

    ok = (not errors) and result.get("stageSized") and result.get("subs", 0) > 0
    for e in errors[:12]:
        print("  " + str(e)[:160])
    print("\nsmoke: PASS" if ok else "\nsmoke: FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.path.insert(0, __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0])
    sys.exit(main())
