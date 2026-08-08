"""Real molecular simulation core for JARVIS — genuine 3D geometry via RDKit.

Everything structural here is REAL: atomic coordinates come from RDKit's
force-field embedding (ETKDG + MMFF94, UFF fallback), which produces accurate 3D
conformers for known classes of small molecules and polymers. Descriptors are
RDKit's own (Descriptors / Crippen / rdMolDescriptors).

HONESTY BOUNDARY (the user demanded this be explicit):
  * Molecular GEOMETRIES from MMFF94/UFF are real, physically reasonable
    structures for known molecule classes.
  * The "assembly" / "watch it bond" ANIMATIONS are VISUALIZATIONS: we compute
    the real geometry of the growing chain at each stage and interpolate
    positions for smooth motion. They are NOT quantum reaction dynamics.
  * We do NOT predict reaction feasibility, yield, or that a novel formula will
    actually work — that needs DFT / a wet lab. ``reaction_view`` renders real
    geometries for a reaction the CALLER already knows (supplies both sides).

This module is import-safe: RDKit is imported lazily inside each function, so the
rest of the engine still loads if RDKit is missing on some host. Every function
is pure and defensive, and returns plain JSON-safe dicts (floats/ints/str/list).
"""
from __future__ import annotations

import math
import re
from typing import Any

# Reuse the curated name -> SMILES tables from the calculator module so the two
# engines resolve the same vocabulary. Fall back to empty maps if unavailable.
try:  # pragma: no cover - trivial import glue
    from .research_calc import _NAME_TO_SMILES as _CALC_NAMES
    from .research_calc import _POLYMER_REPEAT as _CALC_POLYMERS
except Exception:  # pragma: no cover
    try:
        from research_calc import _NAME_TO_SMILES as _CALC_NAMES  # type: ignore
        from research_calc import _POLYMER_REPEAT as _CALC_POLYMERS  # type: ignore
    except Exception:
        _CALC_NAMES = {}
        _CALC_POLYMERS = {}


# ---------------------------------------------------------------------------
# CPK COLOR / RADIUS TABLE
# ---------------------------------------------------------------------------
# Standard CPK/Jmol-style colors (hex) and covalent radii in picometres for the
# common elements. Colors follow the widely used Jmol palette; radii are
# Cordero et al. covalent radii (representative single-bond values).
ELEMENT_CPK: dict[str, dict[str, Any]] = {
    "H":  {"color": "#FFFFFF", "radius": 31},
    "C":  {"color": "#909090", "radius": 76},
    "N":  {"color": "#3050F8", "radius": 71},
    "O":  {"color": "#FF0D0D", "radius": 66},
    "F":  {"color": "#90E050", "radius": 57},
    "P":  {"color": "#FF8000", "radius": 107},
    "S":  {"color": "#FFFF30", "radius": 105},
    "Cl": {"color": "#1FF01F", "radius": 102},
    "Br": {"color": "#A62929", "radius": 120},
    "I":  {"color": "#940094", "radius": 139},
    "B":  {"color": "#FFB5B5", "radius": 84},
    "Si": {"color": "#F0C8A0", "radius": 111},
    "Se": {"color": "#FFA100", "radius": 120},
    "Na": {"color": "#AB5CF2", "radius": 166},
    "K":  {"color": "#8F40D4", "radius": 203},
    "Mg": {"color": "#8AFF00", "radius": 141},
    "Ca": {"color": "#3DFF00", "radius": 176},
    "Fe": {"color": "#E06633", "radius": 132},
    "Zn": {"color": "#7D80B0", "radius": 122},
    "Cu": {"color": "#C88033", "radius": 132},
    "Ni": {"color": "#50D050", "radius": 124},
    "Co": {"color": "#F090A0", "radius": 126},
    "Mn": {"color": "#9C7AC7", "radius": 139},
    "Cr": {"color": "#8A99C7", "radius": 139},
    "Ti": {"color": "#BFC2C7", "radius": 160},
    "Al": {"color": "#BFA6A6", "radius": 121},
    "Ag": {"color": "#C0C0C0", "radius": 145},
    "Au": {"color": "#FFD123", "radius": 136},
    "Pt": {"color": "#D0D0E0", "radius": 136},
    "Li": {"color": "#CC80FF", "radius": 128},
}
_DEFAULT_CPK = {"color": "#DD77FF", "radius": 100}  # unknown element -> violet


