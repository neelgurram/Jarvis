"""3D MODEL DESIGN ENGINE — JARVIS designs a functional, part-by-part model of
ANYTHING the user describes, analyzes whether it actually works, and exports an
STL for 3D printing.

Flow (subscribes to ``design.request`` {query, session}):
  1. chat.ack spoken.
  2. LLM DESIGN (router deep, strict JSON) -> a DESIGN SPEC: a named parts
     catalog, each part a primitive (box/cylinder/cone/sphere/torus/tube/capsule)
     with size/pos/rot/color/group, plus a materials note and an analysis block.
     Parsed DEFENSIVELY: shapes validated against a whitelist, sizes/positions
     clamped, ids de-duplicated, capped at 24 parts. A deterministic fallback
     spec (a web shooter) guarantees we always produce something.
  3. FUNCTIONAL ANALYSIS — REAL physics, picked by analysis.type:
       fluid_launcher : reservoir volume (V=pi r^2 h), exit velocity via
                        Torricelli v=sqrt(2 P/rho), flow Q=A*v, projectile range
                        at 45 deg, shots per fill.
       structural     : load / bending stress on the main member.
       container      : internal volume + wall hoop stress at a fill pressure.
       mechanism/generic : envelope dimensions, printed-mass estimate, part count.
     Every analysis carries an honest caveat: first-order physics on the geometry,
     NOT a guaranteed working physical device.
  4. STL EXPORT — tessellate every primitive into ONE combined binary STL,
     written to client/assets/models/exports/<slug>.stl and served at
     /assets/models/exports/<slug>.stl (client/ is already static).
  5. PUBLISH — design.model {spec} (client renderer), design.result {name,
     analysis, parts, stl_url, caveats}, a spoken chat.reply (tier "design"),
     and a whiteboard.draw worked page.

Registers a ``design_model`` tool.

HONESTY: the numbers are real first-order physics computed from the geometry the
model designed. A printable, engineering-sound model is NOT a guaranteed working
physical device — it needs printing, real seals/fasteners, and testing. The
engine says so, every time.
"""
from __future__ import annotations

import json
import logging
import math
import re
import struct

log = logging.getLogger("jarvis.design")

# ---------------------------------------------------------------------------
# Coordinate + parsing conventions (documented for the model in the prompt).
#   * Units are CENTIMETERS. Origin at the model center. +Y is up.
#   * Whole model fits inside a ~10-25 cm envelope.
# ---------------------------------------------------------------------------
SHAPES = ("box", "cylinder", "cone", "sphere", "torus", "tube", "capsule",
          # Shape-making primitives. Stacked blocks are why generated models
          # read as schematic; a bottle, blade, dome or horn is defined by a
          # PROFILE, and these carry one (see makeGeometry in design.js).
          "revolve", "extrude", "taper")

# Shapes whose `size` is a PROFILE (nested [x,y] pairs) rather than a flat
# list of dimensions — they must not be flattened by the clamp.
PROFILE_SHAPES = ("revolve", "extrude")
ANALYSIS_TYPES = ("fluid_launcher", "structural", "container", "mechanism", "generic")

MAX_PARTS = 24
_MAX_CM = 60.0          # clamp any single dimension / coordinate to +-60 cm
_MIN_DIM = 0.05         # smallest sensible feature, cm
_MAX_ENVELOPE = 40.0    # if the whole thing exceeds this, we rescale to fit

# Physical constants for the analyses (SI).
_G = 9.80665                    # gravity, m/s^2
_DEFAULT_FLUID_RHO = 1000.0     # water-like fluid density, kg/m^3
_DEFAULT_CHAMBER_KPA = 300.0    # default pressurized-chamber gauge pressure, kPa
# A rough default print density (kg/m^3): PLA ~1240, but printed parts are
# infilled — ~30% infill of PLA gives ~0.4 g/cc. Honest, labeled as an estimate.
_DEFAULT_PRINT_RHO = 400.0


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------
def _num(v, fb: float) -> float:
    try:
        x = float(v)
        return x if math.isfinite(x) else fb
    except (TypeError, ValueError):
        return fb


def _clampf(x: float, lo: float, hi: float) -> float:
    return lo if x < lo else hi if x > hi else x


def _slugify(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(name or "model").lower()).strip("-")
    return (s or "model")[:48]


def _hex_to_int(color, fallback: int = 0x4DE8FF) -> int:
    """Accept '#4de8ff', '4de8ff', 0x4de8ff, or an int; return a 24-bit int."""
    if isinstance(color, int):
        return color & 0xFFFFFF
    if isinstance(color, str):
        s = color.strip().lstrip("#")
        try:
            return int(s, 16) & 0xFFFFFF
        except ValueError:
            return fallback
    return fallback


# ===========================================================================
# DESIGN SPEC — validation + deterministic fallback
# ===========================================================================
def _clamp_size(shape: str, size):
    """Coerce a size vector to a sane, shape-appropriate list of cm dimensions.

    Profile shapes (revolve/extrude) carry nested [x,y] pairs; flattening those
    would turn a bottle outline into a single meaningless number, so they are
    clamped pair-wise and kept nested.
    """
    if isinstance(size, (int, float)):
        size = [size]
    if not isinstance(size, (list, tuple)):
        size = []

    if shape in PROFILE_SHAPES:
        out: list = []
        for item in size:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                out.append([
                    _clampf(_num(item[0], 0.0), -_MAX_CM, _MAX_CM),
                    _clampf(_num(item[1], 0.0), -_MAX_CM, _MAX_CM),
                ])
            elif isinstance(item, (int, float)):   # extrude's leading depth
                out.append(_clampf(abs(_num(item, 0.4)), _MIN_DIM, _MAX_CM))
        pairs = [v for v in out if isinstance(v, list)]
        # Too few points to form a profile -> unusable; caller drops the part.
        need = 3 if shape == "extrude" else 2
        return out[:64] if len(pairs) >= need else []

    if shape == "taper":
        # [rBase, rTip, length, curve] — curve is a 0-1 shape factor, NOT a
        # dimension, so it must not be clamped to the minimum size.
        v = [_num(x, 0.0) for x in list(size)[:4]]
        while len(v) < 4:
            v.append([0.4, 0.05, 2.0, 0.3][len(v)])
        return [
            _clampf(abs(v[0]), _MIN_DIM, _MAX_CM),
            _clampf(abs(v[1]), 0.001, _MAX_CM),
            _clampf(abs(v[2]), _MIN_DIM, _MAX_CM),
            _clampf(v[3], 0.0, 1.0),
        ]

    vals = [_clampf(abs(_num(v, 1.0)), _MIN_DIM, _MAX_CM) for v in size]
    # ensure enough components per shape; pad with a reasonable default
    need = {
        "box": 3, "cylinder": 2, "cone": 2, "sphere": 1,
        "torus": 2, "tube": 3, "capsule": 2,
    }.get(shape, 3)
    while len(vals) < need:
        vals.append(vals[-1] if vals else 1.0)
    return vals[:max(need, 1)]


