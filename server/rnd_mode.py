"""R&D MODE — the autonomous research workspace orchestrator.

R&D mode is a SMART ROUTER over the engines that already exist. The user should
never need a magic phrase: any broad research-shaped request (build a molecule,
test whether a material holds a load, simulate making a polymer, write and run
code, visualize a structure) auto-activates R&D mode, is classified, and is
dispatched to the right existing engine by publishing its bus topic. After the
engine answers, R&D mode:

  * AUTO-HOLOGRAM — if the result is visualizable and nothing was shown yet, it
    proactively projects one (a molecule via molecule.request). If a needed
    hologram genuinely doesn't exist, it says so honestly and offers to make it —
    it never fakes a projection.
  * ACCURACY PASS — it runs server/accuracy.py's REAL checks on the engine's
    output and publishes "rnd.accuracy" {score, verdict, checks, summary}, then
    speaks a one-line confidence note. accuracy is imported defensively.

State: publishes "rnd.state" {active, focus} so the client can show a mode
indicator. Auto-activates on any R&D-shaped request and stays active for a
rolling window so follow-ups keep context.

Wiring: constructed in wiring.py as RnDMode(memory, router, bus). Subscribes
"rnd.request" {query, session}. Registers the tool "rnd" {query}.

Dispatch map (classification -> existing engine topic):
  chemistry  -> molecule.request / fuse.request   (server/molecule_display.py)
  materials  -> research.request                   (server/research.py)
  physics    -> research.request                   (server/research.py)
  simulation -> simulate.request                   (server/simulation.py)
  code       -> code.request                        (server/code_lab.py)
  structure  -> molecule.request / hologram.load    (visualize a 3D thing)
  analysis   -> research.request                    (default compute)
"""
from __future__ import annotations

import asyncio
import logging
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
    "build ", "caffeine", "aspirin", "benzene", "ethanol", "glucose", "protein",
)
_FUSE_WORDS = ("react", "combine", "fuse", "mix ", "combust", "bond together")
_MATERIAL_WORDS = (
    "tensile", "load", "holds", "hold ", "strength", "stress", "strain",
    "young's modulus", "elongation", "kg", "newton", "cable", "strand", "rope",
    "beam", "deflection", "material", "kevlar", "steel", "carbon fiber",
    "titanium", "aluminum", "dyneema", "spider silk", "how much weight",
)
_SIM_WORDS = (
    "simulate", "simulation", "make ", "making", "how it holds", "how it develops",
    "over time", "fatigue", "wear", "test if", "manufactur", "produce ",
    "polymer", "nylon", "process of making",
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
_STRUCT_WORDS = ("show me", "visuali", "render", "display the", "hologram of", "3d model")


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
                 "physics", "analysis"}
        if tag in VALID:
            if heur is None:
                return tag
            # If they disagree, prefer the more specific engine-bearing class.
            if heur != tag:
                # code / simulation / chemistry are high-specificity; trust heur
                # for those, else take the tag.
                if heur in ("code", "simulation", "chemistry"):
                    return heur
                return tag
            return heur
        return heur or "analysis"

    def _heuristic_kind(self, query: str) -> str | None:
        q = " " + query.lower() + " "
        # Order matters: code and simulation are checked before chemistry so
        # "write code to model a reaction" -> code, "simulate making nylon" -> sim.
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
            "Classify the user's request into EXACTLY ONE of these labels and "
            "reply with ONLY that single lowercase word, nothing else: "
            "chemistry, materials, simulation, code, structure, physics, analysis. "
            "chemistry = a molecule/compound/reaction to build or examine. "
            "materials = a load/strength/tensile question. "
            "simulation = making/testing how something holds or develops over time. "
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
        m = re.search(r"chemistry|materials|simulation|code|structure|physics|analysis",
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
        if checks:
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
            if len(checks) >= 5:
                break

        # 3. GEOMETRY: verify a built structure if the payload carried one.
        build = data.get("build") if isinstance(data.get("build"), dict) else {}
        scene = build.get("scene") if isinstance(build, dict) else None
        if isinstance(scene, dict):
            checks.extend(self._accuracy_geometry(scene))
        return checks

    def _accuracy_geometry(self, scene: dict) -> list[dict]:
        """Independent geometry sanity: finite coords + chemical bond lengths."""
        import math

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
            "Enter R&D mode and autonomously route a research request to the right "
            "engine (chemistry, materials, simulation, code, or a 3D structure), "
            "auto-show a hologram, and run the real accuracy checker. Use for any "
            "broad research/build/test/simulate/'write code' intent.",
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