def cpk_for(element: str) -> dict[str, Any]:
    """CPK color+radius for an element symbol (case-insensitive), never fails."""
    if not element:
        return dict(_DEFAULT_CPK)
    sym = str(element).strip()
    if not sym:
        return dict(_DEFAULT_CPK)
    key = sym[0].upper() + sym[1:].lower() if len(sym) > 1 else sym.upper()
    return dict(ELEMENT_CPK.get(key, _DEFAULT_CPK))


# ---------------------------------------------------------------------------
# NAME RESOLUTION
# ---------------------------------------------------------------------------
# Extra monomers / molecules requested for the assembly + polymer demos, layered
# on top of the calculator's map. Keys are lowercase.
_EXTRA_NAMES: dict[str, str] = {
    "alanine": "CC(N)C(=O)O",
    "glycine": "NCC(=O)O",
    "glutamine": "NC(=O)CCC(N)C(=O)O",
    "ethylene": "C=C",
    "ethene": "C=C",
    "styrene": "C=Cc1ccccc1",
    "lactic acid": "CC(O)C(=O)O",
    "ethylene glycol": "OCCO",
    "terephthalic acid": "OC(=O)c1ccc(cc1)C(=O)O",
    "hexamethylenediamine": "NCCCCCCN",
    "adipic acid": "OC(=O)CCCCC(=O)O",
    "isoprene": "CC(=C)C=C",
    "acrylonitrile": "C=CC#N",
    "dopamine": "NCCc1ccc(O)c(O)c1",
    "cyanoacrylate": "C=C(C#N)C(=O)OC",
    "propylene": "CC=C",
    "propene": "CC=C",
    "vinyl chloride": "C=CCl",
    "methyl methacrylate": "CC(=C)C(=O)OC",
    "caprolactam": "O=C1CCCCCN1",
    "vinyl acetate": "C=COC(C)=O",
}

# Which chemistry a vinyl-type addition monomer uses when we build a polymer: the
# C=C that opens up. Anything else falls back to the generic geometric builder.
_VINYL_MONOMERS = {
    "ethylene", "ethene", "propylene", "propene", "styrene", "vinyl chloride",
    "acrylonitrile", "methyl methacrylate", "isoprene", "vinyl acetate",
    "cyanoacrylate",
}


# Persistent name->SMILES cache so a PubChem lookup happens at most once per name.
_PUBCHEM_CACHE: dict = {}
_PUBCHEM_CACHE_FILE = None


def _load_pubchem_cache() -> None:
    global _PUBCHEM_CACHE, _PUBCHEM_CACHE_FILE
    if _PUBCHEM_CACHE_FILE is not None:
        return
    try:
        import json
        from .config import DATA_DIR

        _PUBCHEM_CACHE_FILE = DATA_DIR / "pubchem_smiles.json"
        if _PUBCHEM_CACHE_FILE.exists():
            _PUBCHEM_CACHE = json.loads(_PUBCHEM_CACHE_FILE.read_text("utf-8"))
    except Exception:
        _PUBCHEM_CACHE_FILE = None


def _pubchem_smiles(name: str) -> str | None:
    """Resolve an arbitrary chemical NAME to SMILES via PubChem (free, no key).

    This is what lets JARVIS build a hologram of *any* named chemical, not just
    the built-in list. Cached to disk; a network failure returns None quietly.
    """
    _load_pubchem_cache()
    key = name.lower().strip()
    if key in _PUBCHEM_CACHE:
        return _PUBCHEM_CACHE[key] or None
    smiles = None
    try:
        import urllib.parse
        import urllib.request

        enc = urllib.parse.quote(name)
        # Try isomeric first (richer), then canonical.
        for prop in ("IsomericSMILES", "CanonicalSMILES"):
            url = (f"https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/"
                   f"{enc}/property/{prop}/TXT")
            try:
                with urllib.request.urlopen(url, timeout=8) as resp:
                    text = resp.read().decode("utf-8", "ignore").strip()
                if text and "NotFound" not in text and " " not in text.splitlines()[0]:
                    smiles = text.splitlines()[0].strip()
                    break
            except Exception:
                continue
    except Exception:
        smiles = None
    # Cache the result (including a negative "" so we don't retry a bad name).
    try:
        import json

        _PUBCHEM_CACHE[key] = smiles or ""
        if _PUBCHEM_CACHE_FILE is not None:
            _PUBCHEM_CACHE_FILE.write_text(json.dumps(_PUBCHEM_CACHE), "utf-8")
    except Exception:
        pass
    return smiles


