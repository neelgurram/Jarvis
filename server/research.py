"""Research & Development engine (JARVIS real compute core).

Turns a natural-language R&D question into genuine calculation. The pipeline:

    research.request {query, session?}
      1. chat.ack        — JARVIS acknowledges immediately (spoken)
      2. LLM PLAN        — router picks calculators + args as strict JSON
      3. RUN             — execute the real calculators (server/research_calc.py)
      4. LLM INTERPRET   — router writes the spoken conclusion in persona
      5. PUBLISH         — chat.reply (spoken) + research.result (panel)
                           + whiteboard.draw (the worked solution)

Everything is defensive. A bad request yields an honest "I couldn't compute
that, here's why" — never a fabricated number. The LLM only *chooses* and
*explains*; the numbers always come from the deterministic calculators.

Constructed in wiring.py as Research(memory, router, bus). memory and router may
be absent; every path degrades gracefully.
"""
from __future__ import annotations

import json
import logging

from . import research_calc as rc
from . import persona
from .event_bus import bus as _bus

log = logging.getLogger("jarvis.research")

# Calculator catalog: the whitelist the LLM plan is validated against, plus the
# arg spec shown to the planner. Handler is the real pure function.
CATALOG: dict[str, dict] = {
    "load_case": {
        "fn": rc.load_case,
        "args": "mass_kg (number), dynamic_factor (number, default 6), safety (number, default 2)",
    },
    "strand_sizing": {
        "fn": rc.strand_sizing,
        "args": "load_N (number), material_key (string), diameter_mm (number, optional)",
    },
    "compare_materials": {
        "fn": rc.compare_materials,
        "args": "load_N (number), keys (list of material strings, optional), length_m (number, optional)",
    },
    "cable_stretch": {
        "fn": rc.cable_stretch,
        "args": "load_N (number), material_key (string), length_m (number), diameter_mm (number)",
    },
    "beam_deflection": {
        "fn": rc.beam_deflection,
        "args": "force_N, length_m, youngs_modulus_Pa (optional), width_mm, height_mm, support ('cantilever'|'simply_supported')",
    },
    "mol_properties": {
        "fn": rc.mol_properties,
        "args": "smiles_or_name (string — a molecule name or raw SMILES)",
    },
    "polymer_estimate": {
        "fn": rc.polymer_estimate,
        "args": "monomer_smiles_or_name (string), n (integer degree of polymerization)",
    },
    "projectile": {
        "fn": rc.projectile,
        "args": "v0 (m/s), angle_deg (degrees), h0 (initial height m, optional)",
    },
    "pendulum_swing": {
        "fn": rc.pendulum_swing,
        "args": "length_m (number), amplitude_deg (number, optional)",
    },
    "spring_shm": {
        "fn": rc.spring_shm,
        "args": "k (N/m), m (kg), amplitude_m (number, optional)",
    },
    "ode_sim": {
        "fn": rc.ode_sim,
        "args": "spec (object with any of m,k,c,F0,w,x0,v0,t_end)",
    },
    "safe_eval": {
        "fn": rc.safe_eval,
        "args": "expr (string formula), variables (object of name->number, optional)",
    },
}

# Which args are numeric (coerced) vs string/passthrough, per calculator.
_NUMERIC_ARGS = {
    "mass_kg", "dynamic_factor", "safety", "load_N", "diameter_mm", "length_m",
    "force_N", "youngs_modulus_Pa", "width_mm", "height_mm", "n", "v0",
    "angle_deg", "h0", "amplitude_deg", "k", "m", "amplitude_m",
}
_STRING_ARGS = {"material_key", "smiles_or_name", "monomer_smiles_or_name", "expr", "support"}


def _catalog_text() -> str:
    return "\n".join(f"- {name}({info['args']})" for name, info in CATALOG.items())


