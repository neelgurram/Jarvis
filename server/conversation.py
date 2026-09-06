"""Conversation Core — the pipeline behind every exchange (master plan Phase 2).

chat.user -> intent classify -> module opening -> memory context -> AGENT (or a
tiered LLM completion) -> memory write -> chat.reply. Deep-path requests get an
immediate spoken acknowledgment ("On it, sir.") before the full answer arrives.

The deterministic fast-paths below stay because they are genuinely better than a
model round trip: instant arithmetic and time, explicit hologram verbs, DIY
requests, safety confirmations, desktop control. But they are no longer the
ceiling. Anything they do not claim now goes to the AGENT (server/agent.py),
which reasons over the FULL tool catalogue and actually runs the engines instead
of talking about them. Plain chat completion is only the fallback beneath that.
"""
from __future__ import annotations

import logging
import re

from . import explain, holo_editor, persona
from .agent import claims_action
from .event_bus import bus
from .speech import ReasoningFilter, SentenceChunker
from .stall import install as _install_stall_filler
from .intent import _QUESTION_RE, classify, hologram_command
from .safety import safety

log = logging.getLogger("jarvis.conversation")

# Dead air is what makes an assistant feel broken rather than busy. If an
# answer has not started within half a second, a short holding line goes out
# first; anything he actually says cancels it, so fast turns stay silent.
_install_stall_filler(bus)

# For the tool-less answer path. It cannot project, open or run anything, and
# the persona's "use your screens" was written for the path that can.
_NO_TOOLS_NOTE = (
    "On this turn you have NO tools: you cannot project, open, draw, run or "
    "simulate anything. Answer in words. Never say you are showing, projecting, "
    "loading or pulling something up, and never describe a model as if it were "
    "on the display. If the request needs an action, say so in one line and "
    "tell the user to ask for it as a command."
)
_NO_HANDS_LINE = (
    "I can't put that on the display from here, sir. Say \"pull up a hologram "
    "of it\" and I'll project it properly."
)

# Wired in wiring.startup() to avoid circular imports.
memory = None
router = None
style_clone = None
tutor = None
agent = None  # server.agent.Agent — the tool-using brain behind the fall-through

# Live hologram state, reported by clients (hologram.state {object|null,
# parts: [...]}) — the parts list feeds the LLM edit translator.
_holo = {"object": None, "parts": []}

# True while a spaced-repetition review is running. Everything the user says
# during a review is an ANSWER to the question just asked — "the mitochondria"
# has to be marked, not answered as a fresh question.
_reviewing = False

# How many past messages the brain sees. Ten was two or three exchanges — he
# genuinely forgot what you said five turns ago, which is most of why he felt
# like he had no memory of the conversation.
_HISTORY_TURNS = 30

# Elements the parametric atom model can build (mirrors client atom.js). A
# request like "hydrogen atom" builds the real Bohr atom (protons/neutrons/
# electrons you can then reveal), not an H2 molecule.
ELEMENT_NAMES = frozenset({
    "hydrogen", "helium", "lithium", "beryllium", "boron", "carbon", "nitrogen",
    "oxygen", "fluorine", "neon", "sodium", "magnesium", "aluminum", "aluminium",
    "silicon", "phosphorus", "sulfur", "sulphur", "chlorine", "argon",
    "potassium", "calcium",
})

# COMPOUND REQUESTS GO STRAIGHT TO THE AGENT. Every regex fast-path below can
# only ever claim ONE intent, so "make me X and then test if it holds me" used to
# be answered by the recipe engine alone — the second half silently vanished.
# A conjunction followed by a second action verb is the reliable tell; the agent
# handles all the parts because it can call several tools in one turn.
_ACTION_VERBS = (
    r"show|project|display|render|make|build|create|design|model|simulate|"
    r"test|check|verify|compare|analy[sz]e|calculate|compute|run|teach|explain|"
    r"research|look up|find out|write|code|draw|sketch|fuse|combine|print|"
    r"see if|see whether|tell me if|work out|figure out"
)
# A second clause after a conjunction that begins with EITHER an action verb OR
# an interrogative ("...and also what is the capital of France") marks a compound
# request. The old version only saw action verbs, so a second QUESTION was
# silently dropped.
_QUESTION_WORDS = (
    r"what|what's|whats|why|how|who|whom|whose|when|where|which|is|are|was|were|"
    r"do|does|did|can you|could you|tell me|explain|describe|define|list"
)
_MULTI_INTENT_RE = re.compile(
    rf"\b(?:and|then|after that|also|plus|;|,)\s+(?:then\s+|also\s+)?"
    rf"(?:{_ACTION_VERBS}|{_QUESTION_WORDS})\b",
    re.I,
)

# An interrogative opener. These are QUESTIONS — they must reach the reasoning
# brain (Gemini), never a single-purpose regex engine that answers "Verified,
# sir." to "what is a transistor".
_QUESTION_OPEN_RE = re.compile(
    rf"^\s*(?:{_QUESTION_WORDS}|has|have|should|would|will|difference between|"
    r"in one sentence|in short)\b",
    re.I,
)


def _is_compound(text: str) -> bool:
    """True when one message asks for two or more distinct actions."""
    return len(text.split()) >= 6 and bool(_MULTI_INTENT_RE.search(text))


_ACTION_RE = re.compile(
    r"\b(?:show|project|display|render|make|build|create|design|model|simulate|"
    r"run|draw|sketch|fuse|combine|print|open|pull up|bring up|generate|explode|"
    r"expand|rotate|highlight|test (?:if|whether|it)|swing)\b",
    re.I,
)


def _has_action(text: str) -> bool:
    """True when the message asks JARVIS to DO something visual/physical (needs a
    tool), as opposed to just answer a question."""
    return bool(_ACTION_RE.search(text))


def _is_question(text: str) -> bool:
    """True for interrogative phrasing that the reasoning brain should own.

    Deliberately does NOT match imperative commands ("show me caffeine",
    "run a simulation") — those keep their fast deterministic paths. Polite
    commands ("can you show me...") are excluded so they still route normally.
    """
    t = text.strip()
    if re.match(r"^\s*(?:can|could|would|will)\s+you\s+(?:show|make|build|run|"
                r"design|simulate|open|draw|create|project|display|fuse)\b", t, re.I):
        return False
    return bool(_QUESTION_OPEN_RE.match(t))