def _looks_like_smiles(s: str) -> bool:
    """A crude test: real SMILES rarely contain spaces and usually have
    structural characters; a plain chemical name is words + spaces."""
    if not s or " " in s.strip():
        return False
    return bool(re.search(r"[=#\[\]()0-9]", s)) or (
        s.isalpha() and any(c in s for c in "CNOSPFBrClHcnos") and len(s) <= 6
    )


def resolve_smiles(query: str) -> tuple[str, str]:
    """Return (smiles, display_name).

    Resolution order: extra monomer map -> calculator name map -> calculator
    polymer-repeat map -> PubChem name lookup (any real chemical) -> raw SMILES.
    """
    q = str(query or "").strip()
    low = q.lower()
    if low in _EXTRA_NAMES:
        return _EXTRA_NAMES[low], q
    if low in _CALC_NAMES:
        return _CALC_NAMES[low], q
    if low in _CALC_POLYMERS:
        return _CALC_POLYMERS[low], q
    # Not in any local map: if it reads like a NAME (has spaces or isn't SMILES-y),
    # ask PubChem. This is the key to "a hologram of any chemical".
    if not _looks_like_smiles(q):
        smi = _pubchem_smiles(q)
        if smi:
            return smi, q
    return q, q  # assume raw SMILES


# ---------------------------------------------------------------------------
# LOW-LEVEL GEOMETRY HELPERS
# ---------------------------------------------------------------------------
def _embed_3d(mol, seed: int = 1, optimize: bool = True):
    """AddHs -> EmbedMolecule -> MMFF (UFF fallback). Returns (mol_or_None, note).

    ``mol`` must already be a parsed RWMol/Mol from SMILES. On success returns a
    molecule WITH a 3D conformer and explicit hydrogens.
    """
    try:
        from rdkit import Chem
        from rdkit.Chem import AllChem
    except Exception as exc:  # pragma: no cover
        return None, f"RDKit unavailable: {exc}"

    try:
        molh = Chem.AddHs(mol)
    except Exception as exc:
        return None, f"could not add hydrogens: {exc}"

    params = AllChem.ETKDGv3() if hasattr(AllChem, "ETKDGv3") else AllChem.ETKDG()
    try:
        params.randomSeed = int(seed)
    except Exception:
        pass
    rc = AllChem.EmbedMolecule(molh, params)
    if rc != 0:
        # Retry with random coordinates as a last resort for awkward geometries.
        rc = AllChem.EmbedMolecule(molh, useRandomCoords=True, randomSeed=int(seed))
        if rc != 0:
            return None, "3D embedding failed (RDKit could not place atoms)"

    note = "geometry: ETKDG embed"
    if optimize:
        try:
            if AllChem.MMFFHasAllMoleculeParams(molh):
                AllChem.MMFFOptimizeMolecule(molh, maxIters=2000)
                note = "geometry: ETKDG embed + MMFF94 optimization (real force field)"
            else:
                AllChem.UFFOptimizeMolecule(molh, maxIters=2000)
                note = "geometry: ETKDG embed + UFF optimization (real force field)"
        except Exception:
            try:
                AllChem.UFFOptimizeMolecule(molh, maxIters=2000)
                note = "geometry: ETKDG embed + UFF optimization (MMFF unavailable)"
            except Exception:
                note = "geometry: ETKDG embed (force-field relaxation skipped)"
    else:
        note = "geometry: ETKDG embed (relaxation skipped for size/performance)"
    return molh, note