MOTION_KINDS = ("spin", "orbit", "oscillate", "swing", "pulse", "flow", "open")


def _clamp_motion(m) -> dict | None:
    """Validate a per-part motion clause. Unknown kind -> None (part stays put).

    A static model of an engine is a diagram; one whose pistons pump is the
    thing itself. Rates are capped here as well as client-side — a strobing
    model is worse than a still one, and the cap must not depend on the browser.
    """
    if not isinstance(m, dict):
        return None
    kind = str(m.get("kind") or m.get("type") or "").strip().lower()
    if kind not in MOTION_KINDS:
        return None
    axis = str(m.get("axis") or "y").strip().lower()
    return {
        "kind": kind,
        "axis": axis if axis in ("x", "y", "z") else "y",
        "rpm": _clampf(abs(_num(m.get("rpm"), 60.0)), 0.0, 600.0),
        "hz": _clampf(abs(_num(m.get("hz"), 1.0)), 0.0, 6.0),
        "amp": _clampf(abs(_num(m.get("amp"), 1.0)), 0.0, 8.0),
        "deg": _clampf(abs(_num(m.get("deg"), 25.0)), 0.0, 180.0),
        "radius": _clampf(abs(_num(m.get("radius"), 2.0)), 0.0, 20.0),
    }


def _clamp_vec3(v, fb=(0.0, 0.0, 0.0)) -> list[float]:
    if not isinstance(v, (list, tuple)):
        v = fb
    out = [_clampf(_num(x, 0.0), -_MAX_CM, _MAX_CM) for x in list(v)[:3]]
    while len(out) < 3:
        out.append(0.0)
    return out


def validate_spec(raw: dict) -> dict:
    """Turn a raw (LLM or fallback) spec into a clean, safe DESIGN SPEC.

    Never raises: anything malformed is dropped or clamped. If nothing usable
    survives, the caller falls back to the deterministic web-shooter spec.
    """
    raw = raw if isinstance(raw, dict) else {}
    name = str(raw.get("name") or "Model").strip()[:80] or "Model"
    summary = str(raw.get("summary") or "").strip()[:400]
    materials_note = str(raw.get("materials_note") or "").strip()[:400]

    parts_in = raw.get("parts")
    parts_in = parts_in if isinstance(parts_in, list) else []
    parts: list[dict] = []
    seen_ids: set[str] = set()
    for i, p in enumerate(parts_in):
        if not isinstance(p, dict):
            continue
        shape = str(p.get("shape") or "").strip().lower()
        if shape not in SHAPES:
            continue  # whitelist enforcement
        size = _clamp_size(shape, p.get("size"))
        if not size:
            # A profile with too few points cannot form geometry. Drop it here
            # rather than shipping a part the renderer will silently skip.
            continue
        pid = str(p.get("id") or "").strip() or f"part{i+1}"
        pid = re.sub(r"[^A-Za-z0-9_\-]+", "_", pid)[:40] or f"part{i+1}"
        base = pid
        n = 2
        while pid in seen_ids:  # de-dup ids
            pid = f"{base}_{n}"
            n += 1
        seen_ids.add(pid)
        parts.append({
            "id": pid,
            "name": str(p.get("name") or pid).strip()[:60] or pid,
            "function": str(p.get("function") or "").strip()[:200],
            "shape": shape,
            "size": size,
            "pos": _clamp_vec3(p.get("pos")),
            "rot": _clamp_vec3(p.get("rot")),
            "color": _hex_to_int(p.get("color")),
            "motion": _clamp_motion(p.get("motion")),
            "group": str(p.get("group") or "body").strip()[:40] or "body",
        })
        if len(parts) >= MAX_PARTS:
            break

    if not parts:
        return {}  # signal: unusable -> fallback

    # keep the whole assembly inside a printable envelope (rescale if huge)
    parts = _fit_envelope(parts)

    analysis = raw.get("analysis") if isinstance(raw.get("analysis"), dict) else {}
    atype = str(analysis.get("type") or "generic").strip().lower()
    if atype not in ANALYSIS_TYPES:
        atype = "generic"
    aparams = analysis.get("params") if isinstance(analysis.get("params"), dict) else {}

    return {
        "name": name,
        "summary": summary,
        "parts": parts,
        "materials_note": materials_note,
        "analysis": {"type": atype, "params": aparams},
    }


def _part_extent(part: dict) -> float:
    """Rough max half-extent of a part from its origin, in cm (for enveloping)."""
    s = part["size"]
    shape = part["shape"]
    if shape == "box":
        half = max(s[0], s[1], s[2]) / 2.0
    elif shape in ("cylinder", "cone", "capsule"):
        half = max(s[0], s[1] / 2.0)  # s=[r,h]
    elif shape == "sphere":
        half = s[0]
    elif shape == "torus":
        half = s[0] + s[1]  # major + minor
    elif shape == "tube":
        half = max(s[0], s[2] / 2.0)  # [r_outer, r_inner, h]
    elif shape in PROFILE_SHAPES:
        # size is nested [x,y] pairs (plus a leading depth for extrude): the
        # extent is the furthest point of the profile from the axis.
        half = 0.0
        for item in s:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                half = max(half, abs(_num(item[0], 0.0)), abs(_num(item[1], 0.0)))
            elif isinstance(item, (int, float)):
                half = max(half, abs(item) / 2.0)
        half = half or 1.0
    elif shape == "taper":
        half = max(_num(s[0], 0.4), _num(s[2], 2.0) / 2.0)  # [rBase,rTip,len,curve]
    else:
        half = max((v for v in s if isinstance(v, (int, float))), default=1.0)
    c = max(abs(part["pos"][0]), abs(part["pos"][1]), abs(part["pos"][2]))
    return half + c