async def on_chat_user(topic: str, data) -> None:
    text = (data or {}).get("text", "").strip()
    session = (data or {}).get("session", "default")
    if not text:
        return

    # REAL-DATA INSTANT ANSWERS FIRST. "What time is it", "what's the date",
    # arithmetic — these need the actual clock/computation, never a language
    # model (Gemini has no clock and will HALLUCINATE the time). Runs before the
    # question guard, which would otherwise send "what time is it" to the brain.
    try:
        from .brains.offline_brain import try_instant

        instant = try_instant(text)
    except Exception:
        instant = None
    if instant is not None:
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", instant, session)
        await bus.publish(
            "chat.reply", {"text": instant, "speak": True, "tier": "instant"}
        )
        return

    # "Pull up the app / open the display" — a real action, never an LLM
    # promise. Forces a window up even if one is lost behind other windows.
    if re.search(
        r"\b(open|pull up|bring up|show|launch)\b.{0,12}\b(app|display|portal|"
        r"screen|interface|window|hub|ui)\b",
        text, re.I,
    ):
        await bus.publish("ui.summon", {"force": True})
        reply = "On screen now, sir."
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "system"})
        return

    # Voice control of the live projection — "explode it", "zoom in",
    # "highlight the crankshaft" — handled instantly, no LLM (Phase 12).
    holo_cmd = hologram_command(text, _holo["object"] is not None, _holo["object"])
    if holo_cmd:
        topic, data, reply = holo_cmd
        await bus.publish(topic, data)
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish(
            "chat.reply", {"text": reply, "speak": True, "tier": "hologram"}
        )
        return

    # STUDY by voice. Above the brain on purpose: mid-review, everything you
    # say is an ANSWER to the question he just asked, not a new request — so
    # "the mitochondria" must be marked, never treated as conversation.
    global _reviewing
    st = re.search(
        r"\b(?:(?P<start>review (?:my )?(?:cards|deck|notes)|quiz me|test me|"
        r"study (?:time|with me)|drill me)"
        r"|(?P<stats>how (?:many cards|am i doing)|study stats|my progress)"
        r"|(?P<skip>skip (?:that|this|it))"
        r"|(?P<stop>stop (?:the )?(?:review|quiz|studying)|i'?m done studying))\b",
        text, re.I,
    )
    if st:
        if st.group("stop"):
            _reviewing = False
            await bus.publish("study.command", {"action": "stats"})
        elif st.group("stats"):
            await bus.publish("study.command", {"action": "stats"})
        elif st.group("skip"):
            await bus.publish("study.command", {"action": "skip"})
        else:
            _reviewing = True
            m = re.search(r"\bon\s+([a-z][a-z0-9 ]{2,40})$", text, re.I)
            await bus.publish("study.command", {
                "action": "review", "topic": m.group(1).strip() if m else ""})
        if memory:
            memory.add_message("user", text, session)
        return
    if _reviewing:
        await bus.publish("study.command", {"action": "answer", "text": text})
        if memory:
            memory.add_message("user", text, session)
        return

    # "I DON'T GET IT." Not a question — a report that the last answer failed,
    # and the one thing that must never happen next is the same explanation in
    # different words. So it re-opens the PREVIOUS topic as a full narrated
    # whiteboard lesson a level down, with something projected to look at.
    #
    # Above the brain deliberately: sent to the model, "simpler" is a vague
    # remark it will answer politely, and the topic it refers to is two turns
    # back in a history the fast path does not always carry.
    if explain.wants_simpler(text):
        topic = ""
        if memory:
            try:
                topic = explain.last_topic(memory.recent_messages(session, 12))
            except Exception:
                log.exception("could not recover the topic to re-explain")
        if memory:
            memory.add_message("user", text, session)
        if topic:
            await bus.publish("chat.ack", {
                "text": "My fault, sir. Let me take that from the top.",
                "speak": True})
            await bus.publish("ui.open", {"panel": "whiteboard", "context": topic})
            await bus.publish("teach.request", {"topic": topic, "depth": 2,
                                                "simpler": True})
        else:
            reply = "Tell me which part lost you, sir, and I'll build it up from scratch."
            if memory:
                memory.add_message("assistant", reply, session)
            await bus.publish("chat.reply", {"text": reply, "speak": True,
                                             "tier": "teach"})
        return

    # Look/theme switch by voice.
    thm = re.search(
        r"\b(?:switch|change|set|go)\s+(?:to\s+)?(?:the\s+)?"
        r"(?P<name>solar|ultron|amber|orange|gold|ice|cyan|blue|original)"
        r"(?:\s+(?:theme|look|mode|colou?rs?))?\b"
        r"|\b(?:theme|look)\s+(?P<name2>solar|ultron|amber|orange|gold|ice|cyan|blue)\b",
        text, re.I,
    )
    if thm:
        raw = (thm.group("name") or thm.group("name2") or "").lower()
        name = "ice" if raw in ("ice", "cyan", "blue", "original") else "solar"
        await bus.publish("ui.theme", {"name": name})
        reply = f"{'Solar' if name == 'solar' else 'Ice'} it is, sir."
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "system"})
        return

    # CLASS ASSISTANT by voice — you are in a lecture and your hands are busy.
    # Deliberately deterministic and above the brain: "stop taking notes" must
    # stop recording instantly, never become a conversation about stopping.
    lec = re.search(
        r"\b(?:(?P<stop>stop|end|finish|quit)\s+(?:taking\s+)?(?:notes|recording|"
        r"the\s+(?:lecture|class))|(?P<start>(?:start\s+)?(?:taking\s+notes|take\s+notes|"
        r"record\s+(?:this\s+)?(?:lecture|class)|note\s+this\s+(?:lecture|class))"
        r"|listen\s+to\s+(?:this\s+)?(?:lecture|class))"
        r"|(?P<mark>mark\s+(?:that|this)|flag\s+(?:that|this))"
        r"|(?P<sum>summar[iy]\w*\s+(?:the\s+)?(?:lecture|class|notes)))\b",
        text, re.I,
    )
    if lec:
        if lec.group("stop"):
            action, said = "stop", None
        elif lec.group("mark"):
            action, said = "mark", "Marked, sir."
        elif lec.group("sum"):
            action, said = "summary", None
        else:
            action, said = "start", None
        payload = {"action": action}
        if action == "start":
            m = re.search(r"\b(?:for|in|my)\s+([a-z][a-z0-9 ]{2,40})$", text, re.I)
            if m:
                payload["title"] = m.group(1).strip()
        await bus.publish("lecture.command", payload)
        if memory:
            memory.add_message("user", text, session)
        if said:
            await bus.publish("chat.reply", {"text": said, "speak": True,
                                             "tier": "lecture"})
        return

    # Hand tracking on/off by voice — the webcam gesture control that lets you
    # sculpt a hologram with your hands. "use my hands", "enable hand tracking",
    # "let me control it with my hands", "turn off gesture control".
    if re.search(
        r"\b(?:use my hands|let me use my hands|hand tracking|hand control|"
        r"gesture (?:control|mode|tracking)|control (?:it|this) with my hands|"
        r"edit (?:it|this) with my hands|(?:enable|turn on|start) (?:hand|gesture))\b",
        text, re.I,
    ):
        off = bool(re.search(r"\b(off|disable|stop|turn off|no more|quit)\b", text, re.I))
        await bus.publish("gesture.toggle", {"on": not off})
        reply = ("Hand tracking off, sir." if off else
                 "Hand tracking on, sir — pinch and drag to rotate, spread two "
                 "hands to scale, open your palm to explode it, point to select.")
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "system"})
        return

    intent = classify(text)

    # Natural-language hologram editing (Phase 26): a projection is live, the
    # regex phrasebook above missed, no new model was named, and the words
    # smell like manipulation — let the fast LLM translate to ONE viewer
    # command BEFORE the chat path. On any doubt it returns None and we fall
    # through to normal conversation; success is never faked.
    if (
        _holo["object"]
        and intent.hologram_object is None
        and not _QUESTION_RE.match(text)
        and holo_editor.MANIP_RE.search(text)
    ):
        await bus.publish("chat.thinking", {"path": "fast"})
        cmd = await holo_editor.translate(text, _holo.get("parts"), router)
        if cmd:
            await bus.publish("hologram.command", cmd)
            reply = holo_editor.confirmation(cmd)
            if memory:
                memory.add_message("user", text, session)
                memory.add_message("assistant", reply, session)
            await bus.publish(
                "chat.reply", {"text": reply, "speak": True, "tier": "hologram"}
            )
            return

    # MULTI-PART REQUEST -> the agent, which can run several engines in one turn.
    # Placed above the single-intent regexes on purpose: they would each grab the
    # first half and drop the rest.
    if agent is not None and _is_compound(text) and _has_action(text):
        await bus.publish("chat.thinking", {"path": "deep"})
        await bus.publish("chat.ack", {"text": persona.acknowledgment(), "speak": True})
        await _run_agent(text, session, "deep")
        return

    # Practical DIY FIRST: "how do I make web fluid with stuff from CVS" is a
    # shopping-list question, not a biotech one. This must outrank every R&D
    # engine or "make ... web fluid" gets captured by the simulation pipeline.
    try:
        from .diy_recipe import wants_diy

        is_diy = wants_diy(text)
    except Exception:
        is_diy = False
    if is_diy:
        await bus.publish("diy.request", {"query": text, "session": session})
        if memory:
            memory.add_message("user", text, session)
        return

    # QUESTIONS GO TO THE BRAIN. A plain question ("what is a transistor", "how
    # does an engine work", "what's the capital of France") must reach the
    # reasoning agent (Gemini + tools), NOT the R&D/simulation/research regex
    # engines below — those were answering questions with "Verified, sir." and
    # dropping half of compound questions. The agent can still call show_molecule
    # / run_simulation / etc. itself when a question genuinely needs a tool.
    # An interrogative opener ("what materials do I need to make X", "how does
    # Y work") is a QUESTION — answer it directly and fast. It only starts with
    # a question word; real commands start with an imperative ("make me X",
    # "show me Y"), so those keep their fast paths and never reach here. The
    # embedded "make/build" must NOT drag the question into the slow simulation
    # pipeline (that made "what materials do I need" take forever).
    if _is_question(text):
        # ...but a question about a MECHANISM in a subject that regularly loses
        # people goes to the whiteboard instead, where it can be built up piece
        # by piece with the thing itself projected beside it. This branch is
        # where chemistry questions have always landed, so a teaching route
        # added anywhere further down would never have been reached.
        if await _teach_if_hard(text, session, intent):
            return
        await bus.publish("chat.thinking", {"path": intent.path})
        projected = await _project_for(text)
        await _plain_answer(text, session, intent, projected=projected)
        return

    # Molecular lab (fires BEFORE the hologram-library fallback, since "show me"
    # also triggers hologram intent): real 3D structures, element fusion, and
    # visual synthesis simulation.
    from . import wiring as _w

    fuse_m = re.search(
        r"\b(?:fuse|combine|react|bond|mix|merge)\b\s+(?P<items>.+)", text, re.I)
    if _w.simulation and fuse_m and re.search(
        r"\b(and|with|plus|\+)\b", fuse_m.group("items"), re.I):
        items = _split_items(fuse_m.group("items"))
        if len(items) >= 2:
            await bus.publish("fuse.request", {"names": items})
            if memory:
                memory.add_message("user", text, session)
            return

    # Chemical hologram requests, broad phrasing: "show / generate / make /
    # create / render / bring up  [a 3d] [atomic/molecular] [hologram/structure]
    # of  <chemical>".  PubChem resolves any real chemical name (molsim).
    mol_m = re.search(
        r"\b(?:show|pull up|project|display|bring up|generate|make|create|"
        r"render|build|give me)\b(?:\s+me)?\s+(?P<items>.+)", text, re.I)
    # CHEMISTRY words only. "hologram", "3d" and "structure" used to live here
    # too, which meant "show me a hologram of a sword" was read as a CHEMICAL
    # request: it went to PubChem, found no compound called sword, and answered
    # "I couldn't build a structure for that, sir." Those are projection words,
    # not chemistry words — a real chemical still matches by NAME below.
    is_chem_phrasing = re.search(
        r"\b(atomic|molecular|chemical|molecule|compound|composition|element)\b",
        text, re.I)
    if mol_m and intent.hologram_object in (None, "atom", "molecule"):
        target = _clean_chem_target(mol_m.group("items"))
        cand = [_strip_chem_suffix(c) for c in _split_items(target)]
        cand = [c for c in cand if c and len(c) > 1]
        from .molecule_display import NAME_TO_SPECIES

        # Fictional / material names -> full synthesis simulation (real analog).
        # AGENT-GATED. This keyword list hardcodes "web shooter", so ANY request
        # containing it — including "create me a 3D MODEL of a web shooter" —
        # was force-fed to the material synthesiser and answered with a lecture
        # on spider silk. The object being fictional says nothing about what the
        # user wants DONE with it: a model, a design, a simulation. Only the
        # agent can tell those apart, so with an agent present it decides.
        # Without one, the old keyword route survives as the fallback.
        if (
            agent is None
            and cand
            and any(re.search(r"\b(web fluid|webbing|spider silk|spider web|"
                              r"spiderman|spider-man|web shooter)\b", c, re.I)
                    for c in cand)
            and _w.simulation
        ):
            await bus.publish("simulate.request", {"query": text, "session": session})
            if memory:
                memory.add_message("user", text, session)
            return

        # Single-element ATOM -> the drill-able Bohr model (real protons /
        # neutrons / electrons to reveal), NOT molsim, which would draw an H2
        # molecule with nothing subatomic inside. "hydrogen atom", "carbon
        # atom", or a bare "atom" (defaults to carbon) all land here.
        atom_word = re.search(r"\batom(s|ic)?\b", text, re.I)
        elem = next((c for c in cand if c.lower() in ELEMENT_NAMES), "")
        if atom_word and (elem or not cand):
            await bus.publish(
                "hologram.load",
                {"object": "atom", "element": elem, "source": "voice"},
            )
            what = f"a {elem} atom" if elem else "an atom"
            reply = (f'Projecting {what}, sir. Say "show the protons and '
                     'electrons" and I\'ll break it down for you.')
            if memory:
                memory.add_message("user", text, session)
                memory.add_message("assistant", reply, session)
            await bus.publish(
                "chat.reply", {"text": reply, "speak": True, "tier": "hologram"}
            )
            return

        if is_chem_phrasing:
            names = cand  # explicit chemical intent -> molsim + PubChem resolver
        else:
            # bare "show me X" — only claim it if every word is a known species,
            # so 3D-model-library requests (rocket, gpu...) fall through.
            known = [c for c in cand if c.lower() in NAME_TO_SPECIES]
            names = known if known and len(known) == len(cand) else []
        if names:
            await bus.publish("molecule.request", {"names": names})
            if memory:
                memory.add_message("user", text, session)
            return

    # AN EXPLICIT HOLOGRAM REQUEST IS PROJECTED HERE, DETERMINISTICALLY. "Pull
    # up a hologram of a space shuttle" is not a judgement call, and it used to
    # be one: with an agent configured this branch stepped aside and the model
    # decided whether to call the tool. On the night this changed it decided
    # not to, and said "Projecting a hologram of the Space Shuttle on the
    # display, sir" over an empty stage. So the request is honoured in code —
    # library model, else a generated one, else the nearest thing we have,
    # else an honest "I can't" — and the model is never asked.
    #
    # Real chemicals still go to molsim above; this branch is what is left.
    # A teaching request ("teach me how a rocket works") is not a bare
    # projection and keeps its compound flow further down.
    bare_projection = ("hologram" in intent.modules
                       and not {"tutor", "whiteboard"} & set(intent.modules))
    if bare_projection and intent.hologram_object:
        # Library model named outright. Load it and SAY so — the agent has
        # nothing to add to "pull up a rocket" except a model call and the
        # opportunity to describe a projection differently from the one made.
        await bus.publish("hologram.load",
                          {"object": intent.hologram_object, "source": "voice"})
        reply = f"Projecting the {intent.hologram_object.replace('_', ' ')}, sir."
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "hologram"})
        return
    if bare_projection:
        wanted = _hologram_target(text)
        if wanted and await _project_hologram(wanted, text, session):
            return

    await bus.publish("chat.thinking", {"path": intent.path})

    # ---------------------------------------------------------- ENGINES
    # Design, scenario and R&D all have agent tools, and the AGENT picks
    # between them by reasoning over the full catalogue. That replaces a race
    # between three greedy regexes settled by declaration order: the R&D
    # trigger alone is a 30-line pattern matching "how strong", "is it
    # possible", "verify" and "write code", so it regularly claimed turns meant
    # for another engine and answered questions with "Verified, sir."
    # The ladder is kept verbatim below as the NO-AGENT fallback, so an install
    # with no API keys still reaches every engine exactly as it used to.
    if agent is None and await _legacy_engines(text, session, intent):
        return

    # Open the right surfaces immediately — the switchboard never waits on the LLM.
    for module in intent.modules:
        await bus.publish("ui.open", {"panel": module, "context": text})
    if intent.hologram_object:
        await bus.publish("hologram.load", {"object": intent.hologram_object, "source": "voice"})

    # Teaching also has an agent tool (`teach`), so the same rule applies.
    if agent is None and await _legacy_teaching(text, session, intent):
        return

    # Risky requests: confirm BEFORE any action or promise.
    if intent.risk:
        approved = await safety.require_confirmation(
            intent.risk, f"Voice command requests a {intent.risk} action", text
        )
        if not approved:
            reply = "Understood. I have cancelled that action, sir."
            await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "safety"})
            return
        # Memory editing by voice: "forget/delete <something you remember>".
        if intent.risk == "delete" and memory and re.search(
            r"\b(forget|delete|remove|erase)\b", text, re.I
        ):
            words = {w for w in re.findall(r"[a-z]{4,}", text.lower())
                     if w not in {"delete", "forget", "remove", "erase", "please",
                                  "jarvis", "that", "from", "your", "memory", "always"}}
            victim = None
            for f in memory.get_facts():
                blob = (f["key"] + " " + f["value"]).lower()
                if any(w in blob for w in words):
                    victim = f
                    break
            if victim:
                memory.forget(victim["kind"], victim["key"])
                memory.observe(text, session)  # capture any replacement fact
                reply = "Done, sir. That memory has been removed."
                memory.add_message("user", text, session)
                memory.add_message("assistant", reply, session)
                await bus.publish(
                    "chat.reply", {"text": reply, "speak": True, "tier": "memory"}
                )
                return

    # Vision: "what's on my screen / read my screen / what am I looking at"
    # → JARVIS actually SEES the screen via Gemini and answers aloud.
    if re.search(
        r"\b(what('?s| is| am i)|read|describe|analy[sz]e|look at and tell)\b"
        r".{0,24}\b(screen|monitor|display|looking at|on here|this)\b",
        text, re.I,
    ) or re.search(r"\bwhat am i (looking at|seeing|doing)\b", text, re.I):
        from . import wiring

        if wiring.desktop_control:
            await bus.publish("chat.ack", {"text": persona.acknowledgment(), "speak": True})
            from .tools import dispatch

            outer = await dispatch("describe_screen", {"prompt":
                "Answer this user request about their screen, concisely and "
                f"conversationally as a voice assistant: {text}"})
            inner = outer.get("result") if isinstance(outer.get("result"), dict) else {}
            if inner.get("ok"):
                reply = inner.get("description") or "I can see your screen, sir."
            else:
                reply = (inner.get("error") or outer.get("error")
                         or "I can't read the screen just now, sir.")
            if memory:
                memory.add_message("user", text, session)
                memory.add_message("assistant", reply, session)
            await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "vision"})
            return

    # Desktop control (Phase 6+): "open google", "look at my screen",
    # "type ..." — screen/browser/keyboard verbs. Risky ones confirm.
    try:
        from .computer_control import parse_desktop

        cmd = parse_desktop(text)
    except Exception:
        cmd = None
    # Computer control (Phase 6): "open calculator", "search for X",
    # "delete <file>" — parsed to real tools; risky ones confirm on screen.
    if cmd is None:
        try:
            from .computer_control import parse_command

            cmd = parse_command(text)
        except Exception:
            cmd = None
    if cmd:
        import asyncio

        tool_name, args, reply = cmd
        from .tools import dispatch

        async def _run() -> None:
            result = await dispatch(tool_name, args)
            if not result.get("ok"):
                await bus.publish(
                    "toast",
                    {"level": "warn", "text": f"{tool_name}: {result.get('error', 'failed')}"},
                )

        asyncio.create_task(_run())
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "system"})
        return

    # Proactive engine (Phase 7): reminders and timers by voice.
    try:
        from . import wiring
        from .proactive import parse_reminder

        reminder = parse_reminder(text) if wiring.proactive else None
    except Exception:
        reminder = None
    if reminder:
        import time as _time

        message, fire_at = reminder
        from . import wiring

        wiring.proactive.schedule(message, fire_at)
        mins = max(1, round((fire_at - _time.time()) / 60))
        when = _time.strftime("%H:%M", _time.localtime(fire_at))
        reply = f"Very good, sir. I'll remind you at {when} — about {mins} minute{'s' if mins != 1 else ''} from now."
        if memory:
            memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "proactive"})
        return
    if re.search(r"\b(cancel|clear)\b.{0,12}\breminders?\b", text, re.I):
        from . import wiring

        count = wiring.proactive.cancel_all() if wiring.proactive else 0
        reply = (f"Cancelled {count} reminder{'s' if count != 1 else ''}, sir."
                 if count else "There are no pending reminders, sir.")
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": "proactive"})
        return

    # Instant path: trivial intents answer in milliseconds, no LLM (Phase 2
    # latency rule — asking the time must never wait on a 7B model).
    if intent.path == "fast" and not intent.modules:
        from .brains.offline_brain import try_instant

        instant = try_instant(text)
        if instant is not None:
            if memory:
                memory.add_message("user", text, session)
                memory.add_message("assistant", instant, session)
            await bus.publish(
                "chat.reply", {"text": instant, "speak": True, "tier": "instant"}
            )
            return

    if intent.path in ("deep", "live"):
        await bus.publish(
            "chat.ack", {"text": persona.acknowledgment(), "speak": True}
        )

    # SHOW IT BEFORE SAYING IT. A chemistry question that names something real
    # gets that thing projected now, so it is on screen for the whole answer
    # rather than arriving after the explanation is over. This is done in code
    # rather than left to the model choosing to call a tool, because "usually
    # projects something" is exactly the gap being closed.
    projected = await _project_for(text)

    # NOTHING DETERMINISTIC CLAIMED IT -> the AGENT decides and acts.
    # This is the important line in the file: instead of a plain chat completion
    # that can only talk, the model now gets the full tool catalogue and really
    # drives the engines. Plain completion survives only as the agent's own
    # fallback when no tool-capable tier is reachable.
    if agent is not None:
        await _run_agent(text, session, intent.path, intent.modules,
                         projected=projected)
        return

    await _plain_answer(text, session, intent, projected=projected)