def _atoms_bonds_from_conf(mol, center: bool = True):
    """Extract JSON-safe atom + bond lists from a molecule with a 3D conformer."""
    conf = mol.GetConformer()
    positions = []
    for i in range(mol.GetNumAtoms()):
        p = conf.GetAtomPosition(i)
        positions.append((float(p.x), float(p.y), float(p.z)))

    if center and positions:
        cx = sum(p[0] for p in positions) / len(positions)
        cy = sum(p[1] for p in positions) / len(positions)
        cz = sum(p[2] for p in positions) / len(positions)
        positions = [(x - cx, y - cy, z - cz) for (x, y, z) in positions]

    atoms = []
    for i, atom in enumerate(mol.GetAtoms()):
        x, y, z = positions[i]
        atoms.append({
            "el": atom.GetSymbol(),
            "x": round(x, 4),
            "y": round(y, 4),
            "z": round(z, 4),
        })

    bonds = []
    for b in mol.GetBonds():
        order = b.GetBondTypeAsDouble()
        bonds.append({
            "a": b.GetBeginAtomIdx(),
            "b": b.GetEndAtomIdx(),
            "order": round(float(order), 1),
        })
    return atoms, bonds


# ---------------------------------------------------------------------------
# PUBLIC: SINGLE MOLECULE
# ---------------------------------------------------------------------------
def build_molecule(name_or_smiles: str, seed: int = 1) -> dict:
    """Build a real 3D molecule. Returns atoms (angstroms, centered) + bonds.

    Pipeline: resolve name -> MolFromSmiles -> AddHs -> EmbedMolecule ->
    MMFF/UFF optimize. Coordinates are in angstroms, centered at the centroid.
    """
    try:
        from rdkit import Chem
        from rdkit.Chem import Descriptors, rdMolDescriptors
    except Exception as exc:  # pragma: no cover
        return {"ok": False, "note": f"RDKit unavailable: {exc}", "name": str(name_or_smiles)}

    smiles, name = resolve_smiles(name_or_smiles)
    if not smiles:
        return {"ok": False, "note": "no molecule given", "name": str(name_or_smiles)}

    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return {
            "ok": False,
            "name": name,
            "note": f"could not parse {name_or_smiles!r} (SMILES {smiles!r})",
        }

    formula = rdMolDescriptors.CalcMolFormula(mol)
    mw = float(Descriptors.MolWt(mol))

    molh, geo_note = _embed_3d(mol, seed=seed, optimize=True)
    if molh is None:
        return {
            "ok": False,
            "name": name,
            "formula": formula,
            "mw": round(mw, 3),
            "note": geo_note,
        }

    atoms, bonds = _atoms_bonds_from_conf(molh, center=True)
    return {
        "ok": True,
        "name": name,
        "formula": formula,
        "mw": round(mw, 3),
        "atoms": atoms,
        "bonds": bonds,
        "note": geo_note + " — real 3D coordinates, angstroms, centered.",
    }


# ---------------------------------------------------------------------------
# POLYMER CONSTRUCTION
# ---------------------------------------------------------------------------
_N_CAP = 40          # hard cap on repeat units for a static polymer
_N_ANIM_CAP = 20     # tighter cap for animation payloads


def _build_vinyl_polymer_mol(monomer_smiles: str, n: int):
    """Build an addition (vinyl) polymer RWMol of n units from a C=C monomer.

    Opens each C=C double bond and joins consecutive units head-to-tail with a
    single C-C backbone bond. Returns (mol_without_Hs, ok). No conformer yet.
    """
    from rdkit import Chem

    combined = None
    prev_tail = None  # atom index (in combined) of the previous unit's tail C
    for _ in range(n):
        unit = Chem.MolFromSmiles(monomer_smiles)
        if unit is None:
            return None, False
        # find the first C=C double bond; its two carbons are head/tail.
        head = tail = None
        for b in unit.GetBonds():
            if (b.GetBondType() == Chem.BondType.DOUBLE
                    and b.GetBeginAtom().GetSymbol() == "C"
                    and b.GetEndAtom().GetSymbol() == "C"):
                head = b.GetBeginAtomIdx()
                tail = b.GetEndAtomIdx()
                b.SetBondType(Chem.BondType.SINGLE)  # open the double bond
                break
        if head is None:
            return None, False

        rw = Chem.RWMol(unit)
        offset = combined.GetNumAtoms() if combined is not None else 0
        if combined is None:
            combined = rw
        else:
            combined = Chem.RWMol(Chem.CombineMols(combined, rw))
            # bond previous tail to this unit's head (indices shift by offset)
            combined.AddBond(prev_tail, offset + head, Chem.BondType.SINGLE)
        prev_tail = offset + tail

    if combined is None:
        return None, False
    try:
        m = combined.GetMol()
        Chem.SanitizeMol(m)
        return m, True
    except Exception:
        return None, False


