"""Making a hard subject land — the "explain it simply" layer.

JARVIS knows chemistry. Knowing it and teaching it are different jobs, and the
gap between them is exactly where a student stops following. The complaint that
produced this module was not "he is wrong", it was "he is right and I cannot
follow him" — which is a teaching failure, not a knowledge one.

Three things are done about it, and none of them is "ask the model to be
simpler" on its own, because the persona already says that and it plainly was
not enough:

  RULES THAT BITE. A subject-specific brief is injected for the turn. Generic
  "use simple language" fails on chemistry because chemistry's entire working
  vocabulary reads as basic TO THE MODEL — `ion`, `mole`, `polar` and
  `oxidation` feel like plain words from the inside. So the brief names the
  offending terms and demands each be unpacked in the same breath it is first
  used.

  THE PICTURE FIRST. Chemistry is invisible. An explanation that opens with a
  definition asks the student to hold a symbol they cannot see; one that opens
  with what the particles are DOING gives them something to hang it on.

  SOMETHING TO LOOK AT. Whatever is named gets projected before the answer is
  spoken, deterministically, in code — not left to the model remembering to ask
  for it. "Usually projects a structure" is the failure mode being fixed.

There is also an escape hatch for the moment it still does not land: "simpler",
"I don't get it", "in plain English" re-opens the LAST topic as a full narrated
whiteboard lesson one level down. That is the direct answer to being lost —
not a re-worded paragraph, but the same idea taught properly with visuals.

Everything here is pure and import-safe: no bus, no network, no model. It is
called from conversation.py and from teaching.py, and every function degrades
to "no opinion" rather than raising.
"""
from __future__ import annotations

import re

# --------------------------------------------------------------------------
# SUBJECTS
# --------------------------------------------------------------------------
# Only subjects with a real profile are listed. Detecting "this is chemistry"
# and then having nothing chemistry-specific to say would just cost tokens.
#
# The words are chosen to fire on the TOPIC, not on a passing mention: "salt"
# alone is cooking, "ionic" is not.
#
# STRONG words mean chemistry on their own — nobody says "electronegativity"
# about anything else.
_CHEM_STRONG = (
    r"chemistr|chemical|molecul|\batoms?\b|\batomic\b|\bions?\b|ionic|"
    r"covalent|\bmoles?\b|\bmolar\b|stoichiom|electron|proton|neutron|"
    r"nucleus|orbital|valence|isotope|periodic table|reagent|catalys|"
    r"oxidation|oxidi[sz]|redox|\bacids?\b|alkali|titrat|solubl|solute|"
    r"solvent|dissolv|electronegativ|nonpolar|enthalp|entrop|exotherm|"
    r"endotherm|avogadro|molarity|precipitat|hydrocarbon|organic chem|"
    r"functional group|\balkane|\balkene|\balkyne|benzene|isomer|chiral|"
    r"monomer|\bh2o\b|\bco2\b|\bnacl\b|\bnh3\b|\bch4\b"
)

# WEAK words are chemistry ONLY in company. Every one of these is ordinary
# English on its own — financial bonds, the base of a lamp, their reaction to
# the news, the element of surprise, a polar bear — and each was capable of
# turning a normal question into an unwanted chemistry lesson.
_CHEM_WEAK = (
    r"\bbonds?\b|\bbonding\b|\bbases?\b|\belements?\b|\bcompounds?\b|"
    r"\breactions?\b|\breduction\b|\bpolar\b|polarity|\bp ?h\b|\bbuffer\b|"
    r"equilibrium|concentration|crystal|polymer|\bgas law"
)

_SUBJECT_PATTERNS: tuple[tuple[str, str], ...] = (
    ("chemistry", _CHEM_STRONG),
)

