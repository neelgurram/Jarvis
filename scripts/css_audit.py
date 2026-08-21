"""Catch the CSS combinations that render as a black rectangle.

An element that has `backdrop-filter` AND an animation touching `filter` makes
Chromium rebuild its backdrop root every frame, and the symptom is the element
painting as an opaque BLACK BOX for a frame or two. It cost a real bug: every
transcript bubble flashed black, and streaming made it worse by creating one
bubble per sentence instead of one per reply.

It is invisible in review (the two declarations are usually in different blocks,
sometimes in different files) and invisible in a headless screenshot, because it
depends on the compositor. So it gets checked mechanically instead.

    python scripts/css_audit.py        # exits non-zero on a conflict

Scans real stylesheets AND the CSS that panels inject from JavaScript, because
half the offenders lived there.
"""
from __future__ import annotations

import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# `-filter` guards against matching backdrop-filter itself.
_FILTER_DECL = re.compile(r"(^|[^-])filter\s*:")
_KEYFRAMES = re.compile(r"@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}")
_BLOCK = re.compile(r"\{[^{}]*\}")
_ANIM = re.compile(r"animation\s*:\s*([\w-]+)")


def sources() -> dict[str, str]:
    paths = glob.glob(os.path.join(ROOT, "client", "css", "*.css"))
    paths += glob.glob(os.path.join(ROOT, "client", "js", "**", "*.js"),
                       recursive=True)
    out = {}
    for p in paths:
        try:
            out[p] = open(p, encoding="utf-8").read()
        except Exception:
            pass
    return out


def audit() -> list[str]:
    srcs = sources()

    # Every keyframe that touches `filter`, wherever it is defined.
    tainted: set[str] = set()
    for text in srcs.values():
        for m in _KEYFRAMES.finditer(text):
            if _FILTER_DECL.search(m.group(2)):
                tainted.add(m.group(1))

    problems: list[str] = []
    for path, text in srcs.items():
        rel = os.path.relpath(path, ROOT)
        for block in _BLOCK.findall(text):
            if "backdrop-filter" not in block:
                continue
            m = _ANIM.search(block)
            if m and m.group(1) in tainted:
                selector = " ".join(block.split())[:70]
                problems.append(
                    f"{rel}: animation '{m.group(1)}' animates `filter` on an "
                    f"element with backdrop-filter -> {selector}"
                )
    return problems


if __name__ == "__main__":
    found = audit()
    if not found:
        print("css audit: clean — no backdrop-filter / filter-animation conflicts")
        sys.exit(0)
    print("css audit: FOUND BLACK-BOX CONFLICTS\n")
    for p in found:
        print("  " + p)
    print("\nFix: give the element an entrance built from opacity/clip-path/"
          "transform only (see `materialize-glass` in base.css).")
    sys.exit(1)
