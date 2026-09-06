"""The agent loop — JARVIS reasoning with tools instead of matching regexes.

Everything JARVIS can actually DO lives behind the tool registry
(``server/tools/``): project molecules, simulate making a material, run a physics
scenario, design and stress-test a part, teach on the whiteboard, research,
execute code, write a DIY recipe, read the screen. Historically the only route to
those engines was a long hand-written regex chain in ``conversation.py``, so an
unanticipated phrasing produced a chatty non-answer — the model would SAY it ran
a simulation and nothing would happen.

This module replaces that with a real ReAct loop:

    user text -> model sees the FULL tool catalog -> model picks tools
              -> tools dispatch for real -> results fed back
              -> (repeat, max 4 rounds) -> final spoken answer

Honesty guarantees
------------------
* A tool result is the ONLY evidence the model gets that something happened.
  Tool handlers await the engine, so "ok" means the engine really finished.
* Engines narrate their own findings on ``chat.reply``. Tools that do this report
  ``presented: True``; the prompt then forbids the model from restating or
  inventing the outcome, and the caller speaks the closing line silently so the
  user does not hear the same thing twice.
* If no tool-capable tier is reachable, the agent degrades to a plain completion
  and says so through the tier string — it never pretends to have acted.

Every step is published as ``agent.step`` {tool, args, ok} so the UI can show the
work in progress.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re

from . import persona
from .tools import catalog, dispatch
from .tools.capabilities import PRESENTING

log = logging.getLogger("jarvis.agent")

_HISTORY_TURNS = 30      # past messages the agent sees (10 forgot too fast)
MAX_STEPS = 4            # tool-calling rounds before we force a final answer
MAX_CALLS_PER_STEP = 4   # ignore a runaway fan-out in a single round
TOOL_TIMEOUT_S = 240.0   # a wedged engine must not hold the turn forever

AGENT_DOCTRINE = """
YOU CAN ACT. The tools listed for you are real capabilities that are already \
built and wired to this machine's displays — calling one makes the hologram \
stage, whiteboard, simulator or design engine actually do the thing.

How to decide:
- If the request asks for something to be shown, made, simulated, tested, \
designed, taught, computed or looked up, CALL THE TOOL. Do not describe what you \
would do, and never promise to do it later.
- Handle EVERY part of a multi-part request. "Make me X and then test if it \
holds me" is two tools: one to make it, one to test it. Call them all.
- If it is just a question, conversation, or something no tool covers, answer \
directly. Do not force a tool.
- Use the user's own words when a tool takes a free-text query — the engines \
parse detail you would otherwise throw away.
- Never invent a tool name or an argument. Never call the same tool twice with \
the same arguments.