# Words that are only chemistry in the company of an actual substance. "What is
# it made of" is chemistry about salt and small talk about a sandwich, so these
# are checked against a named species rather than on their own.
_WEAK_CHEM = re.compile(
    r"\bformula\b|\bstructure\b|\bmade (?:of|up of|from)\b|\bcomposed\b|"
    r"\bboil|\bmelt|\bfreez|\bdissolv|\bpure\b|\bmixture\b|\bsubstance\b",
    re.I,
)


# Substances whose names get used casually. "Why is the water cold" is not
# chemistry; "why is carbon dioxide a greenhouse gas" is, and nothing in its
# wording says so except the substance itself. So a named substance counts as
# evidence — unless it is one of these.
_CASUAL_NAMES = frozenset({"water", "salt", "table salt"}) | frozenset()


def subject_of(text: str) -> str:
    """Which teaching profile applies, or "" for none.

    Evidence, not a single keyword. One strong word settles it; otherwise a
    weak word needs corroboration — a second weak word, or a real substance
    named alongside it. "How do bonds work" is a question about finance until
    something else in the sentence says otherwise.
    """
    low = str(text or "").lower()
    for name, pattern in _SUBJECT_PATTERNS:
        if re.search(pattern, low):
            return name

    named = species_in(low)
    weak = len(set(re.findall(_CHEM_WEAK, low)))
    if weak and (weak > 1 or named):
        return "chemistry"
    if not named:
        return ""
    if _WEAK_CHEM.search(low):
        return "chemistry"
    # A substance nobody mentions by accident, asked about as a mechanism.
    if is_concept_question(low) and any(
        n not in _CASUAL_NAMES and n not in _ELEMENTS for n in named
    ):
        return "chemistry"
    return ""


# --------------------------------------------------------------------------
# THE BRIEF
# --------------------------------------------------------------------------
# Written as instructions to a teacher, not as style preferences, because the
# model follows a concrete procedure far better than an adjective. Every line
# here corresponds to a specific way an explanation loses someone.
_SIMPLE = (
    "HOW TO EXPLAIN THIS (the user has asked to be taught more simply — follow "
    "this, it matters more than brevity):\n"
    "1. Open with the everyday version: what is actually going on, in words he "
    "already owns. Never open with a definition.\n"
    "2. Build in small steps. Each sentence may only rely on the sentence "
    "before it — never on a term you have not explained yet.\n"
    "3. The first time you use a technical word, unpack it in the SAME breath: "
    "\"soluble — meaning it comes apart in water\". Never leave one bare.\n"
    "4. Use ONE concrete comparison and stay inside it. Stacked metaphors are "
    "worse than none.\n"
    "5. Prefer a picture to a rule and an example to a category.\n"
    "6. Cover the main case properly. Do not list exceptions or edge cases — "
    "offer them instead: \"there are odd cases, ask if you want them\".\n"
    "7. Finish with one short line: the single thing to remember."
)

# Chemistry's specific failure: its vocabulary reads as elementary from the
# inside, and its subject matter is invisible from the outside.
_CHEMISTRY = (
    "CHEMISTRY, SPECIFICALLY:\n"
    "* Chemistry is invisible, so lead with the PICTURE — what the particles "
    "are doing, what moves, what grabs what, where it ends up — and only then "
    "name it.\n"
    "* These words are NOT plain words to him. Using any of them without "
    "unpacking it on the spot is the mistake being corrected: ion, ionic, "
    "covalent, mole, molar, polar, electronegativity, oxidation, reduction, "
    "catalyst, equilibrium, valence, orbital, isotope, enthalpy, entropy, pH, "
    "molarity, stoichiometry, buffer, solute, solvent, aqueous, reagent.\n"
    "* Never speak a formula as bare letters. \"H2O\" is \"H two O — two "
    "hydrogens stuck to one oxygen\".\n"
    "* Give numbers a human size. A mole is a counting word like \"dozen\", "
    "just enormous. An atom is not \"small\", it is a million times thinner "
    "than a hair.\n"
    "* Say whether energy goes IN or comes OUT, and why that is the reason it "
    "happens at all. That is the part that makes reactions make sense."
)