def _hologram_target(text: str) -> str:
    """The thing to project, from an explicit request. "" if none is named."""
    t_low = text.lower()
    m = re.search(
        r"(?:hologram|projection|schematic|3d model|model)s? of (?:the |an? |some )?"
        r"([a-z0-9][a-z0-9 \-]{1,40})",
        t_low,
    ) or re.search(
        r"(?:show me|pull up|project|bring up|give me|get me|let me see) "
        r"(?:the |an? |some )?(?!hologram|projection|3d)([a-z0-9][a-z0-9 \-]{1,40})",
        t_low,
    )
    if not m:
        return ""
    wanted = m.group(1).strip().rstrip(".?!").strip()
    # "a space shuttle please" / "a rocket on the display" — trim the trailer.
    wanted = re.split(r"\b(?:please|on (?:the|my) (?:display|screen|stage)|"
                      r"for me|right now|now)\b", wanted)[0].strip()
    return wanted


# When neither the library nor the generator can produce the thing asked for,
# the closest model we DO have beats an apology. Said plainly as a stand-in,
# never passed off as the real article.
_NEAREST_MODEL: tuple[tuple[str, str], ...] = (
    ("shuttle", "rocket"), ("spacecraft", "rocket"), ("space station", "rocket"),
    ("satellite", "rocket"), ("probe", "rocket"), ("lander", "rocket"),
    ("airplane", "turbine"), ("aeroplane", "turbine"), ("plane", "turbine"),
    ("jet", "turbine"), ("aircraft", "turbine"),
    ("helicopter", "drone"), ("chopper", "drone"),
    ("car", "engine"), ("truck", "engine"), ("motorbike", "engine"),
    ("motorcycle", "engine"), ("generator", "engine"),
    ("laptop", "pc"), ("server", "pc"), ("console", "pc"), ("phone", "cpu"),
    ("chip", "cpu"), ("circuit", "cpu"),
    ("planet", "solar_system"), ("earth", "solar_system"), ("moon", "solar_system"),
    ("sun", "solar_system"), ("mars", "solar_system"), ("galaxy", "solar_system"),
    ("cell", "dna"), ("gene", "dna"), ("virus", "molecule"), ("protein", "molecule"),
    ("lung", "heart"), ("kidney", "heart"), ("organ", "heart"),
    ("nerve", "brain"), ("skull", "brain"),
    ("reactor", "arc_reactor"), ("power plant", "arc_reactor"),
)


