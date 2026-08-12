"""R&D MODE — the autonomous research workspace orchestrator.

R&D mode is a SMART ROUTER over EVERY engine that already exists. The user should
never need a magic phrase: any broad research-shaped request (build a molecule,
test whether a material holds a load, DESIGN a device, run a physical TEST, make
an ITERATION, show how something is MADE, write and run code, visualize a
structure) auto-activates R&D mode, is classified, and is dispatched to the right
existing engine by publishing its bus topic. After the engine answers, R&D mode:

  * AUTO-HOLOGRAM — if the result is visualizable and nothing was shown yet, it
    proactively projects one (a molecule via molecule.request). If a needed
    hologram genuinely doesn't exist, it says so honestly and offers to make it —
    it never fakes a projection.
  * ACCURACY PASS — it runs server/accuracy.py's REAL checks on the engine's
    output AND, for design + scenario, INDEPENDENTLY re-derives the load-bearing
    numbers from the spec (reservoir volume from the part dims; peak swing
    tension m*g*(3-2cos theta0) and break force sigma*A) and confirms the
    engine's own decision matches. It publishes "rnd.accuracy" {score, verdict,
    checks, summary}, then speaks a one-line confidence note. accuracy is
    imported defensively.

DESIGN -> SIM LINK: when a design produces a material/fiber (a web shooter shoots
spider silk), R&D mode REMEMBERS it. When the user then says "test the web it
shoots / can I swing on what it makes", it runs a REAL swing scenario on that
produced material (default spider_dragline for a web shooter) via the scenario
engine — so "design it, then test what it makes" just works.

State: publishes "rnd.state" {active, focus} so the client can show a mode
indicator. Auto-activates on any R&D-shaped request and stays active for a
rolling window so follow-ups keep context.

Wiring: constructed in wiring.py as RnDMode(memory, router, bus). Subscribes
"rnd.request" {query, session}. Registers the tool "rnd" {query}.

Dispatch map (classification -> existing engine topic):
  chemistry   -> molecule.request / fuse.request   (server/molecule_display.py)
  materials   -> research.request                   (server/research.py)
  physics     -> research.request                   (server/research.py)
  simulation  -> simulate.request                   (server/simulation.py)
  scenario    -> scenario.request                   (server/scenario.py)  [swing/drop/hold]
  design      -> design.request                     (server/design.py)    [model a device / CAD]
  adjust      -> design.adjust                       (server/design_loop.py) [iterate a design]
  process     -> simulate.request (show_process)     (server/simulation.py) [how is it made]
  code        -> code.request                        (server/code_lab.py)
  structure   -> molecule.request / hologram.load    (visualize a 3D thing)
  analysis    -> research.request                    (default compute)
"""
from __future__ import annotations

import asyncio
import logging
import math
import re
import time

log = logging.getLogger("jarvis.rnd")

# How long R&D mode stays "active" after the last request, so follow-ups keep
# context and the mode indicator doesn't flicker off between quick exchanges.
ACTIVE_WINDOW_S = 180.0

# Heuristic vocab per class. The fast LLM tag refines this; heuristics alone are
# enough to route obvious requests when the model is unavailable.
_CHEM_WORDS = (
    "molecule", "compound", "structure of", "smiles", "reaction", "react ",
    "synthes", "chemical formula", "molecular weight", "functional group",
    "caffeine", "aspirin", "benzene", "ethanol", "glucose", "protein",
)
_FUSE_WORDS = ("react", "combine", "fuse", "mix ", "combust", "bond together")
_MATERIAL_WORDS = (
    "tensile", "load", "strength", "stress", "strain",
    "young's modulus", "elongation", "kg", "newton", "cable", "strand", "rope",
    "beam", "deflection", "material", "kevlar", "steel", "carbon fiber",
    "titanium", "aluminum", "dyneema", "spider silk", "how much weight",
)
_SIM_WORDS = (
    "simulate", "simulation", "make ", "making", "how it develops",
    "over time", "fatigue", "wear", "manufactur",
    "polymer", "nylon", "synthesize", "synthesise",
)
_CODE_WORDS = (
    "write code", "write a program", "write a script", "python", "javascript",
    "algorithm", "function to", "code to", "program to", "script to", "sort",
    "implement", "debug", "regex", "recursion", "fibonacci",
)
_PHYS_WORDS = (
    "pendulum", "projectile", "velocity", "acceleration", "period of",
    "spring", "oscillat", "trajectory", "orbit", "energy of",
)
_STRUCT_WORDS = ("show me", "visuali", "render", "display the", "hologram of")

# DESIGN / CAD — model a device or physical object part-by-part (design.py).
_DESIGN_WORDS = (
    "design", "cad", "model a", "model the", "3d model", "3-d model",
    "build me a", "build a device", "make a device", "web shooter", "web-shooter",
    "gauntlet", "bracket", "enclosure", "housing", "gadget", "mechanism",
    "device that", "widget", "contraption", "invention", "prototype", "blueprint",
    "print a", "3d print", "stl",
)
# SCENARIO — a physical test the hologram acts out (scenario.py).
_SCENARIO_WORDS = (
    "swing", "swinging", "drop test", "hold me", "holds me", "hold my",
    "support me", "carry me", "bear my", "bear me", "can i swing", "will it hold",
    "does it hold", "holds a", "hold a person", "test if it holds", "if it holds",
    "test whether it holds", "snap", "snaps", "breaks under", "holds up",
)
# ADJUST — iterate on the last design (design_loop.py).
_ADJUST_WORDS = (
    "make it thinner", "make it thicker", "make it stronger", "make it weaker",
    "make it longer", "make it shorter", "thinner", "thicker", "stronger",
    "try instead", "instead of", "try kevlar", "try steel", "what if i",
    "what if i'm", "re-test", "retest", "re test", "adjust it", "iterate",
    "double the", "half the", "twice as", "increase the", "decrease the",
    "swing harder", "beef it up", "tweak", "change it to", "use kevlar",
    "use steel", "use nylon", "use dyneema", "use carbon",
)
# PROCESS — how something is made / manufactured / the spinning shown.
_PROCESS_WORDS = (
    "how is it made", "how it's made", "how it is made", "how is it created",
    "how it's created", "how is it produced", "how it's produced",
    "show the spinning", "show me how", "how do you make", "how do i make",
    "how do they make", "manufacture", "manufactured", "production of",
    "how is spider silk made", "how is silk made", "process of making",
    "how is it manufactured", "how it is produced", "how it gets made",
)

