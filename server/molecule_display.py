"""Molecule display + element fusion (real RDKit geometry via molsim).

Two spoken capabilities:
  molecule.request {names:[...]}  -> show one or MORE real 3D structures at once
                                     (multiple molecules merged side-by-side into
                                     a single molsim.show scene — true multi-hologram)
  fuse.request     {names:[...]}  -> react the inputs, render the PRODUCT structure,
                                     and explain the real reaction.

Accuracy contract: geometries are RDKit force-field structures (real). Reactions
come from a curated table of established chemistry; anything outside it is passed
to the model with explicit honesty that it is a known-reaction lookup, not a
quantum feasibility prediction.
"""
from __future__ import annotations

import logging

from . import persona

log = logging.getLogger("jarvis.molecule")

# Common names/elements -> the species actually shown (diatomic elements etc.).
NAME_TO_SPECIES = {
    "hydrogen": "[H][H]", "oxygen": "O=O", "nitrogen": "N#N",
    "chlorine": "ClCl", "fluorine": "FF", "bromine": "BrBr", "iodine": "II",
    "water": "O", "ammonia": "N", "methane": "C", "carbon dioxide": "O=C=O",
    "carbon monoxide": "[C-]#[O+]", "ozone": "[O-][O+]=O",
    "hydrogen peroxide": "OO", "salt": "[Na+].[Cl-]", "sodium chloride": "[Na+].[Cl-]",
    "table salt": "[Na+].[Cl-]", "carbon": "[C]", "sodium": "[Na]",
    "hydrochloric acid": "Cl", "sulfuric acid": "OS(=O)(=O)O",
    "glucose": "OCC1OC(O)C(O)C(O)C1O", "ethanol": "CCO", "benzene": "c1ccccc1",
    "acetic acid": "CC(=O)O",
}

# Curated, established reactions (accuracy over coverage). Key = frozenset of
# input names. Value = product name/SMILES, balanced equation, honest note.
KNOWN_REACTIONS = {
    frozenset({"hydrogen", "oxygen"}): {
        "product": "water", "equation": "2 H2 + O2 -> 2 H2O",
        "note": "Combustion of hydrogen. Strongly exothermic, about 286 kilojoules "
                "per mole of water, releasing energy as heat.",
    },
    frozenset({"sodium", "chlorine"}): {
        "product": "sodium chloride", "equation": "2 Na + Cl2 -> 2 NaCl",
        "note": "Formation of table salt. Vigorously exothermic; sodium gives up an "
                "electron to chlorine, forming an ionic crystal.",
    },
    frozenset({"hydrogen", "nitrogen"}): {
        "product": "ammonia", "equation": "N2 + 3 H2 -> 2 NH3",
        "note": "The Haber-Bosch process. Needs high pressure, roughly 200 atmospheres, "
                "400 to 500 degrees Celsius, and an iron catalyst.",
    },
    frozenset({"carbon", "oxygen"}): {
        "product": "carbon dioxide", "equation": "C + O2 -> CO2",
        "note": "Complete combustion of carbon. Exothermic, about 393 kilojoules per mole.",
    },
    frozenset({"hydrogen", "chlorine"}): {
        "product": "hydrochloric acid", "equation": "H2 + Cl2 -> 2 HCl",
        "note": "Forms hydrogen chloride gas, explosively fast in light.",
    },
    frozenset({"carbon monoxide", "oxygen"}): {
        "product": "carbon dioxide", "equation": "2 CO + O2 -> 2 CO2",
        "note": "Oxidation of carbon monoxide to carbon dioxide.",
    },
}