def _nearest_model(wanted: str) -> str | None:
    # Whole words only. A suffix match made "saxophone" the nearest thing to a
    # "phone" and projected a CPU for it.
    low = f" {wanted.lower()} "
    for needle, model in _NEAREST_MODEL:
        if f" {needle} " in low:
            return model
    return None


# Generated holograms in flight, by object name. One build per object at a
# time; asking again while it runs gets "still building", not a second call.
_builds: dict[str, "asyncio.Task"] = {}

# How long a generated model gets before the stand-in is declared the answer.
# Measured: 16 s on a good call, 117 s across two 503s on a bad night.
BUILD_TIMEOUT_S = 90.0


async def settle() -> None:
    """Wait for every background build. Tests and shutdown call this so a task
    is never silently cancelled with the loop."""
    import asyncio

    pending = [t for t in _builds.values() if not t.done()]
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


async def _project_hologram(wanted: str, text: str, session: str) -> bool:
    """Put `wanted` on the stage by whatever means exist. True if the turn is
    answered — including by an honest refusal, which is still an answer.

    THE STAGE IS NEVER LEFT EMPTY WHILE HE WORKS. Generating a model is a model
    call that can take a quarter of a minute on a good day and two minutes on a
    bad one, and "Building that now, sir" followed by silence is
    indistinguishable from a crash. So the nearest thing we already have goes
    up in the same second the request lands, the build runs in the background,
    and the real thing replaces the stand-in when it arrives — or he says it
    did not.
    """
    import asyncio

    from .intent import OBJECT_LIBRARY, resolve_library_object

    async def _answer(reply: str, tier: str = "hologram", user: bool = True) -> None:
        if memory:
            if user:
                memory.add_message("user", text, session)
            memory.add_message("assistant", reply, session)
        await bus.publish("chat.reply", {"text": reply, "speak": True, "tier": tier})

    # 1. The hand-built library, under any of its aliases.
    rid = resolve_library_object(wanted)
    if rid:
        await bus.publish("hologram.load", {"object": rid, "source": "voice"})
        await _answer(f"Projecting the {rid.replace('_', ' ')}, sir.")
        return True

    key = wanted.lower()
    if key in _builds and not _builds[key].done():
        await _answer(f"Still building the {wanted}, sir.")
        return True

    # 2. Stand-in NOW, if there is one, so there is something to look at.
    near = _nearest_model(wanted)
    near = near if near in OBJECT_LIBRARY else None
    if near:
        await bus.publish("hologram.load", {"object": near, "source": "voice"})
        await _answer(f"Projecting the {near.replace('_', ' ')} while I build a "
                      f"proper {wanted}, sir.")
    else:
        await _answer(f"Building a {wanted} now, sir — give me a moment.")

    # 3. Build the real one in the background. holo_gen.project publishes the
    #    model itself (ui.open + design.model); this only reports the outcome.
    async def _build() -> None:
        spec = None
        try:
            from .holo_gen import project

            spec = await asyncio.wait_for(project(wanted, router), BUILD_TIMEOUT_S)
        except asyncio.TimeoutError:
            log.warning("hologram build of %r timed out after %.0fs", wanted, BUILD_TIMEOUT_S)
        except Exception:
            log.exception("hologram generation failed for %r", wanted)
        if spec:
            await _answer(f"The {spec.get('name', wanted)} is up, sir — built from "
                          "primitives, so treat the proportions as a sketch.",
                          user=False)
        elif near:
            await _answer(f"I couldn't build the {wanted}, sir. The "
                          f"{near.replace('_', ' ')} stays up.", user=False)
        else:
            have = ", ".join(sorted(k.replace("_", " ") for k in OBJECT_LIBRARY))
            await _answer(f"I wasn't able to build a {wanted}, sir. "
                          f"I can project any of: {have}.", tier="system", user=False)

    task = asyncio.get_running_loop().create_task(_build())
    _builds[key] = task
    task.add_done_callback(lambda _t: _builds.pop(key, None) if _builds.get(key) is _t else None)
    return True


