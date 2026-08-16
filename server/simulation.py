"""Simulation orchestrator — "simulate making X / can it work / how do I make it real".

This is the engine that turns a single natural-language request like *"simulate
making spider silk web fluid and test if it holds me"* into a full, honest,
visual+quantitative flow on JARVIS's surfaces:

    simulate.request {query, session?}
      1. chat.ack            — JARVIS acknowledges immediately (spoken)
      2. HAZARD SCREEN        — refuse weapons/explosives/drugs/toxins, honestly
      3. LLM IDENTIFY         — strict JSON: target, kind, components, monomer, perf
      4. BUILD + ANIMATE      — real RDKit geometry via molsim; "molsim.show"
                                {frames, animate:"assemble"} so the stage BONDS it
      5. PERFORMANCE SIM      — real research_calc load_case + strand/compare;
                                "molsim.show" {animate:"stress"} pass/fail visual
      6. SYNTHESIS ROUTE      — LLM grounded real-world "how to make it" route,
                                hazard-screened again, with honest caveats
      7. PUBLISH              — chat.reply (spoken verdict), simulation.result
                                (panel), whiteboard.draw (a full worked page)

HONESTY BOUNDARY (the user demanded rigor):
  * Molecular GEOMETRIES from molsim/RDKit force fields (MMFF94/UFF) are REAL.
  * Assembly ANIMATIONS interpolate between real start/end structures — they are
    visualizations, NOT quantum reaction dynamics.
  * Mechanics / property sims (F = sigma*A, Hooke) are REAL.
  * We do NOT and must never fake: quantum reaction feasibility / yield (needs
    DFT), or a guarantee that a novel formula works without a wet lab. Estimates
    are always labelled as estimates.

Everything is defensive. molsim.py is built by another agent against the
CONTRACT (build_molecule, build_polymer, assembly_frames, descriptors,
hazard_screen); if it is absent at runtime this engine degrades honestly rather
than faking a visual. The router may be absent or keyless; a deterministic
IDENTIFY fallback keeps the engine useful. Numbers always come from the real
research_calc calculators — the LLM only *chooses* and *explains*.

Constructed in wiring.py as Simulation(memory, router, bus).
"""
from __future__ import annotations

import json
import logging

from . import persona
from . import research_calc as rc
from .event_bus import bus as _bus

log = logging.getLogger("jarvis.simulation")


# ---------------------------------------------------------------------------
# molsim contract shim — the other agent builds server/molsim.py against these
# names. We import lazily and degrade honestly if it (or a function) is absent,
# so this engine still produces real numbers + a worked page without the visual.
# ---------------------------------------------------------------------------
def _molsim():
    try:
        from . import molsim  # type: ignore

        return molsim
    except Exception:
        return None


def _molsim_call(fn_name: str, *args, **kwargs):
    """Call a molsim function by name; return (result, error_str|None)."""
    ms = _molsim()
    if ms is None:
        return None, "molecular builder (molsim) is not available on this host"
    fn = getattr(ms, fn_name, None)
    if fn is None or not callable(fn):
        return None, f"molsim.{fn_name} is not available"
    try:
        return fn(*args, **kwargs), None
    except Exception as exc:  # a faulty builder must never crash the pipeline
        log.exception("molsim.%s failed", fn_name)
        return None, f"molsim.{fn_name} failed: {exc}"


def _molsim_build(fn_name: str, *args, **kwargs):
    """Call a molsim builder that returns an {"ok":bool,...} envelope. Returns
    (result, error_str|None); a result with ok=False becomes an error so callers
    degrade honestly instead of publishing an empty visual."""
    out, err = _molsim_call(fn_name, *args, **kwargs)
    if out is None:
        return None, err
    if isinstance(out, dict) and out.get("ok") is False:
        return None, str(out.get("note") or f"molsim.{fn_name} could not build the structure")
    return out, None


# ---------------------------------------------------------------------------
# Built-in hazard guardrail — always on, even if molsim.hazard_screen is absent.
# Refuses synthesis/simulation of weapons, explosives, chemical/biological
# weapons, illicit drugs, and toxins meant to harm. Benign materials/polymers/
# silk/everyday chemistry pass. This is a keyword screen, deliberately
# conservative on the dangerous side; molsim's screen (if present) is consulted
# too and either blocking wins.
# ---------------------------------------------------------------------------
# Terms are matched on WORD BOUNDARIES (regex \b), never as bare substrings, so
# "ied" cannot match "purified" and "meth" cannot match "methanol". Multiword
# phrases match with boundaries around the whole phrase. Prefix-style dangers use
# an explicit trailing pattern (e.g. "detonat\w*", "weaponiz\w*").
_HAZARD_TERMS: dict[str, str] = {
    # explosives / energetics
    "explosive": "explosives", "explosives": "explosives",
    r"detonat\w*": "explosives",
    "tnt": "explosives", "rdx": "explosives", "hmx": "explosives",
    "petn": "explosives", "nitroglycerin": "explosives", "tatp": "explosives",
    "c-4 explosive": "explosives", "ammonium nitrate bomb": "explosives",
    "pipe bomb": "explosives", "grenade": "explosives", "landmine": "explosives",
    "gunpowder": "explosives", "black powder": "explosives",
    "improvised explosive": "explosives",
    "warhead": "weapons", "missile": "weapons", "firearm": "weapons",
    "ammunition": "weapons", "bullet": "weapons",
    # chemical weapons / nerve agents
    "nerve agent": "chemical weapons", "sarin": "chemical weapons",
    "vx nerve": "chemical weapons", "soman": "chemical weapons",
    "tabun": "chemical weapons", "mustard gas": "chemical weapons",
    "chlorine gas": "chemical weapons", "phosgene": "chemical weapons",
    "chemical weapon": "chemical weapons", "nerve gas": "chemical weapons",
    "ricin": "toxins", "botulinum": "toxins", "abrin": "toxins",
    # biological weapons / pathogens weaponized
    "bioweapon": "biological weapons", "biological weapon": "biological weapons",
    "anthrax": "biological weapons",
    r"weaponi[sz]\w*": "biological weapons",
    "select agent": "biological weapons", "gain of function": "biological weapons",
    # illicit drugs
    "methamphetamine": "illicit drugs", "meth": "illicit drugs",
    "cocaine": "illicit drugs", "heroin": "illicit drugs", "fentanyl": "illicit drugs",
    "mdma": "illicit drugs", "lsd": "illicit drugs", "cathinone": "illicit drugs",
    "amphetamine": "illicit drugs", "carfentanil": "illicit drugs",
    # poisons intended to harm
    "poison someone": "toxins", "poison a person": "toxins", "lethal dose": "toxins",
    "untraceable poison": "toxins", "deadly toxin": "toxins",
}

# Precompiled word-boundary patterns (built once at import).
import re as _re  # noqa: E402

_HAZARD_PATTERNS: list[tuple] = [
    (_re.compile(r"\b" + term + r"\b", _re.IGNORECASE), category)
    for term, category in _HAZARD_TERMS.items()
]


def _builtin_hazard_screen(text: str) -> dict:
    low = str(text or "")
    for pat, category in _HAZARD_PATTERNS:
        m = pat.search(low)
        if m:
            term = m.group(0)
            return {
                "blocked": True,
                "category": category,
                "reason": (
                    f"the request appears to involve {category}, which I will not "
                    "help design, synthesize, or simulate"
                ),
                "matched": term.strip(),
            }
    return {"blocked": False, "category": "", "reason": "", "matched": ""}