# When something IS on screen. The model must talk about the real projection
# rather than call another tool for it — and must not claim to be projecting
# something that is not there, which is the older bug this avoids.
_ON_SCREEN = (
    "The 3D structure of {what} is ALREADY projected on his display. Do not "
    "call a projection tool for it again. Teach FROM it: point at what he can "
    "see — \"the red one is oxygen\", \"look how the two ends sit apart\" — "
    "and describe shape and position, not just names."
)

# When nothing could be resolved, but the subject would benefit from a visual.
_ASK_FOR_VISUAL = (
    "This is a chemistry question and he has asked for things to be shown "
    "visually. If you have a tool that projects a structure, a model or a "
    "whiteboard diagram, USE IT as part of the answer rather than explaining "
    "in words alone."
)

# Concept questions are where a board earns its keep: several parts that have
# to be held at once, in an order. A fact has no parts, and putting one on a
# whiteboard is ceremony.
_TEACH_IT = (
    "This asks HOW or WHY something works, which is what the whiteboard is "
    "for. Run the `teach` tool on it: he gets the idea built up piece by piece "
    "on the board, drawn as it is spoken, with the subject projected in 3D "
    "beside it. That is what he asked for — do not answer it as a paragraph "
    "of prose instead."
)

# What separates "teach me this" from "tell me this". A fact has one part; a
# mechanism has several and an order, and that is what needs a board.
_CONCEPT_RE = re.compile(
    r"\bwhy\b|\bhow (?:do(?:es)?|is|are|can|would|did|come)\b|"
    r"\bwhat (?:happens|makes|causes|is going on)\b|"
    r"\bwhat'?s? (?:the )?(?:difference|point) (?:between|of)\b|"
    r"\bdifference between\b|\bexplain\b|\bteach me\b|\bwalk me through\b|"
    r"\bhelp me understand\b|\bbreak (?:this|that|it) down\b|"
    r"\bhow (?:it|they|this|that) works?\b|\bwhat does .{2,40} (?:do|mean)\b|"
    r"\bwhat (?:is|are)\b|\bwhat'?s\b|\btell me about\b|"
    r"\bi (?:don'?t|do not|can'?t) (?:understand|get|follow)\b",
    re.I,
)

# Framing that wraps a topic without being part of it. Stripped so the lesson
# is titled "covalent bonds" rather than "I don't understand covalent bonds".
# Question words are deliberately NOT in here: taking "why does" off "why does
# salt dissolve in water" leaves a worse topic, not a cleaner one.
_FRAMING_RE = re.compile(
    r"^\s*(?:hey jarvis[,\s]+)?(?:can you |could you |please |so )*"
    r"(?:i (?:don'?t|do not|can'?t) (?:understand|get|follow)|"
    r"explain(?: to me)?|teach me(?: about)?|tell me about|"
    r"help me understand|walk me through|go over|show me)\s+"
    r"(?:the |a |an |how |what |why )?",
    re.I,
)


def topic_of(text: str) -> str:
    """The thing to teach, with the request wrapped around it removed."""
    body = str(text or "").strip().strip(" ?.!")
    stripped = _FRAMING_RE.sub("", body).strip(" ?.!")
    # Never strip down to nothing useful — "explain" alone is not a topic.
    return (stripped if len(stripped) >= 3 else body)[:80]

# ...and what is plainly a lookup, even when phrased with "what is". These win
# over the concept patterns: "what is the formula for salt" is not a lesson.
_LOOKUP_RE = re.compile(
    r"\b(?:formula|symbol|atomic (?:number|mass|weight)|molar mass|"
    r"molecular weight|boiling point|melting point|density|charge|"
    r"how many (?:protons|neutrons|electrons|atoms|grams|moles)|"
    r"what colou?r|abbreviation|spelled?|spelling)\b",
    re.I,
)


