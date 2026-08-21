"""Sentence chunking for streamed speech.

JARVIS used to wait for a whole reply before saying a word: 2.6s of silence for
a question, 5s for anything the agent touched. The speaker already synthesises
sentence by sentence, so the fix is upstream — hand it the FIRST sentence the
moment that sentence is complete, and keep feeding it while the model is still
writing. Perceived latency becomes "time to first sentence", not "time to last".

The whole difficulty is deciding when a period actually ends a sentence. Getting
it wrong is audible in both directions:

  * splitting too eagerly  -> "In nineteen forty five. Point two percent of..."
  * splitting too late     -> the win disappears and he stalls again

So a boundary is only taken when the character before the period is not part of
an abbreviation and the character after it is not part of a number. Anything
ambiguous is held until more text arrives, which costs a few milliseconds and
never costs a mangled sentence.
"""
from __future__ import annotations

import re

__all__ = ["SentenceChunker", "split_sentences", "ReasoningFilter",
           "strip_reasoning"]

# Trailing tokens that take a period WITHOUT ending a sentence. Checked against
# the word immediately before the period, lower-cased and stripped of its dot.
_ABBREV = {
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "mt", "lt", "sgt", "capt",
    "gen", "col", "rev", "hon", "pres", "gov", "sen", "rep",
    "e.g", "i.e", "etc", "vs", "approx", "est", "fig", "vol", "dept",
    "inc", "ltd", "co", "corp", "univ",
    "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct",
    "nov", "dec", "mon", "tue", "wed", "thu", "fri", "sat", "sun",
    "a.m", "p.m", "am", "pm",
}

# A single capital letter before the dot is an initial (J. A. R. V. I. S.), and
# a dotted acronym (U.S., Ph.D.) ends in one too.
_INITIAL = re.compile(r"(?:^|[\s(\[\"'])([A-Za-z])$")

_ENDERS = ".!?"
# Closing punctuation that may sit AFTER the terminator and still belong to the
# sentence: he said "no." -> the quote goes with it, not with the next sentence.
_TRAILERS = "\"')]}»”’"

# If the model writes a long clause with no terminator at all — a list, a line
# of code, a run-on — waiting forever would reintroduce the stall this exists to
# remove. Past this many characters the chunker breaks at the last comma or
# space instead, which is a natural enough breath.
SOFT_LIMIT = 220
# Below this a "sentence" is usually a fragment ("Yes." / "Right.") and is worth
# holding back to join the next one, or TTS produces a clipped stab of audio.
MIN_SPEAKABLE = 12


def _is_boundary(buf: str, i: int) -> bool:
    """Is buf[i] (one of . ! ? ) the end of a sentence?

    Only called with at least one character available after i, so decisions are
    never made on a terminator that might still be mid-token.
    """
    ch = buf[i]
    nxt = buf[i + 1] if i + 1 < len(buf) else " "

    # "..." — only the last dot of a run can end anything.
    if ch == "." and nxt == ".":
        return False

    # A terminator must be followed by whitespace or a closing mark. "3.14",
    # "google.com" and "v1.2" all fail here, which is the point.
    if not (nxt.isspace() or nxt in _TRAILERS):
        return False

    if ch in "!?":
        return True

    head = buf[:i]
    word = head.rsplit(" ", 1)[-1].rsplit("\n", 1)[-1].lower().lstrip("(\"'[")
    if word in _ABBREV:
        return False
    # "Dr" was caught above; this catches a bare initial like "J."
    if _INITIAL.search(head):
        return False
    # ...and this catches the TAIL of a dotted acronym: the S of U.S., the D of
    # Ph.D. Holding here can merge two sentences, which sounds fine; splitting
    # inside an acronym does not.
    if len(head) >= 2 and head[-1].isalpha() and head[-2] == ".":
        return False
    # A decimal whose fraction has already been consumed: "1.5." is fine to end,
    # but a bare digit before the dot with a digit after was rejected above.
    return True


def split_sentences(text: str) -> list[str]:
    """Split a complete string. Used for tests and for non-streaming callers."""
    ch = SentenceChunker()
    out = ch.feed(text)
    out.extend(ch.flush())
    return out


