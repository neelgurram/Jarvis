"""Ask JARVIS real chemistry and measure whether the answers are followable.

"Explain it more simply" is the kind of instruction that is easy to add to a
prompt and impossible to know you have actually delivered. Nothing in the test
suite can tell you — the tests prove the brief REACHES the model, which is not
the same as the model obeying it. So this runs the real thing and reports the
two properties that were actually wrong:

  WAS THERE ANYTHING TO LOOK AT?  Did a structure or a whiteboard lesson come
  up with the answer, or was it words alone?

  WAS IT FOLLOWABLE?  Sentence length, and — the one that matters — hard terms
  used with no plain-words gloss anywhere near them. `explain.unexplained` is a
  heuristic and will occasionally miscall a gloss written in an unusual shape,
  so read the flagged lines, do not just read the count.

    python scripts/chem_check.py             # needs the server on :8020
    python scripts/chem_check.py --port 8020 --settle 45

Run it before and after a change to the brief. The numbers are only meaningful
against each other, never on their own.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from server import explain                                    # noqa: E402

# A good explanation uses en-dashes and non-breaking hyphens, and a Windows
# console is cp1252 — so printing the thing being measured killed the run at
# the last question, after two minutes of work per question.
try:
    sys.stdout.reconfigure(errors="replace")
except Exception:                                             # pragma: no cover
    pass

PIN = "5858"

# Real questions of the kind that produced the complaint: every one is a
# mechanism, every one has an invisible subject, and every one has a stock
# answer built from words he does not own yet.
QUESTIONS = (
    "why does salt dissolve in water",
    "how does covalent bonding actually work",
    "what is a mole in chemistry",
    "why is water a polar molecule",
    "what happens when you mix an acid and a base",
    "how does a catalyst speed up a reaction",
    "what is the difference between an ionic and a covalent bond",
    "why is carbon dioxide a greenhouse gas",
)

VISUAL_TOPICS = ("molsim.show", "molecule.request", "hologram.load",
                 "whiteboard.draw")


# The bus is never actually silent — telemetry.update lands every few seconds
# whatever else is happening. A drain that treats ANY frame as activity waits
# forever, so only the topics an answer is made of count as noise worth
# waiting out.
_CONTENT = ("chat.say", "chat.reply", "chat.ack") + VISUAL_TOPICS


async def _drain(ws, quiet: float = 6.0, cap: float = 90.0) -> None:
    """Wait out anything still being said before asking the next question.

    A whiteboard lesson keeps talking for a minute, and the first version of
    this script counted the tail of one lesson as the answer to the NEXT
    question — every result shifted, which reads as "he answered the wrong
    thing" rather than "the harness is wrong". Both look identical in the
    output, so the drain is not optional. The cap is: something that never
    stops talking must not hang the run either.
    """
    started = last = time.time()
    while time.time() - last < quiet and time.time() - started < cap:
        try:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=0.5))
        except asyncio.TimeoutError:
            continue
        except ValueError:
            continue
        if msg.get("topic") in _CONTENT:
            last = time.time()


async def ask(ws, text: str, settle: float, quiet: float = 12.0) -> dict:
    """Send one question and collect the whole answer.

    Two different waits. Getting STARTED is slow — a lesson is a model round
    trip before a single word is spoken — so the first output gets the full
    budget. Once he is talking, a long gap means he has finished; a lesson
    pauses between beats, so that gap has to be generous or the answer is cut
    off halfway and scored as terse.
    """
    await ws.send(json.dumps({"topic": "chat.user",
                              "data": {"text": text, "session": "chemcheck"}}))
    said: list[str] = []
    visuals: list[str] = []
    first_word = None
    t0 = last = time.time()
    while True:
        waited = time.time() - t0
        if waited > settle:
            break
        if first_word is not None and time.time() - last > quiet:
            break
        try:
            raw = await asyncio.wait_for(ws.recv(), timeout=1.0)
        except asyncio.TimeoutError:
            continue
        msg = json.loads(raw)
        topic, data = msg.get("topic", ""), msg.get("data") or {}
        if topic in ("chat.say", "chat.reply", "chat.ack"):
            # Fillers are pacing, not content — counting "one moment, sir"
            # as part of the explanation would flatter every metric.
            if data.get("filler"):
                continue
            body = str(data.get("text") or "").strip()
            # chat.reply repeats what chat.say already streamed.
            if body and not (topic == "chat.reply" and data.get("spoken")):
                said.append(body)
                if first_word is None:
                    first_word = time.time() - t0
            last = time.time()
        elif topic in VISUAL_TOPICS:
            visuals.append(topic)
            last = time.time()
    reply = " ".join(said)
    return {
        "asked": text,
        "reply": reply,
        "visuals": visuals,
        "first_word": first_word,
        "seconds": round(time.time() - t0, 1),
        "shape": explain.readability(reply),
        "bare": explain.unexplained(reply, asked=text),
    }


async def run(port: int, settle: float) -> int:
    import websockets

    uri = f"ws://127.0.0.1:{port}/ws"
    async with websockets.connect(uri, max_size=None) as ws:
        await ws.send(json.dumps({"topic": "auth", "data": {"pin": PIN}}))
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("topic") == "auth.result":
                if not (msg.get("data") or {}).get("ok"):
                    print("auth refused — wrong PIN?")
                    return 1
                break

        results = []
        # A lesson from a PREVIOUS run of this script can still be narrating
        # when this one connects, and its tail would be scored as the answer to
        # question one. Beats are seconds apart, so the first drain is long.
        await _drain(ws)
        for question in QUESTIONS:
            await _drain(ws)
            print(f"\n{'=' * 78}\nASK  {question}\n{'=' * 78}", flush=True)
            got = await ask(ws, question, settle)
            results.append(got)
            shape = got["shape"]
            shown = ", ".join(sorted(set(got["visuals"]))) or "NOTHING"
            began = (f"{got['first_word']:.1f}s" if got["first_word"]
                     else "(silent)")
            print(f"  shown        : {shown}")
            print(f"  first word   : {began}   (whole answer {got['seconds']}s)")
            print(f"  length       : {shape['words']} words, "
                  f"{shape['avg_sentence']} words/sentence")
            print(f"  bare jargon  : {', '.join(got['bare']) or 'none'}")
            body = got["reply"]
            print(f"  reply        : {body[:600]}{'...' if len(body) > 600 else ''}",
                  flush=True)

    return report(results)


def report(results) -> int:
    print("\n" + "=" * 78)
    print("SUMMARY")
    print("=" * 78)
    n = max(1, len(results))
    with_visual = sum(1 for r in results if r["visuals"])
    bare = sum(len(r["bare"]) for r in results)
    avg_sentence = sum(r["shape"]["avg_sentence"] for r in results) / n
    answered = sum(1 for r in results if r["reply"].strip())

    print(f"  answered            : {answered}/{len(results)}")
    print(f"  something on screen : {with_visual}/{len(results)}")
    print(f"  bare hard terms     : {bare} across {len(results)} answers")
    print(f"  avg sentence        : {avg_sentence:.1f} words")

    worst = sorted(results, key=lambda r: -len(r["bare"]))[:3]
    if any(w["bare"] for w in worst):
        print("\n  hardest to follow:")
        for w in worst:
            if w["bare"]:
                print(f"    {w['asked']}\n      bare: {', '.join(w['bare'])}")

    # Not a pass/fail gate. These thresholds are where the numbers sat when the
    # answers stopped being followable by eye, and they exist to make a
    # regression loud rather than to certify anything.
    ok = (answered == len(results)
          and with_visual >= len(results) - 1
          and bare <= 2
          and avg_sentence <= 20)
    print("\nchem check: " + ("LOOKS GOOD" if ok else "NEEDS WORK"))
    return 0 if ok else 2


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8020)
    ap.add_argument("--settle", type=float, default=45.0,
                    help="seconds to wait per question (a lesson is slow)")
    args = ap.parse_args()
    try:
        sys.exit(asyncio.run(run(args.port, args.settle)))
    except OSError as exc:
        print(f"could not reach the server on :{args.port} — is it running? ({exc})")
        sys.exit(1)