def _fit_envelope(parts: list[dict]) -> list[dict]:
    reach = max((_part_extent(p) for p in parts), default=1.0)
    if reach <= _MAX_ENVELOPE:
        return parts
    k = _MAX_ENVELOPE / reach
    for p in parts:
        p["size"] = [_clampf(v * k, _MIN_DIM, _MAX_CM) for v in p["size"]]
        p["pos"] = [_clampf(v * k, -_MAX_CM, _MAX_CM) for v in p["pos"]]
    return parts


def fallback_spec() -> dict:
    """Deterministic web-shooter spec so we ALWAYS produce a functional model.

    A wrist-mounted fluid launcher: reservoir cylinder feeding a pressure
    chamber, a valve, a trigger, a nozzle cone, a housing, and a wrist strap.
    Coordinates in cm, origin at center, +Y up. Envelope ~ 12 cm long.
    """
    return {
        "name": "Web Shooter",
        "summary": (
            "A wrist-mounted fluid launcher: a reservoir stores fluid, a "
            "pressurized chamber drives it, a trigger opens a valve, and a "
            "converging nozzle forms the jet."
        ),
        "materials_note": (
            "Print the housing, trigger and nozzle in PLA or PETG; the "
            "reservoir and pressure chamber need a pressure-rated, sealed "
            "material (nylon or a lined metal insert) and real O-ring seals."
        ),
        "parts": [
            {"id": "reservoir", "name": "Fluid reservoir",
             "function": "stores the fluid to be launched",
             "shape": "cylinder", "size": [1.6, 6.0], "pos": [0, 0.4, -1.0],
             "rot": [90, 0, 0], "color": "#4de8ff", "group": "fluidics"},
            {"id": "pressure_chamber", "name": "Pressure chamber",
             "function": "holds compressed gas / spring pressure that drives the fluid",
             "shape": "cylinder", "size": [1.1, 4.5], "pos": [0, 0.4, 2.4],
             "rot": [90, 0, 0], "color": "#7cebff", "group": "fluidics"},
            {"id": "valve", "name": "Release valve",
             "function": "opens to release pressurized fluid toward the nozzle",
             "shape": "cylinder", "size": [0.5, 1.2], "pos": [0, 0.4, 4.9],
             "rot": [90, 0, 0], "color": "#9d7cff", "group": "fluidics"},
            {"id": "nozzle", "name": "Nozzle",
             "function": "converging cone that accelerates the fluid into a jet",
             "shape": "cone", "size": [0.5, 1.6], "pos": [0, 0.4, 6.1],
             "rot": [-90, 0, 0], "color": "#7dffb0", "group": "fluidics"},
            {"id": "trigger", "name": "Trigger",
             "function": "finger lever that actuates the valve",
             "shape": "box", "size": [0.6, 2.2, 0.5], "pos": [0, -1.4, 3.4],
             "rot": [0, 0, 0], "color": "#ff9a4d", "group": "controls"},
            {"id": "housing", "name": "Housing",
             "function": "structural body that mounts all components on the wrist",
             "shape": "box", "size": [4.0, 2.0, 11.0], "pos": [0, 0, 1.5],
             "rot": [0, 0, 0], "color": "#3a6ea8", "group": "body"},
            {"id": "wrist_strap", "name": "Wrist strap",
             "function": "torus band that secures the device to the wrist",
             "shape": "torus", "size": [3.0, 0.5], "pos": [0, -1.2, 1.5],
             "rot": [0, 0, 0], "color": "#8fb8cc", "group": "body"},
        ],
        "analysis": {
            "type": "fluid_launcher",
            "params": {
                "chamber_pressure_kPa": _DEFAULT_CHAMBER_KPA,
                "fluid_density_kgm3": _DEFAULT_FLUID_RHO,
                "reservoir_part": "reservoir",
                "nozzle_part": "nozzle",
            },
        },
    }


# ===========================================================================
# GEOMETRY VOLUMES (cm^3) — used by mass estimate + analyses
# ===========================================================================
def _part_volume_cm3(part: dict) -> float:
    s = part["size"]
    shape = part["shape"]
    if shape == "box":
        return s[0] * s[1] * s[2]
    if shape == "cylinder":
        r, h = s[0], s[1]
        return math.pi * r * r * h
    if shape == "cone":
        r, h = s[0], s[1]
        return math.pi * r * r * h / 3.0
    if shape == "sphere":
        r = s[0]
        return 4.0 / 3.0 * math.pi * r ** 3
    if shape == "capsule":
        r, h = s[0], s[1]
        cyl = math.pi * r * r * max(0.0, h - 2 * r)
        return cyl + 4.0 / 3.0 * math.pi * r ** 3
    if shape == "torus":
        R, r = s[0], s[1]
        return 2.0 * math.pi * math.pi * R * r * r
    if shape == "tube":
        ro, ri, h = s[0], s[1], s[2]
        ri = min(ri, ro * 0.99)
        return math.pi * (ro * ro - ri * ri) * h
    return 0.0


# ===========================================================================
# FUNCTIONAL ANALYSIS — real first-order physics
# ===========================================================================
_HONEST_CAVEAT = (
    "Geometry-derived first-order physics. A printable, engineering-sound model "
    "is not a guaranteed working device — it needs printing, real seals and "
    "fasteners, and physical testing."
)


def _find_part(parts: list[dict], pid, prefer_keywords=()) -> dict | None:
    if pid:
        for p in parts:
            if p["id"] == pid:
                return p
    for kw in prefer_keywords:
        for p in parts:
            if kw in p["id"].lower() or kw in p["name"].lower():
                return p
    return None


def analyze(spec: dict) -> dict:
    """Dispatch to the right physics analysis. Always returns a dict with
    ``type``, ``metrics`` (name->{value,units}), ``lines`` (human strings) and
    ``caveat``."""
    atype = spec.get("analysis", {}).get("type", "generic")
    params = spec.get("analysis", {}).get("params", {}) or {}
    parts = spec.get("parts", [])
    try:
        if atype == "fluid_launcher":
            return _analyze_fluid(parts, params)
        if atype == "structural":
            return _analyze_structural(parts, params)
        if atype == "container":
            return _analyze_container(parts, params)
    except Exception:
        log.exception("analysis %s failed, falling back to generic", atype)
    return _analyze_generic(parts, params, atype)