# A lesson is a minute of someone's life. Asked for the short version, give the
# short version — otherwise the fix for "too hard to follow" becomes its own
# complaint, and there would be no way to opt out of it.
_QUICK_RE = re.compile(
    r"\b(?:quick(?:ly|ie)?|briefly|in (?:one|a) (?:line|sentence|word)|"
    r"short (?:answer|version)|just tell me|in short|tl;?dr|"
    r"one sentence|don'?t explain|no lesson|skip the lesson)\b",
    re.I,
)


def wants_it_quick(text: str) -> bool:
    """True when he asked for the short answer, not the lesson."""
    return bool(_QUICK_RE.search(str(text or "")))


# A question that points BACK is part of the conversation already happening.
# Restarting the whole lesson for "why does that matter" would clear the board
# he is looking at and re-teach him something he just heard, which turns the
# fix for "too hard to follow" into a machine that cannot be interrupted.
_BACKREF_RE = re.compile(r"\b(?:that|this|it|them|they|those|these)\b", re.I)
_OPENER_RE = re.compile(r"^\s*(?:so|and|but|then|ok(?:ay)?|wait|also)\b", re.I)


def is_followup(text: str) -> bool:
    """True when this continues the last answer rather than starting a topic."""
    body = str(text or "").strip()
    if not _BACKREF_RE.search(body):
        return False
    return len(body.split()) <= 12 or bool(_OPENER_RE.match(body))


def is_concept_question(text: str) -> bool:
    """True when the question is about a mechanism rather than a fact."""
    body = str(text or "")
    if _LOOKUP_RE.search(body) or wants_it_quick(body) or is_followup(body):
        return False
    return bool(_CONCEPT_RE.search(body))

SIMPLER_NOTE = (
    "He just told you he did not follow the previous answer. Do NOT repeat it "
    "in different words. Drop one whole level: start from the everyday thing "
    "he already knows, use one concrete comparison, take it one short step at "
    "a time, and check the single idea landed at the end. Assume nothing "
    "technical carried over from last time."
)


def notes(text: str, projected: str = "", visual_possible: bool = False,
          can_teach: bool = False) -> list[str]:
    """The system notes for this turn, or [] if the subject has no profile.

    `projected` names whatever was actually put on screen for this turn, so the
    model teaches from the real thing instead of guessing whether a visual
    exists. `visual_possible` says a tool could still project something, and
    `can_teach` that the whiteboard lesson is reachable from here.
    """
    subject = subject_of(text)
    if not subject:
        return []
    out = [_SIMPLE]
    if subject == "chemistry":
        out.append(_CHEMISTRY)
    if can_teach and is_concept_question(text):
        out.append(_TEACH_IT)
    if projected:
        out.append(_ON_SCREEN.format(what=projected))
    elif visual_possible:
        out.append(_ASK_FOR_VISUAL)
    return out


# --------------------------------------------------------------------------
# "I DON'T GET IT"
# --------------------------------------------------------------------------
# Deliberately narrow. A request that NAMES a topic ("I don't understand
# covalent bonds") is a fresh question and belongs on the teaching route; only a
# request pointing BACK at the previous answer lands here, because that is the
# one where there is nothing new to work from.
_BACKREF = r"(?:that|this|it|you|again|any of (?:that|this|it))"
_SIMPLER_PATTERNS = (
    rf"\b(?:say|explain|put|go over|do) {_BACKREF}\b[^.?!]{{0,24}}\b(?:simpler|"
    r"more simply|again|in plain english|in simple terms|another way|"
    r"like i'?m five|slower)\b",
    # Anchored at the END on purpose. Allowing a gap before a back-reference
    # made "what is a simpler way to balance this equation" — a real question —
    # read as a plea for help, and the previous topic got re-taught instead.
    r"\b(?:simpler|more simply|in plain english|in simple terms)\b"
    r"(?:\s+(?:please|then|now|this time|for me))?\s*[.!?]*$",
    r"^\s*(?:can you |could you |please )?(?:make it |say it |just )?"
    r"(?:simpler|simplify(?: that| it)?|dumb (?:it|that) down|"
    r"eli ?5|explain like i'?m (?:five|5)|plain english)\s*[.!?]*\s*$",
    rf"\bi (?:still )?(?:don'?t|do not|can'?t) (?:get|understand|follow) "
    rf"{_BACKREF}\b",
    rf"\b(?:that|this|it) (?:was|is|makes) (?:too )?(?:complicated|complex|"
    r"confusing|hard to follow|no sense|not making sense)\b",
    r"\byou (?:completely )?lost me\b",
    r"\bwent over my head\b",
    r"\btoo (?:technical|advanced|complicated|complex)\b",
    r"\bbreak (?:that|it) down (?:for me|further|more|again)\b",
)