After tools run:
- A result with "presented": true means the engine has ALREADY shown and spoken \
its findings to the user. Do not restate them, do not summarise them, and above \
all do not make up numbers, verdicts or ingredients you were not given.
- "jarvis_already_told_the_user" is the exact wording the user has just heard \
out loud. Treat it as ground truth. NEVER contradict it — if it says the strand \
held, you do not get to say it snapped.
- NUMBERS ARE NOT YOURS TO ROUND OR GUESS. Either repeat a figure exactly as the \
tool gave it, or give no figure at all and say the numbers are on the board. \
"A safety factor of over five" when the engine measured 1666x is a fabrication, \
not a summary, and so is "over twenty times" for the same result.
- In that case your closing line is ONE short sentence tying the actions \
together, e.g. "Recipe is on the board and the swing test is running now, sir."
- If a tool returned ok: false, say plainly that it failed and what you can do \
instead. Never paper over a failure. If a test ran on a different material than \
the one asked for, say which one it actually used.
"""


# Language that CLAIMS an action. A 3B/7B local model handed the "you have no
# hands" instruction still writes "Designing a holder:" and "Caffeine presented:",
# so the instruction alone is not enough — when nothing was dispatched, an answer
# matching any of these is a lie and gets replaced outright. This is the single
# most important honesty guard in the file: the user's complaint was literally
# "it says it does stuff but doesn't do it".
_FAKE_ACTION_RE = re.compile(
    r"\b(?:i(?:'m| am|'ve| have| will|'ll)\s+(?:now\s+)?(?:going to\s+)?"
    r"(?:design|designed|designing|build|built|building|creat|simulat|model|"
    r"project|render|test|run|ran|draw|drew|drawing|generat|load|put)\w*)\b"
    r"|^\s*(?:designing|simulating|building|creating|modelling|modeling|"
    r"projecting|rendering|testing|running|calculating|drawing|generating|"
    r"loading|analy[sz]ing)\b"
    r"|\b(?:presented|projected|initiated|underway|in progress)\s*[:.]"
    r"|\b(?:on the board|on screen now|on the display|on the stage|"
    r"test(?:ing)? (?:initiated|started|begun)|now (?:testing|running|"
    r"designing|simulating|projecting))\b"
    r"|\bhere (?:is|are) the .{0,40}(?:structure|model|design|result)s?\b"
    # Stage directions — "[Design engine activates, showing the clip...]" is a
    # model writing fan-fiction about a subsystem it never invoked.
    r"|^\s*[\[(](?:[^\]\n)]{0,80})(?:engine|panel|display|viewer|board|system)"
    r"[^\]\n)]{0,80}[\])]",
    re.I | re.M,
)

# Models emit typographic apostrophes, and "I’ll create" must match the same
# pattern as "I'll create" — a missed match here is a lie shipped to the user.
_SMART_QUOTES = str.maketrans({"’": "'", "‘": "'", "ʼ": "'"})

_NO_HANDS_REPLY = (
    "My reasoning tier is unreachable at the moment, sir, so I can't actually "
    "run that — and I won't pretend I did. The local systems are up; ask me "
    "again shortly and I'll build it for real."
)


def claims_action(text: str) -> bool:
    """Does this sentence say JARVIS did, is doing, or will do something on
    screen? Public because the tool-less answer path needs the same judge: a
    completion with no tools that says "projecting the shuttle now" is lying
    exactly as much as an agent that skipped the call."""
    return bool(text) and bool(
        _FAKE_ACTION_RE.search(str(text).translate(_SMART_QUOTES)))


def _scrub_false_claims(answer: str, acted: bool) -> str:
    """Replace an answer that claims work we never performed."""
    if acted or not answer:
        return answer
    if not claims_action(answer):
        return answer
    log.warning("agent: suppressed a fabricated action claim: %r", answer[:120])
    return _NO_HANDS_REPLY


def _fingerprint(name: str, args: dict) -> str:
    try:
        return name + "|" + json.dumps(args, sort_keys=True, default=str)
    except Exception:
        return name + "|" + str(args)


def _compact(value, limit: int = 900) -> str:
    """Shrink a tool result to something worth spending context on."""
    try:
        text = json.dumps(value, default=str)
    except Exception:
        text = str(value)
    return text if len(text) <= limit else text[:limit] + "...(truncated)"


def _summarize_results(messages: list[dict], steps: list[dict]) -> str:
    """Read finished tool results back WITHOUT a language model.

    Used only when every reasoning tier is unreachable but the tools already
    ran. The engines return human-readable `steps`, so this states what was
    actually computed and adds nothing — no interpretation, no new numbers.
    """
    lines: list[str] = []
    for msg in messages:
        if msg.get("role") != "tool":
            continue
        content = msg.get("content")
        result = content.get("result") if isinstance(content, dict) else content
        if isinstance(result, str):
            try:
                result = json.loads(result)
            except Exception:
                continue
        if not isinstance(result, dict):
            continue
        for s in (result.get("steps") or [])[:8]:
            s = str(s).strip()
            if s and s not in lines:
                lines.append(s)
    if not lines:
        return ""
    ran = ", ".join(dict.fromkeys(s["tool"] for s in steps if s.get("ok")))
    head = (f"My reasoning models are unreachable, sir, but {ran} already ran. "
            "Here is exactly what it computed:")
    return head + "\n- " + "\n- ".join(lines[:8])


class Agent:
    """ReAct-style tool-using loop over the shared tool registry."""

    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus

    # ------------------------------------------------------------------ api
    async def run(
        self,
        text: str,
        session: str = "default",
        path: str = "deep",
        extra_context: list[str] | None = None,
    ) -> dict:
        """Reason, act, and return {text, tier, steps, presented, tools}.

        Never raises: any fault degrades to a plain completion or an honest
        apology, because the conversation pipeline must always answer.
        """
        text = str(text or "").strip()
        if not text:
            return {"text": "", "tier": "agent", "steps": [], "presented": False,
                    "tools": []}

        messages = self._build_messages(text, session, extra_context)
        tools = catalog()
        steps: list[dict] = []
        used: set[str] = set()

        # Count answers the ENGINES speak while we work. Any engine reply means
        # the user has already been told the result, so the caller must not read
        # our closing line aloud on top of it.
        spoken = {"n": 0}

        async def _count_reply(_topic: str, data) -> None:
            if isinstance(data, dict) and data.get("speak"):
                spoken["n"] += 1

        unsubscribe = self.bus.subscribe("chat.reply", _count_reply)
        try:
            result = await self._loop(messages, tools, steps, used, path)
        finally:
            try:
                unsubscribe()
            except Exception:
                log.exception("agent: failed to detach reply counter")
        result["presented"] = bool(result.get("presented")) or spoken["n"] > 0
        return result

    async def _loop(
        self,
        messages: list[dict],
        tools: list[dict],
        steps: list[dict],
        used: set[str],
        path: str,
    ) -> dict:
        presented = False
        tier = "agent"
        for step in range(MAX_STEPS):
            try:
                answer, calls, usage, tier = await self.router.generate_tools(
                    messages, tools, path=path
                )
            except Exception as exc:
                log.warning("agent: tool-calling tier unavailable (%s)", exc)
                return await self._plain_fallback(messages, path, steps, presented)

            if not calls:
                # Same guard as the fallback path: a model that answers WITHOUT
                # calling a tool has, by definition, done nothing — so it does
                # not get to say it did.
                answer = _scrub_false_claims(answer, acted=bool(steps))
                return {
                    "text": answer or self._nothing_to_say(presented),
                    "tier": tier,
                    "steps": steps,
                    "presented": presented,
                    "tools": [s["tool"] for s in steps],
                }

            # Replay the model's raw parts so gemini-3 thought signatures survive.
            messages.append(
                {"role": "assistant", "content": answer,
                 "parts": (usage or {}).get("parts") or []}
            )

            for call in calls[:MAX_CALLS_PER_STEP]:
                result, ok = await self._invoke(call, used)
                presented = presented or bool(
                    ok and call["name"] in PRESENTING
                )
                steps.append({"tool": call["name"], "args": call["args"], "ok": ok})
                messages.append(
                    {
                        "role": "tool",
                        "name": call["name"],
                        "tool_call_id": call.get("id"),
                        "content": {"result": _compact(result)},
                    }
                )
            log.info(
                "agent: step %d ran %s",
                step + 1, ", ".join(c["name"] for c in calls[:MAX_CALLS_PER_STEP]),
            )

        # Step budget spent — force a closing answer with the tools withdrawn.
        # _plain_fallback appends the right constraint for "tools already ran".
        return await self._plain_fallback(messages, path, steps, presented, tier)

    # -------------------------------------------------------------- internals
    async def _invoke(self, call: dict, used: set[str]) -> tuple[object, bool]:
        name, args = call["name"], call["args"]
        finger = _fingerprint(name, args)
        if finger in used:
            return {"ok": False, "error": "already called with these exact "
                                          "arguments — do not repeat it"}, False
        used.add(finger)

        # Capture what the ENGINE tells the user while this tool runs. Some tools
        # only return "dispatched", and a model handed nothing will happily
        # invent a verdict — we watched it announce a homemade recipe "cannot
        # support your weight" seconds after the physics rig reported a safety
        # factor of 8. Feeding the engine's own words back makes contradicting
        # the visible answer impossible.
        said: list[str] = []

        async def _collect(_topic: str, data) -> None:
            if isinstance(data, dict) and data.get("text"):
                said.append(str(data["text"])[:400])

        unsubscribe = self.bus.subscribe("chat.reply", _collect)
        await self._step_event(name, args, None)
        try:
            outcome = await asyncio.wait_for(
                dispatch(name, args), timeout=TOOL_TIMEOUT_S
            )
        except asyncio.TimeoutError:
            log.warning("agent: tool %s timed out", name)
            outcome = {"ok": False, "error": "the engine took too long and was "
                                             "stopped"}
        except Exception as exc:  # dispatch is defensive, but never trust it
            log.exception("agent: tool %s raised", name)
            outcome = {"ok": False, "error": str(exc)}
        finally:
            try:
                unsubscribe()
            except Exception:
                log.exception("agent: failed to detach reply collector")

        ok = bool(outcome.get("ok"))
        inner = outcome.get("result")
        # Capability handlers return their own {"ok": ...} envelope inside the
        # registry's envelope; a false inner ok is still a failure.
        if ok and isinstance(inner, dict) and inner.get("ok") is False:
            ok = False
        await self._step_event(name, args, ok)

        result = inner if ok else outcome
        if said:
            payload = result if isinstance(result, dict) else {"result": result}
            result = dict(payload)
            result["jarvis_already_told_the_user"] = said
        return result, ok

    async def _step_event(self, tool: str, args: dict, ok: bool | None) -> None:
        try:
            await self.bus.publish(
                "agent.step",
                {"tool": tool, "args": args, "ok": ok,
                 "phase": "start" if ok is None else "done"},
            )
        except Exception:
            log.exception("agent: failed to publish agent.step")

    async def _plain_fallback(
        self,
        messages: list[dict],
        path: str,
        steps: list[dict],
        presented: bool,
        tier: str = "agent",
    ) -> dict:
        """No tool tier (or budget spent) — answer with a normal completion.

        THIS IS THE DANGEROUS PATH. A small local model handed a request it
        cannot act on will cheerfully narrate the action anyway — "Testing
        initiated now, sir" — which is precisely the behaviour that made JARVIS
        untrustworthy. So we tell it, in the prompt, that it has no hands.
        """
        if steps:
            note = (
                "Your tool budget is spent. Close out using ONLY what the tool "
                "results above actually show. Add no new claims and no new "
                "numbers."
            )
        else:
            note = (
                "IMPORTANT: you currently have NO ability to run tools, "
                "simulations, designs or tests. Answer with words only. Never "
                "say you are running, testing, designing, building or "
                "projecting anything, and never promise to do it in a moment. "
                "If the request needs an action you cannot take, say so plainly "
                "and offer to try again shortly."
            )
        messages = messages + [{"role": "system", "content": note}]
        try:
            answer, tier = await self.router.generate(messages, path=path)
        except Exception:
            log.exception("agent: plain fallback failed")
            answer, tier = "", "offline"

        # Every language tier is down, but the TOOLS already ran and produced
        # real numbers. Reporting "my reasoning model is offline" while holding
        # a finished simulation throws away the answer the user actually asked
        # for — so read the results out deterministically instead.
        if tier == "offline" and steps:
            summary = _summarize_results(messages, steps)
            if summary:
                return {
                    "text": summary, "tier": "tools", "steps": steps,
                    "presented": presented, "tools": [s["tool"] for s in steps],
                }
        if not answer and tier == "offline":
            answer = ("I hit a fault in my reasoning pipeline, sir. The local "
                      "systems remain online.")
        answer = _scrub_false_claims(answer, acted=bool(steps))
        return {
            "text": answer or self._nothing_to_say(presented),
            "tier": tier,
            "steps": steps,
            "presented": presented,
            "tools": [s["tool"] for s in steps],
        }

    @staticmethod
    def _nothing_to_say(presented: bool) -> str:
        return "It's on the display now, sir." if presented else "Done, sir."

    def _build_messages(
        self, text: str, session: str, extra_context: list[str] | None
    ) -> list[dict]:
        messages: list[dict] = [
            {"role": "system", "content": persona.SYSTEM_PROMPT},
            {"role": "system", "content": AGENT_DOCTRINE},
        ]
        for note in extra_context or []:
            if note:
                messages.append({"role": "system", "content": str(note)})
        if self.memory:
            try:
                facts = self.memory.context_block(session)
                if facts:
                    messages.append({"role": "system", "content": facts})
                messages.extend(self.memory.recent_messages(session, _HISTORY_TURNS))
            except Exception:
                log.exception("agent: memory context unavailable")
        messages.append({"role": "user", "content": text})
        return messages
