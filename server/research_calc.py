"""Real R&D calculators — the compute core behind JARVIS's research engine.

Every function here is a pure function that returns a plain dict of the form::

    {"value": <primary result>, "units": <str>, "steps": [<str>, ...], "inputs": {...}}

(some return richer nested structures, but always with a ``steps`` list so the
whiteboard can show the work). The numbers are genuine: materials properties are
real published values, the mechanics use F = sigma * A and Hooke's law, the
chemistry uses RDKit descriptors, and the physics integrates the actual ODEs with
scipy. Nothing here fabricates a result — where a real method is not available
(no DFT, no first-principles tensile prediction), the steps say so plainly.

This module is import-safe: RDKit / scipy are imported lazily inside the
functions that need them, so the rest of the engine still loads if a scientific
library is missing on some host.
"""
from __future__ import annotations

import ast
import math
import operator
from typing import Any

# ---------------------------------------------------------------------------
# MATERIALS DATABASE
# ---------------------------------------------------------------------------
# Real, published engineering values. Fibers vary batch-to-batch; these are
# representative mid-range figures from materials handbooks and the primary
# literature. Units are SI: stress and modulus in pascals, density in kg/m^3,
# elongation at break in percent. "note" gives an honest one-line caveat.
#
# Sources (representative): spider dragline — Gosline et al. 1999 / Agnarsson
# 2010; Kevlar-49 & UHMWPE (Dyneema SK75) — DuPont / DSM datasheets; carbon
# fiber (T300/T700 class) & CNT fiber — Behabtu et al. Science 2013; graphene
# — Lee et al. Science 2008 (intrinsic sheet strength); steel music wire,
# Ti-6Al-4V, Al 7075, nylon-66, PLA, PET, collagen — standard handbooks.