class SentenceChunker:
    """Feed it deltas, get back complete sentences as soon as they are safe.

    Stateful and single-threaded: one per reply.
    """

    def __init__(self, soft_limit: int = SOFT_LIMIT,
                 min_speakable: int = MIN_SPEAKABLE) -> None:
        self._buf = ""
        self._soft_limit = soft_limit
        self._min_speakable = min_speakable
        self._held = ""      # a too-short sentence waiting to join the next

    # ------------------------------------------------------------------ feed
    def feed(self, delta: str) -> list[str]:
        """Add streamed text; return whatever sentences are now complete."""
        if not delta:
            return []
        self._buf += delta
        out: list[str] = []

        while True:
            cut = self._find_cut()
            if cut is None:
                break
            piece, self._buf = self._buf[:cut].strip(), self._buf[cut:].lstrip()
            if piece:
                emitted = self._offer(piece)
                if emitted:
                    out.append(emitted)
        return out

    def flush(self) -> list[str]:
        """End of stream: release everything still held, joined if need be."""
        out: list[str] = []
        tail = (self._held + " " + self._buf.strip()).strip()
        self._held = ""
        self._buf = ""
        if tail:
            out.append(tail)
        return out

    # -------------------------------------------------------------- internals
    def _offer(self, piece: str) -> str:
        """Apply the minimum-length rule; return what should be spoken now."""
        if self._held:
            piece = f"{self._held} {piece}"
            self._held = ""
        if len(piece) < self._min_speakable:
            self._held = piece
            return ""
        return piece

    def _find_cut(self) -> int | None:
        """Index just past the end of the first complete sentence, or None."""
        buf = self._buf
        for i, ch in enumerate(buf):
            if ch not in _ENDERS:
                continue
            # Never decide on the final character: the next delta may turn "3."
            # into "3.14", or "U." into "U.S.". Waiting is always cheap.
            if i + 1 >= len(buf):
                return None
            if not _is_boundary(buf, i):
                continue
            end = i + 1
            while end < len(buf) and buf[end] in _TRAILERS:
                end += 1
            return end

        # No terminator in sight and the buffer is getting long — break at a
        # natural pause instead of stalling.
        if len(buf) >= self._soft_limit:
            window = buf[: self._soft_limit]
            for sep in (", ", "; ", " — ", " "):
                at = window.rfind(sep)
                if at > self._min_speakable:
                    return at + len(sep)
        return None


# ---------------------------------------------------------------- reasoning
# Several open models (gpt-oss, qwen3, deepseek-r1 and friends) emit their chain
# of thought inline, wrapped in <think>...</think>, and expect the client to
# hide it. Nothing did — so the moment the Groq tier started working again,
# JARVIS began reading his own reasoning out loud: "Here's a thinking process.
# One. The user is asking about transistors." Sixty-six sentences of it.
_OPEN_TAGS = ("<think>", "<thinking>", "<reasoning>", "<scratchpad>")
_CLOSE_TAGS = ("</think>", "</thinking>", "</reasoning>", "</scratchpad>")
# The longest tag, so a partial one straddling two deltas is never mistaken for
# ordinary text and emitted before the rest of it arrives.
_TAG_TAIL = max(len(t) for t in _OPEN_TAGS + _CLOSE_TAGS)


class ReasoningFilter:
    """Strip <think> blocks from a stream. Feed deltas, get speakable text."""

    def __init__(self) -> None:
        self._buf = ""
        self._inside = False

    def feed(self, delta: str) -> str:
        self._buf += delta or ""
        out = []
        while True:
            if self._inside:
                cut = _first_of(self._buf, _CLOSE_TAGS)
                if cut is None:
                    # Stay inside; keep only enough to recognise a split tag.
                    self._buf = self._buf[-_TAG_TAIL:]
                    break
                self._buf = self._buf[cut[0] + len(cut[1]):]
                self._inside = False
                continue
            cut = _first_of(self._buf, _OPEN_TAGS)
            if cut is None:
                # Hold back a possible partial tag; emit the rest.
                safe = self._buf[:-_TAG_TAIL] if len(self._buf) > _TAG_TAIL else ""
                if safe:
                    out.append(safe)
                    self._buf = self._buf[len(safe):]
                break
            out.append(self._buf[: cut[0]])
            self._buf = self._buf[cut[0] + len(cut[1]):]
            self._inside = True
        return "".join(out)

    def flush(self) -> str:
        """End of stream. An unclosed block is discarded, not spoken."""
        tail = "" if self._inside else self._buf
        self._buf = ""
        self._inside = False
        return tail


def _first_of(buf: str, tags: tuple[str, ...]):
    """(index, tag) of the earliest tag present, or None."""
    best = None
    low = buf.lower()
    for tag in tags:
        at = low.find(tag)
        if at != -1 and (best is None or at < best[0]):
            best = (at, buf[at:at + len(tag)])
    return best


def strip_reasoning(text: str) -> str:
    """Whole-string version, for the buffered (non-streaming) path."""
    f = ReasoningFilter()
    return (f.feed(text) + f.flush()).strip()