async def _teach_if_hard(text: str, session: str, intent) -> bool:
    """Send a science MECHANISM question to the whiteboard. True if it claimed
    the turn.

    Deliberately not left to the model to decide. "Why does salt dissolve in
    water" answers perfectly well as a spoken paragraph, which is exactly the
    problem — it is correct, it is invisible, and it goes past faster than it
    can be held. The board makes it a sequence of parts with a structure
    projected beside it, and that is what was actually asked for.

    A FACT is still answered as a fact (explain.is_concept_question), because a
    whiteboard lesson on the formula for salt is thirty seconds of ceremony.
    """
    try:
        if not (explain.subject_of(text) and explain.is_concept_question(text)):
            return False
    except Exception:
        log.exception("explain routing failed")
        return False
    topic = explain.topic_of(text)
    await bus.publish("ui.open", {"panel": "whiteboard", "context": topic})
    await bus.publish("teach.request",
                      {"topic": topic, "depth": 3 if intent.path == "deep" else 2})
    if memory:
        memory.add_message("user", text, session)
    return True


async def _project_for(text: str) -> str:
    """Put the subject of a science question on screen. Returns what was shown.

    Quiet by design: the projection is scenery for the answer that follows, and
    a spoken "here is the structure of water, sir" landing on top of the answer
    to a different question is noise. Failure here is never allowed to cost the
    turn — no visual is a worse answer, not a broken one.
    """
    try:
        plan = explain.visual_plan(text)
    except Exception:
        log.exception("visual plan failed")
        return ""
    if not plan:
        return ""
    topic, payload, what = plan
    try:
        await bus.publish(topic, payload)
    except Exception:
        log.exception("could not project %s", what)
        return ""
    return what