MATERIALS_DB: dict[str, dict[str, Any]] = {
    "spider_dragline": {
        "name": "Spider dragline silk (Nephila)",
        "tensile_strength_Pa": 1.1e9,
        "density_kgm3": 1300.0,
        "youngs_modulus_Pa": 10.0e9,
        "elongation_pct": 27.0,
        "note": "Natural dragline; toughness is exceptional, stiffness modest.",
    },
    "spider_silk": {
        "name": "Spider silk (generic orb-web)",
        "tensile_strength_Pa": 1.0e9,
        "density_kgm3": 1300.0,
        "youngs_modulus_Pa": 8.0e9,
        "elongation_pct": 30.0,
        "note": "Generic web silk; properties vary widely by species and gland.",
    },
    "recombinant_silk": {
        "name": "Recombinant spider silk (spun fiber)",
        "tensile_strength_Pa": 0.5e9,
        "density_kgm3": 1300.0,
        "youngs_modulus_Pa": 8.0e9,
        "elongation_pct": 15.0,
        "note": "Bioengineered; typically weaker than natural silk to date.",
    },
    "kevlar49": {
        "name": "Kevlar-49 (aramid)",
        "tensile_strength_Pa": 3.6e9,
        "density_kgm3": 1440.0,
        "youngs_modulus_Pa": 112.0e9,
        "elongation_pct": 2.4,
        "note": "Para-aramid fiber; high strength, low stretch.",
    },
    "dyneema": {
        "name": "Dyneema / UHMWPE (SK75)",
        "tensile_strength_Pa": 3.5e9,
        "density_kgm3": 970.0,
        "youngs_modulus_Pa": 110.0e9,
        "elongation_pct": 3.5,
        "note": "Ultra-high-molecular-weight polyethylene; floats, creeps under sustained load.",
    },
    "carbon_fiber": {
        "name": "Carbon fiber (T700 class)",
        "tensile_strength_Pa": 4.9e9,
        "density_kgm3": 1800.0,
        "youngs_modulus_Pa": 230.0e9,
        "elongation_pct": 2.1,
        "note": "PAN-based fiber; stiff and strong but brittle in tension.",
    },
    "cnt_fiber": {
        "name": "Carbon-nanotube fiber",
        "tensile_strength_Pa": 3.0e9,
        "density_kgm3": 1300.0,
        "youngs_modulus_Pa": 120.0e9,
        "elongation_pct": 3.0,
        "note": "Best spun CNT fibers (Behabtu 2013); lab-scale, not commodity.",
    },
    "graphene_sheet": {
        "name": "Graphene (intrinsic monolayer)",
        "tensile_strength_Pa": 130.0e9,
        "density_kgm3": 2267.0,
        "youngs_modulus_Pa": 1.0e12,
        "elongation_pct": 25.0,
        "note": "Intrinsic pristine-sheet strength (Lee 2008); NOT achievable as a macroscopic rope.",
    },
    "nylon66": {
        "name": "Nylon-6,6 fiber",
        "tensile_strength_Pa": 0.8e9,
        "density_kgm3": 1140.0,
        "youngs_modulus_Pa": 3.0e9,
        "elongation_pct": 20.0,
        "note": "Common engineering polymer fiber; tough and ductile.",
    },
    "pet": {
        "name": "PET (polyester) fiber",
        "tensile_strength_Pa": 0.9e9,
        "density_kgm3": 1380.0,
        "youngs_modulus_Pa": 4.0e9,
        "elongation_pct": 15.0,
        "note": "Polyethylene terephthalate; strong, cheap, low creep.",
    },
    # --- household / DIY materials (the "CVS recipe" side of the lab) --------
    "pva_slime": {
        "name": "PVA glue web fluid (borax cross-linked, wet gel)",
        "tensile_strength_Pa": 0.15e6,   # ~150 kPa — a soft hydrogel
        "density_kgm3": 1100.0,
        "youngs_modulus_Pa": 0.05e6,
        "elongation_pct": 600.0,
        "note": "The store-bought glue + borax recipe in its wet state. Hugely "
                "stretchy but weak: holds grams, not kilograms.",
    },
    "pva_fiber": {
        "name": "PVA fiber (glue web fluid, drawn and dried)",
        "tensile_strength_Pa": 1.2e9,
        "density_kgm3": 1300.0,
        "youngs_modulus_Pa": 25e9,
        "elongation_pct": 7.0,
        "note": "The same PVA polymer after being drawn into a fiber and dried — "
                "molecular alignment makes it thousands of times stronger.",
    },
    "pla": {
        "name": "PLA (polylactic acid)",
        "tensile_strength_Pa": 0.05e9,
        "density_kgm3": 1250.0,
        "youngs_modulus_Pa": 3.5e9,
        "elongation_pct": 6.0,
        "note": "Bioplastic; stiff but brittle, low ultimate strength.",
    },
    "collagen": {
        "name": "Collagen fiber (type I)",
        "tensile_strength_Pa": 0.12e9,
        "density_kgm3": 1340.0,
        "youngs_modulus_Pa": 1.0e9,
        "elongation_pct": 13.0,
        "note": "Structural protein of tendon; hydration-dependent.",
    },
    "steel_wire": {
        "name": "High-carbon steel music wire",
        "tensile_strength_Pa": 2.2e9,
        "density_kgm3": 7850.0,
        "youngs_modulus_Pa": 210.0e9,
        "elongation_pct": 2.0,
        "note": "Cold-drawn piano wire; strongest common steel form.",
    },
    "steel_mild": {
        "name": "Mild structural steel (A36)",
        "tensile_strength_Pa": 0.45e9,
        "density_kgm3": 7850.0,
        "youngs_modulus_Pa": 200.0e9,
        "elongation_pct": 20.0,
        "note": "Ultimate strength; yield is ~250 MPa. Ductile.",
    },
    "titanium": {
        "name": "Titanium alloy (Ti-6Al-4V)",
        "tensile_strength_Pa": 0.95e9,
        "density_kgm3": 4430.0,
        "youngs_modulus_Pa": 114.0e9,
        "elongation_pct": 14.0,
        "note": "Aerospace workhorse; excellent strength-to-weight.",
    },
    "aluminum": {
        "name": "Aluminum alloy (7075-T6)",
        "tensile_strength_Pa": 0.57e9,
        "density_kgm3": 2810.0,
        "youngs_modulus_Pa": 71.7e9,
        "elongation_pct": 11.0,
        "note": "High-strength aircraft aluminum.",
    },
    "aramid_general": {
        "name": "Aramid (Twaron/general)",
        "tensile_strength_Pa": 3.2e9,
        "density_kgm3": 1440.0,
        "youngs_modulus_Pa": 100.0e9,
        "elongation_pct": 3.3,
        "note": "General para-aramid; close to Kevlar-49.",
    },
    "zylon": {
        "name": "Zylon (PBO fiber)",
        "tensile_strength_Pa": 5.8e9,
        "density_kgm3": 1560.0,
        "youngs_modulus_Pa": 270.0e9,
        "elongation_pct": 2.5,
        "note": "Highest-strength commercial polymer fiber; UV-sensitive.",
    },
    "vectran": {
        "name": "Vectran (LCP fiber)",
        "tensile_strength_Pa": 3.2e9,
        "density_kgm3": 1400.0,
        "youngs_modulus_Pa": 75.0e9,
        "elongation_pct": 3.8,
        "note": "Liquid-crystal polymer; low creep, used in spacecraft airbags.",
    },
    "s_glass": {
        "name": "S-glass fiber",
        "tensile_strength_Pa": 4.7e9,
        "density_kgm3": 2480.0,
        "youngs_modulus_Pa": 86.0e9,
        "elongation_pct": 5.4,
        "note": "High-strength glass fiber; heavy for its strength.",
    },
    "e_glass": {
        "name": "E-glass fiber",
        "tensile_strength_Pa": 3.4e9,
        "density_kgm3": 2580.0,
        "youngs_modulus_Pa": 72.0e9,
        "elongation_pct": 4.8,
        "note": "Common structural glass fiber.",
    },
    "basalt_fiber": {
        "name": "Basalt fiber",
        "tensile_strength_Pa": 4.0e9,
        "density_kgm3": 2650.0,
        "youngs_modulus_Pa": 89.0e9,
        "elongation_pct": 3.1,
        "note": "Volcanic-rock fiber; glass-like, higher temperature range.",
    },
    "boron_fiber": {
        "name": "Boron fiber",
        "tensile_strength_Pa": 3.6e9,
        "density_kgm3": 2570.0,
        "youngs_modulus_Pa": 400.0e9,
        "elongation_pct": 0.9,
        "note": "Extremely stiff; specialty aerospace composites.",
    },
    "silk_worm": {
        "name": "Silkworm silk (Bombyx mori)",
        "tensile_strength_Pa": 0.6e9,
        "density_kgm3": 1300.0,
        "youngs_modulus_Pa": 7.0e9,
        "elongation_pct": 18.0,
        "note": "Cultivated silk; weaker than spider dragline.",
    },
    "hemp_fiber": {
        "name": "Hemp bast fiber",
        "tensile_strength_Pa": 0.9e9,
        "density_kgm3": 1480.0,
        "youngs_modulus_Pa": 70.0e9,
        "elongation_pct": 1.6,
        "note": "Natural cellulose fiber; strong but stiff and brittle.",
    },
    "copper_wire": {
        "name": "Copper wire (annealed)",
        "tensile_strength_Pa": 0.22e9,
        "density_kgm3": 8960.0,
        "youngs_modulus_Pa": 117.0e9,
        "elongation_pct": 30.0,
        "note": "Electrical conductor; weak and heavy structurally.",
    },
}

# Friendly aliases so lookups by common name resolve to a DB key.
_MATERIAL_ALIASES: dict[str, str] = {
    "kevlar": "kevlar49",
    "kevlar 49": "kevlar49",
    "kevlar-49": "kevlar49",
    "uhmwpe": "dyneema",
    "spectra": "dyneema",
    "dragline": "spider_dragline",
    "spider": "spider_dragline",
    "spider silk": "spider_silk",
    "carbon": "carbon_fiber",
    "carbonfiber": "carbon_fiber",
    "cnt": "cnt_fiber",
    "nanotube": "cnt_fiber",
    "graphene": "graphene_sheet",
    "nylon": "nylon66",
    "polyester": "pet",
    "steel": "steel_wire",
    "mild steel": "steel_mild",
    "piano wire": "steel_wire",
    "music wire": "steel_wire",
    "ti": "titanium",
    "ti-6al-4v": "titanium",
    "al": "aluminum",
    "aluminium": "aluminum",
    "pbo": "zylon",
    "lcp": "vectran",
    "glass": "e_glass",
    "fiberglass": "e_glass",
    "silkworm": "silk_worm",
    "hemp": "hemp_fiber",
    "copper": "copper_wire",
}