def _analyze_fluid(parts: list[dict], params: dict) -> dict:
    """Web shooter / water gun / sprayer physics.

    reservoir volume  V = pi r^2 h        (from the reservoir cylinder, cm->L)
    exit velocity     v = sqrt(2 P / rho) (Torricelli, chamber gauge pressure)
    volumetric flow   Q = A_nozzle * v
    range             projectile at 45 deg: R = v^2 * sin(2*45) / g = v^2 / g
    shots per fill    reservoir / (a nominal ~5 mL burst)
    """
    reservoir = _find_part(parts, params.get("reservoir_part"),
                           ("reservoir", "tank", "fluid"))
    nozzle = _find_part(parts, params.get("nozzle_part"),
                        ("nozzle", "muzzle", "tip", "outlet"))
    # reservoir cylinder radius/height (cm). Fall back to the fallback dims.
    if reservoir and reservoir["shape"] in ("cylinder", "capsule", "tube"):
        r_res = reservoir["size"][0]
        h_res = reservoir["size"][1]
    else:
        r_res, h_res = 1.6, 6.0
    reservoir_cm3 = math.pi * r_res * r_res * h_res
    reservoir_mL = reservoir_cm3  # 1 cm^3 = 1 mL

    # nozzle throat radius (cm): cone/cylinder tip radius, else a small default
    if nozzle and nozzle["shape"] in ("cone", "cylinder", "tube"):
        r_noz = min(nozzle["size"][0], r_res)  # throat no larger than reservoir
    else:
        r_noz = 0.35
    r_noz = max(0.05, r_noz)
    a_noz_m2 = math.pi * (r_noz / 100.0) ** 2  # cm -> m

    P_kPa = _clampf(_num(params.get("chamber_pressure_kPa"), _DEFAULT_CHAMBER_KPA),
                    5.0, 5000.0)
    rho = _clampf(_num(params.get("fluid_density_kgm3"), _DEFAULT_FLUID_RHO),
                  1.0, 20000.0)
    P_pa = P_kPa * 1000.0

    v = math.sqrt(2.0 * P_pa / rho)          # m/s
    Q_m3s = a_noz_m2 * v                       # m^3/s
    Q_mLs = Q_m3s * 1e6                        # mL/s
    range_m = v * v / _G                        # 45 deg, no drag (ideal upper bound)
    burst_mL = 5.0
    shots = max(1, int(reservoir_mL / burst_mL))
    empty_s = reservoir_mL / Q_mLs if Q_mLs > 0 else float("inf")

    metrics = {
        "reservoir_volume": {"value": round(reservoir_mL, 1), "units": "mL"},
        "chamber_pressure": {"value": round(P_kPa, 1), "units": "kPa"},
        "exit_velocity": {"value": round(v, 1), "units": "m/s"},
        "nozzle_throat_radius": {"value": round(r_noz, 2), "units": "cm"},
        "volumetric_flow": {"value": round(Q_mLs, 1), "units": "mL/s"},
        "ideal_range": {"value": round(range_m, 1), "units": "m"},
        "shots_per_fill": {"value": shots, "units": "~5 mL bursts"},
        "empty_time": {"value": round(empty_s, 2) if math.isfinite(empty_s) else None,
                       "units": "s (continuous)"},
    }
    lines = [
        f"Reservoir V = pi r^2 h = pi*({r_res:.2f} cm)^2*{h_res:.2f} cm = "
        f"{reservoir_mL:,.0f} mL.",
        f"Exit velocity (Torricelli) v = sqrt(2P/rho) = "
        f"sqrt(2*{P_kPa:.0f} kPa / {rho:.0f} kg/m^3) = {v:.1f} m/s.",
        f"Nozzle throat r = {r_noz:.2f} cm -> area {a_noz_m2:.2e} m^2, "
        f"flow Q = A*v = {Q_mLs:,.0f} mL/s.",
        f"Ideal range at 45 deg (no drag) R = v^2/g = {range_m:,.1f} m — an "
        "upper bound; drag and stream break-up cut this sharply in reality.",
        f"About {shots} bursts of ~5 mL per fill.",
    ]
    return {"type": "fluid_launcher", "metrics": metrics, "lines": lines,
            "caveat": _HONEST_CAVEAT + " Pressure vessels are dangerous — this "
            "analysis assumes a properly rated, sealed chamber."}


def _analyze_structural(parts: list[dict], params: dict) -> dict:
    """Cantilever bending on the main (largest-volume) member.

    Treats the biggest box/cylinder as a beam of length L, loaded by a point
    load F at the free end. Max bending stress sigma = M*c/I with M = F*L.
    Compares to a material's ultimate strength (default PLA) for a safety factor.
    """
    from . import research_calc as rc

    main = max(parts, key=_part_volume_cm3) if parts else None
    load_N = _clampf(_num(params.get("load_N"), 50.0), 0.1, 1e6)
    mat_key = rc.resolve_material(str(params.get("material") or "pla")) or "pla"
    sigma_ult = float(rc.MATERIALS_DB[mat_key]["tensile_strength_Pa"])
    mat_name = rc.MATERIALS_DB[mat_key]["name"]

    if main and main["shape"] == "box":
        w, h, L = (v / 100.0 for v in main["size"])  # cm -> m; length = longest
        dims = sorted([w, h, L])
        b, ht, L = dims[0], dims[1], dims[2]
        I = b * ht ** 3 / 12.0
        c = ht / 2.0
    elif main and main["shape"] in ("cylinder", "capsule", "tube"):
        r = main["size"][0] / 100.0
        L = main["size"][1] / 100.0
        I = math.pi * r ** 4 / 4.0
        c = r
    else:
        # generic slender member fallback
        r, L = 0.01, 0.1
        I = math.pi * r ** 4 / 4.0
        c = r

    M = load_N * L
    sigma = M * c / I if I > 0 else float("inf")
    sf = sigma_ult / sigma if sigma > 0 else float("inf")
    holds = sigma < sigma_ult

    metrics = {
        "main_member": {"value": main["name"] if main else "n/a", "units": ""},
        "applied_load": {"value": round(load_N, 1), "units": "N"},
        "span": {"value": round(L * 100.0, 1), "units": "cm"},
        "bending_stress": {"value": round(sigma / 1e6, 2), "units": "MPa"},
        "material_strength": {"value": round(sigma_ult / 1e6, 1), "units": "MPa"},
        "safety_factor": {"value": round(sf, 2) if math.isfinite(sf) else None,
                          "units": "x"},
        "verdict": {"value": "holds" if holds else "yields", "units": ""},
    }
    lines = [
        f"Main member: {main['name'] if main else 'n/a'} treated as a cantilever "
        f"of span {L*100:.1f} cm.",
        f"Point load F = {load_N:.0f} N at the free end -> moment M = F*L = "
        f"{M:.2f} N*m.",
        f"Bending stress sigma = M*c/I = {sigma/1e6:.2f} MPa.",
        f"{mat_name} ultimate {sigma_ult/1e6:.0f} MPa -> safety factor "
        f"{sf:.2f}x, so it {'holds' if holds else 'yields'}.",
    ]
    return {"type": "structural", "metrics": metrics, "lines": lines,
            "caveat": _HONEST_CAVEAT + " Bending model only; real prints are "
            "anisotropic (weaker across layers) and stress-concentrate at corners."}