async def _legacy_engines(text: str, session: str, intent) -> bool:
    """The pre-agent engine ladder, used ONLY when no agent is configured.

    Returns True if it claimed the turn. Kept verbatim (ordering included) so a
    keyless install behaves exactly as it always did; with an agent present
    these engines are reached as TOOLS instead, chosen by reasoning.
    """
    from . import wiring as _w

    # Iterative design loop — "make it thinner and re-test", "try Kevlar
    # instead", "what if I weigh 100 kg", "double the length" — adjust the last
    # tested design and re-run. Fires before design/scenario so an ADJUSTMENT to
    # an existing test isn't misread as a brand-new design.
    if _w.design_loop and re.search(
        r"\b(make it (?:thinner|thicker|stronger|weaker|longer|shorter|lighter|"
        r"heavier|bigger|smaller)|(?:thinner|thicker|stronger|weaker) and "
        r"(?:re-?test|test|try)|re-?test it|try (?:it )?(?:again|with|using)|"
        r"what if i (?:weigh|am|'m|was)|use .{0,20}instead|switch to|"
        r"double the|half the|twice the|triple the|increase the|decrease the|"
        r"swing (?:harder|higher|gentler)|adjust)\b",
        text, re.I,
    ):
        await bus.publish("design.adjust", {"query": text, "session": session})
        if memory:
            memory.add_message("user", text, session)
        return True

    # 3D model design — "design a web shooter", "model a phone stand", "design
    # me a X that does Y" — a functional, part-labeled 3D model + STL to print.
    if _w.design and re.search(
        r"\b(design|model|cad)\b.{0,30}\b(a|an|me a|me an|the)\b|"
        r"\b(design|build|make|create)\b[^.?!]{0,40}\b(shooter|device|gadget|"
        r"holder|stand|mount|bracket|tool|gear|mechanism|enclosure|case|"
        r"container|contraption|gizmo|widget|part|component|adapter|clip|"
        r"handle|nozzle|reservoir|launcher|dispenser)\b|"
        r"\b(3d model|3-d model|cad model)\b",
        text, re.I,
    ):
        await bus.publish("design.request", {"query": text, "session": session})
        if memory:
            memory.add_message("user", text, session)
        return True

    # Scenario simulation — a WATCHABLE physics test: a figure swinging on the
    # strand (holds or snaps), a drop test, a pull test. Real physics, visible
    # pass/fail. Fires before the generic R&D route.
    if _w.scenario and re.search(
        r"\bswing test\b|\bdrop test\b|\bpull test\b|\btest .{0,24}swing|"
        r"\bswing(?:ing)? (?:on|from) (?:it|the|a|this)|\bsomeone swinging\b|"
        r"\bcan (?:i|we|you|someone) swing\b|\brun a scenario\b|"
        r"\b(?:simulate|show|animate) .{0,24}swing\b|\bswinging on\b",
        text, re.I,
    ):
        await bus.publish("scenario.request", {"query": text, "session": session})
        if memory:
            memory.add_message("user", text, session)
        return True

    # R&D MODE — the autonomous research/engineering workspace. Any R&D-shaped
    # request (build a compound, test a material, simulate making something,
    # write code, calculate, verify) routes here WITHOUT a magic phrase; R&D
    # mode classifies it, dispatches to the right engine (chemistry, materials,
    # physics, simulation, code), auto-projects a hologram, and runs the
    # accuracy checker on the result. This is what makes him Jarvis.
    from . import wiring as _wiring

    rnd_trigger = re.search(
        # science / compute verbs
        r"\b(simulat\w+|synthesi[sz]e|calculate|compute|run the (?:numbers|"
        r"calculation|simulation)|run a simulation|tensile|load[- ]bearing|"
        r"molecular weight|factor of safety|pendulum|trajectory|projectile|"
        r"stress|strain|deflection|how (?:strong|thick|much force|many|heavy)|"
        r"what (?:material|diameter|thickness|cross.?section)|strong enough|"
        r"hold (?:me|a person|my weight|us)|"
        # feasibility
        r"is (?:it|a|this|that|there) .{0,40}possible|is .{0,30}(?:feasible|"
        r"realistic|achievable)|could (?:i|we|you|it|a) .{0,30}(?:build|make|"
        r"hold|support|work)|would .{0,30}(?:hold|support|work|break)|"
        # code development
        r"write (?:me )?(?:some )?(?:code|a (?:program|script|function))|"
        r"\bcode (?:to|for|that)|\bprogram (?:to|that)|\bscript (?:to|that)|"
        r"\balgorithm\b|"
        # verification / analysis
        r"verify|check the accuracy|analy[sz]e (?:the|this|whether)|"
        r"test (?:if|whether|how))\b"
        # build/make/synthesize <anything> paired with check/verify/test/see
        r"|\b(?:build|make|create|synthesi[sz]e|assemble|develop|design)\b"
        r"[^.?!]{0,40}\b(?:and |then )?(?:check|verify|test|analy[sz]e|"
        r"see if|confirm|validate)\b"
        # build/make/design + an R&D object
        r"|\b(?:build|make|create|develop|design|engineer|formulate|fabricate|"
        r"invent|model)\b[^.?!]{0,44}\b(compound|material|molecule|structure|"
        r"polymer|fluid|alloy|plastic|silk|app|application|program|script|code|"
        r"function|website|algorithm|device|circuit|chemical|solution|mixture|"
        r"substance|web|reactor|prototype)\b"
        # compare materials
        r"|\bcompare\b.{0,40}\b(strength|material|silk|kevlar|steel|carbon|"
        r"fib(?:er|re)|dyneema|nylon|titanium|aluminum|aluminium|tensile|"
        r"graphene|spider)\b",
        text, re.I,
    )
    if _wiring.rnd_mode and rnd_trigger:
        await bus.publish("ui.open", {"panel": "rnd", "context": text})
        await bus.publish("rnd.request", {"query": text, "session": session})
        if memory:
            memory.add_message("user", text, session)
        return True
    return False