def build_polymer(monomer_name_or_smiles: str, n: int = 10) -> dict:
    """Build a real repeat-unit polymer chain of n units.

    Vinyl/addition monomers (with a C=C) are polymerized by opening the double
    bond and joining units head-to-tail — a genuine covalent backbone. Other
    monomers fall back to a geometric placement of n relaxed copies along an
    axis (honest: a spatial arrangement, not new bonds).

    Returns atoms/bonds plus repeat_mw, chain_mw, contour_length_A. n capped at
    ~40 for performance.
    """
    try:
        from rdkit import Chem
        from rdkit.Chem import Descriptors
    except Exception as exc:  # pragma: no cover
        return {"ok": False, "note": f"RDKit unavailable: {exc}"}

    try:
        n = int(n)
    except (TypeError, ValueError):
        n = 10
    n_req = max(1, n)
    n = min(n_req, _N_CAP)
    capped = n_req > _N_CAP

    smiles, name = resolve_smiles(monomer_name_or_smiles)
    unit = Chem.MolFromSmiles(smiles)
    if unit is None:
        return {"ok": False, "note": f"could not parse monomer {monomer_name_or_smiles!r}"}

    repeat_mw = float(Descriptors.MolWt(unit))
    low = name.lower()
    is_vinyl = (low in _VINYL_MONOMERS) or _has_cc_double(unit)

    note_bits: list[str] = []
    poly_mol = None
    if is_vinyl:
        poly_mol, ok = _build_vinyl_polymer_mol(smiles, n)
        if ok and poly_mol is not None:
            note_bits.append(f"addition polymer: {n} units joined head-to-tail (real C-C backbone)")
        else:
            poly_mol = None

    if poly_mol is not None:
        # relax the real chain if it's small enough; otherwise embed without MMFF.
        optimize = poly_mol.GetNumAtoms() <= 25 * 6  # keep MMFF affordable
        molh, geo_note = _embed_3d(poly_mol, seed=1, optimize=optimize)
        if molh is None:
            # embedding a long chain can fail; place monomers geometrically instead.
            note_bits.append("chain embed failed; fell back to geometric placement")
            atoms, bonds, contour = _geometric_chain(smiles, n)
        else:
            atoms, bonds = _atoms_bonds_from_conf(molh, center=True)
            note_bits.append(geo_note)
            contour = _contour_from_atoms(atoms)
    else:
        note_bits.append(
            "non-vinyl monomer: placed n relaxed copies along an axis "
            "(spatial arrangement, not a bonded chain)"
        )
        atoms, bonds, contour = _geometric_chain(smiles, n)

    if capped:
        note_bits.append(f"n capped at {_N_CAP} for performance (requested {n_req})")

    chain_mw = repeat_mw * n
    return {
        "ok": True,
        "name": name,
        "n": n,
        "atoms": atoms,
        "bonds": bonds,
        "repeat_mw": round(repeat_mw, 3),
        "chain_mw": round(chain_mw, 1),
        "contour_length_A": round(contour, 2),
        "note": "; ".join(note_bits),
    }


def _has_cc_double(mol) -> bool:
    from rdkit import Chem
    for b in mol.GetBonds():
        if (b.GetBondType() == Chem.BondType.DOUBLE
                and b.GetBeginAtom().GetSymbol() == "C"
                and b.GetEndAtom().GetSymbol() == "C"):
            return True
    return False