G = 9.80665  # standard gravity, m/s^2


def resolve_material(key: str) -> str | None:
    """Map a user-supplied material name to a MATERIALS_DB key, or None."""
    if not key:
        return None
    k = str(key).strip().lower().replace(" ", "_")
    if k in MATERIALS_DB:
        return k
    raw = str(key).strip().lower()
    if raw in _MATERIAL_ALIASES:
        return _MATERIAL_ALIASES[raw]
    if k in _MATERIAL_ALIASES:
        return _MATERIAL_ALIASES[k]
    # loose contains-match on names / keys
    for mk, m in MATERIALS_DB.items():
        if raw and (raw in mk or raw in m["name"].lower()):
            return mk
    return None


def material_row(key: str) -> dict:
    """Return the DB row for a material (resolving aliases), or an error dict."""
    mk = resolve_material(key)
    if mk is None:
        return {
            "error": f"unknown material: {key!r}",
            "known": sorted(MATERIALS_DB.keys()),
        }
    row = dict(MATERIALS_DB[mk])
    row["key"] = mk
    row["tensile_strength_MPa"] = round(row["tensile_strength_Pa"] / 1e6, 1)
    row["youngs_modulus_GPa"] = round(row["youngs_modulus_Pa"] / 1e9, 1)
    return row


# ---------------------------------------------------------------------------
# small numeric helpers
# ---------------------------------------------------------------------------
def _f(v, fb: float = 0.0) -> float:
    try:
        x = float(v)
        return x if math.isfinite(x) else fb
    except (TypeError, ValueError):
        return fb


def _area_from_diameter_m(d_mm: float) -> float:
    r = (d_mm / 1000.0) / 2.0
    return math.pi * r * r


def _diameter_mm_from_area(area_m2: float) -> float:
    if area_m2 <= 0:
        return 0.0
    r = math.sqrt(area_m2 / math.pi)
    return r * 2.0 * 1000.0


# ---------------------------------------------------------------------------
# MATERIALS / MECHANICS
# ---------------------------------------------------------------------------
def load_case(mass_kg: float, dynamic_factor: float = 6.0, safety: float = 2.0) -> dict:
    """Turn a supported mass into a design load, with dynamic + safety factors.

    Static weight W = m*g. A swinging / shock load multiplies that by a dynamic
    factor (a person swinging on a line can briefly pull several g). The safety
    factor is an additional design margin on top.
    """
    mass_kg = max(0.0, _f(mass_kg))
    dynamic_factor = max(1.0, _f(dynamic_factor, 6.0))
    safety = max(1.0, _f(safety, 2.0))
    static_N = mass_kg * G
    dynamic_N = static_N * dynamic_factor
    design_N = dynamic_N * safety
    steps = [
        f"Static weight W = m*g = {mass_kg:.1f} kg * {G:.3f} m/s^2 = {static_N:,.0f} N",
        f"Dynamic load = W * dynamic_factor({dynamic_factor:g}) = {dynamic_N:,.0f} N "
        "(swinging / shock multiplies the static weight)",
        f"Design load = dynamic * safety({safety:g}) = {design_N:,.0f} N",
    ]
    return {
        "value": round(design_N, 1),
        "units": "N",
        "steps": steps,
        "inputs": {"mass_kg": mass_kg, "dynamic_factor": dynamic_factor, "safety": safety},
        "static_N": round(static_N, 1),
        "dynamic_N": round(dynamic_N, 1),
        "design_N": round(design_N, 1),
    }


def strand_sizing(load_N: float, material_key: str, diameter_mm: float | None = None) -> dict:
    """Size a single strand of one material for a given load.

    Uses F = sigma * A. Required cross-section A = F / sigma_ultimate, then the
    strand diameter that provides it. If a real diameter is supplied, also
    reports the factor of safety that diameter gives against ultimate strength.
    """
    mk = resolve_material(material_key)
    if mk is None:
        return {"error": f"unknown material: {material_key!r}", "steps": [], "units": ""}
    m = MATERIALS_DB[mk]
    sigma = m["tensile_strength_Pa"]
    rho = m["density_kgm3"]
    load_N = max(0.0, _f(load_N))

    area_req = load_N / sigma if sigma > 0 else 0.0
    d_req_mm = _diameter_mm_from_area(area_req)
    linear_density_gm = rho * area_req * 1000.0  # kg/m -> g/m

    steps = [
        f"Material: {m['name']} — ultimate tensile {sigma/1e6:,.0f} MPa, density {rho:,.0f} kg/m^3",
        f"Required area A = F / sigma = {load_N:,.0f} N / {sigma:.3e} Pa = {area_req:.3e} m^2",
        f"Strand diameter d = 2*sqrt(A/pi) = {d_req_mm:.3f} mm (solid round strand at the breaking limit)",
        f"Linear density = rho * A = {linear_density_gm:.3f} g/m",
    ]

    out: dict[str, Any] = {
        "value": round(d_req_mm, 3),
        "units": "mm (diameter at ultimate)",
        "steps": steps,
        "inputs": {"load_N": round(load_N, 1), "material": mk},
        "material": m["name"],
        "required_area_m2": area_req,
        "diameter_mm_at_ultimate": round(d_req_mm, 3),
        "linear_density_gm": round(linear_density_gm, 4),
    }

    # If a chosen working diameter is given, report the factor of safety.
    if diameter_mm is not None:
        d = max(1e-6, _f(diameter_mm))
        area = _area_from_diameter_m(d)
        breaking_N = sigma * area
        fos = breaking_N / load_N if load_N > 0 else float("inf")
        steps.append(
            f"At chosen d = {d:.2f} mm: area = {area:.3e} m^2, breaking force = sigma*A = "
            f"{breaking_N:,.0f} N, factor of safety = {fos:.2f}x"
        )
        out["chosen_diameter_mm"] = round(d, 3)
        out["breaking_force_N"] = round(breaking_N, 1)
        out["factor_of_safety"] = round(fos, 2)
    return out