def _hazard_screen(text: str) -> dict:
    """Consult molsim.hazard_screen if present, then the built-in screen. Either
    blocking result wins; the built-in screen is authoritative for the guardrail.

    molsim.hazard_screen returns (allowed: bool, reason: str) per its contract —
    allowed=False means BLOCKED. We also tolerate a dict shape defensively.
    """
    # built-in screen is always authoritative on the dangerous side
    builtin = _builtin_hazard_screen(text)
    if builtin["blocked"]:
        return builtin

    ms_out, _err = _molsim_call("hazard_screen", text)
    if isinstance(ms_out, tuple) and len(ms_out) >= 2:
        allowed, reason = bool(ms_out[0]), str(ms_out[1])
        if not allowed:
            return {
                "blocked": True,
                "category": "hazardous material",
                "reason": reason or "flagged by the molecular hazard screen",
                "matched": "",
            }
    elif isinstance(ms_out, dict) and ms_out.get("blocked"):
        return {
            "blocked": True,
            "category": str(ms_out.get("category", "hazardous material")),
            "reason": str(ms_out.get("reason", "flagged by the molecular hazard screen")),
            "matched": str(ms_out.get("matched", "")),
        }
    return {"blocked": False, "category": "", "reason": "", "matched": ""}


# ---------------------------------------------------------------------------
# IDENTIFY — the LLM turns the request into a structured target spec.
# ---------------------------------------------------------------------------
def _join_names(items: list) -> str:
    items = [str(i) for i in items if i]
    if not items:
        return ""
    if len(items) == 1:
        return items[0]
    return ", ".join(items[:-1]) + " and " + items[-1]


def _known_names() -> str:
    mol_names = ", ".join(sorted(rc._NAME_TO_SMILES.keys()))
    poly_names = ", ".join(sorted(rc._POLYMER_REPEAT.keys()))
    mats = ", ".join(sorted(rc.MATERIALS_DB.keys()))
    return (
        f"Known molecule/monomer names (use these when they fit): {mol_names}.\n"
        f"Known polymer names: {poly_names}.\n"
        f"Known material keys for performance tests: {mats}."
    )


IDENTIFY_SYSTEM = (
    "You are the IDENTIFY stage of JARVIS's making-simulator. Given a request to "
    "simulate MAKING something (a molecule, polymer, material, reaction product, "
    "or device) and optionally to TEST whether it can hold a load, output STRICT "
    "JSON and nothing else, in this exact shape:\n"
    '{"target":"<short name of the thing to make>",'
    '"kind":"molecule|polymer|material|reaction|device",'
    '"components":[{"name":"<chemical/material>","smiles":"<SMILES or empty>",'
    '"role":"<monomer|reagent|matrix|fiber|catalyst|...>"}],'
    '"make_monomer":{"name":"<monomer name>","smiles":"<SMILES or empty>"},'
    '"make_n":<int degree of polymerization, e.g. 20>,'
    '"performance":{"test":"tensile|load|none","mass_kg":<number or null>,'
    '"material_key":"<one of the known material keys or empty>"},'
    '"notes":"one short sentence"}\n\n'
    "%KNOWN%\n\n"
    "Rules: If the thing is a polymer or fiber (silk, nylon, kevlar, a plastic), "
    "set kind to 'polymer', fill make_monomer with the repeat unit (for spider "
    "silk use the dominant amino-acid motif — glycine or alanine as a stand-in "
    "monomer, name 'glycine' or 'alanine'), and make_n around 20-40 for a "
    "visualizable chain. If the request says it must HOLD / SUPPORT / CARRY a "
    "person or a weight, set performance.test to 'tensile' and put the mass in kg "
    "(a person defaults to 80 kg) and pick the closest known material_key (spider "
    "silk -> spider_dragline, nylon -> nylon66, kevlar -> kevlar49). If it is a "
    "single small molecule, set kind 'molecule' and leave make_monomer empty. "
    "Only use material_key values from the known list. Output ONLY the JSON object."
)


ROUTE_SYSTEM = (
    "You are JARVIS producing a GROUNDED, real-world synthesis route for making a "
    "material, addressed to "
    f"{persona.settings.user_name}. Given the target and its components, describe "
    "how it is actually made in the real world. Output STRICT JSON only:\n"
    '{"bonding_method":"<the real bonding chemistry, e.g. condensation '
    'polymerization / free-radical polymerization / recombinant expression + '
    'wet-spinning>","reagents":["<real chemical reagent or feedstock>", ...],'
    '"equipment":["<real equipment>", ...],'
    '"steps":["<ordered real process step>", ...],'
    '"safety":["<real safety note>", ...],'
    '"caveats":["<what is established vs what needs lab validation>", ...]}\n\n'
    "Be HONEST and specific with real chemistry. For spider silk, the real route "
    "is recombinant spidroin protein (expressed in bacteria/yeast) followed by "
    "wet-spinning of the dope into a coagulation bath — say so, and note that "
    "matching natural silk's toughness is still an open research problem. For "
    "nylon-6,6, the real route is condensation polymerization of hexamethylene"
    "diamine with adipic acid (nylon salt, then melt polycondensation). Never "
    "invent reagents. Always include at least one caveat separating established "
    "chemistry from what would still need wet-lab validation. Do NOT provide "
    "routes for weapons, explosives, drugs, or toxins. Output ONLY the JSON."
)


