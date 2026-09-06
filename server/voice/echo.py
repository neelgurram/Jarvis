"""Echo rejection — his own voice must never come back as a command.

The microphone hears the speakers. Most of the time the pipeline keeps the two
apart by timing: while he is speaking, only the wake word is listened for.
Timing is fragile, though — a buffered tail here, an early follow-up window
there — and on the night this was written the transcript log read like this:

    'moment. Sir.'                         <- the end of "One moment, sir."
    'working on it.'                       <- a holding line
    'just say the word.'                   <- the end of his previous reply
    'How can I help? Pull up a hologram of a space shuttle.'

Each of the first three became a chat turn, each turn was a model call, and
eleven of them in thirty seconds ran the free Gemini quota dry — which is what
"my reasoning is offline" turned out to mean. The fourth is the interesting
one: real request, his own greeting welded to the front of it, and the greeting
turned a COMMAND into something that parsed as a question.

So this is the second, content-based line of defence. The speaker reports every
line it says; a transcript that is one of his sentences, or the tail of one, is
dropped, and a transcript that OPENS with the tail of one of his sentences has
that tail removed.

Anchored to sentence TAILS on purpose. The mic opens as he finishes, so what it
catches is the end of a sentence — never the middle. The first version matched
any run of his words anywhere, and turned "what is the next thing on my list"
into "thing on my list" because he had just asked "What is the next step?".
Sharing an opener with him is conversation; repeating his ending is echo.
"""
from __future__ import annotations

import collections
import re
import time

_WORD = re.compile(r"[a-z0-9']+")
_SENTENCE = re.compile(r"[.!?]+")

# How long a spoken line stays eligible to be an echo. The follow-up window is
# twelve seconds and a long reply takes a while to say, so this is generous;
# nothing he said half a minute ago can plausibly be what the mic just heard.
WINDOW_S = 25.0

# The shortest run of words that counts as an echo when it opens a longer
# transcript. One shared word ("the", "sir") proves nothing.
MIN_RUN = 2


def words(text: str) -> list[str]:
    return _WORD.findall(str(text or "").lower())


def sentences(text: str) -> list[list[str]]:
    """Each sentence he said, as a word list. Empty ones dropped."""
    out = []
    for piece in _SENTENCE.split(str(text or "")):
        w = words(piece)
        if w:
            out.append(w)
    return out


def _tail_run(spoken: list[str], said: list[str]) -> int:
    """Longest k such that spoken[:k] is exactly the last k words of `said`."""
    best = 0
    for k in range(1, min(len(spoken), len(said)) + 1):
        if spoken[:k] == said[-k:]:
            best = k
    return best


def _inside(spoken: list[str], said: list[str]) -> bool:
    """Is the whole transcript a contiguous run somewhere in `said`?"""
    n, m = len(spoken), len(said)
    return any(said[i:i + n] == spoken for i in range(0, m - n + 1))


def _drop_words(text: str, k: int) -> str:
    """The original text with its first k words (and their punctuation) gone."""
    count = 0
    for m in _WORD.finditer(text.lower()):
        count += 1
        if count == k:
            return text[m.end():].lstrip(" \t,.;:!?-—–\"'")
    return ""


class EchoGuard:
    def __init__(self, window_s: float = WINDOW_S, clock=time.monotonic) -> None:
        self._said: collections.deque = collections.deque()   # (t, sentence words)
        self._window = float(window_s)
        self._clock = clock

    # --------------------------------------------------------------- record
    def note(self, text: str) -> None:
        """He is about to say this."""
        now = self._clock()
        for sent in sentences(text):
            self._said.append((now, sent))
        self._prune()

    def _prune(self) -> None:
        cutoff = self._clock() - self._window
        while self._said and self._said[0][0] < cutoff:
            self._said.popleft()

    # ---------------------------------------------------------------- judge
    def strip(self, transcript: str) -> str:
        """What the USER said: the transcript with any leading echo removed.

        Returns "" when the whole thing was his own line. A single-word
        transcript is never judged — "yes" after he said "yes, sir" is the user
        agreeing, and a one-word command is too cheap to risk losing.
        """
        self._prune()
        spoken = words(transcript)
        if len(spoken) < 2:
            return transcript

        best = 0
        for _t, said in self._said:
            # The whole transcript is one of his sentences, or its ending, or
            # (three words or more) any exact stretch of one.
            if _tail_run(spoken, said) == len(spoken):
                return ""
            if len(spoken) >= 3 and _inside(spoken, said):
                return ""
            best = max(best, _tail_run(spoken, said))

        if best < MIN_RUN:
            return transcript
        return _drop_words(transcript, best)

    def recent(self) -> list[str]:
        """For diagnostics: what he has said inside the window, oldest first."""
        self._prune()
        return [" ".join(w) for _t, w in self._said]