PLAN_SYSTEM = (
    "You are the planning stage of JARVIS's R&D compute engine. Given the user's "
    "request, choose which REAL calculators to run and with what arguments. You do "
    "NOT compute anything yourself — you only select calculators. Output STRICT "
    "JSON and nothing else, in this exact shape:\n"
    '{"intent":"materials|chemistry|physics|design|explain",'
    '"calls":[{"fn":"<calculator name>","args":{...}}],'
    '"notes":"one short sentence"}\n\n'
    "Available calculators (use these names EXACTLY):\n"
    "%CATALOG%\n\n"
    "Rules: pick 1-3 calls. Use only calculator names from the list. For a "
    "load-bearing strand question, first load_case to get the design load in "
    "newtons, then strand_sizing (pass the design load as load_N) and/or "
    "compare_materials. Material keys include: spider_dragline, kevlar49, "
    "dyneema, carbon_fiber, cnt_fiber, graphene_sheet, nylon66, steel_wire, "
    "titanium, aluminum, zylon, vectran (common names like 'kevlar' also work). "
    "If the request is purely conceptual with nothing to compute, return an empty "
    "calls list and set intent to 'explain'. Output ONLY the JSON object."
)

INTERPRET_SYSTEM = (
    "You are JARVIS delivering the conclusion of a real R&D calculation to "
    f"{persona.settings.user_name}. You are given the user's question and the "
    "actual computed results (real numbers from real methods). Write a concise "
    "spoken conclusion: 2-4 sentences, calm and precise, addressing him as 'sir'. "
    "State the key numbers with their units. Be honest about method limits when "
    "the results note them (e.g. no air drag, estimate-not-simulation, no DFT). "
    "If a request contains a physical contradiction — for instance a web that "
    "must both hold a load AND dissolve into air — point it out plainly. Plain "
    "spoken text only: no markdown, no bullet symbols, no emoji."
)