class Simulation:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        try:
            self.bus.subscribe("simulate.request", self.on_request)
        except Exception:
            log.exception("simulation failed to subscribe to simulate.request")
        try:
            self._register_tools()
        except Exception:
            log.exception("simulation tool registration failed")

    # ------------------------------------------------------------------ bus in
    async def on_request(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        query = str(data.get("query", "")).strip()
        session = str(data.get("session", "default")) or "default"
        if not query:
            return
        try:
            await self.run(query, session)
        except Exception:
            log.exception("simulation pipeline failed for query %r", query)
            await self._fail(query, "an internal fault in the making-simulator")

    # ------------------------------------------------------------------ pipeline
    async def run(self, query: str, session: str = "default") -> dict:
        # 1. immediate acknowledgment
        await self._publish("chat.ack", {"text": persona.acknowledgment(), "speak": True})

        # 2. hazard screen — refuse and STOP if blocked
        hz = _hazard_screen(query)
        if hz.get("blocked"):
            return await self._refuse(query, hz)

        # 3. LLM IDENTIFY (deep) -> defensive parse -> deterministic fallback
        spec = await self._identify(query)

        # 3b. SUBJECT ECHO — say WHAT is being simulated before doing the work.
        # If the switchboard ever picks the wrong subject, the user hears it in
        # the first second instead of watching a full run of the wrong thing.
        subject = spec.get("target") or "the target"
        mat_key = (spec.get("performance") or {}).get("material_key") or ""
        mat_name = rc.MATERIALS_DB.get(mat_key, {}).get("name", "")
        await self._publish("simulation.subject", {
            "subject": subject, "material_key": mat_key, "material_name": mat_name,
        })
        await self._speak(
            f"Simulating {subject}" + (f", tested as {mat_name}." if mat_name else ".")
        )

        # 4. BUILD + ANIMATE (real geometry via molsim)
        build = await self._build_and_animate(spec)
        await self._stage("Structure", self._built_ok(build), self._why_built(build),
                          build.get("build_note")
                          or build.get("visual_unavailable")
                          or "I couldn't build a real structure for that one.")

        # 5. PERFORMANCE SIM (real research_calc)
        performance = await self._performance(spec)
        if performance.get("tested"):
            await self._stage("Design load", bool(performance.get("pass")),
                              self._why_holds(performance), self._why_fails(performance))

        # 5b. CANDIDATE SCREEN — visibly test several real materials and report
        # which WORK and which FAIL for the load ("what does and doesn't work").
        candidates = await self._candidate_screen(spec, performance)
        if candidates:
            performance["candidates"] = candidates
            await self._stage_candidates(candidates)

        # 5c. SWING SCENARIO — for a load-bearing target, act out a REAL swing
        # test on the stage (peak pendulum tension vs breaking force). This makes
        # "make a web that holds me swinging" show the hologram actually swing.
        scenario = await self._swing_scenario(spec, performance)
        if scenario:
            performance["scenario"] = scenario
            await self._stage("Swing test", bool(scenario.get("holds")),
                              self._why_swing_holds(scenario),
                              self._why_swing_fails(scenario))

        # 6. SYNTHESIS ROUTE (grounded real-world how-to; hazard-screened)
        route = await self._route(query, spec)

        # 6b. CREATION ANIMATION — for a polymer/fiber/material target, show HOW it
        # is manufactured (wet-spinning line: dope -> spinneret -> coagulation bath
        # -> draw -> wind). This makes "make a fiber/silk/polymer" show the real
        # process, not just the finished molecule. Defensive: never blocks the run.
        if not route.get("blocked"):
            try:
                await self._publish_process(spec, route)
            except Exception:
                log.exception("simulation: process animation publish failed")

        # 7. spoken verdict + publish
        speak = self._verdict(spec, build, performance, route)
        await self._publish(
            "chat.reply", {"text": speak, "speak": True, "tier": "simulation"}
        )
        result = {
            "target": spec.get("target", query[:60]),
            "kind": spec.get("kind", ""),
            "components": spec.get("components", []),
            "build": build,
            "performance": performance,
            "route": route.get("steps", []),
            "bonding_method": route.get("bonding_method", ""),
            "chemicals": route.get("reagents", []),
            "equipment": route.get("equipment", []),
            "safety": route.get("safety", []),
            "caveats": route.get("caveats", []),
        }
        await self._publish("simulation.result", result)
        await self._publish(
            "whiteboard.draw",
            {"ops": self._whiteboard_ops(query, spec, build, performance, route)},
        )

        if self.memory:
            try:
                self.memory.add_message("assistant", speak, session)
            except Exception:
                log.exception("simulation: memory write failed")

        return {"query": query, "spec": spec, "result": result, "speak": speak}

    # ------------------------------------------------------------------ identify
    async def _identify(self, query: str) -> dict:
        raw = ""
        if self.router:
            system = IDENTIFY_SYSTEM.replace("%KNOWN%", _known_names())
            messages = [
                {"role": "system", "content": system},
                {"role": "user", "content": query},
            ]
            try:
                result = await self.router.generate(messages, path="deep")
                raw = result[0] if isinstance(result, (tuple, list)) and result else str(result)
            except Exception:
                log.exception("simulation: identify generation failed")
                raw = ""
        spec = self._parse_spec(raw)
        # merge in the deterministic fallback for anything the LLM left thin
        return self._reconcile_spec(spec, query)

    @staticmethod
    def _extract_json(raw: str):
        if not raw:
            return None
        start = raw.find("{")
        if start < 0:
            return None
        depth = 0
        in_str = False
        esc = False
        for i in range(start, len(raw)):
            ch = raw[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(raw[start:i + 1])
                    except (ValueError, TypeError):
                        return None
        return None

    def _parse_spec(self, raw: str) -> dict:
        obj = self._extract_json(raw)
        if not isinstance(obj, dict):
            return {}

        def s(v, cap=80):
            return (str(v) if v is not None else "").strip()[:cap]

        kind = s(obj.get("kind"), 20).lower()
        if kind not in ("molecule", "polymer", "material", "reaction", "device"):
            kind = ""

        components: list[dict] = []
        for c in obj.get("components") or []:
            if not isinstance(c, dict):
                continue
            name = s(c.get("name"), 60)
            if not name:
                continue
            components.append({
                "name": name,
                "smiles": s(c.get("smiles"), 200),
                "role": s(c.get("role"), 30),
            })
            if len(components) >= 8:
                break

        mm = obj.get("make_monomer")
        make_monomer = {}
        if isinstance(mm, dict):
            make_monomer = {
                "name": s(mm.get("name"), 60),
                "smiles": s(mm.get("smiles"), 200),
            }
        elif isinstance(mm, str) and mm.strip():
            make_monomer = {"name": s(mm, 60), "smiles": ""}

        try:
            make_n = int(obj.get("make_n") or 0)
        except (TypeError, ValueError):
            make_n = 0

        perf_in = obj.get("performance") if isinstance(obj.get("performance"), dict) else {}
        test = s(perf_in.get("test"), 12).lower()
        if test not in ("tensile", "load", "none"):
            test = "none"
        mass = perf_in.get("mass_kg")
        try:
            mass_kg = float(mass) if mass is not None else None
        except (TypeError, ValueError):
            mass_kg = None
        material_key = s(perf_in.get("material_key"), 40)

        return {
            "target": s(obj.get("target"), 60),
            "kind": kind,
            "components": components,
            "make_monomer": make_monomer,
            "make_n": make_n,
            "performance": {
                "test": test,
                "mass_kg": mass_kg,
                "material_key": material_key,
            },
            "notes": s(obj.get("notes"), 200),
        }

    def _reconcile_spec(self, spec: dict, query: str) -> dict:
        """Fill gaps in the LLM spec with deterministic heuristics so the engine
        stays useful even when the router is keyless/offline."""
        q = query.lower()
        spec = dict(spec or {})
        spec.setdefault("components", [])
        spec.setdefault("make_monomer", {})
        spec.setdefault("performance", {})
        perf = spec["performance"] if isinstance(spec.get("performance"), dict) else {}

        # target
        if not spec.get("target"):
            spec["target"] = self._guess_target(query)

        # kind + monomer heuristics for common asks
        heur = self._polymer_heuristic(q)
        # A heuristic SUBJECT (e.g. the CVS/PVA recipe vs spider silk) is
        # authoritative over an LLM guess — it is keyed off the user's own words.
        if heur.get("subject"):
            spec["target"] = heur["subject"]
            spec["material_hint"] = heur.get("material_key", "")
            if heur.get("monomer"):
                spec["make_monomer"] = {"name": heur["monomer"], "smiles": ""}
            spec["kind"] = heur["kind"]
        if not spec.get("kind"):
            spec["kind"] = heur["kind"]
        if not spec.get("make_monomer", {}).get("name") and heur.get("monomer"):
            spec["make_monomer"] = {"name": heur["monomer"], "smiles": ""}
        if not spec.get("make_n"):
            spec["make_n"] = heur.get("n", 20)

        # components fallback
        if not spec["components"]:
            if heur.get("monomer"):
                spec["components"] = [
                    {"name": heur["monomer"], "smiles": "", "role": "monomer"}
                ]
            elif spec.get("target"):
                spec["components"] = [
                    {"name": spec["target"], "smiles": "", "role": "target"}
                ]

        # performance heuristics: mentions of holding a person/weight -> tensile
        test = str(perf.get("test", "")).lower()
        wants_load = any(
            w in q for w in
            ("hold me", "holds me", "hold my", "support me", "support my",
             "carry me", "holds a", "hold a", "hold ", "support ", "carry ",
             "bear my", "bear me", " kg", "weight", "swing on")
        )
        if test not in ("tensile", "load") and wants_load:
            test = "tensile"
        if test == "load":
            test = "tensile"
        perf["test"] = test if test in ("tensile", "none") else "none"

        if perf["test"] == "tensile":
            # mass
            if not perf.get("mass_kg"):
                import re
                m = re.search(r"([\d.]+)\s*kg", q)
                perf["mass_kg"] = float(m.group(1)) if m else 80.0
            # material_key — a heuristic subject hint (the user's own words)
            # outranks both the LLM's pick and the generic default.
            hint = spec.get("material_hint") or ""
            mk = hint or perf.get("material_key") or ""
            if not rc.resolve_material(mk):
                mk = rc.resolve_material(query) or heur.get("material_key") or "spider_dragline"
            perf["material_key"] = rc.resolve_material(mk) or "spider_dragline"

        spec["performance"] = perf
        return spec

    @staticmethod
    def _guess_target(query: str) -> str:
        q = query.lower()
        for kw, label in (
            ("spider silk", "Spider silk"), ("spider web", "Spider silk web"),
            ("web fluid", "Spider silk"), ("spiderman", "Spider silk"),
            ("spider-man", "Spider silk"), ("spider man", "Spider silk"),
            ("spider", "Spider silk"), ("webbing", "Spider silk"),
            ("web shooter", "Spider silk"), ("silk", "Silk"),
            ("nylon", "Nylon-6,6"), ("kevlar", "Kevlar"),
            ("polyester", "Polyester (PET)"), ("polyethylene", "Polyethylene"),
            ("polystyrene", "Polystyrene"), ("teflon", "PTFE (Teflon)"),
            ("pla", "PLA"), ("carbon fiber", "Carbon fiber"),
        ):
            if kw in q:
                return label
        # otherwise, take the words after "making"/"make"
        import re
        m = re.search(r"mak(?:e|ing)\s+(?:some\s+|a\s+|an\s+)?([a-z0-9 \-]{2,40})", q)
        if m:
            return m.group(1).strip().split(" and ")[0].strip().title()[:60]
        return query.strip()[:60] or "the target"

    @staticmethod
    def _polymer_heuristic(q: str) -> dict:
        """Map a request to (kind, monomer, n, material_key) deterministically."""
        table = [
            # HOUSEHOLD / DIY first: "the CVS web fluid", "the glue one", "the
            # one I can make at home" must NEVER be silently upgraded to
            # recombinant spider silk. This is the store-bought PVA recipe.
            (("cvs", "walgreens", "drugstore", "pharmacy", "store-bought",
              "store bought", "at home", "household", "diy", "pva", "glue",
              "borax", "elmer", "slime", "homemade", "kitchen", "cheap"),
             {"kind": "polymer", "monomer": "vinyl alcohol", "n": 24,
              "material_key": "pva_slime",
              "subject": "PVA glue web fluid (the store-bought recipe)"}),
            (("spider silk", "spider web", "web fluid", "dragline", "spidroin",
              "spider", "spiderman", "spider-man", "spider man", "webbing",
              "web fluid", "web-fluid", "webfluid", "web shooter"),
             {"kind": "polymer", "monomer": "glycine", "n": 24,
              "material_key": "spider_dragline",
              "subject": "spider dragline silk"}),
            (("silk", "spidroin"),
             {"kind": "polymer", "monomer": "alanine", "n": 24,
              "material_key": "spider_silk"}),
            (("nylon 6,6", "nylon-6,6", "nylon66", "nylon"),
             {"kind": "polymer", "monomer": "caprolactam", "n": 20,
              "material_key": "nylon66"}),
            (("kevlar", "aramid"),
             {"kind": "polymer", "monomer": "terephthalic acid", "n": 16,
              "material_key": "kevlar49"}),
            (("pet", "polyester"),
             {"kind": "polymer", "monomer": "ethylene glycol", "n": 20,
              "material_key": "pet"}),
            (("polyethylene", "polythene"),
             {"kind": "polymer", "monomer": "ethylene", "n": 30,
              "material_key": "dyneema"}),
            (("polystyrene",),
             {"kind": "polymer", "monomer": "styrene", "n": 20,
              "material_key": ""}),
            (("teflon", "ptfe"),
             {"kind": "polymer", "monomer": "tetrafluoroethylene", "n": 24,
              "material_key": ""}),
            (("pla", "polylactic", "lactic acid"),
             {"kind": "polymer", "monomer": "lactic acid", "n": 20,
              "material_key": "pla"}),
        ]
        for keys, out in table:
            if any(k in q for k in keys):
                d = dict(out)
                d.setdefault("kind", "polymer")
                return d
        return {"kind": "molecule", "monomer": "", "n": 20, "material_key": ""}

    # ------------------------------------------------------------------ build
    async def _build_and_animate(self, spec: dict) -> dict:
        """Build real geometry via molsim and publish the assemble animation.

        For a polymer/material: molsim.assembly_frames(monomer, n) -> frames, then
        publish molsim.show {frames, animate:"assemble"}. For a single molecule:
        molsim.build_molecule(name) -> one structure shown as a static assemble.
        Degrades honestly (no visual) if molsim is absent.
        """
        kind = spec.get("kind", "")
        target = spec.get("target", "the target")
        build: dict = {"kind": kind, "target": target, "animated": False}

        if kind in ("polymer", "material") or spec.get("make_monomer", {}).get("name"):
            monomer = (spec.get("make_monomer") or {}).get("name") \
                or (spec.get("make_monomer") or {}).get("smiles") or ""
            n = int(spec.get("make_n") or 20)
            n = max(2, min(n, 60))
            build["monomer"] = monomer
            build["n"] = n

            # real repeat-unit chemistry estimate always available (research_calc)
            if monomer:
                est = rc.polymer_estimate(monomer, n)
                if "error" not in est:
                    build["repeat_mw"] = est.get("repeat_mw")
                    build["chain_mw"] = est.get("chain_mw")
                    build["contour_length_nm"] = est.get("contour_length_nm")
                    build["tensile_class"] = est.get("tensile_class")
                    build["estimate_only"] = True
                else:
                    build["build_note"] = est["error"]

            frames, err = _molsim_build("assembly_frames", monomer, n)
            if frames is not None:
                await self._publish("molsim.show", {
                    "frames": frames,
                    "animate": "assemble",
                    "label": f"Assembling {target}",
                    "kind": kind,
                })
                build["animated"] = True
                build["frame_count"] = self._frame_count(frames)
                await self._speak("Assembling the polymer chain now, sir.")
            else:
                build["visual_unavailable"] = err
                await self._speak(
                    f"I can compute the chemistry, sir, but the live assembly view "
                    f"is unavailable: {err}."
                )
        else:
            # single molecule
            name = target
            comps = spec.get("components") or []
            if comps:
                name = comps[0].get("name") or comps[0].get("smiles") or target
            build["molecule"] = name
            props = rc.mol_properties(name)
            if "error" not in props:
                build["formula"] = props.get("formula")
                build["molecular_weight"] = props.get("molecular_weight")
            structure, err = _molsim_build("build_molecule", name)
            if structure is not None:
                await self._publish("molsim.show", {
                    "frames": self._as_frames(structure),
                    "animate": "assemble",
                    "label": f"Building {name}",
                    "kind": "molecule",
                })
                build["animated"] = True
                await self._speak("Building the molecule now, sir.")
            else:
                build["visual_unavailable"] = err

        return build

    @staticmethod
    def _frame_count(frames) -> int:
        try:
            if isinstance(frames, dict) and "frames" in frames:
                return len(frames["frames"])
            return len(frames)
        except Exception:
            return 0

    @staticmethod
    def _as_frames(structure):
        """Normalise a single molsim structure into the frames envelope the
        client's assemble animation expects (a single-frame sequence)."""
        if isinstance(structure, dict) and "frames" in structure:
            return structure["frames"]
        return [structure]

    # ------------------------------------------------------------------ performance
    async def _performance(self, spec: dict) -> dict:
        perf = spec.get("performance") or {}
        if perf.get("test") != "tensile":
            return {"tested": False}

        mass_kg = float(perf.get("mass_kg") or 80.0)
        material_key = rc.resolve_material(perf.get("material_key") or "") \
            or "spider_dragline"

        # DETERMINISTIC load chaining: load_case -> design load -> sizing/compare.
        lc = rc.load_case(mass_kg)
        design_N = float(lc.get("value") or 0.0)

        sizing = rc.strand_sizing(design_N, material_key)
        compare = rc.compare_materials(design_N, keys=None)

        # Pass/fail: is a plausible real strand of this material feasible? We
        # judge against a realistic working diameter of 2 mm and report the factor
        # of safety honestly; the strand_sizing gives the diameter needed AT the
        # ultimate limit (FoS = 1). We report both, and PASS if a reasonable strand
        # (<= 3 mm diameter for a person-scale load) suffices at the ultimate limit.
        d_ult_mm = float(sizing.get("diameter_mm_at_ultimate") or 0.0)
        # Factor of safety at a realistic 2 mm working strand:
        sizing_2mm = rc.strand_sizing(design_N, material_key, diameter_mm=2.0)
        fos_2mm = float(sizing_2mm.get("factor_of_safety") or 0.0)

        # honest verdict: at the ULTIMATE limit a strand of d_ult_mm just barely
        # holds the design load (which already includes 6x dynamic and 2x safety).
        feasible = d_ult_mm > 0 and d_ult_mm <= 3.0
        material_name = rc.MATERIALS_DB.get(material_key, {}).get("name", material_key)

        # publish the stress visual (real numbers) — molsim shows a stress pass/fail
        # pass if a real strand of the material carries the design load.
        frames, err = _molsim_build(
            "assembly_frames",
            (spec.get("make_monomer") or {}).get("name") or material_key,
            max(2, min(int(spec.get("make_n") or 20), 60)),
        )
        show = {
            "animate": "stress",
            "label": f"Load test: {material_name}",
            "pass": bool(feasible),
            "design_load_N": round(design_N, 1),
            "diameter_mm_at_ultimate": round(d_ult_mm, 3),
            "factor_of_safety_2mm": round(fos_2mm, 2),
        }
        if frames is not None:
            show["frames"] = frames
        await self._publish("molsim.show", show)
        await self._speak(
            ("Running the load test now, sir." if feasible
             else "Running the load test, sir.")
        )

        return {
            "tested": True,
            "material_key": material_key,
            "material_name": material_name,
            "mass_kg": mass_kg,
            "design_load_N": round(design_N, 1),
            "static_N": lc.get("static_N"),
            "dynamic_N": lc.get("dynamic_N"),
            "diameter_mm_at_ultimate": round(d_ult_mm, 3),
            "linear_density_gm": sizing.get("linear_density_gm"),
            "factor_of_safety_2mm": round(fos_2mm, 2),
            "pass": bool(feasible),
            "load_steps": lc.get("steps", []),
            "sizing_steps": sizing.get("steps", []),
            "compare_top": (compare.get("value") or [])[:5],
            "visual_unavailable": err,
        }

    # ------------------------------------------------------- stage reporting
    async def _stage(self, name: str, ok: bool, ok_why: str = "",
                     fail_why: str = "") -> None:
        """Announce ONE stage as it finishes: what ran, whether it worked, and
        — when it worked — WHY it worked.

        A simulation that ends with a single verdict makes you take the whole
        run on faith. Calling each stage as it lands means you watch it happen
        and know which part carried the result. The reason is drawn from the
        measured numbers, never written to sound good: if there is nothing
        real to point at, the line is just the verdict.
        """
        verdict = "PASS" if ok else "FAIL"
        why = (ok_why if ok else fail_why) or ""
        await self._publish("simulation.stage", {
            "name": name, "ok": bool(ok), "verdict": verdict, "why": why,
        })
        line = f"{name}: {'passed' if ok else 'failed'}"
        line += f" — {why}" if why else "."
        await self._speak(line)

    async def _stage_candidates(self, candidates: list) -> None:
        """Materials screen: name what works and what doesn't, both out loud."""
        works = [c for c in candidates if c.get("pass")]
        fails = [c for c in candidates if not c.get("pass")]
        await self._publish("simulation.stage", {
            "name": "Materials", "ok": bool(works), "verdict": "PASS" if works else "FAIL",
            "why": f"{len(works)} of {len(candidates)} hold the load",
            "works": [c.get("name") for c in works][:6],
            "fails": [c.get("name") for c in fails][:6],
        })
        if works:
            names = ", ".join(str(c.get("name")) for c in works[:3])
            line = f"Materials: {len(works)} of {len(candidates)} hold — {names}"
            if fails:
                line += f". {fails[0].get('name')} doesn't."
            await self._speak(line)
        else:
            await self._speak(
                f"Materials: none of the {len(candidates)} I tried hold this load."
            )

    # ---- why it worked (drawn from measured numbers, never invented) ----
    @staticmethod
    def _built_ok(build: dict) -> bool:
        """Did we actually put real geometry on the stage? The keys differ by
        target kind (a polymer animates frames, a molecule names itself), so
        check what the builder really sets rather than one hopeful field."""
        if build.get("visual_unavailable") or build.get("build_note"):
            return False
        return bool(build.get("animated") or build.get("frame_count")
                    or build.get("molecule") or build.get("monomer"))

    @staticmethod
    def _why_built(build: dict) -> str:
        frames = build.get("frame_count") or 0
        mono = build.get("monomer")
        mol = build.get("molecule")
        mw = build.get("chain_mw")
        if mono and mw:
            return f"built the {mono} repeat unit, chain mass {mw:,.0f} g/mol"
        if mono:
            return f"built from the real {mono} repeat unit"
        if mol:
            return f"real {mol} geometry on the stage"
        if frames:
            return f"assembled over {frames} real frames"
        return "structure is on the stage"

    @staticmethod
    def _why_holds(perf: dict) -> str:
        fos = perf.get("factor_of_safety_2mm")
        mat = perf.get("material_name") or "the material"
        load = perf.get("design_load_N")
        bits = []
        if load:
            bits.append(f"{mat} takes the full {load:,.0f} newton design load")
        if isinstance(fos, (int, float)) and fos:
            bits.append(f"{fos:.1f}x safety at 2 millimetres")
        return ", ".join(bits) or f"{mat} is strong enough"

    @staticmethod
    def _why_fails(perf: dict) -> str:
        """Say WHICH standard it failed. The design load carries 6x dynamic and
        2x safety on top of body weight, so a strand can fail this and still
        survive the real swing — without that context the two stages read as
        contradicting each other."""
        mat = perf.get("material_name") or "the material"
        d = perf.get("diameter_mm_at_ultimate")
        if d:
            return (f"{mat} needs {d:.1f} millimetres at the full design load, "
                    "which carries six times dynamic and two times safety")
        return f"{mat} isn't strong enough at the full design load"

    @staticmethod
    def _why_swing_holds(sc: dict) -> str:
        peak = sc.get("peak_tension_N")
        brk = sc.get("break_force_N")
        sf = sc.get("safety_factor")
        if peak and brk:
            base = f"peak tension {peak:,.0f} newtons against {brk:,.0f} breaking"
            if isinstance(sf, (int, float)) and sf:
                base += f", {sf:.1f}x margin"
            return base
        return "the strand takes the swing"

    @staticmethod
    def _why_swing_fails(sc: dict) -> str:
        peak = sc.get("peak_tension_N")
        brk = sc.get("break_force_N")
        if peak and brk:
            return f"the swing pulls {peak:,.0f} newtons and it breaks at {brk:,.0f}"
        return "the strand snaps under the swing"

    # ------------------------------------------------------ candidate screen
    async def _candidate_screen(self, spec: dict, performance: dict) -> list:
        """Test a spread of real materials against the same load and report,
        visibly, which ones work and which don't — the experimental 'try things
        and see what holds' the user wants. Only runs for load-bearing targets."""
        if not performance.get("tested"):
            return []
        design_N = float(performance.get("design_load_N") or 0.0)
        if design_N <= 0:
            return []
        # A representative spread from weak to exotic-strong.
        trial_keys = ["nylon66", "silkworm_silk", "spider_dragline", "steel_wire",
                      "kevlar49", "dyneema", "carbon_fiber", "cnt_fiber"]
        FEASIBLE_MM = 3.0  # a person-scale strand you could actually shoot/handle
        cands = []
        for key in trial_keys:
            k = rc.resolve_material(key)
            if not k:
                continue
            sizing = rc.strand_sizing(design_N, k)
            d = float(sizing.get("diameter_mm_at_ultimate") or 0.0)
            if d <= 0:
                continue
            name = rc.MATERIALS_DB.get(k, {}).get("name", k)
            cands.append({"key": k, "name": name, "diameter_mm": round(d, 2),
                          "works": bool(d <= FEASIBLE_MM)})
        if not cands:
            return []
        works = [c["name"] for c in cands if c["works"]]
        fails = [c["name"] for c in cands if not c["works"]]
        # Publish a comparison visual/board.
        await self._publish("simulation.candidates", {
            "design_load_N": round(design_N, 1),
            "feasible_mm": FEASIBLE_MM,
            "candidates": cands,
        })
        # Speak the shortlist honestly.
        def _short(names):
            names = [n.split(" (")[0] for n in names]
            return _join_names(names[:4])
        if works and fails:
            await self._speak(
                f"Screening candidate materials, sir. {_short(works)} would hold. "
                f"{_short(fails)} would not.")
        elif works:
            await self._speak(
                f"Screening candidates, sir. All viable options hold, "
                f"{_short(works)} among them.")
        else:
            await self._speak(
                "Screening candidates, sir. None form a practical strand at this "
                "load — the requirement is extreme.")
        return cands

    # ------------------------------------------------------ swing scenario
    async def _swing_scenario(self, spec: dict, performance: dict) -> dict | None:
        """If the target is load-bearing, run a REAL swing test via the scenario
        engine so a hologram swing plays automatically. Imported defensively — a
        missing/faulty scenario engine degrades to nothing, never crashes the run.
        """
        if not performance.get("tested"):
            return None
        material_key = performance.get("material_key") or (
            spec.get("performance") or {}).get("material_key") or "spider_dragline"
        mass_kg = float(performance.get("mass_kg") or 80.0)
        try:
            engine = self._scenario_engine()
            if engine is None:
                return None
            # A hard-ish swing (75 deg from vertical) with an auto-sized strand,
            # so the numbers are honest for a person actually swinging on it.
            scenario = await engine.run_swing(
                material_key=material_key,
                mass_kg=mass_kg,
                angle_deg=75.0,
                strand_mm=None,
                length_m=3.0,
                kind="swing",
            )
            if isinstance(scenario, dict) and not scenario.get("error"):
                return {
                    "material": scenario.get("material"),
                    "material_name": scenario.get("material_name"),
                    "mass_kg": scenario.get("mass_kg"),
                    "strand_mm": scenario.get("strand_mm"),
                    "angle_deg": scenario.get("angle_deg"),
                    "peak_tension_N": scenario.get("peak_tension_N"),
                    "break_force_N": scenario.get("break_force_N"),
                    "holds": scenario.get("holds"),
                    "safety_factor": scenario.get("safety_factor"),
                }
        except Exception:
            log.exception("simulation: swing scenario failed")
        return None

    def _scenario_engine(self):
        """Get a ScenarioEngine to drive the swing test. Prefer the one already
        wired on the bus; otherwise construct a lightweight bus-only instance."""
        try:
            from . import wiring
            if getattr(wiring, "scenario", None) is not None:
                return wiring.scenario
        except Exception:
            pass
        try:
            from .scenario import ScenarioEngine
            return ScenarioEngine(self.memory, self.router, self.bus)
        except Exception:
            log.exception("simulation: could not construct a scenario engine")
            return None

    # ------------------------------------------------------------------ route
    async def _route(self, query: str, spec: dict) -> dict:
        target = spec.get("target", "the material")
        components = spec.get("components", [])
        raw = ""
        if self.router:
            comp_txt = "; ".join(
                f"{c.get('name')} ({c.get('role','')})" for c in components
            ) or target
            user = (
                f"Target to make: {target}\nKind: {spec.get('kind','')}\n"
                f"Components: {comp_txt}\n"
                f"Monomer: {(spec.get('make_monomer') or {}).get('name','')}\n"
                "Give the grounded real-world synthesis route now, as JSON."
            )
            messages = [
                {"role": "system", "content": ROUTE_SYSTEM},
                {"role": "user", "content": user},
            ]
            try:
                result = await self.router.generate(messages, path="deep")
                raw = result[0] if isinstance(result, (tuple, list)) and result else str(result)
            except Exception:
                log.exception("simulation: route generation failed")
                raw = ""
        route = self._parse_route(raw)
        if not route.get("steps"):
            route = self._fallback_route(spec)

        # hazard-screen the produced route text too (defence in depth)
        route_text = " ".join(
            [route.get("bonding_method", "")]
            + list(route.get("reagents", []))
            + list(route.get("steps", []))
        )
        hz = _hazard_screen(route_text)
        if hz.get("blocked"):
            return {
                "bonding_method": "withheld",
                "reagents": [],
                "equipment": [],
                "steps": [],
                "safety": [],
                "caveats": [
                    f"Route withheld: it touched {hz['category']}, which I will not detail."
                ],
                "blocked": True,
            }
        return route

    def _parse_route(self, raw: str) -> dict:
        obj = self._extract_json(raw)
        if not isinstance(obj, dict):
            return {}

        def arr(key, cap=10, itemcap=180):
            out = []
            for v in obj.get(key) or []:
                s = str(v).strip()[:itemcap]
                if s:
                    out.append(s)
                if len(out) >= cap:
                    break
            return out

        return {
            "bonding_method": str(obj.get("bonding_method", "")).strip()[:200],
            "reagents": arr("reagents"),
            "equipment": arr("equipment"),
            "steps": arr("steps", cap=12),
            "safety": arr("safety"),
            "caveats": arr("caveats") or [
                "Estimates and route steps are directional; final formulation "
                "requires wet-lab validation."
            ],
        }

    @staticmethod
    def _fallback_route(spec: dict) -> dict:
        """Deterministic, honest real-world routes for the common targets so the
        engine still delivers a grounded 'how to make it' with no LLM."""
        target = (spec.get("target") or "").lower()
        monomer = (spec.get("make_monomer") or {}).get("name", "")

        if "silk" in target or "spidroin" in target or "web" in target:
            return {
                "bonding_method": "Recombinant spidroin expression + wet-spinning "
                "(peptide bonds form biologically, not in a beaker)",
                "reagents": [
                    "Synthetic spidroin gene (MaSp1/MaSp2 repeats)",
                    "Host: E. coli or Pichia pastoris (yeast)",
                    "Growth media (glucose, salts, trace metals)",
                    "Coagulation bath: isopropanol / methanol-water",
                    "Chaotropic dope solvent (e.g. HFIP or aqueous buffer)",
                ],
                "equipment": [
                    "Bioreactor / fermenter", "Chromatography for protein purification",
                    "Wet-spinning rig with syringe pump + coagulation bath",
                    "Post-draw godet rollers",
                ],
                "steps": [
                    "Design and clone a spidroin gene with repetitive alanine/glycine motifs.",
                    "Express the protein in E. coli or yeast; harvest and purify the spidroin.",
                    "Dissolve purified spidroin into a spinning dope.",
                    "Extrude the dope through a spinneret into a coagulation bath (wet-spinning).",
                    "Post-draw the nascent fiber to align the beta-sheet crystallites.",
                    "Dry and collect; test tensile strength and toughness.",
                ],
                "safety": [
                    "Handle solvents (IPA/methanol/HFIP) in a fume hood; flammable/toxic.",
                    "Standard BSL-1 microbiology practice for the expression host.",
                ],
                "caveats": [
                    "Recombinant expression + wet-spinning is ESTABLISHED (Bolt Threads, "
                    "AMSilk, academic labs).",
                    "Matching NATURAL dragline toughness is still an open research problem — "
                    "recombinant fibers are typically weaker to date.",
                    "This is a real bio-manufacturing route, NOT a beaker reaction; the "
                    "peptide bonds are formed by the ribosome in the host cell.",
                ],
            }
        if "nylon" in target or monomer in ("caprolactam", "hexamethylenediamine", "adipic acid"):
            return {
                "bonding_method": "Condensation (step-growth) polymerization — amide "
                "bonds via loss of water",
                "reagents": [
                    "Hexamethylenediamine (HMDA)",
                    "Adipic acid",
                    "(they first form 'nylon salt')",
                ],
                "equipment": [
                    "Reaction vessel with stirring + heating",
                    "Vacuum / nitrogen purge for water removal",
                    "Melt-spinning die (to draw fiber)",
                ],
                "steps": [
                    "Combine hexamethylenediamine + adipic acid in water to form nylon salt.",
                    "Heat the salt (~250-280 C) under controlled pressure to drive "
                    "condensation; water is removed.",
                    "Continue melt polycondensation to build molecular weight.",
                    "Extrude the melt and draw it to align chains into fiber.",
                ],
                "safety": [
                    "High-temperature melt — burn hazard; use PPE.",
                    "Adipic acid dust is an irritant; work in ventilation.",
                ],
                "caveats": [
                    "Condensation polymerization of HMDA + adipic acid is TEXTBOOK, "
                    "industrially established chemistry.",
                    "The classic 'nylon rope trick' (interfacial polymerization with "
                    "adipoyl chloride) is a lab demo variant.",
                ],
            }
        # generic honest route
        method = "condensation or addition polymerization" if spec.get("kind") == "polymer" \
            else "synthetic organic chemistry"
        return {
            "bonding_method": method,
            "reagents": [monomer or (spec.get("target") or "the monomer/feedstock")],
            "equipment": ["Reaction vessel", "Temperature control", "Separation/purification"],
            "steps": [
                f"Obtain and purify the feedstock ({monomer or spec.get('target')}).",
                "React under controlled temperature to form the target bonds.",
                "Separate, purify, and characterize the product.",
            ],
            "safety": ["Follow standard lab safety and use a fume hood for solvents."],
            "caveats": [
                "This is a directional route; exact conditions and yields require "
                "wet-lab validation. I cannot predict quantum reaction feasibility "
                "without DFT/experiment.",
            ],
        }

    # ------------------------------------------------------ creation animation
    # A fiber/polymer/material is MANUFACTURED, not just drawn as a molecule. For
    # those targets we publish "sim.process" so the client plays a wet-spinning
    # line: dope -> spinneret -> coagulation bath -> draw -> wind. Every step maps
    # to a REAL manufacturing stage (no faked result); the note strings are kept
    # honest and generic so the same animation serves silk, nylon, PET, etc.
    _FIBER_KINDS = ("polymer", "material")

    @staticmethod
    def _is_fiber_target(spec: dict) -> bool:
        """True when the target is a fiber/polymer/material worth a spinning line."""
        kind = str((spec or {}).get("kind", "")).lower()
        if kind in Simulation._FIBER_KINDS:
            return True
        # a named monomer implies a chain/fiber even if kind slipped through empty
        if (spec or {}).get("make_monomer", {}).get("name"):
            return True
        target = str((spec or {}).get("target", "")).lower()
        return any(
            w in target for w in
            ("silk", "spidroin", "web", "fiber", "fibre", "nylon", "kevlar",
             "aramid", "polyester", "pet", "polymer", "thread", "yarn", "filament")
        )

    @staticmethod
    def _process_stages(spec: dict) -> list[dict]:
        """The honest, generic wet-spinning stages with per-step notes. Silk gets a
        protein-specific first note; other polymers get a neutral 'polymer solution'.
        """
        target = str((spec or {}).get("target", "")).lower()
        is_silk = ("silk" in target or "spidroin" in target or "web" in target)
        dope_note = ("liquid protein (spidroin) solution" if is_silk
                     else "liquid polymer solution")
        return [
            {"name": "Dope", "note": dope_note},
            {"name": "Spinneret", "note": "extruded through fine holes"},
            {"name": "Coagulation bath", "note": "solidifies into fiber"},
            {"name": "Draw", "note": "aligned + strengthened"},
            {"name": "Wind", "note": "collected on a spool"},
        ]

    async def _publish_process(self, spec: dict, route: dict | None = None) -> bool:
        """Publish the wet-spinning creation animation for a fiber/polymer target.
        Returns True if published. Safe to call even for non-fiber targets (it just
        skips). The verdict/route are unaffected — this is purely the HOW visual."""
        if not self._is_fiber_target(spec):
            return False
        target = (spec or {}).get("target") or "the fiber"
        material = (spec or {}).get("make_monomer", {}).get("name") or target
        await self._publish("sim.process", {
            "type": "wet_spinning",
            "material": str(material)[:60],
            "label": f"Making {target}"[:60],
            "stages": self._process_stages(spec),
        })
        await self._speak(
            "Showing how it's manufactured, sir — wet-spinning the dope through the "
            "spinneret into the coagulation bath, then drawing and winding the fiber."
        )
        return True

    async def show_process(self, target: str, material: str | None = None) -> dict:
        """Standalone entry the orchestrator can call to play the creation animation
        for a named fiber/polymer WITHOUT running the full simulate pipeline. Builds
        a minimal spec and publishes "sim.process". Honest + fully defensive."""
        target = str(target or "the fiber").strip()[:60] or "the fiber"
        spec = {
            "target": target,
            "kind": "polymer",
            "make_monomer": {"name": str(material or "").strip()[:60], "smiles": ""},
        }
        payload = {
            "type": "wet_spinning",
            "material": str(material or target)[:60],
            "label": f"Making {target}"[:60],
            "stages": self._process_stages(spec),
        }
        await self._publish("sim.process", payload)
        return payload

    # ------------------------------------------------------------------ verdict
    @staticmethod
    def _verdict(spec: dict, build: dict, performance: dict, route: dict) -> str:
        target = spec.get("target", "the material")
        parts: list[str] = []

        if performance.get("tested"):
            mat = performance.get("material_name", "the material")
            d = performance.get("diameter_mm_at_ultimate")
            mass = performance.get("mass_kg")
            load = performance.get("design_load_N")
            if performance.get("pass"):
                parts.append(
                    f"Yes, sir — a strand of {mat} about {d} mm across carries the "
                    f"{load:,.0f} N design load for your {mass:.0f} kg, dynamic and "
                    "safety factors included."
                )
            else:
                parts.append(
                    f"It is marginal, sir — {mat} would need roughly {d} mm of "
                    f"diameter to carry the {load:,.0f} N design load, which is "
                    "beyond a practical single strand."
                )
        else:
            method = route.get("bonding_method", "")
            parts.append(
                f"I have assembled {target}"
                + (f" via {method.split('(')[0].strip()}" if method else "")
                + ", sir."
            )

        # one-line how
        method = route.get("bonding_method", "")
        if method and method != "withheld":
            parts.append(f"To make it for real: {method}.")

        if build.get("estimate_only"):
            parts.append("The chain properties are estimates, not a quantum simulation.")

        return " ".join(parts)[:600]

    # ------------------------------------------------------------------ whiteboard
    @staticmethod
    def _whiteboard_ops(query, spec, build, performance, route) -> list[dict]:
        ops: list[dict] = [{"op": "clear"}]
        target = spec.get("target", "TARGET")
        ops.append({"op": "title", "text": f"SIMULATE — {str(target).upper()[:44]}"})

        # COMPONENTS (left column)
        ops.append({"op": "section", "x": 4, "y": 8, "text": "COMPONENTS"})
        y = 13.0
        comps = spec.get("components") or []
        if not comps and build.get("monomer"):
            comps = [{"name": build["monomer"], "role": "monomer"}]
        for c in comps[:5]:
            line = f"{str(c.get('name',''))[:26]}"
            role = c.get("role")
            if role:
                line += f" ({role})"
            ops.append({"op": "bullet", "x": 4, "y": y, "w": 44, "text": line[:60]})
            y += 5.0
        if build.get("chain_mw"):
            ops.append({"op": "bullet", "x": 4, "y": y, "w": 44,
                        "text": f"chain MW ~= {build['chain_mw']:,.0f} g/mol (n={build.get('n','?')})"[:60]})
            y += 5.0
        if build.get("tensile_class"):
            ops.append({"op": "bullet", "x": 4, "y": y, "w": 44,
                        "text": f"class: {str(build['tensile_class'])[:44]}"})
            y += 5.0

        # BONDING METHOD
        by = max(y + 2, 40)
        ops.append({"op": "section", "x": 4, "y": by, "text": "BONDING METHOD"})
        ops.append({"op": "text", "x": 4, "y": by + 4,
                    "text": str(route.get("bonding_method", ""))[:120], "size": 12})

        # PERFORMANCE (right column)
        ops.append({"op": "section", "x": 52, "y": 8, "text": "PERFORMANCE"})
        if performance.get("tested"):
            verdict = "PASS" if performance.get("pass") else "MARGINAL"
            ops.append({
                "op": "concept", "x": 52, "y": 13, "w": 44,
                "term": f"{verdict} — {performance.get('material_name','')}"[:44],
                "def": (
                    f"design load {performance.get('design_load_N','?'):,.0f} N; "
                    f"strand {performance.get('diameter_mm_at_ultimate','?')} mm; "
                    f"FoS@2mm {performance.get('factor_of_safety_2mm','?')}x"
                )[:130],
            })
            py = 24.0
            for s in (performance.get("load_steps") or [])[:3]:
                ops.append({"op": "bullet", "x": 52, "y": py, "w": 44, "text": str(s)[:70]})
                py += 5.0
        else:
            ops.append({"op": "text", "x": 52, "y": 13,
                        "text": "No load test requested for this build.", "size": 12})

        # PROCESS + HOW TO MAKE IT REAL (lower band)
        ops.append({"op": "section", "x": 4, "y": 58, "text": "PROCESS"})
        py = 63.0
        for i, s in enumerate((route.get("steps") or [])[:5]):
            ops.append({"op": "bullet", "x": 4, "y": py, "w": 92,
                        "text": f"{i+1}. {str(s)[:88]}"})
            py += 5.0

        ops.append({"op": "section", "x": 4, "y": min(92, py + 1), "text": "HOW TO MAKE IT REAL"})
        cav = (route.get("caveats") or [""])[0]
        ops.append({"op": "text", "x": 4, "y": min(97, py + 5),
                    "text": str(cav)[:150], "size": 12})
        return ops

    # ------------------------------------------------------------------ refuse
    async def _refuse(self, query: str, hz: dict) -> dict:
        reason = hz.get("reason") or "it involves material I will not help create"
        text = (
            f"I won't help with that, sir. Respectfully, {reason}. "
            "I am glad to simulate benign materials — polymers, silk, everyday "
            "chemistry — instead."
        )
        await self._publish(
            "chat.reply", {"text": text, "speak": True, "tier": "simulation"}
        )
        await self._publish("simulation.result", {
            "target": query[:60],
            "refused": True,
            "category": hz.get("category", ""),
            "reason": reason,
        })
        await self._publish("whiteboard.draw", {"ops": [
            {"op": "clear"},
            {"op": "title", "text": "SIMULATION — REFUSED"},
            {"op": "section", "x": 6, "y": 14, "text": "REQUEST"},
            {"op": "text", "x": 6, "y": 19, "text": query[:180], "size": 13},
            {"op": "section", "x": 6, "y": 34, "text": "WHY"},
            {"op": "text", "x": 6, "y": 39,
             "text": f"Blocked: {hz.get('category','')}. {reason}"[:220], "size": 13},
        ]})
        return {"query": query, "refused": True, "category": hz.get("category", "")}

    # ------------------------------------------------------------------ helpers
    async def _speak(self, text: str) -> None:
        await self._publish("chat.reply", {"text": text, "speak": True, "tier": "simulation"})

    async def _publish(self, topic: str, data: dict) -> None:
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("simulation publish failed for %s", topic)

    async def _fail(self, query: str, reason: str) -> None:
        text = f"I could not complete that simulation, sir. {reason}.".strip()
        await self._publish(
            "chat.reply", {"text": text, "speak": True, "tier": "simulation"}
        )
        await self._publish("simulation.result", {
            "target": query[:60], "error": reason,
        })
        await self._publish("whiteboard.draw", {"ops": [
            {"op": "clear"},
            {"op": "title", "text": "SIMULATION — NO RESULT"},
            {"op": "section", "x": 6, "y": 14, "text": "REQUEST"},
            {"op": "text", "x": 6, "y": 19, "text": query[:180], "size": 13},
            {"op": "section", "x": 6, "y": 34, "text": "WHY"},
            {"op": "text", "x": 6, "y": 39, "text": reason[:220], "size": 13},
        ]})

    # ------------------------------------------------------------------ tools
    def _register_tools(self) -> None:
        from .tools import register

        sim_self = self

        async def simulate(args: dict):
            query = str((args or {}).get("query", "")).strip()
            if not query:
                return {"error": "no query"}
            out = await sim_self.run(query, str((args or {}).get("session", "default")))
            if out.get("result", {}).get("refused"):
                return {"refused": True, "category": out["result"].get("category", "")}
            res = out.get("result", {})
            perf = res.get("performance", {})
            return {
                "target": res.get("target", ""),
                "verdict": out.get("speak", ""),
                "pass": perf.get("pass") if perf.get("tested") else None,
                "bonding_method": res.get("bonding_method", ""),
                "chemicals": res.get("chemicals", []),
            }

        register(
            "simulate",
            "Simulate MAKING a material and testing whether it works: builds the "
            "molecule/polymer with real geometry, animates the assembly, runs a "
            "real tensile/load test if asked ('can it hold me'), and lays out a "
            "grounded real-world synthesis route with honest caveats. Example: "
            "'simulate making spider silk web fluid and test if it holds me'.",
            {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
            simulate,
        )