def compare_materials(load_N: float, keys: list[str] | None = None, length_m: float = 1.0) -> dict:
    """Table across the DB: strand diameter, mass/m, stretch, verdict for a load."""
    load_N = max(0.0, _f(load_N))
    length_m = max(0.0, _f(length_m, 1.0))
    if keys:
        resolved = [resolve_material(k) for k in keys]
        use = [k for k in resolved if k]
    else:
        use = list(MATERIALS_DB.keys())

    rows: list[dict] = []
    for mk in use:
        m = MATERIALS_DB[mk]
        sigma = m["tensile_strength_Pa"]
        rho = m["density_kgm3"]
        E = m["youngs_modulus_Pa"]
        area = load_N / sigma if sigma > 0 else 0.0
        d_mm = _diameter_mm_from_area(area)
        mass_per_m_g = rho * area * 1000.0
        # elastic stretch of a strand exactly sized to ultimate (strain = sigma/E)
        strain = sigma / E if E > 0 else 0.0
        stretch_mm = strain * length_m * 1000.0
        specific_strength = sigma / (rho * G)  # breaking length proxy (m)
        rows.append(
            {
                "key": mk,
                "name": m["name"],
                "diameter_mm": round(d_mm, 3),
                "mass_per_m_g": round(mass_per_m_g, 3),
                "stretch_mm": round(stretch_mm, 2),
                "tensile_MPa": round(sigma / 1e6, 0),
                "specific_strength_km": round(specific_strength / 1000.0, 1),
            }
        )
    rows.sort(key=lambda r: r["diameter_mm"] if r["diameter_mm"] > 0 else 1e9)
    best = rows[0] if rows else None
    lightest = min(rows, key=lambda r: r["mass_per_m_g"]) if rows else None

    steps = [
        f"For a load of {load_N:,.0f} N, sized each material to its ultimate strength (F = sigma*A).",
        "Diameter = strand needed at the breaking limit; mass/m and elastic stretch follow.",
    ]
    if best:
        steps.append(
            f"Thinnest strand: {best['name']} at {best['diameter_mm']} mm diameter."
        )
    if lightest and lightest is not best:
        steps.append(
            f"Lightest strand: {lightest['name']} at {lightest['mass_per_m_g']} g/m."
        )
    return {
        "value": rows,
        "units": "table",
        "steps": steps,
        "inputs": {"load_N": round(load_N, 1), "length_m": length_m},
        "best_diameter": best,
        "lightest": lightest,
    }


def cable_stretch(load_N: float, material_key: str, length_m: float, diameter_mm: float) -> dict:
    """Elastic elongation of a strand under load via Young's modulus.

    strain = stress/E = (F/A)/E ; elongation = strain * length. Reports whether
    the stress stays under the material's ultimate strength.
    """
    mk = resolve_material(material_key)
    if mk is None:
        return {"error": f"unknown material: {material_key!r}", "steps": [], "units": ""}
    m = MATERIALS_DB[mk]
    E = m["youngs_modulus_Pa"]
    sigma_ult = m["tensile_strength_Pa"]
    load_N = max(0.0, _f(load_N))
    length_m = max(0.0, _f(length_m))
    d = max(1e-6, _f(diameter_mm))

    area = _area_from_diameter_m(d)
    stress = load_N / area if area > 0 else 0.0
    strain = stress / E if E > 0 else 0.0
    elong_m = strain * length_m
    over = stress > sigma_ult

    steps = [
        f"Material: {m['name']} — E = {E/1e9:.1f} GPa, ultimate {sigma_ult/1e6:,.0f} MPa",
        f"Area A = pi*(d/2)^2 = {area:.3e} m^2 at d = {d:.2f} mm",
        f"Stress = F/A = {load_N:,.0f} / {area:.3e} = {stress/1e6:,.1f} MPa",
        f"Strain = stress/E = {strain*100:.3f}%",
        f"Elongation = strain * length = {elong_m*1000:.2f} mm over {length_m:.2f} m",
    ]
    if over:
        steps.append(
            f"WARNING: stress {stress/1e6:,.0f} MPa EXCEEDS ultimate "
            f"{sigma_ult/1e6:,.0f} MPa — this strand would break."
        )
    return {
        "value": round(elong_m * 1000, 3),
        "units": "mm elongation",
        "steps": steps,
        "inputs": {
            "load_N": round(load_N, 1),
            "material": mk,
            "length_m": length_m,
            "diameter_mm": round(d, 3),
        },
        "stress_MPa": round(stress / 1e6, 2),
        "strain_pct": round(strain * 100, 4),
        "exceeds_ultimate": bool(over),
    }


def beam_deflection(
    force_N: float,
    length_m: float,
    youngs_modulus_Pa: float = 200e9,
    width_mm: float = 20.0,
    height_mm: float = 20.0,
    support: str = "cantilever",
) -> dict:
    """Max deflection of a rectangular beam under an end/center point load.

    Cantilever, end load:      delta = F L^3 / (3 E I)
    Simply supported, center:  delta = F L^3 / (48 E I)
    with I = b h^3 / 12 for a rectangular section.
    """
    F = max(0.0, _f(force_N))
    L = max(0.0, _f(length_m))
    E = max(1.0, _f(youngs_modulus_Pa, 200e9))
    b = max(1e-6, _f(width_mm) / 1000.0)
    h = max(1e-6, _f(height_mm) / 1000.0)
    support = str(support).lower()
    I = b * h**3 / 12.0
    if "simpl" in support or "center" in support or "supported" in support:
        delta = F * L**3 / (48 * E * I) if I > 0 else 0.0
        kind = "simply supported, center load (F L^3 / 48EI)"
    else:
        delta = F * L**3 / (3 * E * I) if I > 0 else 0.0
        kind = "cantilever, end load (F L^3 / 3EI)"
    steps = [
        f"Section: b={b*1000:.1f} mm x h={h*1000:.1f} mm -> I = b*h^3/12 = {I:.3e} m^4",
        f"Case: {kind}, E = {E/1e9:.0f} GPa, L = {L:.2f} m, F = {F:,.0f} N",
        f"Max deflection delta = {delta*1000:.3f} mm",
    ]
    return {
        "value": round(delta * 1000, 4),
        "units": "mm deflection",
        "steps": steps,
        "inputs": {
            "force_N": F, "length_m": L, "youngs_modulus_Pa": E,
            "width_mm": width_mm, "height_mm": height_mm, "support": support,
        },
        "moment_of_inertia_m4": I,
    }


