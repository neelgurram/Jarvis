"""The black-box CSS conflict, as a test rather than a thing to remember.

An element with both `backdrop-filter` and an animation that touches `filter`
paints as an opaque black rectangle for a frame or two in Chromium. It is
invisible in review — the two declarations usually sit in different blocks and
sometimes in different files — and invisible in a headless screenshot, because
it depends on the compositor. Every transcript bubble was doing it.
"""
from __future__ import annotations

from scripts.css_audit import audit


def test_no_backdrop_filter_element_animates_filter():
    problems = audit()
    assert not problems, "black-box conflicts:\n  " + "\n  ".join(problems)