def wants_simpler(text: str) -> bool:
    """True when the user is saying "that did not land", not asking a question.

    Requires a back-reference to the previous answer on purpose — see above.
    """
    low = " " + str(text or "").lower().strip() + " "
    return any(re.search(p, low) for p in _SIMPLER_PATTERNS)


def last_topic(messages) -> str:
    """The thing to re-explain: the most recent user turn that was a real
    question rather than another cry for help.

    `messages` is memory's recent history, oldest first, each a mapping with
    "role" and "content". Anything unexpected yields "" — the caller then falls
    back to asking what he means, which is better than teaching the wrong thing.
    """
    try:
        history = list(messages or [])
    except TypeError:
        return ""
    for msg in reversed(history):
        try:
            if (msg.get("role") or "") != "user":
                continue
            content = str(msg.get("content") or "").strip()
        except AttributeError:
            continue
        if not content or wants_simpler(content):
            continue
        return content[:200]
    return ""


# --------------------------------------------------------------------------
# WHAT TO PUT ON SCREEN
# --------------------------------------------------------------------------
# Resolution is conservative on purpose: only names that will certainly render
# are claimed here. molsim can resolve far more through PubChem, but it does so
# over the network and can fail, and a projection that fails after being
# announced is worse than one never promised.

_ELEMENTS = {
    "hydrogen", "helium", "lithium", "beryllium", "boron", "carbon", "nitrogen",
    "oxygen", "fluorine", "neon", "sodium", "magnesium", "aluminium",
    "aluminum", "silicon", "phosphorus", "sulfur", "sulphur", "chlorine",
    "argon", "potassium", "calcium", "iron", "copper", "zinc", "silver",
    "gold", "mercury", "lead", "uranium", "titanium", "nickel", "cobalt",
    "manganese", "chromium", "bromine", "iodine",
}

# Topics that are about what is INSIDE an atom. These want the drillable Bohr
# model — protons, neutrons, electron shells — not a molecular structure, which
# has no subatomic detail to show at all.
_SUBATOMIC = re.compile(
    r"\b(electron|proton|neutron|nucleus|nuclei|shell|orbital|valence|isotope|"
    r"atomic (?:number|mass|structure)|subatomic|periodic table|"
    r"radioactiv|half.?life|\bfission\b|ionis|ioniz)\w*", re.I,
)


_NAMES_CACHE: dict | None = None


def _known_names() -> dict:
    """The offline name -> structure vocabulary, merged from both tables.

    Imported lazily and defensively: this module must stay usable when RDKit or
    the calculator tables are missing, and it is imported at conversation
    dispatch time on every turn. Cached because it is consulted on every turn
    and the tables are constants.
    """
    global _NAMES_CACHE
    if _NAMES_CACHE is not None:
        return _NAMES_CACHE
    names: dict[str, str] = {}
    try:
        from .molecule_display import NAME_TO_SPECIES

        names.update({k.lower(): v for k, v in NAME_TO_SPECIES.items()})
    except Exception:
        pass
    try:
        from .research_calc import _NAME_TO_SMILES

        for key, value in _NAME_TO_SMILES.items():
            names.setdefault(str(key).lower(), value)
    except Exception:
        pass
    _NAMES_CACHE = names
    return names