# ---------------------------------------------------------------------------
# CHEMISTRY (RDKit)
# ---------------------------------------------------------------------------
# A small name -> SMILES map for common molecules, monomers, and polymers so
# users can ask by name. Anything not here is treated as a raw SMILES string.
_NAME_TO_SMILES: dict[str, str] = {
    "water": "O",
    "ethanol": "CCO",
    "methanol": "CO",
    "acetone": "CC(=O)C",
    "acetic acid": "CC(=O)O",
    "benzene": "c1ccccc1",
    "toluene": "Cc1ccccc1",
    "glucose": "OCC1OC(O)C(O)C(O)C1O",
    "caffeine": "CN1C=NC2=C1C(=O)N(C(=O)N2C)C",
    "aspirin": "CC(=O)Oc1ccccc1C(=O)O",
    "ibuprofen": "CC(C)Cc1ccc(cc1)C(C)C(=O)O",
    "paracetamol": "CC(=O)Nc1ccc(O)cc1",
    "acetaminophen": "CC(=O)Nc1ccc(O)cc1",
    "glycine": "NCC(=O)O",
    "alanine": "CC(N)C(=O)O",
    "urea": "NC(=O)N",
    "styrene": "C=Cc1ccccc1",
    "ethylene": "C=C",
    "propylene": "CC=C",
    "vinyl chloride": "C=CCl",
    "tetrafluoroethylene": "C(=C(F)F)(F)F",
    "lactic acid": "CC(O)C(=O)O",
    "lactide": "CC1OC(=O)C(C)OC1=O",
    "caprolactam": "O=C1CCCCCN1",
    "terephthalic acid": "OC(=O)c1ccc(cc1)C(=O)O",
    "ethylene glycol": "OCCO",
    "hexamethylenediamine": "NCCCCCCN",
    "adipic acid": "OC(=O)CCCCC(=O)O",
    "isoprene": "CC(=C)C=C",
    "acrylonitrile": "C=CC#N",
    "methyl methacrylate": "CC(=C)C(=O)OC",
    "aniline": "Nc1ccccc1",
    "phenol": "Oc1ccccc1",
    "glycolic acid": "OCC(=O)O",
}

# Rough repeat-unit SMILES for a few polymers (used by polymer_estimate as a
# default when the user names the polymer instead of the monomer).
_POLYMER_REPEAT: dict[str, str] = {
    "polyethylene": "CC",
    "pe": "CC",
    "polypropylene": "CC(C)",
    "pp": "CC(C)",
    "polystyrene": "CC(c1ccccc1)",
    "ps": "CC(c1ccccc1)",
    "pvc": "CC(Cl)",
    "ptfe": "C(F)(F)C(F)(F)",
    "teflon": "C(F)(F)C(F)(F)",
    "pmma": "CC(C)(C(=O)OC)",
    "pla": "C(C)C(=O)O",
    "nylon6": "C(=O)CCCCCN",
    "pan": "CC(C#N)",
}


def _resolve_smiles(query: str) -> tuple[str, str]:
    """Return (smiles, resolved_name). Falls back to treating the input as SMILES."""
    q = str(query or "").strip()
    low = q.lower()
    if low in _NAME_TO_SMILES:
        return _NAME_TO_SMILES[low], q
    if low in _POLYMER_REPEAT:
        return _POLYMER_REPEAT[low], q
    return q, q  # assume raw SMILES


def mol_properties(smiles_or_name: str) -> dict:
    """Molecular descriptors via RDKit: MW, logP, H-bond donors/acceptors,
    TPSA, rotatable bonds, ring count, molecular formula.
    """
    try:
        from rdkit import Chem
        from rdkit.Chem import Crippen, Descriptors, Lipinski, rdMolDescriptors
    except Exception as exc:  # pragma: no cover - env-dependent
        return {"error": f"RDKit unavailable: {exc}", "steps": [], "units": ""}

    smiles, name = _resolve_smiles(smiles_or_name)
    if not smiles:
        return {"error": "no molecule given", "steps": [], "units": ""}
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return {
            "error": f"could not parse molecule: {smiles_or_name!r} (SMILES {smiles!r})",
            "steps": ["RDKit could not build a molecule from that input."],
            "units": "",
        }

    mw = Descriptors.MolWt(mol)
    logp = Crippen.MolLogP(mol)
    hbd = Lipinski.NumHDonors(mol)
    hba = Lipinski.NumHAcceptors(mol)
    tpsa = rdMolDescriptors.CalcTPSA(mol)
    rot = Descriptors.NumRotatableBonds(mol)
    rings = rdMolDescriptors.CalcNumRings(mol)
    formula = rdMolDescriptors.CalcMolFormula(mol)
    heavy = mol.GetNumHeavyAtoms()

    # Lipinski rule-of-five drug-likeness check (honest: a heuristic, not a sim).
    ro5 = sum([mw > 500, logp > 5, hbd > 5, hba > 10])
    lipinski_ok = ro5 <= 1

    steps = [
        f"Parsed {name!r} -> SMILES {smiles} ({formula}, {heavy} heavy atoms)",
        f"Molecular weight = {mw:.2f} g/mol (RDKit Descriptors.MolWt)",
        f"logP = {logp:.3f} (Crippen/Wildman method — octanol/water partition estimate)",
        f"H-bond donors = {hbd}, acceptors = {hba} (Lipinski counts)",
        f"TPSA = {tpsa:.2f} A^2 ; rotatable bonds = {rot} ; rings = {rings}",
        f"Lipinski rule-of-five violations = {ro5} -> "
        + ("drug-like" if lipinski_ok else "outside typical oral-drug space"),
    ]
    return {
        "value": round(mw, 2),
        "units": "g/mol (molecular weight)",
        "steps": steps,
        "inputs": {"query": smiles_or_name, "smiles": smiles},
        "name": name,
        "formula": formula,
        "molecular_weight": round(mw, 2),
        "logP": round(logp, 3),
        "h_bond_donors": hbd,
        "h_bond_acceptors": hba,
        "tpsa": round(tpsa, 2),
        "rotatable_bonds": rot,
        "rings": rings,
        "heavy_atoms": heavy,
        "lipinski_violations": ro5,
        "lipinski_ok": lipinski_ok,
    }


