"""Catch the CSS combinations that render as a black rectangle.

An element that carries `backdrop-filter` AND anything touching `filter` makes
Chromium rebuild its backdrop root, and the symptom is the element painting as
an opaque BLACK BOX for a frame or two.

Two forms, and the second is the one that actually mattered:

  ANIMATED  an entrance animation that keyframes `filter`.
  STATIC    a plain `filter` declaration on the same element, often written
            against a different state of the same selector — `.panel` had the
            backdrop-filter and `.panel:not(.focused)` had the filter, two
            hundred lines apart. That panel's transform is also rewritten every
            frame by mouse parallax, so every unfocused panel re-rasterised its
            backdrop continuously and flashed black on ANY mouse movement.

The first version of this check only looked for the animated form and reported
clean while the real cause sat in plain sight.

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
            out[p] = _strip_comments(open(p, encoding="utf-8").read())
        except Exception:
            pass
    return out


_COMMENT = re.compile(r"/\*.*?\*/", re.S)


def _strip_comments(text: str) -> str:
    """Comments must go before selectors are parsed.

    The rule regex treats everything between the previous `}` and the next `{`
    as the selector, so a preceding comment lands inside it — and a comment
    containing a comma made the extracted "selector" a word out of the prose.
    That is precisely how this check reported clean on the bug it was written
    for: the explanatory comment above the offending rule hid it.
    """
    return _COMMENT.sub(" ", text)


def _base_selector(sel: str) -> str:
    """'.panel:not(.focused):hover' -> '.panel'.

    Conflicts are usually written against different STATES of one element, so
    comparing whole selectors misses them entirely.
    """
    first = sel.split(",")[0].strip()
    parts = first.split()
    if not parts:
        return ""
    return re.split(r"[:\[]", parts[-1])[0]


_RULE = re.compile(r"([^{}]+)\{([^{}]*)\}")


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

    # STATIC form: backdrop-filter and filter on the same element, declared in
    # separate rules against different states.
    has_backdrop: dict[str, str] = {}
    has_filter: dict[str, str] = {}
    for path, text in srcs.items():
        rel = os.path.relpath(path, ROOT)
        for m in _RULE.finditer(text):
            sel, body = m.group(1).strip(), m.group(2)
            base = _base_selector(sel)
            if not base or base.startswith("@") or base.startswith("//"):
                continue
            if "backdrop-filter" in body:
                has_backdrop.setdefault(base, f"{rel} ({sel.splitlines()[-1][:40]})")
            if _FILTER_DECL.search(body):
                has_filter.setdefault(base, f"{rel} ({sel.splitlines()[-1][:40]})")

    for base in sorted(set(has_backdrop) & set(has_filter)):
        problems.append(
            f"{base}: has backdrop-filter in {has_backdrop[base]} and a static "
            f"`filter` in {has_filter[base]} — same element, black-box conflict"
        )

    # Every backdrop-filter must go through --glass-blur. The blur's backdrop
    # includes the WebGL canvas, which repaints every frame, so each glass
    # element re-snapshots its backdrop 60 times a second and a failed snapshot
    # paints black. One token means one switch can turn all of them off; a
    # literal blur written directly re-introduces the bug for that element and
    # nothing else would notice.
    for path, text in srcs.items():
        rel = os.path.relpath(path, ROOT)
        for m in re.finditer(r"backdrop-filter:\s*blur\([^;]*", text):
            problems.append(
                f"{rel}: literal `{m.group(0)[:44]}` — use var(--glass-blur) so "
                f"the glass switch governs it"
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