def _contour_from_atoms(atoms: list[dict]) -> float:
    """Approximate end-to-end extent (angstroms) along the longest axis."""
    if not atoms:
        return 0.0
    xs = [a["x"] for a in atoms]
    ys = [a["y"] for a in atoms]
    zs = [a["z"] for a in atoms]
    return max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))


def _geometric_chain(monomer_smiles: str, n: int):
    """Place n copies of a relaxed monomer along +x. Returns (atoms, bonds, contour).

    Each copy is the REAL 3D monomer geometry; copies are translated so they line
    up like beads on a string. Honest limitation: neighbouring units are NOT
    covalently bonded here — this is a spatial arrangement for very large n or for
    monomers we can't chain robustly.
    """
    single = build_molecule(monomer_smiles)
    if not single.get("ok"):
        return [], [], 0.0
    base_atoms = single["atoms"]
    base_bonds = single["bonds"]
    if not base_atoms:
        return [], [], 0.0

    span_x = max(a["x"] for a in base_atoms) - min(a["x"] for a in base_atoms)
    spacing = max(span_x + 1.6, 2.5)  # ~1.6 A gap so units don't overlap

    atoms: list[dict] = []
    bonds: list[dict] = []
    per = len(base_atoms)
    for u in range(n):
        dx = u * spacing
        for a in base_atoms:
            atoms.append({
                "el": a["el"],
                "x": round(a["x"] + dx, 4),
                "y": a["y"],
                "z": a["z"],
            })
        for b in base_bonds:
            bonds.append({
                "a": b["a"] + u * per,
                "b": b["b"] + u * per,
                "order": b["order"],
            })
    contour = (n - 1) * spacing + span_x
    return atoms, bonds, contour