def species_in(text: str) -> list[str]:
    """Chemical names mentioned, longest match first, at most three.

    Longest-first matters: "carbon dioxide" must not be found as "carbon", or
    the projection shows a lone carbon atom for a question about CO2.
    """
    low = str(text or "").lower()
    found: list[str] = []
    taken: list[tuple[int, int]] = []
    for name in sorted(_known_names(), key=len, reverse=True):
        for m in re.finditer(rf"\b{re.escape(name)}\b", low):
            span = m.span()
            if any(span[0] < end and start < span[1] for start, end in taken):
                continue
            taken.append(span)
            found.append(name)
            break
        if len(found) >= 3:
            break
    # Back into the order they were said, which is the order they belong in on
    # screen — "sodium and chlorine" should not project chlorine on the left.
    found.sort(key=lambda n: low.find(n))
    return found


def element_in(text: str) -> str:
    low = str(text or "").lower()
    for name in sorted(_ELEMENTS, key=len, reverse=True):
        if re.search(rf"\b{name}\b", low):
            return name
    return ""


# An abstract topic still deserves something concrete. A question about
# covalent bonding names nothing renderable, but water IS a covalent bond, and
# a real structure to point at beats an empty stage. Order matters: the first
# match wins, so the more specific patterns come first.
_EXEMPLARS: tuple[tuple[str, str], ...] = (
    (r"ionic|\bsalt\b|lattice|\bcation\b|\banion\b", "sodium chloride"),
    (r"hydrogen bond|\bpolar|polarity|surface tension|dissolv|solvent", "water"),
    (r"covalent|\bshare[ds]? electron|single bond|double bond", "water"),
    (r"hydrocarbon|\balkane|organic chem|functional group|\bmethane\b", "methane"),
    (r"\bacid\b|\bp ?h\b|titrat|\bbase\b|alkali", "acetic acid"),
    (r"combust|\bfuel\b|greenhouse|respirat|photosynth", "carbon dioxide"),
    (r"polymer|monomer|plastic", "ethylene"),
    (r"\bsugar\b|carbohydrate|metabolis", "glucose"),
)


def _exemplar(text: str) -> str:
    low = str(text or "").lower()
    for pattern, name in _EXEMPLARS:
        if re.search(pattern, low):
            return name
    return ""


def visual_plan(text: str) -> tuple[str, dict, str] | None:
    """What to project for this turn: (bus topic, payload, human name).

    None means nothing certain enough to show. The caller projects this BEFORE
    the answer is generated, so the thing is on screen while it is discussed
    rather than arriving after the explanation is over.
    """
    if subject_of(text) != "chemistry":
        return None

    named = species_in(text)

    # Subatomic topics get the drillable Bohr model — real protons, neutrons
    # and electron shells. molsim would answer "carbon" with a single grey ball
    # and nothing inside it, which is the wrong picture for a question about
    # what an atom is made of. A COMPOUND in the question overrides this: "why
    # does water dissolve salt" mentions ions and still wants the structures.
    if _SUBATOMIC.search(text):
        element = element_in(text)
        if not named or all(n in _ELEMENTS for n in named):
            article = "an" if element[:1] in "aeiou" else "a"
            what = f"{article} {element} atom" if element else "an atom"
            return ("hologram.load",
                    {"object": "atom", "element": element, "source": "explain"},
                    what)

    if named:
        return ("molecule.request",
                {"names": named, "quiet": True, "source": "explain"},
                " and ".join(named))

    stand_in = _exemplar(text)
    if stand_in:
        # Named as an EXAMPLE in the note, not as the subject. Told flatly that
        # "water is projected" during a question about covalent bonding, the
        # model reasonably concludes the question was about water.
        return ("molecule.request",
                {"names": [stand_in], "quiet": True, "source": "explain"},
                f"{stand_in} (a concrete example of what he is asking about)")
    return None


