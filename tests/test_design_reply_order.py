"""The answer comes before the footnote.

Asking for a 3D model of a web shooter produced a correct 8-part model — and
the first thing JARVIS said was "Verified, sir." Nothing else. The cause is
ordering, not wording: design.py published `design.result` before its own spoken
reply, the bus AWAITS its subscribers, so R&D's accuracy pass ran to completion
and spoke its one-line confidence note first.

A confidence note is a footnote. It is worthless as the whole answer.
"""
import asyncio
import re
from pathlib import Path

import pytest

DESIGN = Path(__file__).resolve().parent.parent / "server" / "design.py"


def test_the_spoken_reply_is_published_before_design_result():
    """Source-order check: the bus is synchronous over its subscribers, so the
    publish order IS the order the user hears."""
    src = DESIGN.read_text(encoding="utf-8", errors="replace")
    reply_at = src.index('await self._publish("chat.reply"', src.index("design.model"))
    result_at = src.index('await self._publish("design.result"')
    assert reply_at < result_at, (
        "design.result is published before the spoken reply, so the accuracy "
        'footnote ("Verified, sir.") is spoken before the actual answer'
    )


def test_the_spoken_reply_actually_describes_the_design():
    """It must name the thing, count its parts and give real figures — this is
    the answer that "Verified, sir." was talking over."""
    from server.design import DesignEngine, analyze, fallback_spec, validate_spec

    spec = validate_spec(fallback_spec())
    spoken = DesignEngine._spoken(spec, analyze(spec), "")
    assert spec["name"] in spoken
    assert str(len(spec["parts"])) in spoken, "the part count is the useful detail"
    assert spoken.strip().lower() != "verified, sir."
    assert len(spoken) > 60, "a one-liner is not a description"


@pytest.mark.parametrize("verdict,expected", [
    ("verified", "verified"),
    ("failed", "not"),
    ("unverified", "couldn't"),
])
def test_the_confidence_note_stays_short_and_honest(verdict, expected):
    """Keep it a footnote — it must never grow into the answer itself."""
    from server.rnd_mode import RnDMode

    line = RnDMode._confidence_line({"verdict": verdict, "counts": {}})
    assert expected.lower() in line.lower()
    assert len(line) < 90