class Research:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus or _bus
        try:
            self.bus.subscribe("research.request", self.on_request)
        except Exception:
            log.exception("research failed to subscribe to research.request")
        try:
            self._register_tools()
        except Exception:
            log.exception("research tool registration failed")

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
            log.exception("research pipeline failed for query %r", query)
            await self._fail(query, "an internal fault in the compute pipeline")

    # ------------------------------------------------------------------ pipeline
    async def run(self, query: str, session: str = "default") -> dict:
        # 1. immediate acknowledgment
        await self._publish("chat.ack", {"text": persona.acknowledgment(), "speak": True})

        # 2. LLM plan (deep path); defensive parse
        plan = await self._plan(query)
        calls = plan.get("calls", [])

        # 3. run the real calculators, with DETERMINISTIC load chaining: when a
        # load_case runs, its design load feeds any downstream sizing/compare
        # call so the numbers are always self-consistent (the LLM is unreliable
        # at threading one calculator's output into the next).
        results: list[dict] = []
        design_load_N = None
        LOAD_CONSUMERS = {"strand_sizing", "compare_materials", "cable_stretch"}
        for call in calls:
            fn_name = call.get("fn")
            args = dict(call.get("args", {}) or {})
            if fn_name in LOAD_CONSUMERS and design_load_N is not None:
                # Override the LLM's load with the computed design load unless it
                # already passed that exact value.
                if abs(float(args.get("load_N", 0) or 0) - design_load_N) > 1.0:
                    args["load_N"] = round(design_load_N, 1)
            entry = self._run_call(fn_name, args)
            if entry is not None:
                results.append(entry)
                if fn_name == "load_case":
                    try:
                        design_load_N = float(entry.get("value"))
                    except (TypeError, ValueError):
                        design_load_N = None

        if not results and plan.get("intent") != "explain":
            # nothing ran and it wasn't meant to be explain-only — honest failure
            await self._fail(
                query,
                "I could not map that to a calculator I can actually run. "
                + (plan.get("notes") or ""),
                plan=plan,
            )
            return {"query": query, "plan": plan, "results": [], "conclusion": ""}

        # 4. LLM interpret -> spoken conclusion
        conclusion = await self._interpret(query, results, plan)

        # 5. publish: spoken reply, panel result, whiteboard worked solution
        await self._publish(
            "chat.reply", {"text": conclusion, "speak": True, "tier": "research"}
        )
        await self._publish(
            "research.result",
            {"query": query, "plan": plan, "results": results, "conclusion": conclusion},
        )
        await self._publish("whiteboard.draw", {"ops": self._whiteboard_ops(query, results, conclusion)})

        # remember the outcome (best-effort)
        if self.memory:
            try:
                self.memory.add_message("assistant", conclusion, session)
            except Exception:
                log.exception("research: memory write failed")

        return {"query": query, "plan": plan, "results": results, "conclusion": conclusion}

    # ------------------------------------------------------------------ plan
    async def _plan(self, query: str) -> dict:
        raw = ""
        if self.router:
            system = PLAN_SYSTEM.replace("%CATALOG%", _catalog_text())
            messages = [
                {"role": "system", "content": system},
                {"role": "user", "content": query},
            ]
            try:
                result = await self.router.generate(messages, path="deep")
                raw = result[0] if isinstance(result, (tuple, list)) and result else str(result)
            except Exception:
                log.exception("research: plan generation failed")
                raw = ""
        parsed = self._parse_plan(raw)
        if not parsed.get("calls") and parsed.get("intent") != "explain":
            # heuristic fallback so the engine still does something sensible
            fb = self._fallback_plan(query)
            if fb.get("calls"):
                return fb
        return parsed

    @staticmethod
    def _parse_plan(raw: str) -> dict:
        """Extract the first {...} object; validate fn names against the catalog."""
        default = {"intent": "explain", "calls": [], "notes": ""}
        if not raw:
            return default
        start = raw.find("{")
        if start == -1:
            return default
        # find the matching closing brace
        depth = 0
        end = -1
        for i in range(start, len(raw)):
            if raw[i] == "{":
                depth += 1
            elif raw[i] == "}":
                depth -= 1
                if depth == 0:
                    end = i + 1
                    break
        if end == -1:
            return default
        try:
            obj = json.loads(raw[start:end])
        except (ValueError, TypeError):
            return default
        if not isinstance(obj, dict):
            return default
        intent = str(obj.get("intent", "explain")).strip().lower()
        if intent not in ("materials", "chemistry", "physics", "design", "explain"):
            intent = "explain"
        calls_in = obj.get("calls", [])
        calls: list[dict] = []
        if isinstance(calls_in, list):
            for c in calls_in[:4]:
                if not isinstance(c, dict):
                    continue
                fn = str(c.get("fn", "")).strip()
                if fn not in CATALOG:
                    continue
                args = c.get("args", {})
                if not isinstance(args, dict):
                    args = {}
                calls.append({"fn": fn, "args": args})
        return {"intent": intent, "calls": calls, "notes": str(obj.get("notes", ""))[:200]}

    @staticmethod
    def _fallback_plan(query: str) -> dict:
        """Keyword heuristic so obvious requests still run when the LLM is absent."""
        q = query.lower()
        # chemistry
        for name in rc._NAME_TO_SMILES:
            if name in q:
                return {
                    "intent": "chemistry",
                    "calls": [{"fn": "mol_properties", "args": {"smiles_or_name": name}}],
                    "notes": "heuristic: recognized molecule name",
                }
        if "pendulum" in q:
            import re
            m = re.search(r"([\d.]+)\s*(?:m|meter|metre)", q)
            length = float(m.group(1)) if m else 1.0
            return {
                "intent": "physics",
                "calls": [{"fn": "pendulum_swing", "args": {"length_m": length}}],
                "notes": "heuristic: pendulum",
            }
        # materials / strand
        if any(w in q for w in ("hold", "holds", "strand", "cable", "rope", "web", "swing", "kg", "load")):
            import re
            mk = rc.resolve_material(q) or "kevlar49"
            mm = re.search(r"([\d.]+)\s*kg", q)
            mass = float(mm.group(1)) if mm else 80.0
            return {
                "intent": "materials",
                "calls": [
                    {"fn": "load_case", "args": {"mass_kg": mass}},
                    {"fn": "compare_materials", "args": {"load_N": mass * rc.G * 12}},
                ],
                "notes": "heuristic: load-bearing strand",
            }
        return {"intent": "explain", "calls": [], "notes": ""}

    # ------------------------------------------------------------------ run one
    def _run_call(self, fn_name, args) -> dict | None:
        info = CATALOG.get(fn_name)
        if info is None:
            return None
        clean = self._coerce_args(args)
        try:
            out = info["fn"](**clean)
        except TypeError:
            # arg mismatch — try positional-agnostic best-effort by dropping extras
            try:
                out = info["fn"](**{k: v for k, v in clean.items()})
            except Exception as exc:
                out = {"error": f"{fn_name} could not run: {exc}", "steps": [], "units": ""}
        except Exception as exc:
            out = {"error": f"{fn_name} failed: {exc}", "steps": [], "units": ""}
        if not isinstance(out, dict):
            out = {"value": out, "units": "", "steps": []}
        entry = {
            "fn": fn_name,
            "args": clean,
            "value": out.get("value"),
            "units": out.get("units", ""),
            "steps": out.get("steps", []),
        }
        if "error" in out:
            entry["error"] = out["error"]
        # carry through the richer named fields for the panel
        entry["detail"] = {
            k: v for k, v in out.items()
            if k not in ("value", "units", "steps", "error")
        }
        return entry

    @staticmethod
    def _coerce_args(args) -> dict:
        if not isinstance(args, dict):
            return {}
        clean: dict = {}
        for k, v in args.items():
            if not isinstance(k, str):
                continue
            if k in _NUMERIC_ARGS:
                try:
                    clean[k] = float(v)
                    if k == "n":
                        clean[k] = int(clean[k])
                except (TypeError, ValueError):
                    continue
            elif k in _STRING_ARGS:
                clean[k] = str(v)
            elif k in ("keys",):
                clean[k] = [str(x) for x in v] if isinstance(v, (list, tuple)) else None
            elif k in ("spec", "variables"):
                clean[k] = v if isinstance(v, dict) else {}
            else:
                clean[k] = v
        return clean

    # ------------------------------------------------------------------ interpret
    async def _interpret(self, query: str, results: list[dict], plan: dict) -> str:
        summary = self._results_summary(results)
        if self.router:
            user = (
                f"User question: {query}\n\nComputed results (real numbers):\n{summary}\n\n"
                "Write the spoken conclusion now."
            )
            messages = [
                {"role": "system", "content": INTERPRET_SYSTEM},
                {"role": "user", "content": user},
            ]
            try:
                result = await self.router.generate(messages, path="deep")
                text = (result[0] if isinstance(result, (tuple, list)) and result else str(result)).strip()
                if text:
                    return text
            except Exception:
                log.exception("research: interpret generation failed")
        # deterministic fallback conclusion built straight from the numbers
        return self._fallback_conclusion(query, results)

    @staticmethod
    def _results_summary(results: list[dict]) -> str:
        lines: list[str] = []
        for r in results:
            head = f"{r['fn']}({', '.join(f'{k}={v}' for k, v in r['args'].items())})"
            if r.get("error"):
                lines.append(f"{head} -> ERROR: {r['error']}")
                continue
            lines.append(f"{head} -> {r.get('value')} {r.get('units','')}".strip())
            for s in (r.get("steps") or [])[:6]:
                lines.append(f"    {s}")
        return "\n".join(lines) if lines else "(no results)"

    @staticmethod
    def _fallback_conclusion(query: str, results: list[dict]) -> str:
        good = [r for r in results if not r.get("error")]
        if not good:
            return (
                "I ran the numbers but every calculator returned an error, sir. "
                "The request may be outside what I can compute directly."
            )
        parts = [
            f"{r['fn'].replace('_', ' ')} gives {r.get('value')} {r.get('units','')}".strip()
            for r in good
        ]
        return "Computation complete, sir. " + "; ".join(parts) + "."

    # ------------------------------------------------------------------ whiteboard
    @staticmethod
    def _whiteboard_ops(query: str, results: list[dict], conclusion: str) -> list[dict]:
        """Render the WORKED SOLUTION as whiteboard ops (title/section/bullet/concept/text)."""
        ops: list[dict] = [{"op": "clear"}]
        ops.append({"op": "title", "text": "R&D — WORKED SOLUTION"})

        # Given / Find
        ops.append({"op": "section", "x": 6, "y": 9, "text": "GIVEN / FIND"})
        ops.append({"op": "text", "x": 6, "y": 14, "text": query[:180], "size": 13})

        y = 22.0
        for r in results:
            if y > 92:
                break
            fn_label = r["fn"].replace("_", " ").upper()
            ops.append({"op": "section", "x": 6, "y": y, "text": fn_label[:40]})
            y += 4.5
            if r.get("error"):
                ops.append({
                    "op": "bullet", "x": 8, "y": y, "w": 84,
                    "text": f"ERROR: {str(r['error'])[:150]}", "check": False,
                })
                y += 5.5
                continue

            # key result as a concept box
            val = r.get("value")
            if isinstance(val, list):
                # comparison table -> top rows as bullets
                for row in val[:5]:
                    if y > 92:
                        break
                    if isinstance(row, dict):
                        line = (
                            f"{str(row.get('name', row.get('key','')))[:24]}: "
                            f"d={row.get('diameter_mm','?')}mm, "
                            f"{row.get('mass_per_m_g','?')}g/m, "
                            f"stretch {row.get('stretch_mm','?')}mm"
                        )
                        ops.append({"op": "bullet", "x": 8, "y": y, "w": 86, "text": line[:150]})
                        y += 5.0
            else:
                ops.append({
                    "op": "concept", "x": 8, "y": y, "w": 84,
                    "term": f"{val} {r.get('units','')}".strip()[:60],
                    "def": (r.get("steps") or [""])[0][:190] if r.get("steps") else "",
                })
                y += 9.0
                # a couple of work steps
                for s in (r.get("steps") or [])[1:4]:
                    if y > 92:
                        break
                    ops.append({"op": "bullet", "x": 8, "y": y, "w": 86, "text": str(s)[:150]})
                    y += 5.0
            y += 1.5

        # Conclusion
        if y < 90 and conclusion:
            ops.append({"op": "section", "x": 6, "y": min(92, y), "text": "CONCLUSION"})
            ops.append({
                "op": "text", "x": 6, "y": min(96, y + 4),
                "text": conclusion[:280], "size": 13,
            })
        return ops

    # ------------------------------------------------------------------ helpers
    async def _publish(self, topic: str, data: dict) -> None:
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("research publish failed for %s", topic)

    async def _fail(self, query: str, reason: str, plan: dict | None = None) -> None:
        text = f"I could not compute that, sir. {reason}".strip()
        await self._publish("chat.reply", {"text": text, "speak": True, "tier": "research"})
        await self._publish(
            "research.result",
            {"query": query, "plan": plan or {}, "results": [], "conclusion": text},
        )
        await self._publish("whiteboard.draw", {"ops": [
            {"op": "clear"},
            {"op": "title", "text": "R&D — NO RESULT"},
            {"op": "section", "x": 6, "y": 12, "text": "REQUEST"},
            {"op": "text", "x": 6, "y": 17, "text": query[:180], "size": 13},
            {"op": "section", "x": 6, "y": 30, "text": "WHY"},
            {"op": "text", "x": 6, "y": 35, "text": reason[:220], "size": 13},
        ]})

    # ------------------------------------------------------------------ tools
    def _register_tools(self) -> None:
        from .tools import register

        research_self = self

        async def calculate(args: dict):
            query = str((args or {}).get("query", "")).strip()
            if not query:
                return {"error": "no query"}
            out = await research_self.run(query, str((args or {}).get("session", "default")))
            return {
                "conclusion": out.get("conclusion", ""),
                "results": [
                    {"fn": r["fn"], "value": r.get("value"), "units": r.get("units", "")}
                    for r in out.get("results", [])
                ],
            }

        async def material_lookup(args: dict):
            material = str((args or {}).get("material", "")).strip()
            if not material:
                return {"error": "no material"}
            return rc.material_row(material)

        register(
            "calculate",
            "Run JARVIS's real R&D compute engine on a materials/chemistry/physics "
            "question (e.g. 'what diameter kevlar holds an 80 kg person', "
            "'molecular weight of caffeine', 'period of a 2 m pendulum'). Returns "
            "genuine computed numbers with the worked steps.",
            {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
            calculate,
        )
        register(
            "material_lookup",
            "Look up the real published properties of a material (tensile strength, "
            "density, Young's modulus, elongation) from the materials database.",
            {
                "type": "object",
                "properties": {"material": {"type": "string"}},
                "required": ["material"],
            },
            material_lookup,
        )