def polymer_estimate(monomer_smiles_or_name: str, n: int = 100) -> dict:
    """Estimate polymer chain properties from a monomer and degree of polymerization.

    Honest: this is an ESTIMATE from repeat-unit mass and simple chemistry
    heuristics, NOT a molecular-dynamics simulation. It reports repeat-unit MW,
    total chain MW, a rough contour length, and a qualitative tensile class
    inferred from the atoms present (aromatic rings, amide/ester bonds, halogens).
    """
    try:
        from rdkit import Chem
        from rdkit.Chem import Descriptors, rdMolDescriptors
    except Exception as exc:  # pragma: no cover
        return {"error": f"RDKit unavailable: {exc}", "steps": [], "units": ""}

    try:
        n = int(n)
    except (TypeError, ValueError):
        n = 100
    n = max(1, min(n, 1_000_000))

    smiles, name = _resolve_smiles(monomer_smiles_or_name)
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return {
            "error": f"could not parse monomer: {monomer_smiles_or_name!r}",
            "steps": [], "units": "",
        }

    repeat_mw = Descriptors.MolWt(mol)
    chain_mw = repeat_mw * n
    heavy = mol.GetNumHeavyAtoms()
    # crude contour length: ~0.25 nm of backbone per heavy atom in the repeat
    contour_nm = 0.25 * heavy * n
    formula = rdMolDescriptors.CalcMolFormula(mol)

    # Heuristic tensile class from chemistry present.
    aromatic = any(a.GetIsAromatic() for a in mol.GetAtoms())
    has_amide = mol.HasSubstructMatch(Chem.MolFromSmarts("C(=O)N"))
    has_ester = mol.HasSubstructMatch(Chem.MolFromSmarts("C(=O)O[C,c]"))
    has_halogen = any(a.GetSymbol() in ("F", "Cl", "Br") for a in mol.GetAtoms())
    only_cc = all(a.GetSymbol() in ("C", "H") for a in mol.GetAtoms())

    reasons: list[str] = []
    if aromatic and (has_amide or has_ester):
        tensile_class = "very high (rigid-rod aromatic backbone with H-bonding — aramid/LCP class)"
        reasons.append("aromatic ring + amide/ester -> stiff, strong chains")
    elif has_amide:
        tensile_class = "high (H-bonding amide backbone — nylon class)"
        reasons.append("amide groups hydrogen-bond between chains")
    elif aromatic:
        tensile_class = "moderate-high (aromatic stiffening)"
        reasons.append("aromatic rings stiffen the chain")
    elif only_cc and n > 1000:
        tensile_class = "high if highly aligned (UHMWPE-like at very high MW)"
        reasons.append("long saturated backbone can crystallize/align strongly")
    else:
        tensile_class = "moderate (flexible aliphatic backbone)"
        reasons.append("flexible chain, weaker inter-chain forces")
    if has_halogen:
        reasons.append("halogens add mass and polarity")

    steps = [
        f"Monomer {name!r} -> SMILES {smiles} ({formula}, {heavy} heavy atoms)",
        f"Repeat-unit MW = {repeat_mw:.2f} g/mol (RDKit)",
        f"Degree of polymerization n = {n} -> chain MW ≈ {chain_mw:,.0f} g/mol",
        f"Rough contour length ≈ 0.25 nm * {heavy} heavy * {n} ≈ {contour_nm:,.0f} nm",
        "Tensile class (heuristic, NOT a simulation): " + tensile_class,
        "Reasoning: " + "; ".join(reasons),
    ]
    return {
        "value": round(chain_mw, 1),
        "units": "g/mol (chain MW)",
        "steps": steps,
        "inputs": {"monomer": monomer_smiles_or_name, "n": n, "smiles": smiles},
        "repeat_mw": round(repeat_mw, 2),
        "chain_mw": round(chain_mw, 1),
        "contour_length_nm": round(contour_nm, 1),
        "tensile_class": tensile_class,
        "estimate_only": True,
    }


# ---------------------------------------------------------------------------
# PHYSICS (numpy / scipy)
# ---------------------------------------------------------------------------
def projectile(v0: float, angle_deg: float, h0: float = 0.0) -> dict:
    """Ideal projectile motion (no drag): range, apex, flight time.

    Analytic, exact for the vacuum case. Honestly flagged: neglects air drag.
    """
    v0 = max(0.0, _f(v0))
    ang = _f(angle_deg)
    h0 = _f(h0)
    theta = math.radians(ang)
    vx = v0 * math.cos(theta)
    vy = v0 * math.sin(theta)
    apex = h0 + (vy * vy) / (2 * G) if G > 0 else h0
    # time to land: solve h0 + vy t - 0.5 g t^2 = 0
    disc = vy * vy + 2 * G * h0
    t_flight = (vy + math.sqrt(max(0.0, disc))) / G if G > 0 else 0.0
    rng = vx * t_flight

    n = 40
    xs, ys = [], []
    for i in range(n + 1):
        t = t_flight * i / n
        xs.append(round(vx * t, 4))
        ys.append(round(h0 + vy * t - 0.5 * G * t * t, 4))

    steps = [
        f"Launch v0 = {v0:.2f} m/s at {ang:.1f} deg, initial height {h0:.2f} m",
        f"vx = v0 cos = {vx:.3f} m/s ; vy = v0 sin = {vy:.3f} m/s",
        f"Apex height = h0 + vy^2/2g = {apex:.3f} m",
        f"Flight time = (vy + sqrt(vy^2 + 2 g h0))/g = {t_flight:.3f} s",
        f"Range = vx * t_flight = {rng:.3f} m",
        "Assumes NO air drag (vacuum) — real range is shorter.",
    ]
    return {
        "value": round(rng, 3),
        "units": "m (range)",
        "steps": steps,
        "inputs": {"v0": v0, "angle_deg": ang, "h0": h0},
        "apex_m": round(apex, 3),
        "flight_time_s": round(t_flight, 3),
        "trajectory": {"x": xs, "y": ys},
        "drag": "neglected",
    }