class MoleculeDisplay:
    def __init__(self, memory, router, bus) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus
        bus.subscribe("molecule.request", self.on_show)
        bus.subscribe("fuse.request", self.on_fuse)

    # -------------------------------------------------------------- show N mols
    async def on_show(self, topic, data) -> None:
        names = _names(data)
        if not names:
            return
        # `quiet` projections are SCENERY for an answer that is about to be
        # spoken — the structure a chemistry question gets put up beside it.
        # Announcing those talks over the answer they exist to support, and an
        # apology for a name that would not resolve is worse still: the turn
        # simply carries on without a visual.
        quiet = bool((data or {}).get("quiet")) if isinstance(data, dict) else False
        try:
            scene, shown = self._build_scene(names)
            if not scene["atoms"]:
                if not quiet:
                    await self._say("I couldn't build a structure for that, sir.")
                return
            await self.bus.publish("molsim.show", scene)
            if quiet:
                return
            if len(shown) == 1:
                await self._say(f"Here is the molecular structure of {shown[0]}, sir.")
            else:
                await self._say(
                    f"Projecting {_join(shown)}, sir. Each structure is real, "
                    "force-field optimized geometry.")
        except Exception:
            log.exception("molecule.request failed")
            if not quiet:
                await self._say("I ran into a fault building that structure, sir.")

    def _build_scene(self, names: list[str]) -> tuple[dict, list[str]]:
        """Merge N molecules into ONE molsim.show payload, offset along x."""
        from . import molsim

        mols = []
        shown = []
        for name in names:
            spec = NAME_TO_SPECIES.get(name.lower(), name)
            m = molsim.build_molecule(spec)
            if m.get("ok") and m.get("atoms"):
                mols.append(m)
                shown.append(name)
        if not mols:
            return {"atoms": [], "bonds": []}, []

        # Lay them in a centered row; gap scales with each molecule's width.
        merged_atoms: list[dict] = []
        merged_bonds: list[dict] = []
        widths = [_span_x(m["atoms"]) for m in mols]
        gap = 3.0
        total = sum(widths) + gap * (len(mols) - 1)
        cursor = -total / 2
        for m, w in zip(mols, widths):
            offset = cursor + w / 2 - _center_x(m["atoms"])
            base = len(merged_atoms)
            for a in m["atoms"]:
                merged_atoms.append({"el": a["el"], "x": a["x"] + offset,
                                     "y": a["y"], "z": a["z"]})
            for b in m["bonds"]:
                merged_bonds.append({"a": b["a"] + base, "b": b["b"] + base,
                                     "order": b.get("order", 1)})
            cursor += w + gap
        label = " + ".join(m.get("formula") or s for m, s in zip(mols, shown))
        return ({"atoms": merged_atoms, "bonds": merged_bonds,
                 "label": label, "animate": "vibrate"}, shown)

    # -------------------------------------------------------------- fuse / react
    async def on_fuse(self, topic, data) -> None:
        names = _names(data)
        if len(names) < 2:
            await self._say("Give me two or more things to combine, sir.")
            return
        try:
            from . import molsim

            allowed, reason = molsim.hazard_screen("react " + " ".join(names))
            if not allowed:
                await self._say(f"I can't simulate that reaction, sir. {reason}")
                return

            rxn = self._lookup_reaction(names)
            if rxn is None:
                rxn = await self._model_reaction(names)
            if rxn is None:
                await self._say(
                    f"I don't have an established reaction between {_join(names)}, sir. "
                    "I won't guess at one — that would need real chemistry to verify.")
                return

            product = rxn["product"]
            spec = NAME_TO_SPECIES.get(product.lower(), product)
            pm = molsim.build_molecule(spec)
            if pm.get("ok") and pm.get("atoms"):
                await self.bus.publish("molsim.show", {
                    "atoms": pm["atoms"], "bonds": pm["bonds"],
                    "label": pm.get("formula") or product,
                    "animate": "assemble",
                })
            spoken = (f"Combining {_join(names)}, sir. {rxn['equation']}. "
                      f"The product is {product}. {rxn['note']}")
            await self._say(spoken)
            # Worked page on the whiteboard.
            await self._draw_reaction(names, rxn, product)
        except Exception:
            log.exception("fuse.request failed")
            await self._say("I hit a fault running that reaction, sir.")

    def _lookup_reaction(self, names: list[str]) -> dict | None:
        key = frozenset(n.lower() for n in names)
        return KNOWN_REACTIONS.get(key)

    async def _model_reaction(self, names: list[str]) -> dict | None:
        """Ask the model for a KNOWN reaction product — strict, honest, no guessing."""
        if not self.router:
            return None
        prompt = (
            "You are a chemistry reference. Given these reactants, return ONLY a "
            "JSON object for a WELL-ESTABLISHED reaction between them, or the exact "
            'text NONE if there is no standard reaction. JSON form: '
            '{"product":"<common name>","equation":"<balanced, plain text>",'
            '"note":"<one sentence: conditions and whether exothermic>"}. '
            f"Reactants: {', '.join(names)}."
        )
        try:
            text, _ = await self.router.generate(
                [{"role": "user", "content": prompt}], path="deep")
        except Exception:
            return None
        if "none" in text.strip().lower()[:8]:
            return None
        import json
        import re
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            return None
        try:
            obj = json.loads(m.group(0))
            if obj.get("product") and obj.get("equation"):
                obj.setdefault("note", "")
                obj["note"] = (obj["note"] + " (Established-reaction lookup; verify "
                               "conditions before any real attempt.)").strip()
                return obj
        except (json.JSONDecodeError, TypeError):
            return None
        return None

    async def _draw_reaction(self, names, rxn, product) -> None:
        ops = [
            {"op": "clear"},
            {"op": "title", "text": "REACTION"},
            {"op": "section", "x": 8, "y": 20, "text": "REACTANTS"},
            {"op": "text", "x": 10, "y": 30, "text": _join(names)},
            {"op": "section", "x": 8, "y": 44, "text": "EQUATION"},
            {"op": "text", "x": 10, "y": 54, "text": rxn["equation"], "size": 5},
            {"op": "section", "x": 8, "y": 68, "text": "PRODUCT"},
            {"op": "concept", "x": 10, "y": 78, "w": 80, "term": product,
             "def": rxn.get("note", "")},
        ]
        await self.bus.publish("whiteboard.draw", {"ops": ops})

    # ---------------------------------------------------------------- helpers
    async def _say(self, text: str) -> None:
        if self.memory:
            self.memory.add_message("assistant", text, "default")
        await self.bus.publish(
            "chat.reply", {"text": text, "speak": True, "tier": "molecule"})


def _names(data) -> list[str]:
    if not isinstance(data, dict):
        return []
    ns = data.get("names")
    if isinstance(ns, str):
        ns = [ns]
    return [str(n).strip() for n in (ns or []) if str(n).strip()][:6]


def _join(items: list[str]) -> str:
    items = list(items)
    if len(items) <= 1:
        return items[0] if items else ""
    return ", ".join(items[:-1]) + " and " + items[-1]


def _span_x(atoms) -> float:
    xs = [a["x"] for a in atoms]
    return (max(xs) - min(xs)) if xs else 1.0


def _center_x(atoms) -> float:
    xs = [a["x"] for a in atoms]
    return (max(xs) + min(xs)) / 2 if xs else 0.0