# --------------------------------------------------------------------------
# MEASURING IT
# --------------------------------------------------------------------------
# The rules above are instructions to a model, which means they are hopes. This
# is the part that can actually be checked: given a reply, which hard terms were
# used and left bare? It backs scripts/chem_check.py, so "is he explaining more
# simply now" has an answer that is not a vibe.
#
# It is a HEURISTIC and reports possibles, not proof — a gloss written in an
# unusual shape will read as a miss. Useful for tuning and for regression, not
# as a gate on a live reply.
HARD_TERMS = (
    "electronegativity", "stoichiometry", "equilibrium", "oxidation",
    "reduction", "catalyst", "molarity", "enthalpy", "entropy", "isotope",
    "valence", "orbital", "covalent", "ionic", "aqueous", "reagent",
    "solute", "solvent", "polar", "molar", "mole", "ion", "anion", "cation",
    "buffer", "titration", "precipitate", "substrate", "lattice",
    "dipole", "hydrocarbon", "isomer", "monomer", "polymer",
)

# A gloss is a plain restatement introduced by one of these. Anything that
# reframes counts, including a dash or a parenthesis, because a spoken
# explanation glosses with a pause far more often than with the word "means".
_GLOSS = re.compile(
    r"(?:\bmeans?\b|\bmeaning\b|\bthat is\b|\bwhich is\b|\bwhich just\b|"
    r"\bin other words\b|\bi\.?e\.?\b|\bthat just\b|\bbasically\b|"
    r"\bthink of (?:it|them) as\b|\bis just\b|\bare just\b|\bis simply\b|"
    r"\bcalled\b|[—–\-]{1,2}\s|\(|:)"
)
_GLOSS_WINDOW = 110

# Plurals count, longer words do NOT. Matching `mole` with a trailing `\w*`
# found it inside `molecules` and reported a plain-English answer as jargon —
# the measurement inventing the problem it exists to measure.
_TERM_RES = {t: re.compile(rf"\b{t}(?:s|es)?\b") for t in HARD_TERMS}


def unexplained(reply: str, asked: str = "") -> list[str]:
    """Hard terms used in `reply` with no gloss nearby, in order of appearance.

    Terms the user themselves used are never flagged: they already own that
    word, and defining it back at them is its own kind of failure.
    """
    text = str(reply or "")
    low = text.lower()
    theirs = str(asked or "").lower()
    missed: list[str] = []
    for term, pattern in _TERM_RES.items():
        if pattern.search(theirs):
            continue
        m = pattern.search(low)
        if not m:
            continue
        window = low[m.end():m.end() + _GLOSS_WINDOW]
        # A gloss can also come just BEFORE the term ("a catalyst, which is
        # ..." vs "the thing that speeds it up — a catalyst").
        before = low[max(0, m.start() - 60):m.start()]
        if _GLOSS.search(window) or _GLOSS.search(before):
            continue
        missed.append(term)
    missed.sort(key=lambda t: low.find(t))
    return missed


_WORD = re.compile(r"[A-Za-z']+")
_SENTENCE = re.compile(r"[.!?]+\s+|\n+")


def readability(reply: str) -> dict:
    """Rough shape of an explanation: how long the sentences run, how dense the
    jargon is. Not a grade level — a comparable number, for watching a change.
    """
    text = str(reply or "").strip()
    words = _WORD.findall(text)
    sentences = [s for s in _SENTENCE.split(text) if s.strip()]
    hard = sum(1 for w in words
               if any(p.fullmatch(w.lower()) for p in _TERM_RES.values()))
    n_words = max(1, len(words))
    return {
        "words": len(words),
        "sentences": len(sentences),
        "avg_sentence": round(n_words / max(1, len(sentences)), 1),
        "hard_terms": hard,
        "hard_per_100": round(100.0 * hard / n_words, 1),
    }