def _analyze_container(parts: list[dict], params: dict) -> dict:
    """Internal volume + thin-wall hoop stress at a fill pressure.

    hoop stress sigma = P*r/t for a cylinder of inner radius r, wall t.
    """
    from . import research_calc as rc

    main = max(parts, key=_part_volume_cm3) if parts else None
    vol_cm3 = _part_volume_cm3(main) if main else 0.0
    P_kPa = _clampf(_num(params.get("pressure_kPa"), 200.0), 1.0, 5000.0)
    wall_cm = _clampf(_num(params.get("wall_cm"), 0.3), 0.05, 5.0)
    mat_key = rc.resolve_material(str(params.get("material") or "pla")) or "pla"
    sigma_ult = float(rc.MATERIALS_DB[mat_key]["tensile_strength_Pa"])
    mat_name = rc.MATERIALS_DB[mat_key]["name"]

    if main and main["shape"] in ("cylinder", "capsule", "tube"):
        r_in = main["size"][0] / 100.0
    elif main and main["shape"] == "sphere":
        r_in = main["size"][0] / 100.0
    else:
        r_in = 0.03
    t = wall_cm / 100.0
    P_pa = P_kPa * 1000.0
    hoop = P_pa * r_in / t if t > 0 else float("inf")
    sf = sigma_ult / hoop if hoop > 0 else float("inf")

    metrics = {
        "internal_volume": {"value": round(vol_cm3, 1), "units": "mL"},
        "fill_pressure": {"value": round(P_kPa, 1), "units": "kPa"},
        "wall_thickness": {"value": round(wall_cm, 2), "units": "cm"},
        "hoop_stress": {"value": round(hoop / 1e6, 2), "units": "MPa"},
        "material_strength": {"value": round(sigma_ult / 1e6, 1), "units": "MPa"},
        "safety_factor": {"value": round(sf, 2) if math.isfinite(sf) else None,
                          "units": "x"},
    }
    lines = [
        f"Internal volume ~ {vol_cm3:,.0f} mL from the main body.",
        f"Thin-wall hoop stress sigma = P*r/t = {P_kPa:.0f} kPa * {r_in*100:.1f} cm "
        f"/ {wall_cm:.2f} cm = {hoop/1e6:.2f} MPa.",
        f"{mat_name} ultimate {sigma_ult/1e6:.0f} MPa -> safety factor {sf:.2f}x.",
    ]
    return {"type": "container", "metrics": metrics, "lines": lines,
            "caveat": _HONEST_CAVEAT + " Thin-wall approximation; seams and print "
            "layer adhesion are the real failure points under pressure."}


def _analyze_generic(parts: list[dict], params: dict, atype: str) -> dict:
    """Envelope dimensions, printed-mass estimate, part count — for any model."""
    total_cm3 = sum(_part_volume_cm3(p) for p in parts)
    # bounding envelope from part extents
    reach = max((_part_extent(p) for p in parts), default=1.0)
    rho = _clampf(_num(params.get("print_density_kgm3"), _DEFAULT_PRINT_RHO),
                  50.0, 20000.0)
    mass_g = total_cm3 * (rho / 1000.0)  # cm^3 * g/cm^3
    groups = sorted({p["group"] for p in parts})

    metrics = {
        "part_count": {"value": len(parts), "units": ""},
        "solid_volume": {"value": round(total_cm3, 1), "units": "cm^3"},
        "envelope": {"value": round(reach * 2, 1), "units": "cm (max span)"},
        "estimated_mass": {"value": round(mass_g, 1), "units": "g"},
        "subassemblies": {"value": len(groups), "units": ""},
    }
    lines = [
        f"{len(parts)} parts across {len(groups)} subassemblies "
        f"({', '.join(groups) if groups else 'n/a'}).",
        f"Total solid volume {total_cm3:,.0f} cm^3; max span ~{reach*2:.0f} cm.",
        f"Estimated printed mass ~{mass_g:,.0f} g at {rho:.0f} kg/m^3 "
        "(infilled-PLA-class density estimate).",
    ]
    return {"type": atype if atype in ("mechanism", "generic") else "generic",
            "metrics": metrics, "lines": lines,
            "caveat": _HONEST_CAVEAT + " Dimensional/mass estimate only — no "
            "kinematic or load analysis for this model type."}


# ===========================================================================
# STL EXPORT — tessellate every primitive into ONE combined binary STL
# ===========================================================================
def _rot_matrix(rx_deg, ry_deg, rz_deg):
    """XYZ intrinsic rotation matrix (degrees) as nested tuples."""
    rx, ry, rz = (math.radians(a) for a in (rx_deg, ry_deg, rz_deg))
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    # Rz * Ry * Rx
    return (
        (cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz),
        (cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz),
        (-sy,     sx * cy,                cx * cy),
    )


def _apply(m, v):
    return (
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    )