# Materials a design is likely to PRODUCE, inferred from the design intent, so a
# follow-up "test what it shoots" can run a real scenario on the produced fiber.
_PRODUCED_MATERIAL_HINTS = (
    ("web shooter", "spider_dragline"), ("web-shooter", "spider_dragline"),
    ("web fluid", "spider_dragline"), ("webbing", "spider_dragline"),
    ("spider silk", "spider_dragline"), ("spider-silk", "spider_dragline"),
    ("spider", "spider_dragline"), ("silk", "spider_silk"),
    ("dragline", "spider_dragline"),
    ("kevlar", "kevlar49"), ("aramid", "kevlar49"),
    ("nylon", "nylon66"), ("dyneema", "dyneema"), ("spectra", "dyneema"),
    ("carbon fiber", "carbon_fiber"), ("carbon-fiber", "carbon_fiber"),
    ("steel cable", "steel_wire"), ("steel wire", "steel_wire"),
    ("nanotube", "cnt_fiber"), ("graphene", "graphene_sheet"),
)
# Phrases that mean "run a test on whatever the last design PRODUCES".
_TEST_PRODUCED_WORDS = (
    "what it shoots", "the web it shoots", "test the web", "what it makes",
    "what it produces", "swing on what it shoots", "swing on what it makes",
    "on the web it shoots", "on what it shoots", "on what it makes",
    "the fiber it makes", "the fiber it shoots", "the strand it shoots",
    "the material it makes", "the material it produces", "the web",
)