def pendulum_swing(length_m: float, amplitude_deg: float = 20.0) -> dict:
    """Simple pendulum period + trajectory by integrating the real nonlinear ODE.

    Integrates theta'' = -(g/L) sin(theta) with scipy.solve_ivp, then measures
    the period from the numerical solution. Also reports the small-angle formula
    T = 2*pi*sqrt(L/g) for comparison — the two diverge at large amplitude, which
    is the honest point of doing the real integration.
    """
    L = max(1e-4, _f(length_m, 1.0))
    amp = _f(amplitude_deg, 20.0)
    theta0 = math.radians(amp)
    small_angle_T = 2 * math.pi * math.sqrt(L / G)

    try:
        import numpy as np
        from scipy.integrate import solve_ivp

        def rhs(_t, y):
            th, om = y
            return [om, -(G / L) * math.sin(th)]

        t_end = max(4.0 * small_angle_T, 8.0)
        sol = solve_ivp(
            rhs, (0.0, t_end), [theta0, 0.0],
            max_step=t_end / 4000.0, rtol=1e-9, atol=1e-11, dense_output=False,
        )
        t = sol.t
        th = sol.y[0]
        # Period = time between successive same-direction zero crossings of theta.
        crossings = []
        for i in range(1, len(th)):
            if th[i - 1] < 0 <= th[i]:  # upward crossing
                # linear interpolation for the crossing time
                frac = -th[i - 1] / (th[i] - th[i - 1])
                crossings.append(t[i - 1] + frac * (t[i] - t[i - 1]))
        if len(crossings) >= 2:
            period = float(np.mean(np.diff(crossings)))
        else:
            period = small_angle_T
        # downsampled trajectory for display
        step = max(1, len(t) // 60)
        traj_t = [round(float(x), 4) for x in t[::step]]
        traj_th = [round(math.degrees(float(x)), 3) for x in th[::step]]
        method = "scipy.solve_ivp on theta'' = -(g/L) sin(theta)"
    except Exception as exc:  # pragma: no cover - fallback if scipy missing
        period = small_angle_T
        traj_t, traj_th = [], []
        method = f"small-angle fallback (scipy unavailable: {exc})"

    pct_diff = (period - small_angle_T) / small_angle_T * 100 if small_angle_T else 0.0
    steps = [
        f"Length L = {L:.3f} m, amplitude = {amp:.1f} deg",
        f"Small-angle formula T = 2*pi*sqrt(L/g) = {small_angle_T:.4f} s",
        f"Full nonlinear integration ({method}) -> T = {period:.4f} s",
        f"Large-amplitude correction: {pct_diff:+.2f}% vs the small-angle value",
    ]
    return {
        "value": round(period, 4),
        "units": "s (period)",
        "steps": steps,
        "inputs": {"length_m": L, "amplitude_deg": amp},
        "period_s": round(period, 4),
        "small_angle_period_s": round(small_angle_T, 4),
        "trajectory": {"t": traj_t, "theta_deg": traj_th},
    }


def spring_shm(k: float, m: float, amplitude_m: float = 0.1) -> dict:
    """Mass-spring simple harmonic motion: angular frequency, period, energy."""
    k = max(1e-9, _f(k))
    m = max(1e-9, _f(m))
    A = _f(amplitude_m, 0.1)
    omega = math.sqrt(k / m)
    T = 2 * math.pi / omega
    f = 1.0 / T
    energy = 0.5 * k * A * A
    vmax = omega * A
    steps = [
        f"k = {k:g} N/m, m = {m:g} kg, amplitude = {A:g} m",
        f"Angular frequency omega = sqrt(k/m) = {omega:.4f} rad/s",
        f"Period T = 2*pi/omega = {T:.4f} s ; frequency = {f:.4f} Hz",
        f"Total energy = 1/2 k A^2 = {energy:.4f} J ; max speed = omega*A = {vmax:.4f} m/s",
    ]
    return {
        "value": round(T, 4),
        "units": "s (period)",
        "steps": steps,
        "inputs": {"k": k, "m": m, "amplitude_m": A},
        "omega_rad_s": round(omega, 4),
        "frequency_hz": round(f, 4),
        "energy_J": round(energy, 5),
        "max_speed_ms": round(vmax, 4),
    }


def ode_sim(spec: dict) -> dict:
    """Generic simple-system ODE integrator for a damped/driven oscillator.

    spec keys (all optional): mass m, stiffness k, damping c, forcing F0,
    drive frequency w, initial x0, v0, and duration t_end. Integrates
    m x'' + c x' + k x = F0 cos(w t) with scipy.solve_ivp and returns samples.
    A deliberately small, honest 'escape hatch' for simple dynamical systems.
    """
    if not isinstance(spec, dict):
        spec = {}
    m = max(1e-9, _f(spec.get("m", spec.get("mass", 1.0)), 1.0))
    k = max(0.0, _f(spec.get("k", spec.get("stiffness", 1.0)), 1.0))
    c = max(0.0, _f(spec.get("c", spec.get("damping", 0.0)), 0.0))
    F0 = _f(spec.get("F0", spec.get("forcing", 0.0)), 0.0)
    w = _f(spec.get("w", spec.get("drive", 0.0)), 0.0)
    x0 = _f(spec.get("x0", 0.0), 0.0)
    v0 = _f(spec.get("v0", 0.0), 0.0)
    t_end = max(0.01, _f(spec.get("t_end", 10.0), 10.0))

    try:
        import numpy as np
        from scipy.integrate import solve_ivp

        def rhs(t, y):
            x, v = y
            a = (F0 * math.cos(w * t) - c * v - k * x) / m
            return [v, a]

        sol = solve_ivp(
            rhs, (0.0, t_end), [x0, v0],
            max_step=t_end / 2000.0, rtol=1e-8, atol=1e-10,
        )
        t = sol.t
        x = sol.y[0]
        step = max(1, len(t) // 60)
        samp_t = [round(float(a), 4) for a in t[::step]]
        samp_x = [round(float(a), 5) for a in x[::step]]
        xmax = float(np.max(np.abs(x))) if len(x) else 0.0
        omega0 = math.sqrt(k / m) if m > 0 else 0.0
        steps = [
            f"System: {m:g} x'' + {c:g} x' + {k:g} x = {F0:g} cos({w:g} t)",
            f"Natural frequency omega0 = sqrt(k/m) = {omega0:.4f} rad/s",
            f"Integrated 0..{t_end:g}s from x0={x0:g}, v0={v0:g} (scipy.solve_ivp)",
            f"Peak |x| over the run = {xmax:.5f}",
        ]
        return {
            "value": round(xmax, 5),
            "units": "peak displacement (system units)",
            "steps": steps,
            "inputs": {"m": m, "k": k, "c": c, "F0": F0, "w": w, "x0": x0, "v0": v0, "t_end": t_end},
            "omega0": round(omega0, 4),
            "samples": {"t": samp_t, "x": samp_x},
        }
    except Exception as exc:
        return {
            "error": f"ODE integration failed: {exc}",
            "steps": [f"Could not integrate the system: {exc}"],
            "units": "",
        }


# ---------------------------------------------------------------------------
# SAFE EXPRESSION EVALUATOR
# ---------------------------------------------------------------------------
# Flexible escape hatch: evaluate a custom numeric formula with a whitelist of
# math/numpy functions. AST-parsed — NO attribute access, NO arbitrary calls,
# NO imports, NO names outside the whitelist. This is the "custom formula" path.

_ALLOWED_FUNCS: dict[str, Any] = {
    "sin": math.sin, "cos": math.cos, "tan": math.tan,
    "asin": math.asin, "acos": math.acos, "atan": math.atan, "atan2": math.atan2,
    "sinh": math.sinh, "cosh": math.cosh, "tanh": math.tanh,
    "sqrt": math.sqrt, "exp": math.exp, "log": math.log, "log10": math.log10,
    "log2": math.log2, "pow": math.pow, "fabs": math.fabs, "abs": abs,
    "floor": math.floor, "ceil": math.ceil, "degrees": math.degrees,
    "radians": math.radians, "hypot": math.hypot, "factorial": math.factorial,
    "gamma": math.gamma, "erf": math.erf, "min": min, "max": max, "round": round,
}
_ALLOWED_CONSTS: dict[str, float] = {
    "pi": math.pi, "e": math.e, "tau": math.tau, "g": G, "inf": math.inf,
}

_ALLOWED_BINOPS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod, ast.Pow: operator.pow,
}
_ALLOWED_UNARY = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def _eval_node(node: ast.AST, variables: dict[str, float]) -> float:
    if isinstance(node, ast.Expression):
        return _eval_node(node.body, variables)
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool) or not isinstance(node.value, (int, float)):
            raise ValueError("only numeric literals are allowed")
        return float(node.value)
    if isinstance(node, ast.BinOp):
        op = _ALLOWED_BINOPS.get(type(node.op))
        if op is None:
            raise ValueError(f"operator not allowed: {type(node.op).__name__}")
        left = _eval_node(node.left, variables)
        right = _eval_node(node.right, variables)
        if isinstance(node.op, ast.Pow) and abs(right) > 1000:
            raise ValueError("exponent too large")
        return op(left, right)
    if isinstance(node, ast.UnaryOp):
        op = _ALLOWED_UNARY.get(type(node.op))
        if op is None:
            raise ValueError("unary operator not allowed")
        return op(_eval_node(node.operand, variables))
    if isinstance(node, ast.Name):
        name = node.id
        if name in variables:
            return float(variables[name])
        if name in _ALLOWED_CONSTS:
            return _ALLOWED_CONSTS[name]
        raise ValueError(f"unknown name: {name!r}")
    if isinstance(node, ast.Call):
        # NO attribute calls (blocks os.system etc.); only whitelisted bare funcs.
        if not isinstance(node.func, ast.Name):
            raise ValueError("only direct function calls are allowed")
        fname = node.func.id
        fn = _ALLOWED_FUNCS.get(fname)
        if fn is None:
            raise ValueError(f"function not allowed: {fname!r}")
        if node.keywords:
            raise ValueError("keyword arguments are not allowed")
        args = [_eval_node(a, variables) for a in node.args]
        return float(fn(*args))
    raise ValueError(f"disallowed expression element: {type(node).__name__}")