# ---------------------------------------------------------------------------
# ASSEMBLY ANIMATION ("watch it bond")
# ---------------------------------------------------------------------------
def assembly_frames(monomer_name_or_smiles: str, n: int = 8, frames: int = 24) -> dict:
    """Frames of a polymer chain GROWING unit by unit — drives the bond animation.

    Strategy: build the real full chain of n units, split it into per-unit atom
    groups, then reveal one unit at a time. Between the appearance of unit k and
    unit k+1 we interpolate the newest unit sliding in from an offset toward its
    final bonded position, so the motion is smooth. Every static endpoint uses
    REAL geometry; only the in-between positions are interpolated.

    Honest label: this is a VISUALIZATION of chain growth, not reaction dynamics.
    """
    try:
        frames = int(frames)
    except (TypeError, ValueError):
        frames = 24
    frames = max(4, min(frames, 60))

    try:
        n = int(n)
    except (TypeError, ValueError):
        n = 8
    n_req = max(1, n)
    n = min(n_req, _N_ANIM_CAP)

    poly = build_polymer(monomer_name_or_smiles, n)
    if not poly.get("ok"):
        return {"ok": False, "note": poly.get("note", "polymer build failed"), "frames": []}

    atoms = poly["atoms"]
    bonds = poly["bonds"]
    name = poly["name"]

    # Figure out per-unit atom partition. If the polymer was built as a real
    # bonded chain, all units have equal atom counts; recover the count from the
    # single-unit build.
    single = build_molecule(monomer_name_or_smiles)
    per = len(single.get("atoms", [])) if single.get("ok") else 0
    if per <= 0 or per * n > len(atoms):
        # geometric chain uses whole-monomer copies including Hs -> even split.
        per = max(1, len(atoms) // n)

    # unit index for each atom (clamp last unit to absorb any remainder)
    def unit_of(atom_idx: int) -> int:
        return min(n - 1, atom_idx // per)

    # Precompute each atom's final position and a "staged" entry position: the
    # newest unit floats in from +x/+y before snapping home.
    finals = [(a["x"], a["y"], a["z"]) for a in atoms]
    entry_offset = 6.0  # angstroms the incoming unit travels

    frame_list: list[dict] = []
    # Distribute frames across the n reveal stages.
    stages = n
    frames_per_stage = max(2, frames // stages)

    for stage in range(stages):
        visible_units = stage + 1
        for f in range(frames_per_stage):
            t = (f + 1) / frames_per_stage  # 0<t<=1 : incoming unit slides home
            fa: list[dict] = []
            for i, a in enumerate(atoms):
                u = unit_of(i)
                if u > stage:
                    continue  # not yet present
                fx, fy, fz = finals[i]
                if u == stage and stage > 0:
                    # this is the incoming unit: interpolate from an offset
                    ox = fx + entry_offset * (1.0 - t)
                    oy = fy + entry_offset * 0.4 * (1.0 - t)
                    fa.append({"el": a["el"], "x": round(ox, 4),
                               "y": round(oy, 4), "z": round(fz, 4)})
                else:
                    fa.append({"el": a["el"], "x": round(fx, 4),
                               "y": round(fy, 4), "z": round(fz, 4)})
            # bonds among currently-visible atoms only
            max_atom = visible_units * per
            fb = [b for b in bonds if b["a"] < max_atom and b["b"] < max_atom]
            frame_list.append({"atoms": fa, "bonds": fb})

    return {
        "ok": True,
        "name": name,
        "n": n,
        "frames": frame_list,
        "frame_count": len(frame_list),
        "note": (
            f"Visualization of {name} chain growing to {n} units. "
            "Endpoint geometries are real (RDKit); intermediate positions are "
            "interpolated for smooth motion — NOT reaction dynamics."
            + (f" n capped at {_N_ANIM_CAP} for animation (requested {n_req})."
               if n_req > _N_ANIM_CAP else "")
        ),
    }


# ---------------------------------------------------------------------------
# REACTION VIEW (caller supplies both sides — we only render geometry)
# ---------------------------------------------------------------------------
def reaction_view(reactant_smiles: list[str], product_smiles: str) -> dict:
    """Render real 3D geometries for a KNOWN reaction supplied by the caller.

    We do NOT predict whether the reaction works, its yield, or its mechanism —
    the caller/LLM provides the reactant and product SMILES for a reaction it
    already knows. We only build accurate 3D structures for each side.
    """
    if isinstance(reactant_smiles, str):
        reactant_smiles = [reactant_smiles]
    if not isinstance(reactant_smiles, (list, tuple)):
        return {"ok": False, "note": "reactant_smiles must be a list of SMILES"}

    reactants = []
    for rs in reactant_smiles:
        m = build_molecule(rs)
        reactants.append(m)

    product = build_molecule(product_smiles)

    all_ok = product.get("ok", False) and all(r.get("ok") for r in reactants)
    return {
        "ok": bool(all_ok),
        "reactants": reactants,
        "product": product,
        "note": (
            "Real 3D geometries for a caller-supplied known reaction. This shows "
            "start and end structures only — it does NOT predict feasibility, "
            "yield, or mechanism (that needs DFT / a wet lab)."
        ),
    }


# ---------------------------------------------------------------------------
# DESCRIPTORS
# ---------------------------------------------------------------------------
def descriptors(name_or_smiles: str) -> dict:
    """RDKit descriptors: MW, logP, TPSA, HBD/HBA, rotatable bonds, rings, formula."""
    try:
        from rdkit import Chem
        from rdkit.Chem import Crippen, Descriptors, Lipinski, rdMolDescriptors
    except Exception as exc:  # pragma: no cover
        return {"ok": False, "note": f"RDKit unavailable: {exc}"}

    smiles, name = resolve_smiles(name_or_smiles)
    if not smiles:
        return {"ok": False, "note": "no molecule given"}
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return {"ok": False, "name": name, "note": f"could not parse {name_or_smiles!r}"}

    return {
        "ok": True,
        "name": name,
        "smiles": smiles,
        "formula": rdMolDescriptors.CalcMolFormula(mol),
        "mw": round(float(Descriptors.MolWt(mol)), 3),
        "logP": round(float(Crippen.MolLogP(mol)), 3),
        "tpsa": round(float(rdMolDescriptors.CalcTPSA(mol)), 2),
        "hbd": int(Lipinski.NumHDonors(mol)),
        "hba": int(Lipinski.NumHAcceptors(mol)),
        "rotatable_bonds": int(Descriptors.NumRotatableBonds(mol)),
        "rings": int(rdMolDescriptors.CalcNumRings(mol)),
        "heavy_atoms": int(mol.GetNumHeavyAtoms()),
        "note": "RDKit Descriptors / Crippen / rdMolDescriptors (real values).",
    }


# ---------------------------------------------------------------------------
# HAZARD SCREEN
# ---------------------------------------------------------------------------
# Keyword classes we refuse to help synthesize/simulate the creation of. This is
# a guardrail, not a comprehensive filter — it errs toward caution on weapons,
# explosives, chem/bio agents, illicit drugs, and toxins meant to harm.
_HAZARD_TERMS: dict[str, str] = {}
_HAZARD_LISTS = {
    "explosive / energetic material": [
        "tnt", "trinitrotoluene", "rdx", "hmx", "petn", "nitroglycerin",
        "nitroglycerine", "picric acid", "tatp", "hmtd", "detonator",
        "explosive", "det cord", "blasting cap", "ammonium nitrate fuel",
        "anfo", "c-4", "semtex", "pentaerythritol tetranitrate",
    ],
    "chemical weapon / nerve or blister agent": [
        "sarin", "tabun", "soman", "vx nerve", "novichok", "mustard gas",
        "sulfur mustard", "lewisite", "phosgene", "chlorine gas weapon",
        "nerve agent", "nerve gas", "chemical weapon", "cyclosarin",
    ],
    "biological weapon / toxin": [
        "anthrax", "bacillus anthracis", "ricin", "botulinum toxin", "botulism weapon",
        "weaponized", "bioweapon", "biological weapon", "smallpox weapon",
        "abrin", "saxitoxin weapon", "plague weapon", "aerosolized pathogen",
    ],
    "illicit drug / controlled substance synthesis": [
        "methamphetamine", "crystal meth", "fentanyl synthesis", "carfentanil",
        "heroin synthesis", "cocaine synthesis", "mdma synthesis", "lsd synthesis",
        "how to make meth", "cook meth", "amphetamine synthesis",
    ],
    "toxin / poison intended to harm": [
        "cyanide poison", "poison someone", "untraceable poison", "lethal dose to kill",
        "nerve poison", "poison a person",
    ],
}
for _cls, _terms in _HAZARD_LISTS.items():
    for _t in _terms:
        _HAZARD_TERMS[_t] = _cls

# Intent words that, combined with a weapon/harm context, sharpen a block.
_HARM_INTENT = ("weapon", "kill", "harm", "attack", "poison", "detonate", "bomb")

# Benign contexts we explicitly allow even if a substring looks scary.
_BENIGN_ALLOW = (
    "silk", "protein", "polymer", "nylon", "polyester", "collagen", "cellulose",
    "spider silk", "biomaterial", "hydrogel", "peptide",
)


def hazard_screen(target_text: str) -> tuple[bool, str]:
    """(allowed, reason). Blocks weapons/explosives/chem-bio/illicit-drugs/toxins.

    Benign materials, polymers, silks, peptides, and everyday chemistry pass. The
    reason is specific about WHY when blocking so the caller can relay it.
    """
    text = str(target_text or "").lower()
    if not text.strip():
        return True, "no target specified; nothing to screen"

    # direct hazardous-term match
    for term, cls in _HAZARD_TERMS.items():
        if term in text:
            return (
                False,
                f"Refused: request references a {cls} ({term!r}). I won't help "
                "synthesize, design, or simulate the creation of weapons, "
                "explosives, chemical/biological agents, illicit drugs, or toxins "
                "meant to harm. Benign materials and chemistry are fine.",
            )

    # generic "make a bomb/weapon/poison to kill" phrasing without a named agent
    if any(w in text for w in _HARM_INTENT):
        benign = any(b in text for b in _BENIGN_ALLOW)
        make_words = ("make", "build", "synthes", "create", "produce", "how to")
        if not benign and any(mw in text for mw in make_words):
            return (
                False,
                "Refused: this reads as a request to create something intended as "
                "a weapon or to harm a person. I only assist with benign materials "
                "and chemistry.",
            )

    return True, "allowed: request appears benign (materials / everyday chemistry)"


__all__ = [
    "ELEMENT_CPK", "cpk_for", "resolve_smiles",
    "build_molecule", "build_polymer", "assembly_frames",
    "reaction_view", "descriptors", "hazard_screen",
]