async def _legacy_teaching(text: str, session: str, intent) -> bool:
    """Pre-agent teaching dispatch — see _legacy_engines. Returns True if it
    claimed the turn."""
    # Teaching (Phase 14/20/21): "explain/teach me X" drives the whiteboard
    # lesson — key concepts, takeaways, a diagram — narrated as it's drawn.
    teach_m = re.search(
        r"\b(?:explain|teach me(?: about)?|walk me through|help me understand|"
        r"break down|what is|how (?:do(?:es)?|to)|tell me about)\b\s+(?P<topic>.{3,80})",
        text, re.I,
    )
    if teach_m and ("tutor" in intent.modules or "whiteboard" in intent.modules
                    or re.match(r"^\s*(explain|teach me|walk me through)", text, re.I)):
        topic = teach_m.group("topic").strip(" ?.!")
        depth = 3 if intent.path == "deep" else 2
        await bus.publish("ui.open", {"panel": "whiteboard", "context": topic})
        await bus.publish("teach.request", {"topic": topic, "depth": depth})
        if memory:
            memory.add_message("user", text, session)
        return True

    # A statement rather than a question can still be a mechanism worth the
    # board ("walk me through why metals conduct"). Questions never reach here —
    # they are claimed further up — so this only catches the rest.
    return await _teach_if_hard(text, session, intent)


async def _plain_answer(text: str, session: str, intent,
                        projected: str = "") -> None:
    """A direct, brief Gemini completion — NO tools. This is the right path for
    a plain question ("what is a transistor"): the full agent loop over 15 tools
    wanders into calculate/rnd and answers "Verified, sir." instead of the
    actual answer. Questions want a straight answer, so they come here."""
    messages = [{"role": "system", "content": persona.SYSTEM_PROMPT}]
    for note in _context_notes(text, intent, projected=projected):
        messages.append({"role": "system", "content": note})
    # The persona says "you have screens, use them" — true for the agent, not
    # here. This path has no tools, so the only thing that instruction can
    # produce is a model narrating a projection that never happens. Told
    # plainly, it mostly stops; what slips through is caught below.
    messages.append({"role": "system", "content": _NO_TOOLS_NOTE})
    if memory:
        facts = memory.context_block(session)
        if facts:
            messages.append({"role": "system", "content": facts})
        messages.extend(memory.recent_messages(session, _HISTORY_TURNS))
    messages.append({"role": "user", "content": text})

    # STREAMED. Each sentence is published the moment it is complete, so the
    # speaker can start on sentence one while the model is still writing the
    # rest. Buffering the whole reply first was 2.6s of dead air on a question.
    chunker = SentenceChunker()
    # Reasoning is stripped BEFORE chunking. The other order looks equivalent
    # and is not: "<think>Here's a thinking process." is a perfectly well-formed
    # sentence, so the chunker would happily hand it to the speaker.
    thinking = ReasoningFilter()
    said: list[str] = []
    tier = "offline"
    path = getattr(intent, "path", "fast")
    # Something IS on screen when `projected` is set, so "look at the red
    # atom on the display" is the truth and must not be scrubbed.
    acted = bool(projected)
    lied = False

    async def _emit(sentences):
        nonlocal lied
        for sentence in sentences:
            # Sentence-level honesty. The agent scrubs a whole answer at the
            # end; here the first sentence is already being spoken while the
            # last is still being written, so each one is judged on its way
            # out. "Projecting a hologram of the Space Shuttle on the display,
            # sir" reached the speakers over an empty stage through this gap.
            if not acted and claims_action(sentence):
                log.warning("plain answer claimed an action it cannot take: %r",
                            sentence[:120])
                if lied or said:
                    continue            # drop; the honest line has been said
                lied = True
                sentence = _NO_HANDS_LINE
            said.append(sentence)
            await bus.publish("chat.say", {"text": sentence, "tier": tier})

    try:
        # Streaming is an OPTIONAL capability. A router that cannot stream still
        # answers, just buffered — requiring it would make the spoken path
        # depend on a provider feature rather than degrade without one.
        stream = getattr(router, "generate_stream", None)
        if stream is None:
            text_buf, tier = await router.generate(messages, path=path)
            await _emit(chunker.feed(thinking.feed(text_buf)))
        else:
            async for delta, used in stream(messages, path=path):
                tier = used
                await _emit(chunker.feed(thinking.feed(delta)))
    except Exception:
        log.exception("router failed")
    finally:
        # ALWAYS release what was held. The reasoning filter keeps a few
        # characters back in case a tag straddles two deltas, and the chunker
        # holds an unterminated tail — a stream that dies mid-reply would
        # otherwise drop the last sentence, or every sentence if it died early.
        await _emit(chunker.feed(thinking.flush()))
        await _emit(chunker.flush())

    text_out = " ".join(said).strip()
    if not text_out:
        text_out, tier = (
            "I hit a fault in my reasoning pipeline, sir. The local systems remain online.",
            "offline",
        )
        await bus.publish("chat.say", {"text": text_out, "tier": tier})

    if memory:
        memory.add_message("user", text, session)
        memory.add_message("assistant", text_out, session)
        memory.observe(text, session)

    # The full reply still goes out for memory, the transcript and everything
    # else that subscribes — but speak:False, because chat.say already said it.
    # Leaving speak:True here made him deliver the whole answer twice.
    await bus.publish(
        "chat.reply",
        {"text": text_out, "speak": False, "spoken": True, "tier": tier,
         "modules": getattr(intent, "modules", [])},
    )