def safe_eval(expr: str, variables: dict | None = None) -> dict:
    """Evaluate a guarded numeric expression. Whitelisted math funcs + names only.

    No attribute access, no imports, no calls outside the whitelist. Returns the
    numeric value and the substituted expression as its single 'step'.
    """
    expr = str(expr or "").strip()
    variables = {k: _f(v) for k, v in (variables or {}).items() if isinstance(k, str)}
    if not expr:
        return {"error": "empty expression", "steps": [], "units": ""}
    if len(expr) > 500:
        return {"error": "expression too long", "steps": [], "units": ""}
    try:
        tree = ast.parse(expr, mode="eval")
        value = _eval_node(tree, variables)
    except Exception as exc:
        return {
            "error": f"could not evaluate {expr!r}: {exc}",
            "steps": [f"Rejected expression: {exc}"],
            "units": "",
        }
    if not math.isfinite(value):
        result_note = "(result is infinite or undefined)"
    else:
        result_note = ""
    var_note = (
        " with " + ", ".join(f"{k}={v:g}" for k, v in variables.items())
        if variables else ""
    )
    steps = [f"Evaluated {expr}{var_note} = {value:g} {result_note}".strip()]
    return {
        "value": value if math.isfinite(value) else str(value),
        "units": "(dimensionless — depends on your formula)",
        "steps": steps,
        "inputs": {"expr": expr, "variables": variables},
    }