def _tris_box(sx, sy, sz):
    hx, hy, hz = sx / 2, sy / 2, sz / 2
    v = [
        (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
        (-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz),
    ]
    faces = [
        (0, 1, 2), (0, 2, 3),   # -z
        (4, 6, 5), (4, 7, 6),   # +z
        (0, 4, 5), (0, 5, 1),   # -y
        (3, 2, 6), (3, 6, 7),   # +y
        (1, 5, 6), (1, 6, 2),   # +x
        (0, 3, 7), (0, 7, 4),   # -x
    ]
    return [(v[a], v[b], v[c]) for a, b, c in faces]


def _tris_cylinder(r, h, seg=24, cone=False, r_top=None):
    """Cylinder or cone along Y, centered at origin. r_top overrides top radius."""
    hb = h / 2
    rt = 0.0 if cone else (r if r_top is None else r_top)
    tris = []
    for i in range(seg):
        a0 = 2 * math.pi * i / seg
        a1 = 2 * math.pi * (i + 1) / seg
        b0 = (r * math.cos(a0), -hb, r * math.sin(a0))
        b1 = (r * math.cos(a1), -hb, r * math.sin(a1))
        t0 = (rt * math.cos(a0), hb, rt * math.sin(a0))
        t1 = (rt * math.cos(a1), hb, rt * math.sin(a1))
        # side
        if rt > 0:
            tris.append((b0, b1, t1))
            tris.append((b0, t1, t0))
        else:
            tris.append((b0, b1, t0))  # cone apex
        # bottom cap
        tris.append(((0, -hb, 0), b1, b0))
        # top cap
        if rt > 0:
            tris.append(((0, hb, 0), t0, t1))
    return tris


def _tris_sphere(r, us=20, vs=14):
    tris = []
    for i in range(vs):
        v0 = math.pi * i / vs
        v1 = math.pi * (i + 1) / vs
        for j in range(us):
            u0 = 2 * math.pi * j / us
            u1 = 2 * math.pi * (j + 1) / us
            p = lambda vv, uu: (r * math.sin(vv) * math.cos(uu),
                                r * math.cos(vv),
                                r * math.sin(vv) * math.sin(uu))
            a, b, c, d = p(v0, u0), p(v0, u1), p(v1, u1), p(v1, u0)
            tris.append((a, b, c))
            tris.append((a, c, d))
    return tris


def _tris_torus(R, r, us=24, vs=14):
    tris = []
    for i in range(us):
        u0 = 2 * math.pi * i / us
        u1 = 2 * math.pi * (i + 1) / us
        for j in range(vs):
            v0 = 2 * math.pi * j / vs
            v1 = 2 * math.pi * (j + 1) / vs
            p = lambda uu, vv: ((R + r * math.cos(vv)) * math.cos(uu),
                                r * math.sin(vv),
                                (R + r * math.cos(vv)) * math.sin(uu))
            a, b, c, d = p(u0, v0), p(u1, v0), p(u1, v1), p(u0, v1)
            tris.append((a, b, c))
            tris.append((a, c, d))
    return tris


def _tris_tube(ro, ri, h, seg=24):
    ri = min(ri, ro * 0.99)
    hb = h / 2
    tris = []
    for i in range(seg):
        a0 = 2 * math.pi * i / seg
        a1 = 2 * math.pi * (i + 1) / seg
        for (rr, flip) in ((ro, False), (ri, True)):
            b0 = (rr * math.cos(a0), -hb, rr * math.sin(a0))
            b1 = (rr * math.cos(a1), -hb, rr * math.sin(a1))
            t0 = (rr * math.cos(a0), hb, rr * math.sin(a0))
            t1 = (rr * math.cos(a1), hb, rr * math.sin(a1))
            if not flip:
                tris.append((b0, b1, t1)); tris.append((b0, t1, t0))
            else:
                tris.append((b1, b0, t0)); tris.append((b1, t0, t1))
        # ring caps
        o0 = (ro * math.cos(a0), hb, ro * math.sin(a0))
        o1 = (ro * math.cos(a1), hb, ro * math.sin(a1))
        i0 = (ri * math.cos(a0), hb, ri * math.sin(a0))
        i1 = (ri * math.cos(a1), hb, ri * math.sin(a1))
        tris.append((i0, o0, o1)); tris.append((i0, o1, i1))
        ob0 = (ro * math.cos(a0), -hb, ro * math.sin(a0))
        ob1 = (ro * math.cos(a1), -hb, ro * math.sin(a1))
        ib0 = (ri * math.cos(a0), -hb, ri * math.sin(a0))
        ib1 = (ri * math.cos(a1), -hb, ri * math.sin(a1))
        tris.append((ob1, ob0, ib0)); tris.append((ob1, ib0, ib1))
    return tris


def _tris_capsule(r, h, seg=18):
    """Cylinder body + two hemispherical caps along Y."""
    body_h = max(0.0, h - 2 * r)
    tris = _tris_cylinder(r, body_h, seg=seg)
    # top hemisphere
    for hemi_sign, y_off in ((1, body_h / 2), (-1, -body_h / 2)):
        vs = 6
        for i in range(vs):
            v0 = (math.pi / 2) * i / vs
            v1 = (math.pi / 2) * (i + 1) / vs
            for j in range(seg):
                u0 = 2 * math.pi * j / seg
                u1 = 2 * math.pi * (j + 1) / seg
                p = lambda vv, uu: (
                    r * math.cos(vv) * math.cos(uu),
                    y_off + hemi_sign * r * math.sin(vv),
                    r * math.cos(vv) * math.sin(uu),
                )
                a, b, c, d = p(v0, u0), p(v0, u1), p(v1, u1), p(v1, u0)
                tris.append((a, b, c)); tris.append((a, c, d))
    return tris


def _part_triangles(part: dict) -> list:
    """Local-space triangles for a part, in cm."""
    s = part["size"]
    shape = part["shape"]
    if shape == "box":
        return _tris_box(s[0], s[1], s[2])
    if shape == "cylinder":
        return _tris_cylinder(s[0], s[1])
    if shape == "cone":
        return _tris_cylinder(s[0], s[1], cone=True)
    if shape == "sphere":
        return _tris_sphere(s[0])
    if shape == "torus":
        return _tris_torus(s[0], s[1])
    if shape == "tube":
        return _tris_tube(s[0], s[1], s[2])
    if shape == "capsule":
        return _tris_capsule(s[0], s[1])
    return []


def _normal(a, b, c):
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    nx = uy * vz - uz * vy
    ny = uz * vx - ux * vz
    nz = ux * vy - uy * vx
    n = math.sqrt(nx * nx + ny * ny + nz * nz)
    if n == 0:
        return (0.0, 0.0, 0.0)
    return (nx / n, ny / n, nz / n)


def build_stl_bytes(spec: dict) -> bytes:
    """Tessellate every part (placed by rot+pos) into one binary STL blob."""
    tris_world = []
    for part in spec.get("parts", []):
        m = _rot_matrix(*part["rot"])
        pos = part["pos"]
        for (a, b, c) in _part_triangles(part):
            wa = tuple(_apply(m, a)[k] + pos[k] for k in range(3))
            wb = tuple(_apply(m, b)[k] + pos[k] for k in range(3))
            wc = tuple(_apply(m, c)[k] + pos[k] for k in range(3))
            tris_world.append((wa, wb, wc))

    header = b"JARVIS design engine STL".ljust(80, b"\x00")
    out = bytearray()
    out += header
    out += struct.pack("<I", len(tris_world))
    for (a, b, c) in tris_world:
        n = _normal(a, b, c)
        out += struct.pack("<3f", *n)
        out += struct.pack("<3f", *a)
        out += struct.pack("<3f", *b)
        out += struct.pack("<3f", *c)
        out += struct.pack("<H", 0)
    return bytes(out)


def export_stl(spec: dict, slug: str) -> tuple[str, str]:
    """Write the combined STL to client/assets/models/exports/<slug>.stl.

    Returns (filesystem_path, served_url).
    """
    from .config import CLIENT_DIR

    out_dir = CLIENT_DIR / "assets" / "models" / "exports"
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"{slug}.stl"
    data = build_stl_bytes(spec)
    path.write_bytes(data)
    url = f"/assets/models/exports/{slug}.stl"
    return str(path), url


# ===========================================================================
# THE ENGINE
# ===========================================================================
_DESIGN_SYSTEM = (
    "You are JARVIS's 3D model design engine. Design a FUNCTIONAL, part-by-part "
    "3D model of whatever the user describes, so it can be rendered and 3D "
    "printed. Reply with STRICT JSON only — no prose, no markdown fences.\n\n"
    "SCHEMA:\n"
    '{"name": str, "summary": str,\n'
    ' "parts": [ {"id": str, "name": str, "function": str,\n'
    '   "shape": one of ["box","cylinder","cone","sphere","torus","tube","capsule"],\n'
    '   "size": number[]  (box:[x,y,z]; cylinder/cone/capsule:[r,h];\n'
    '                       sphere:[r]; torus:[majorR,minorR]; tube:[rOuter,rInner,h]),\n'
    '   "pos": [x,y,z], "rot": [x,y,z] (degrees), "color": "#rrggbb", "group": str } ],\n'
    ' "materials_note": str,\n'
    ' "analysis": {"type": one of '
    '["fluid_launcher","structural","container","mechanism","generic"],\n'
    '   "params": object } }\n\n'
    "CONVENTIONS: units are CENTIMETERS, origin at the model center, +Y is up. "
    "Keep the whole model inside a ~10-25 cm envelope. Every part must have a "
    "real FUNCTION. Use at least 6 parts for anything non-trivial. Choose the "
    "analysis type that fits: a web shooter / water gun / sprayer is "
    "'fluid_launcher' (params: chamber_pressure_kPa, fluid_density_kgm3, "
    "reservoir_part=<id>, nozzle_part=<id>); a stand / bracket / arm is "
    "'structural' (params: load_N, material); a bottle / tank is 'container' "
    "(params: pressure_kPa, wall_cm, material); otherwise 'mechanism' or "
    "'generic'. Return ONLY the JSON object."
)


class DesignEngine:
    """Subscribes to ``design.request``; designs, analyzes, exports, publishes."""

    def __init__(self, memory=None, router=None, bus=None) -> None:
        self.memory = memory
        self.router = router
        self.bus = bus
        try:
            if bus is not None:
                bus.subscribe("design.request", self.on_request)
        except Exception:
            log.exception("design failed to subscribe to design.request")
        try:
            self._register_tools()
        except Exception:
            log.exception("design tool registration failed")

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
            log.exception("design pipeline failed for query %r", query)
            await self._speak("I hit a fault designing that, sir.")

    # ------------------------------------------------------------------ core
    async def run(self, query: str, session: str = "default") -> dict:
        # 1) spoken ack
        await self._publish("chat.ack", {
            "text": f"Designing {query.strip()[:80]} now, sir.",
            "speak": True,
        })

        # 2) LLM design -> validated spec (deterministic fallback on any failure)
        spec = await self._design_spec(query)

        # 3) real functional analysis
        analysis = analyze(spec)

        # 4) STL export
        slug = _slugify(spec["name"])
        stl_url = ""
        stl_path = ""
        try:
            stl_path, stl_url = export_stl(spec, slug)
        except Exception:
            log.exception("STL export failed")

        # 5) publish everything
        caveats = analysis.get("caveat", _HONEST_CAVEAT)
        result = {
            "name": spec["name"],
            "summary": spec.get("summary", ""),
            "analysis": analysis,
            "parts": [{"id": p["id"], "name": p["name"], "function": p["function"]}
                      for p in spec["parts"]],
            "stl_url": stl_url,
            "materials_note": spec.get("materials_note", ""),
            "caveats": caveats,
        }
        await self._publish("design.model", {"spec": spec})
        # ANSWER FIRST, verdict second. The bus awaits its subscribers, so
        # publishing design.result here ran R&D's accuracy pass to completion —
        # and its one-line confidence note ("Verified, sir.") was spoken BEFORE
        # this reply. Asking for a 3D model and hearing only "Verified, sir."
        # is not an answer; the footnote has to follow the substance.
        await self._publish("chat.reply", {
            "text": self._spoken(spec, analysis, stl_url),
            "speak": True, "tier": "design",
        })
        await self._publish("design.result", result)
        await self._publish("whiteboard.draw", {
            "ops": self._whiteboard_ops(spec, analysis, stl_url)})

        if self.memory:
            try:
                self.memory.add_message(
                    "assistant", self._spoken(spec, analysis, stl_url), session)
            except Exception:
                log.exception("design: memory write failed")

        # return a compact dict for the tool path
        return {
            "name": spec["name"],
            "parts": result["parts"],
            "analysis": {"type": analysis["type"],
                         "metrics": analysis["metrics"]},
            "stl_url": stl_url,
            "stl_path": stl_path,
        }

    async def _design_spec(self, query: str) -> dict:
        """Ask the model for a strict-JSON spec; validate; fall back on failure."""
        if self.router is not None:
            try:
                text, _ = await self.router.generate(
                    [{"role": "system", "content": _DESIGN_SYSTEM},
                     {"role": "user", "content": query}],
                    path="deep",
                )
                raw = _extract_json(text)
                if raw is not None:
                    spec = validate_spec(raw)
                    if spec:  # non-empty -> usable
                        return spec
            except Exception:
                log.exception("design: LLM spec generation failed")
        # Deterministic fallback (always a valid, printable spec) so the flow
        # never dies. But it is a WEB SHOOTER, and showing "Web Shooter" on
        # screen to someone who asked for a phone stand is how JARVIS looked
        # obsessed with web fluid. Only keep that name when it was actually
        # asked for; otherwise say plainly that this is a placeholder.
        fb = fallback_spec()
        if not re.search(r"web\s*shoot|web-?shoot|shoot.*fluid|fluid.*shoot",
                         query.lower()):
            wanted = query.strip()[:60]
            fb["name"] = f"Placeholder (couldn't design: {wanted})"
            fb["summary"] = (
                "I could not produce a usable design for "
                f"\"{wanted}\", sir — this is a generic fluid-launcher body "
                "standing in for it, NOT the thing you asked for. Ask again and "
                "I'll retry."
            )
        return validate_spec(fb) or fallback_spec()

    # ------------------------------------------------------------------ text
    @staticmethod
    def _spoken(spec: dict, analysis: dict, stl_url: str) -> str:
        n = len(spec["parts"])
        name = spec["name"]
        atype = analysis["type"]
        m = analysis["metrics"]
        head = f"I've designed the {name}, sir — {n} functional parts."
        detail = ""
        if atype == "fluid_launcher":
            detail = (
                f" The reservoir holds about {m['reservoir_volume']['value']:,.0f} "
                f"millilitres, the jet leaves at roughly "
                f"{m['exit_velocity']['value']:.0f} metres per second, for an ideal "
                f"range near {m['ideal_range']['value']:,.0f} metres."
            )
        elif atype == "structural":
            detail = (
                f" Under {m['applied_load']['value']:.0f} newtons the main member "
                f"sees {m['bending_stress']['value']:.1f} megapascals — safety "
                f"factor {m['safety_factor']['value']}x, it {m['verdict']['value']}."
            )
        elif atype == "container":
            detail = (
                f" It holds about {m['internal_volume']['value']:,.0f} millilitres; "
                f"wall hoop stress is {m['hoop_stress']['value']:.1f} megapascals."
            )
        else:
            detail = (
                f" Estimated printed mass about "
                f"{m['estimated_mass']['value']:,.0f} grams across "
                f"{m['part_count']['value']} parts."
            )
        tail = " The STL is ready to print." if stl_url else \
               " I couldn't write the STL this time."
        honest = (" Note: that's first-order physics on the geometry — a printable "
                  "design, not a proven working device.")
        return head + detail + tail + honest

    @staticmethod
    def _whiteboard_ops(spec: dict, analysis: dict, stl_url: str) -> list[dict]:
        ops: list[dict] = [
            {"op": "clear"},
            {"op": "title", "text": f"DESIGN — {spec['name'].upper()[:34]}"},
            {"op": "section", "x": 4, "y": 10, "text": "PARTS"},
        ]
        y = 15.0
        for p in spec["parts"][:9]:
            ops.append({"op": "bullet", "x": 4, "y": y, "w": 46,
                        "text": f"{p['name']}: {p['function']}"[:58]})
            y += 5.0
        ops.append({"op": "section", "x": 52, "y": 10, "text": "ANALYSIS"})
        yy = 15.0
        for key, mv in list(analysis["metrics"].items())[:8]:
            val = mv.get("value")
            units = mv.get("units", "")
            label = key.replace("_", " ")
            ops.append({"op": "bullet", "x": 52, "y": yy, "w": 44,
                        "text": f"{label}: {val} {units}".strip()[:58]})
            yy += 5.0
        ops.append({"op": "section", "x": 4, "y": 62, "text": "WORKING"})
        y = 67.0
        for line in analysis.get("lines", [])[:5]:
            ops.append({"op": "bullet", "x": 4, "y": y, "w": 92, "text": str(line)[:92]})
            y += 5.0
        status = "STL ready to print" if stl_url else "STL export failed"
        ops.append({"op": "concept", "x": 4, "y": 92, "w": 92,
                    "term": status, "def": analysis.get("caveat", "")[:120]})
        return ops

    # ------------------------------------------------------------------ helpers
    async def _speak(self, text: str) -> None:
        await self._publish("chat.reply", {"text": text, "speak": True, "tier": "design"})

    async def _publish(self, topic: str, data: dict) -> None:
        if self.bus is None:
            return
        try:
            await self.bus.publish(topic, data)
        except Exception:
            log.exception("design publish failed for %s", topic)

    # ------------------------------------------------------------------ tools
    def _register_tools(self) -> None:
        from .tools import register

        engine = self

        async def design_model(args: dict):
            args = args if isinstance(args, dict) else {}
            query = str(args.get("query", "") or "").strip()
            if not query:
                return {"error": "query required"}
            return await engine.run(query, str(args.get("session", "default")))

        register(
            "design_model",
            "Design a FUNCTIONAL, part-by-part 3D model of anything the user "
            "describes (e.g. 'a web shooter that stores fluid and shoots it'), "
            "run real first-order physics on it (reservoir volume, exit velocity "
            "and range for a fluid launcher; bending stress for a structure; "
            "volume + mass otherwise), render it, and export a printable STL. "
            "Example: 'design a web shooter that stores fluid and shoots it'.",
            {
                "type": "object",
                "properties": {
                    "query": {"type": "string",
                              "description": "what to design, in plain language"},
                },
                "required": ["query"],
            },
            design_model,
        )


def _extract_json(text: str) -> dict | None:
    """Pull the first JSON object out of a model reply. Tolerant of fences."""
    if not isinstance(text, str):
        return None
    t = text.strip()
    # strip ```json fences if present
    t = re.sub(r"^```(?:json)?", "", t).strip()
    t = re.sub(r"```$", "", t).strip()
    m = re.search(r"\{.*\}", t, re.S)
    if not m:
        return None
    try:
        obj = json.loads(m.group(0))
        return obj if isinstance(obj, dict) else None
    except (json.JSONDecodeError, TypeError):
        return None