def _context_notes(text: str, intent=None, projected: str = "",
                   tools: bool = False) -> list[str]:
    """System notes the brain needs regardless of which path answers.

    `tools` says whether the CALLER can actually act — not whether an agent is
    configured somewhere. Plain questions go straight to a tool-less completion
    even on an install that has an agent, and telling that completion to "run
    the teach tool" only invites it to say it did.
    """
    notes: list[str] = []
    # How to TEACH this, when the subject is one that regularly loses people.
    # This goes first: it governs the shape of the whole answer, and a note
    # buried under the hologram status reads as an afterthought.
    try:
        notes.extend(explain.notes(
            text, projected=projected,
            visual_possible=tools and not projected,
            can_teach=tools,
        ))
    except Exception:
        log.exception("explain notes failed")
    if _holo["object"]:
        notes.append(
            f"A hologram of the {_holo['object'].replace('_', ' ')} is currently "
            "projected on the display. If asked why, it was requested earlier by "
            "voice."
        )
    if intent is not None and getattr(intent, "wants_style_clone", False) and style_clone:
        try:
            notes.append(style_clone.style_prompt(text))
        except Exception:
            log.exception("style prompt failed")
    return notes


async def _run_agent(text: str, session: str, path: str, modules=None,
                     projected: str = "") -> None:
    """Hand the turn to the tool-using agent and speak whatever it concludes.

    When the agent actually ran an engine, that engine has already SPOKEN its own
    findings, so the closing line is written to the transcript silently — the user
    hears the result once, not twice.
    """
    try:
        outcome = await agent.run(
            text, session=session, path=path,
            extra_context=_context_notes(text, projected=projected, tools=True),
        )
    except Exception:
        log.exception("agent failed")
        outcome = {
            "text": "I hit a fault while acting on that, sir. The local systems "
                    "remain online.",
            "tier": "offline",
            "presented": False,
            "tools": [],
        }

    reply = str(outcome.get("text") or "").strip()
    if memory:
        memory.add_message("user", text, session)
        if reply:
            memory.add_message("assistant", reply, session)
        try:
            memory.observe(text, session)
        except Exception:
            log.exception("memory observe failed")

    if not reply:
        return
    await bus.publish(
        "chat.reply",
        {
            "text": reply,
            "speak": not outcome.get("presented"),
            "tier": outcome.get("tier", "agent"),
            "modules": list(modules or []),
            "tools": outcome.get("tools", []),
        },
    )


async def on_client_hello(topic: str, data) -> None:
    await bus.publish("chat.reply", {"text": persona.greeting(), "speak": True, "tier": "local"})


def _clean_chem_target(text: str) -> str:
    """Strip the descriptive preamble from a chemical hologram request so
    'a 3d atomic structure of what the caffeine molecule would be' -> 'caffeine'."""
    import re as _re

    t = text.strip()
    # Peel leading filler + "... of" phrases repeatedly.
    t = _re.sub(
        r"^(?:me\s+|a\s+|an\s+|the\s+|some\s+|of\s+|3d\s+|three[- ]d\s+|"
        r"holograms?\s+|projections?\s+|models?\s+|atomic\s+|molecular\s+|"
        r"chemical\s+|structures?\s+|molecules?\s+|compositions?\s+|what\s+)+",
        "", t, flags=_re.I,
    )
    # Drop a trailing "would be / would look like / looks like".
    t = _re.sub(r"\b(?:would (?:be|look like)|looks? like|is made of)\b.*$", "",
                t, flags=_re.I)
    # Remove residual "the/a" before the actual name.
    t = _re.sub(r"\b(the|a|an)\s+", "", t, flags=_re.I)
    return t.strip(" .?!")


def _strip_chem_suffix(name: str) -> str:
    """Drop trailing/leading 'atom(s)/molecule(s)/element(s)/gas' so
    'oxygen atoms' -> 'oxygen'."""
    import re as _re

    n = _re.sub(r"\b(atoms?|molecules?|elements?|gas|structures?)\b", "", name,
                flags=_re.I)
    return _re.sub(r"\s{2,}", " ", n).strip(" .?!-")


def _split_items(text: str) -> list[str]:
    """Split 'hydrogen and oxygen', 'a, b, c', 'x with y' into clean names."""
    import re as _re

    parts = _re.split(r"\s*(?:,|\band\b|\bwith\b|\bplus\b|\+|&)\s*", text, flags=_re.I)
    out = []
    for p in parts:
        p = p.strip(" .?!").strip()
        p = _re.sub(r"^(the|a|an|some|of)\s+", "", p, flags=_re.I).strip()
        if p and len(p) < 40:
            out.append(p)
    return out[:6]


async def _publish_memory_state() -> None:
    if not memory:
        return
    try:
        facts = memory.get_facts()
    except Exception:
        log.exception("memory listing failed")
        return
    await bus.publish("memory.state", {"facts": facts})


async def on_memory_command(topic: str, data) -> None:
    """Review and forget what JARVIS remembers.

    Necessary because `observe()` once froze one-time requests into PERMANENT
    instructions ("speak only about CVS, glue, web, fluid") and injected them
    into every reply. The extraction rule is tightened now, but anything that
    writes to long-term memory unsupervised needs a way to see and undo it.
    """
    if not memory:
        return
    action = str((data or {}).get("action", "")).lower()
    try:
        if action in ("list", "get"):
            await _publish_memory_state()
        elif action == "forget":
            kind = str((data or {}).get("kind", ""))
            key = str((data or {}).get("key", ""))
            if kind and key:
                memory.forget(kind, key)
                log.info("memory: forgot %s/%s by request", kind, key)
                await _publish_memory_state()
        elif action == "forget_all":
            for fact in memory.get_facts():
                memory.forget(fact["kind"], fact["key"])
            log.info("memory: cleared every stored fact by request")
            await _publish_memory_state()
    except Exception:
        log.exception("memory command failed: %r", data)


async def on_study_state(topic: str, data) -> None:
    """Leave review mode when the deck runs out, so the next thing you say is
    a normal request again."""
    global _reviewing
    if isinstance(data, dict) and data.get("card") is None:
        _reviewing = False


async def on_holo_state(topic: str, data) -> None:
    _holo["object"] = (data or {}).get("object")
    parts = (data or {}).get("parts")
    if isinstance(parts, list):
        _holo["parts"] = [str(p)[:60] for p in parts[:40]]
    elif _holo["object"] is None:
        _holo["parts"] = []


def wire() -> None:
    bus.subscribe("chat.user", on_chat_user)
    bus.subscribe("client.hello", on_client_hello)
    bus.subscribe("hologram.state", on_holo_state)
    bus.subscribe("memory.command", on_memory_command)
    bus.subscribe("study.state", on_study_state)