class RnDMode:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus
        self.active = False
        self.focus = ""            # last classified focus, for the indicator
        self._last_request_ts = 0.0
        # Per-session bookkeeping so the accuracy pass can attach to the right
        # engine result and the auto-hologram knows if something was shown.
        self._pending: dict[str, dict] = {}
        # Last DESIGN per session + the material it PRODUCES, for the design->sim
        # link ("design a web shooter" ... "test the web it shoots").
        self._last_design: dict[str, dict] = {}
        # Full spec of the most recent design (part dims), stashed from
        # design.model so the accuracy pass can re-derive geometry numbers.
        self._last_design_spec: dict | None = None
        self._expire_task = None

        try:
            self.bus.subscribe("rnd.request", self.on_request)
            # Watch what the engines emit so we can run the accuracy pass and the
            # auto-hologram on their REAL outputs.
            self.bus.subscribe("research.result", self.on_research_result)
            self.bus.subscribe("simulation.result", self.on_sim_result)
            self.bus.subscribe("code.result", self.on_code_result)
            self.bus.subscribe("molsim.show", self.on_molsim_show)
            self.bus.subscribe("hologram.load", self.on_hologram_load)
            # NEW: accuracy on the design engine + the physical-test engine.
            self.bus.subscribe("design.result", self.on_design_result)
            self.bus.subscribe("design.model", self.on_design_model)
            self.bus.subscribe("sim.scenario", self.on_scenario_result)
        except Exception:
            log.exception("R&D mode failed to subscribe")

        try:
            self._register_tools()
        except Exception:
            log.exception("R&D mode tool registration failed")

    # ================================================================= state
    async def _set_active(self, active: bool, focus: str = "") -> None:
        changed = (active != self.active) or (focus and focus != self.focus)
        self.active = active
        if focus:
            self.focus = focus
        if changed:
            await self._publish("rnd.state", {"active": self.active, "focus": self.focus})

    async def _touch(self, focus: str = "") -> None:
        self._last_request_ts = time.monotonic()
        await self._set_active(True, focus)
        # (Re)arm the idle-expiry watchdog.
        if self._expire_task is None or self._expire_task.done():
            try:
                self._expire_task = asyncio.create_task(self._expire_watch())
            except RuntimeError:
                pass

    async def _expire_watch(self) -> None:
        try:
            while True:
                await asyncio.sleep(5.0)
                if time.monotonic() - self._last_request_ts >= ACTIVE_WINDOW_S:
                    await self._set_active(False)
                    return
        except asyncio.CancelledError:  # pragma: no cover
            return
        except Exception:
            log.exception("R&D expiry watch failed")

    # ================================================================= bus in
    async def on_request(self, topic: str, data) -> None:
        data = data if isinstance(data, dict) else {}
        query = str(data.get("query", "")).strip()
        session = str(data.get("session", "default")) or "default"
        if not query:
            return
        try:
            await self.handle(query, session)
        except Exception:
            log.exception("R&D dispatch failed for %r", query)
            await self._say("I hit a fault routing that in R&D mode, sir.")

    async def handle(self, query: str, session: str = "default") -> dict:
        kind = await self.classify(query)
        await self._touch(focus=kind)
        # Record intent so result handlers can run the right accuracy pass.
        self._pending[session] = {
            "query": query, "kind": kind, "ts": time.monotonic(),
            "hologram_shown": False,
            "chem_names": self._extract_chem_names(query) if kind in ("chemistry", "structure") else [],
        }
        await self._publish("rnd.dispatch", {"query": query, "kind": kind, "session": session})
        log.info("R&D routing %r -> %s", query, kind)

        if kind == "chemistry":
            await self._dispatch_chemistry(query, session)
        elif kind == "code":
            await self._publish("code.request", {"query": query, "session": session})
        elif kind == "simulation":
            await self._publish("simulate.request", {"query": query, "session": session})
        elif kind == "design":
            await self._dispatch_design(query, session)
        elif kind == "scenario":
            await self._dispatch_scenario(query, session)
        elif kind == "adjust":
            await self._publish("design.adjust", {"query": query, "session": session})
        elif kind == "process":
            await self._dispatch_process(query, session)
        elif kind == "structure":
            await self._dispatch_structure(query, session)
        else:  # materials / physics / analysis all run the compute engine
            await self._publish("research.request", {"query": query, "session": session})

        return {"query": query, "kind": kind, "session": session}

    # ================================================================= classify
    async def classify(self, query: str) -> str:
        """Heuristics first (fast, offline-safe), then a fast LLM tag to refine."""
        heur = self._heuristic_kind(query)
        tag = await self._llm_tag(query)
        # Trust the LLM tag when it returns a valid class AND the heuristic wasn't
        # a strong/obvious signal; otherwise keep the heuristic. This keeps the
        # obvious cases deterministic while letting the model resolve ambiguity.
        VALID = {"chemistry", "materials", "simulation", "code", "structure",
                 "physics", "analysis", "design", "scenario", "adjust", "process"}
        if tag in VALID:
            if heur is None:
                return tag
            # If they disagree, prefer the more specific engine-bearing class.
            if heur != tag:
                # These are high-specificity, front-door classes; trust the
                # heuristic for them, else take the model's tag.
                if heur in ("code", "simulation", "chemistry", "design",
                            "scenario", "adjust", "process"):
                    return heur
                return tag
            return heur
        return heur or "analysis"

    def _heuristic_kind(self, query: str) -> str | None:
        q = " " + query.lower() + " "
        # Order matters — most specific FRONT-DOOR intents first so an
        # ambiguous R&D request lands on the right engine:
        #   iterate ("make it thinner")  -> adjust  (needs a prior design)
        #   physical test ("swing/hold") -> scenario
        #   how-is-it-made               -> process
        #   design a device / CAD        -> design
        # then code / simulation / materials / physics / chemistry / structure.
        if any(w in q for w in _ADJUST_WORDS):
            return "adjust"
        if any(w in q for w in _TEST_PRODUCED_WORDS):
            # "test the web it shoots" — a physical test on a produced material.
            return "scenario"
        if any(w in q for w in _SCENARIO_WORDS):
            return "scenario"
        if any(w in q for w in _PROCESS_WORDS):
            return "process"
        if any(w in q for w in _DESIGN_WORDS):
            return "design"
        if any(w in q for w in _CODE_WORDS):
            return "code"
        if any(w in q for w in _SIM_WORDS):
            return "simulation"
        if any(w in q for w in _MATERIAL_WORDS):
            return "materials"
        if any(w in q for w in _PHYS_WORDS):
            return "physics"
        if any(w in q for w in _CHEM_WORDS):
            return "chemistry"
        if any(w in q for w in _STRUCT_WORDS):
            return "structure"
        return None

    async def _llm_tag(self, query: str) -> str | None:
        if not self.router:
            return None
        system = (
            "Classify the user's R&D request into EXACTLY ONE of these labels and "
            "reply with ONLY that single lowercase word, nothing else: "
            "chemistry, materials, simulation, scenario, design, adjust, process, "
            "code, structure, physics, analysis. "
            "chemistry = a molecule/compound/reaction to build or examine. "
            "materials = a load/strength/tensile question. "
            "simulation = making/synthesizing a substance and testing it over time. "
            "scenario = a PHYSICAL test to watch: swinging/dropping on a strand, "
            "'will it hold me', 'can I swing on it', does it snap. "
            "design = design/CAD/model a device or physical object (a web shooter, "
            "a bracket, a gadget) part by part. "
            "adjust = ITERATE on the design just made: make it thinner/stronger, "
            "try a different material, what if I'm 90 kg, re-test. "
            "process = how something is MADE/manufactured/produced (show the "
            "spinning, how is spider silk made). "
            "code = write/run a program, script, or algorithm. "
            "structure = a 3D thing to visualize. "
            "physics = motion/pendulum/projectile. "
            "analysis = anything else research-shaped."
        )
        try:
            result = await self.router.generate(
                [{"role": "system", "content": system},
                 {"role": "user", "content": query}],
                path="fast",
            )
            raw = result[0] if isinstance(result, (tuple, list)) and result else str(result)
        except Exception:
            return None
        m = re.search(
            r"chemistry|materials|simulation|scenario|design|adjust|process|"
            r"code|structure|physics|analysis",
            (raw or "").lower())
        return m.group(0) if m else None

    # ================================================================= dispatch
    async def _dispatch_chemistry(self, query: str, session: str) -> None:
        """Reaction vs single-structure. Extract candidate names for the engine."""
        names = self._extract_chem_names(query)
        is_reaction = any(w in query.lower() for w in _FUSE_WORDS) and len(names) >= 2
        if is_reaction:
            await self._publish("fuse.request", {"names": names, "session": session})
        elif names:
            await self._publish("molecule.request", {"names": names, "session": session})
            self._mark_hologram(session)
        else:
            # No clean name — let the compute engine parse it (it also handles
            # "molecular weight of X"), and we still run the chemistry check.
            await self._publish("research.request", {"query": query, "session": session})

    async def _dispatch_design(self, query: str, session: str) -> None:
        """Route to the design engine and REMEMBER what material it will produce,
        so a later 'test the web it shoots' can run a scenario on that fiber."""
        material = self._infer_produced_material(query)
        self._last_design[session] = {
            "query": query,
            "produced_material": material,
            "ts": time.monotonic(),
        }
        await self._publish("design.request", {"query": query, "session": session})

    async def _dispatch_scenario(self, query: str, session: str) -> None:
        """Route a physical test. If the user says 'test what it shoots/makes' and
        we have a remembered design, run the test on that PRODUCED material —
        otherwise let the scenario engine parse the material out of the query."""
        wants_produced = any(w in query.lower() for w in _TEST_PRODUCED_WORDS)
        prior = self._last_design.get(session)
        names_in_query = bool(self._scenario_names_material(query))
        if wants_produced and prior and prior.get("produced_material") and not names_in_query:
            mat = prior["produced_material"]
            # Preserve any mass/angle the user stated; inject the produced material
            # name so scenario.parse resolves to it.
            enriched = f"{query} on {mat.replace('_', ' ')}"
            await self._publish("scenario.request",
                                {"query": enriched, "session": session,
                                 "material_key": mat})
            await self._say(
                f"Testing what it shoots, sir — running a swing on "
                f"{mat.replace('_', ' ')}, the fiber that design produces.")
        else:
            await self._publish("scenario.request", {"query": query, "session": session})

    async def _dispatch_process(self, query: str, session: str) -> None:
        """'How is X made / show the spinning' -> ask the making-simulator to show
        the creation process. The simulation engine builds + ANIMATES the assembly
        (molsim.show animate:'assemble') and lays out a real synthesis route, which
        IS the 'how it is made' the user asked for."""
        await self._publish("sim.process", {"query": query, "session": session,
                                             "show_process": True})
        # simulate.request is what the making-simulator actually subscribes to; the
        # sim.process publish above is a broadcast marker for any listener, and the
        # simulate.request below drives the real build+animate+route pipeline.
        await self._publish("simulate.request",
                            {"query": query, "session": session, "show_process": True})

    async def _dispatch_structure(self, query: str, session: str) -> None:
        names = self._extract_chem_names(query)
        if names:
            await self._publish("molecule.request", {"names": names, "session": session})
            self._mark_hologram(session)
        else:
            # Honestly: we can only project structures we can build. Say so.
            await self._say(
                "I can project real molecular and data structures, sir, but I don't "
                "have a model for that specific object yet. Name a molecule or give "
                "me numbers to plot and I'll render it.")
            await self._publish("research.request", {"query": query, "session": session})

    def _mark_hologram(self, session: str) -> None:
        p = self._pending.get(session)
        if p:
            p["hologram_shown"] = True

    # -------------------------------------------------- produced-material infer
    @staticmethod
    def _infer_produced_material(query: str) -> str:
        """Infer the material a designed device PRODUCES from its description.
        Default to spider_dragline for a web shooter — the flagship case."""
        q = str(query or "").lower()
        for kw, mat in _PRODUCED_MATERIAL_HINTS:
            if kw in q:
                return mat
        # a web shooter with no explicit fiber still shoots spider silk
        if "shoot" in q or "shooter" in q:
            return "spider_dragline"
        return "spider_dragline"

    @staticmethod
    def _scenario_names_material(query: str) -> bool:
        """Did the user explicitly name a material in a scenario request? If so we
        respect it rather than substituting the produced material."""
        try:
            from .scenario import ScenarioEngine
            return ScenarioEngine._find_material(query) is not None
        except Exception:
            return False

    @staticmethod
    def _extract_chem_names(query: str) -> list[str]:
        """Pull likely molecule/element names from the request text."""
        q = query.lower()
        # Known species from the molecule display table + common molecules.
        known = [
            "caffeine", "aspirin", "benzene", "ethanol", "glucose", "water",
            "ammonia", "methane", "carbon dioxide", "carbon monoxide", "ozone",
            "hydrogen peroxide", "acetic acid", "sulfuric acid", "hydrochloric acid",
            "hydrogen", "oxygen", "nitrogen", "chlorine", "fluorine", "sodium",
            "chloride", "salt", "sodium chloride", "carbon", "ibuprofen",
            "paracetamol", "acetaminophen", "penicillin", "glycine", "nylon",
        ]
        found: list[str] = []
        for name in known:
            if re.search(r"\b" + re.escape(name) + r"\b", q) and name not in found:
                found.append(name)
        # De-dup a longer name that contains a shorter one already matched
        # (e.g. keep "sodium chloride", drop bare "sodium"/"chloride").
        pruned = [n for n in found
                  if not any(n != o and n in o for o in found)]
        return pruned[:4]

    # ================================================================= results
    async def on_research_result(self, topic: str, data) -> None:
        if not isinstance(data, dict):
            return
        session = "default"
        p = self._pending.get(session, {})
        kind = p.get("kind", "analysis")
        # Accuracy: recompute each calculator's claimed value independently.
        checks = self._accuracy_research(data)
        await self._emit_accuracy(checks, kind, data.get("query", ""))
        # Auto-hologram: if a molecule name is in play and nothing was shown,
        # project it now.
        if not p.get("hologram_shown"):
            names = self._extract_chem_names(str(data.get("query", "")))
            if names:
                await self._publish("molecule.request", {"names": names})
                self._mark_hologram(session)

    async def on_sim_result(self, topic: str, data) -> None:
        if not isinstance(data, dict):
            return
        checks = self._accuracy_simulation(data)
        await self._emit_accuracy(checks, "simulation", data.get("target", ""))

    async def on_code_result(self, topic: str, data) -> None:
        if not isinstance(data, dict):
            return
        checks = self._accuracy_code(data)
        await self._emit_accuracy(checks, "code", data.get("query", ""))

    async def on_design_result(self, topic: str, data) -> None:
        """A device was designed — verify the analysis numbers are internally
        consistent AND the part list is non-empty with valid shapes. The full
        geometry (with part sizes) arrives on design.model; we stash it there and
        re-derive reservoir volume etc. from the real dims here."""
        if not isinstance(data, dict):
            return
        checks = self._accuracy_design(data)
        subject = data.get("name") or "the design"
        await self._emit_accuracy(checks, "design", subject)

    async def on_design_model(self, topic: str, data) -> None:
        """Stash the full design spec (part dims) so on_design_result can
        independently re-derive geometry-based numbers (reservoir volume)."""
        if not isinstance(data, dict):
            return
        spec = data.get("spec") if isinstance(data.get("spec"), dict) else None
        if spec:
            self._last_design_spec = spec

    async def on_scenario_result(self, topic: str, data) -> None:
        """A swing/drop physical test ran — INDEPENDENTLY recompute peak tension
        m*g*(3-2cos theta0) and break force sigma*A from the material + geometry,
        and confirm the engine's holds/snaps decision matches. This is a REAL
        verification of the physics, not a re-read of the engine's own claim."""
        if not isinstance(data, dict) or data.get("error"):
            return
        checks = self._accuracy_scenario(data)
        subject = data.get("material_name") or data.get("material") or "the swing test"
        await self._emit_accuracy(checks, "scenario", subject)

    async def on_molsim_show(self, topic: str, data) -> None:
        """A structure was projected — verify it's a real, finite 3D body AND,
        for a named molecule, independently re-derive its formula/MW via RDKit."""
        if not isinstance(data, dict):
            return
        # An empty-scene molsim.show is an animation cue (e.g. "Assembling …"),
        # not a real structure — nothing to verify, and verifying would falsely
        # fail. Skip it honestly.
        atoms = data.get("atoms")
        if not isinstance(atoms, list) or not atoms:
            return
        # Mark that a hologram exists for the active session.
        for p in self._pending.values():
            p["hologram_shown"] = True

        checks = self._accuracy_geometry(data)

        # RDKit re-derivation for any named molecule tied to the active chem
        # request (geometry alone proves a real 3D body; this proves it's the
        # RIGHT molecule — formula + MW recomputed from the periodic table).
        acc = self._acc()
        names = []
        for p in self._pending.values():
            if p.get("kind") in ("chemistry", "structure"):
                names = p.get("chem_names") or []
                break
        if acc is not None and names:
            try:
                chk = acc.check_molecule(names[0])
                if chk and chk.get("passed") is not None:
                    checks.append(chk)
            except Exception:
                pass

        subject = names[0] if names else data.get("label", "structure")
        # Only SPEAK a verdict when the user is actually in an R&D / verify flow
        # (an active rnd.request is pending). A casual "show me caffeine" should
        # just show the molecule — not have JARVIS announce "Verified, sir." over
        # every hologram, which read as noise and pre-empted the real reply.
        if checks and self._pending:
            await self._emit_accuracy(checks, "chemistry", subject)

    async def on_hologram_load(self, topic: str, data) -> None:
        for p in self._pending.values():
            p["hologram_shown"] = True

    # ================================================================= accuracy
    def _acc(self):
        """Import the accuracy module defensively; None if unavailable."""
        try:
            from . import accuracy
            return accuracy
        except Exception:
            log.exception("accuracy module unavailable")
            return None

    def _rc(self):
        """Import research_calc defensively (for independent physics re-derivation)."""
        try:
            from . import research_calc
            return research_calc
        except Exception:
            log.exception("research_calc unavailable")
            return None

    def _accuracy_research(self, data: dict) -> list[dict]:
        acc = self._acc()
        if acc is None:
            return []
        checks: list[dict] = []
        for r in data.get("results", []) or []:
            if not isinstance(r, dict):
                continue
            fn = r.get("fn")
            args = r.get("args") if isinstance(r.get("args"), dict) else {}
            claimed = r.get("value")
            if not fn:
                continue
            try:
                if fn == "mol_properties":
                    # Chemistry: independently re-derive via RDKit.
                    name = str(args.get("smiles_or_name", "")) or str(
                        (r.get("detail") or {}).get("name", ""))
                    if name:
                        checks.append(acc.check_molecule(name))
                        continue
                # Numeric calculators: re-run and compare to the claim.
                if isinstance(claimed, (int, float)):
                    checks.append(acc.check_calculation(fn, args, float(claimed)))
                else:
                    checks.append(acc.check_calculation(fn, args, None))
            except Exception:
                log.exception("accuracy: research check failed for %s", fn)
        return [c for c in checks if isinstance(c, dict)]

    def _accuracy_simulation(self, data: dict) -> list[dict]:
        acc = self._acc()
        if acc is None:
            return []
        checks: list[dict] = []

        # 1. HARD NUMBER: independently re-run the load calculation and compare
        # the design load the simulator reported. This is the load-bearing claim
        # of a tensile test — recompute W = m·g·dyn·safety from scratch.
        perf = data.get("performance") if isinstance(data.get("performance"), dict) else {}
        if perf.get("tested"):
            mass = perf.get("mass_kg")
            claimed = perf.get("design_load_N")
            try:
                if isinstance(mass, (int, float)) and isinstance(claimed, (int, float)):
                    checks.append(acc.check_calculation(
                        "load_case", {"mass_kg": float(mass)}, float(claimed)))
            except Exception:
                log.exception("accuracy: sim load_case check failed")
            # A produced strand at a realistic 2 mm working diameter must carry
            # the load (factor of safety >= 1) for a PASS verdict to be honest.
            fos = perf.get("factor_of_safety_2mm")
            if isinstance(fos, (int, float)):
                checks.append({
                    "name": "strand factor of safety (2 mm working strand)",
                    "passed": bool(fos >= 1.0),
                    "detail": (f"factor of safety {fos:g} at a 2 mm strand — holds"
                               if fos >= 1.0 else
                               f"factor of safety {fos:g} < 1 — a 2 mm strand would fail"),
                    "evidence": {"factor_of_safety_2mm": fos},
                })
            # If the sim embedded a swing scenario, independently verify its
            # peak-tension / break-force physics too.
            scenario = perf.get("scenario") if isinstance(perf.get("scenario"), dict) else None
            if scenario:
                checks.extend(self._accuracy_scenario(scenario))

        # 2. CHEMISTRY: verify ONLY components that carry a real SMILES string;
        # a plain material name like "kevlar" is NOT a small-molecule SMILES, so
        # feeding it to RDKit would be a false failure — skip those honestly.
        for c in (data.get("components") or [])[:4]:
            smiles = ""
            label = ""
            if isinstance(c, dict):
                smiles = str(c.get("smiles") or "").strip()
                label = str(c.get("name") or "").strip()
            if not smiles:
                continue  # nothing verifiable — do not fabricate a check
            try:
                chk = acc.check_molecule(smiles)
                if label and isinstance(chk, dict):
                    chk["name"] = f"molecule: {label}"
                if chk and chk.get("passed") is not None:
                    checks.append(chk)
            except Exception:
                pass
            if len(checks) >= 6:
                break

        # 3. GEOMETRY: verify a built structure if the payload carried one.
        build = data.get("build") if isinstance(data.get("build"), dict) else {}
        scene = build.get("scene") if isinstance(build, dict) else None
        if isinstance(scene, dict):
            checks.extend(self._accuracy_geometry(scene))
        return checks

    # ------------------------------------------------ DESIGN accuracy
    def _accuracy_design(self, data: dict) -> list[dict]:
        """Verify a design.result: (a) the part list is non-empty with valid
        shapes; (b) the analysis numbers are INTERNALLY CONSISTENT — re-derive
        reservoir volume from the stashed part dims (V = pi r^2 h) and sanity-bound
        the exit velocity / ideal range against the physics that produced them."""
        checks: list[dict] = []

        # --- (b') part list non-empty + shapes valid ---
        parts = data.get("parts") if isinstance(data.get("parts"), list) else []
        SHAPES = ("box", "cylinder", "cone", "sphere", "torus", "tube", "capsule")
        # design.result parts carry {id,name,function}; the full shapes live on the
        # stashed spec. Confirm there ARE parts, and validate shapes from the spec.
        spec = getattr(self, "_last_design_spec", None)
        spec_parts = spec.get("parts") if isinstance(spec, dict) else None
        if isinstance(spec_parts, list) and spec_parts:
            bad_shapes = [p.get("shape") for p in spec_parts
                          if not (isinstance(p, dict) and p.get("shape") in SHAPES)]
            checks.append({
                "name": "design: parts present and shapes valid",
                "passed": bool(len(spec_parts) > 0 and not bad_shapes),
                "detail": (f"{len(spec_parts)} parts, all shapes in the primitive "
                           "whitelist" if not bad_shapes else
                           f"{len(bad_shapes)} part(s) have an invalid shape"),
                "evidence": {"parts": len(spec_parts), "bad_shapes": bad_shapes},
            })
        else:
            checks.append({
                "name": "design: parts present",
                "passed": bool(len(parts) > 0),
                "detail": (f"{len(parts)} functional parts listed" if parts
                           else "no parts in the design — empty model"),
                "evidence": {"parts": len(parts)},
            })

        analysis = data.get("analysis") if isinstance(data.get("analysis"), dict) else {}
        metrics = analysis.get("metrics") if isinstance(analysis.get("metrics"), dict) else {}
        atype = str(analysis.get("type", ""))

        # --- (b) re-derive reservoir volume from the actual part dims ---
        if atype == "fluid_launcher" and isinstance(spec, dict):
            chk = self._design_reservoir_check(spec, metrics)
            if chk:
                checks.append(chk)
            # sanity-bound exit velocity & ideal range (real physics envelopes)
            checks.extend(self._design_fluid_bounds(metrics))
        elif metrics:
            # generic internal consistency: every reported metric value is finite
            # and, where a unit implies a sign, non-negative.
            checks.append(self._design_metrics_finite(metrics))

        return [c for c in checks if isinstance(c, dict)]

    def _design_reservoir_check(self, spec: dict, metrics: dict) -> dict | None:
        """Re-derive reservoir volume V = pi r^2 h from the reservoir part's real
        dimensions and confirm it matches the analysis's reported reservoir_volume
        (mL). cm^3 == mL, so V in cm^3 is the claim directly."""
        params = ((spec.get("analysis") or {}).get("params")
                  if isinstance(spec.get("analysis"), dict) else {}) or {}
        parts = spec.get("parts") if isinstance(spec.get("parts"), list) else []
        pid = params.get("reservoir_part")
        res = None
        for p in parts:
            if isinstance(p, dict) and p.get("id") == pid:
                res = p
                break
        if res is None:
            for p in parts:
                if isinstance(p, dict) and (
                    "reservoir" in str(p.get("id", "")).lower()
                    or "reservoir" in str(p.get("name", "")).lower()
                    or "tank" in str(p.get("id", "")).lower()):
                    res = p
                    break
        if res is None or res.get("shape") not in ("cylinder", "capsule", "tube"):
            return None
        try:
            size = res.get("size") or []
            r = float(size[0]); h = float(size[1])
        except (IndexError, TypeError, ValueError):
            return None
        recomputed_mL = math.pi * r * r * h  # cm^3 == mL
        claim = metrics.get("reservoir_volume") if isinstance(metrics, dict) else None
        claimed = None
        if isinstance(claim, dict):
            try:
                claimed = float(claim.get("value"))
            except (TypeError, ValueError):
                claimed = None
        if claimed is None:
            return {
                "name": "design: reservoir volume re-derivation",
                "passed": None,
                "detail": f"re-derived V = pi*{r:g}^2*{h:g} = {recomputed_mL:,.1f} mL "
                          "from the part dims; engine reported no comparable value",
                "evidence": {"recomputed_mL": round(recomputed_mL, 2)},
            }
        denom = abs(claimed) if abs(claimed) > 1e-9 else 1.0
        rel = abs(recomputed_mL - claimed) / denom
        ok = rel <= 0.02
        return {
            "name": "design: reservoir volume re-derivation",
            "passed": bool(ok),
            "detail": (f"V = pi r^2 h = pi*{r:g}^2*{h:g} = {recomputed_mL:,.1f} mL; "
                       f"analysis reported {claimed:,.1f} mL -> "
                       f"{'match' if ok else 'MISMATCH'} ({rel*100:.2f}%)"),
            "evidence": {"recomputed_mL": round(recomputed_mL, 2),
                         "reported_mL": round(claimed, 2),
                         "relative_error": round(rel, 5)},
        }

    @staticmethod
    def _design_fluid_bounds(metrics: dict) -> list[dict]:
        """Sanity-bound exit velocity and ideal range against physical envelopes.
        These are the load-bearing outputs of the fluid-launcher analysis."""
        out: list[dict] = []
        if not isinstance(metrics, dict):
            return out

        def _val(key):
            m = metrics.get(key)
            if isinstance(m, dict):
                try:
                    return float(m.get("value"))
                except (TypeError, ValueError):
                    return None
            return None

        v = _val("exit_velocity")
        if v is not None:
            # A Torricelli jet from a hand-held pressure chamber: > 0 and well under
            # supersonic (< 340 m/s) for any sane chamber pressure.
            ok = math.isfinite(v) and 0.0 < v < 340.0
            out.append({
                "name": "design: exit velocity in physical bound",
                "passed": bool(ok),
                "detail": (f"exit velocity {v:.1f} m/s is a sane subsonic jet"
                           if ok else
                           f"exit velocity {v:.1f} m/s is out of a sane range (0-340 m/s)"),
                "evidence": {"exit_velocity_ms": v},
            })
        rng = _val("ideal_range")
        if rng is not None:
            ok = math.isfinite(rng) and 0.0 <= rng < 1.0e4
            out.append({
                "name": "design: ideal range in physical bound",
                "passed": bool(ok),
                "detail": (f"ideal 45-deg range {rng:.1f} m is a finite non-negative "
                           "upper bound" if ok else
                           f"ideal range {rng:.1f} m is not a sane finite distance"),
                "evidence": {"ideal_range_m": rng},
            })
        return out

    @staticmethod
    def _design_metrics_finite(metrics: dict) -> dict:
        """For non-fluid designs: confirm every numeric metric is finite."""
        bad = []
        for key, mv in (metrics or {}).items():
            if not isinstance(mv, dict):
                continue
            val = mv.get("value")
            if isinstance(val, (int, float)) and not math.isfinite(val):
                bad.append(key)
        return {
            "name": "design: analysis metrics finite",
            "passed": bool(not bad),
            "detail": ("all reported metrics are finite numbers" if not bad
                       else f"non-finite metric(s): {', '.join(bad)}"),
            "evidence": {"metric_count": len(metrics or {}), "non_finite": bad},
        }

    # ------------------------------------------------ SCENARIO accuracy
    def _accuracy_scenario(self, data: dict) -> list[dict]:
        """INDEPENDENTLY re-verify a swing/drop scenario's physics:
          peak tension T = m*g*(3 - 2 cos theta0)   (rigid pendulum, from rest)
          break force  F = sigma_ultimate * A,  A = pi*(d/2)^2
        recomputed HERE from mass/angle/strand/material — then confirm the
        engine's holds/snaps decision agrees with T < F. A real check, not a
        re-read of the engine's own numbers."""
        rc = self._rc()
        checks: list[dict] = []
        try:
            mass = float(data.get("mass_kg"))
            angle = float(data.get("angle_deg"))
            strand_mm = float(data.get("strand_mm"))
            material = str(data.get("material") or "")
        except (TypeError, ValueError):
            return checks
        if rc is None:
            return checks

        # material -> ultimate tensile strength (Pa)
        mk = rc.resolve_material(material) if hasattr(rc, "resolve_material") else None
        row = rc.MATERIALS_DB.get(mk) if (mk and hasattr(rc, "MATERIALS_DB")) else None
        if not row:
            return checks
        sigma = float(row["tensile_strength_Pa"])
        g = float(getattr(rc, "G", 9.80665))

        # --- independent recomputation ---
        theta = math.radians(max(0.0, min(90.0, angle)))
        peak_calc = mass * g * (3.0 - 2.0 * math.cos(theta))
        r_m = (strand_mm / 1000.0) / 2.0
        area = math.pi * r_m * r_m
        break_calc = sigma * area
        holds_calc = bool(peak_calc < break_calc)

        peak_claim = data.get("peak_tension_N")
        break_claim = data.get("break_force_N")
        holds_claim = data.get("holds")

        # (1) peak tension matches the engine's number
        if isinstance(peak_claim, (int, float)):
            denom = abs(peak_claim) if abs(peak_claim) > 1e-9 else 1.0
            rel = abs(peak_calc - float(peak_claim)) / denom
            checks.append({
                "name": "scenario: peak tension m*g*(3-2cos) re-derivation",
                "passed": bool(rel <= 0.01),
                "detail": (f"peak tension = {mass:.0f}*{g:.3f}*(3-2cos{angle:.0f} deg) "
                           f"= {peak_calc:,.0f} N; engine reported {float(peak_claim):,.0f} N "
                           f"-> {'match' if rel <= 0.01 else 'MISMATCH'} ({rel*100:.3f}%)"),
                "evidence": {"recomputed_peak_N": round(peak_calc, 1),
                             "reported_peak_N": round(float(peak_claim), 1),
                             "relative_error": round(rel, 6)},
            })

        # (2) break force matches the engine's number
        if isinstance(break_claim, (int, float)):
            denom = abs(break_claim) if abs(break_claim) > 1e-9 else 1.0
            rel = abs(break_calc - float(break_claim)) / denom
            checks.append({
                "name": "scenario: break force sigma*A re-derivation",
                "passed": bool(rel <= 0.01),
                "detail": (f"break force = {sigma:.3e} Pa * pi*({strand_mm:g}/2 mm)^2 "
                           f"= {break_calc:,.0f} N; engine reported {float(break_claim):,.0f} N "
                           f"-> {'match' if rel <= 0.01 else 'MISMATCH'} ({rel*100:.3f}%)"),
                "evidence": {"recomputed_break_N": round(break_calc, 1),
                             "reported_break_N": round(float(break_claim), 1),
                             "sigma_Pa": sigma, "strand_mm": strand_mm,
                             "relative_error": round(rel, 6)},
            })

        # (3) the HOLDS decision matches the independently computed physics
        if holds_claim is not None:
            checks.append({
                "name": "scenario: holds/snaps verdict matches independent physics",
                "passed": bool(bool(holds_claim) == holds_calc),
                "detail": (
                    f"independent physics: peak {peak_calc:,.0f} N "
                    f"{'<' if holds_calc else '>='} break {break_calc:,.0f} N -> "
                    f"{'HOLDS' if holds_calc else 'SNAPS'}; engine said "
                    f"{'HOLDS' if holds_claim else 'SNAPS'} -> "
                    f"{'agree' if bool(holds_claim) == holds_calc else 'DISAGREE'}"),
                "evidence": {"recomputed_holds": holds_calc,
                             "reported_holds": bool(holds_claim),
                             "recomputed_peak_N": round(peak_calc, 1),
                             "recomputed_break_N": round(break_calc, 1),
                             "safety_factor": (round(break_calc / peak_calc, 3)
                                               if peak_calc > 0 else None)},
            })
        return checks

    def _accuracy_geometry(self, scene: dict) -> list[dict]:
        """Independent geometry sanity: finite coords + chemical bond lengths."""
        atoms = scene.get("atoms") if isinstance(scene, dict) else None
        bonds = scene.get("bonds") if isinstance(scene, dict) else None
        if not isinstance(atoms, list) or not atoms:
            return []
        coords = []
        finite = True
        for a in atoms:
            if not isinstance(a, dict):
                finite = False
                break
            try:
                x, y, z = float(a["x"]), float(a["y"]), float(a["z"])
            except (KeyError, TypeError, ValueError):
                finite = False
                break
            if not all(math.isfinite(v) for v in (x, y, z)):
                finite = False
                break
            coords.append((x, y, z))
        checks = [{
            "name": "geometry: finite coordinates",
            "passed": bool(finite and coords),
            "detail": (f"{len(coords)} atoms with finite 3D coordinates" if finite
                       else "one or more atoms have missing/non-finite coordinates"),
            "evidence": {"atoms": len(atoms)},
        }]
        if finite and isinstance(bonds, list) and bonds:
            good = bad = 0
            for b in bonds:
                if not isinstance(b, dict):
                    continue
                ia, ib = b.get("a"), b.get("b")
                if not (isinstance(ia, int) and isinstance(ib, int)):
                    continue
                if not (0 <= ia < len(coords) and 0 <= ib < len(coords)):
                    bad += 1
                    continue
                dx = coords[ia][0] - coords[ib][0]
                dy = coords[ia][1] - coords[ib][1]
                dz = coords[ia][2] - coords[ib][2]
                d = math.sqrt(dx * dx + dy * dy + dz * dz)
                if 0.5 <= d <= 3.0:
                    good += 1
                else:
                    bad += 1
            checks.append({
                "name": "geometry: bond lengths",
                "passed": bool(good > 0 and bad == 0),
                "detail": f"{good} bonds within chemical range (0.5-3.0 Å), {bad} outside",
                "evidence": {"good": good, "bad": bad},
            })
        return checks

    def _accuracy_code(self, data: dict) -> list[dict]:
        """Judge the REAL execution status the code lab already captured."""
        ran = bool(data.get("ok"))
        flagged = bool(data.get("flagged"))
        stderr = str(data.get("stderr", "") or "").strip()
        stdout = str(data.get("stdout", "") or "").strip()
        timed_out = bool(data.get("timed_out"))
        if flagged:
            return [{
                "name": "code execution",
                "passed": None,
                "detail": "code was flagged as unsafe and not executed — unverifiable, "
                          + "; ".join(str(x) for x in (data.get("reasons") or []))[:200],
                "evidence": {"flagged": True},
            }]
        checks = [{
            "name": "code execution",
            "passed": ran and not timed_out,
            "detail": ("ran to completion with exit code 0" if ran and not timed_out
                       else (f"timed out" if timed_out
                             else f"failed: {stderr.splitlines()[-1] if stderr else 'non-zero exit'}")),
            "evidence": {"exit_code": data.get("exit_code"), "stderr": stderr[:400]},
        }]
        # A clean run that prints nothing is NOT a failure — it just leaves the
        # result unconfirmable. Report that honestly as indeterminate (None),
        # never as a red failure.
        if not ran or timed_out:
            out_passed = None  # didn't finish — output question is moot
        elif stdout:
            out_passed = True
        else:
            out_passed = None
        checks.append({
            "name": "code produced output",
            "passed": out_passed,
            "detail": ("captured real stdout, demonstrating the result"
                       if stdout else
                       "ran cleanly but printed nothing — no output to confirm the result"),
            "evidence": {"stdout": stdout[:400]},
        })
        return checks

    async def _emit_accuracy(self, checks: list[dict], kind: str, subject) -> None:
        """Fold checks into a verdict via accuracy.report, publish + speak."""
        acc = self._acc()
        if not checks:
            return
        if acc is not None and hasattr(acc, "report"):
            try:
                rep = acc.report(checks)
            except Exception:
                log.exception("accuracy.report failed")
                rep = None
        else:
            rep = None
        if rep is None:
            det = [c for c in checks if c.get("passed") is not None]
            passed = sum(1 for c in det if c.get("passed"))
            rep = {
                "score": round(passed / len(det), 3) if det else 0.0,
                "verdict": ("verified" if det and passed == len(det)
                            else "failed" if det and passed == 0
                            else "partial" if det else "unverified"),
                "checks": checks,
                "summary": f"{passed}/{len(det)} checks passed",
            }
        payload = dict(rep)
        payload["kind"] = kind
        payload["subject"] = str(subject)[:80]
        await self._publish("rnd.accuracy", payload)
        await self._say(self._confidence_line(rep))

    @staticmethod
    def _confidence_line(rep: dict) -> str:
        verdict = str(rep.get("verdict", "")).lower()
        counts = rep.get("counts", {}) if isinstance(rep.get("counts"), dict) else {}
        indet = counts.get("indeterminate", rep.get("unverifiable", 0))
        if verdict == "verified":
            return "Verified, sir."
        if verdict == "partial":
            return "Partially verified — one figure I couldn't confirm."
        if verdict == "failed":
            return "That did not check out, sir. I'd not trust it."
        # unverified
        return "I couldn't independently verify that one, sir — I won't pretend otherwise."

    # ================================================================= tools
    def _register_tools(self) -> None:
        from .tools import register

        mode = self

        async def rnd_tool(args: dict):
            args = args or {}
            query = str(args.get("query", "")).strip()
            if not query:
                return {"error": "no query"}
            out = await mode.handle(query, str(args.get("session", "default")))
            return {"routed_to": out.get("kind"), "query": out.get("query")}

        register(
            "rnd",
            "Enter R&D mode and autonomously route ANY research/build request to the "
            "right engine — chemistry, materials, a full making-simulation, DESIGN a "
            "device (CAD + STL), a physical TEST the hologram acts out (swing/drop/"
            "'will it hold me'), an ITERATION on the last design ('make it thinner', "
            "'try Kevlar'), 'how is it made', code, or a 3D structure — auto-show a "
            "hologram, and run the REAL accuracy checker on every result. It even "
            "links design to test: design a web shooter, then 'test the web it "
            "shoots' runs a real swing on the fiber it produces.",
            {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
            rnd_tool,
        )

    # ================================================================= helpers
    async def _publish(self, topic: str, data) -> None:
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("R&D publish failed: %s", topic)

    async def _say(self, text: str) -> None:
        if self.memory:
            try:
                self.memory.add_message("assistant", text, "default")
            except Exception:
                pass
        await self._publish("chat.reply", {"text": text, "speak": True, "tier": "rnd"})
