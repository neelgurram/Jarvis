"""R&D ACCURACY-CHECKER — the honest verification layer for JARVIS's research engine.

The user demanded ACCURACY, not reassurance. Every function here performs a REAL
check against a computable ground truth, never "the model says it's fine":

  * check_molecule   — RDKit parses AND sanitizes the structure; valences are
                       legal; the molecular formula and weight are RECOMPUTED and
                       reported. A bad valence / unparseable SMILES fails with the
                       actual RDKit error.
  * check_reaction   — conservation of mass only: RDKit counts atoms per element
                       on both sides (explicit H included) and reports the
                       per-element delta. It does NOT judge feasibility — an
                       unbalanced equation fails, a balanced multiset passes.
  * check_calculation— independently re-runs a research_calc calculator and
                       compares to the claimed value within tolerance, plus a
                       physical sanity bound on the result.
  * check_units      — light dimensional sanity (length >= 0, probability in
                       [0,1], percent in [0,100], etc.).
  * check_code       — delegates to server.code_lab.run_code if present; if the
                       sandbox is absent the check is indeterminate (passed=None),
                       never a fake green.
  * cross_check_claim— a SECOND-PASS model review that FLAGS dubious claims. It
                       supplements the real checks and is labelled "model review";
                       it never overrides a determinate check.
  * report           — aggregates checks into a score + verdict. Indeterminate
                       (null) checks are listed but do NOT count toward the score.

Every check returns a uniform dict::

    {"name": str, "passed": bool | None, "detail": str, "evidence": <json-safe>}

``passed=None`` means "could not determine" (e.g. sandbox unavailable, RDKit
missing) — an HONEST indeterminate, distinct from True/False.

This module is import-safe: RDKit and sibling modules are imported lazily inside
the functions that use them, so the engine still loads if a dependency is missing.
Every function is pure and defensive and returns JSON-safe values.
"""
from __future__ import annotations

import math
from collections import Counter
from typing import Any, Callable

# ---------------------------------------------------------------------------
# sibling-module import glue (works whether imported as a package or flat)
# ---------------------------------------------------------------------------
try:  # pragma: no cover - trivial import glue
    from . import research_calc as _rc
except Exception:  # pragma: no cover
    try:
        import research_calc as _rc  # type: ignore
    except Exception:
        _rc = None  # type: ignore

try:  # pragma: no cover
    from . import molsim as _molsim
except Exception:  # pragma: no cover
    try:
        import molsim as _molsim  # type: ignore
    except Exception:
        _molsim = None  # type: ignore


# ---------------------------------------------------------------------------
# uniform result helper
# ---------------------------------------------------------------------------
def _check(name: str, passed: bool | None, detail: str, evidence: Any = None) -> dict:
    """Build one uniform check record. ``passed`` may be True / False / None."""
    return {
        "name": str(name),
        "passed": (None if passed is None else bool(passed)),
        "detail": str(detail),
        "evidence": evidence if evidence is not None else {},
    }


def _rdkit():
    """Import RDKit lazily. Returns the Chem module or None."""
    try:
        from rdkit import Chem  # noqa: WPS433 (lazy on purpose)
        return Chem
    except Exception:
        return None


# ---------------------------------------------------------------------------
# 1. MOLECULE — parse + sanitize + recompute formula/MW
# ---------------------------------------------------------------------------
def _resolve_to_smiles(name_or_smiles: str) -> tuple[str, str]:
    """Resolve a name to SMILES via molsim/research_calc tables; else raw SMILES."""
    q = str(name_or_smiles or "").strip()
    if _molsim is not None and hasattr(_molsim, "resolve_smiles"):
        try:
            smiles, name = _molsim.resolve_smiles(q)
            return smiles, name
        except Exception:
            pass
    if _rc is not None and hasattr(_rc, "_resolve_smiles"):
        try:
            smiles, name = _rc._resolve_smiles(q)  # type: ignore[attr-defined]
            return smiles, name
        except Exception:
            pass
    return q, q


def check_molecule(name_or_smiles: str) -> dict:
    """Verify a molecule via RDKit: parses? sanitizes? legal valences? + formula/MW.

    Two-stage on purpose so we can report the REAL reason for a failure:
      1. ``MolFromSmiles(..., sanitize=False)`` — pure syntactic parse.
      2. ``Chem.SanitizeMol`` — valence legality, aromaticity, kekulization.

    passed=False on parse OR sanitize failure, carrying the RDKit error text.
    passed=True only when both succeed; formula + molecular weight are then
    recomputed from the sanitized graph and reported as evidence.
    """
    Chem = _rdkit()
    if Chem is None:
        return _check("molecule", None, "RDKit unavailable — cannot verify chemistry",
                      {"input": str(name_or_smiles)})

    smiles, name = _resolve_to_smiles(name_or_smiles)
    if not smiles:
        return _check("molecule", False, "no molecule given", {"input": str(name_or_smiles)})

    # Stage 1: syntactic parse without sanitization so we can sanitize ourselves.
    try:
        mol = Chem.MolFromSmiles(smiles, sanitize=False)
    except Exception as exc:  # pragma: no cover - RDKit rarely raises here
        return _check("molecule", False, f"RDKit parse raised: {exc}",
                      {"input": str(name_or_smiles), "smiles": smiles})
    if mol is None:
        return _check(
            "molecule", False,
            f"RDKit could not parse SMILES {smiles!r} (invalid syntax / unclosed ring)",
            {"input": str(name_or_smiles), "smiles": smiles, "stage": "parse"},
        )

    # Stage 2: explicit sanitization catches illegal valences, bad aromaticity, etc.
    try:
        Chem.SanitizeMol(mol)
    except Exception as exc:
        return _check(
            "molecule", False,
            f"RDKit sanitization failed: {exc}",
            {
                "input": str(name_or_smiles),
                "smiles": smiles,
                "stage": "sanitize",
                "error_type": type(exc).__name__,
            },
        )

    # Passed — recompute formula, MW, ring/aromatic sanity from the real graph.
    try:
        from rdkit.Chem import Descriptors, rdMolDescriptors
        formula = rdMolDescriptors.CalcMolFormula(mol)
        mw = round(float(Descriptors.MolWt(mol)), 2)
        n_rings = int(rdMolDescriptors.CalcNumRings(mol))
        n_aromatic = sum(1 for a in mol.GetAtoms() if a.GetIsAromatic())
        heavy = int(mol.GetNumHeavyAtoms())
    except Exception as exc:  # pragma: no cover
        return _check("molecule", None, f"parsed+sanitized but descriptor calc failed: {exc}",
                      {"input": str(name_or_smiles), "smiles": smiles})

    mw_ok = mw > 0  # a real molecule has positive mass
    detail = (
        f"{name!r} parsed and sanitized cleanly; formula {formula}, "
        f"MW {mw} g/mol (recomputed), {heavy} heavy atoms, {n_rings} ring(s)"
    )
    return _check(
        "molecule",
        bool(mw_ok),
        detail,
        {
            "input": str(name_or_smiles),
            "smiles": smiles,
            "formula": formula,
            "molecular_weight": mw,
            "heavy_atoms": heavy,
            "rings": n_rings,
            "aromatic_atoms": n_aromatic,
            "sanitized": True,
        },
    )


# ---------------------------------------------------------------------------
# 2. REACTION — atom balance (conservation of mass ONLY)
# ---------------------------------------------------------------------------
def _atom_counts(smiles: str) -> Counter | None:
    """Per-element atom counts for a species, WITH explicit hydrogens. None on fail."""
    Chem = _rdkit()
    if Chem is None:
        return None
    mol = Chem.MolFromSmiles(str(smiles or "").strip())
    if mol is None:
        return None
    try:
        mol = Chem.AddHs(mol)
    except Exception:
        return None
    c: Counter = Counter()
    for atom in mol.GetAtoms():
        c[atom.GetSymbol()] += 1
    return c


def check_reaction(reactant_smiles: list[str], product_smiles) -> dict:
    """Atom-balance check across a reaction — conservation of mass, nothing more.

    Counts atoms per element on both sides (RDKit, explicit H included) and
    reports the per-element delta (reactants - products). ``passed=True`` ONLY
    when every element balances to zero.

    Stoichiometry is expressed by REPEATING a species in the list, e.g.
    ``check_reaction(['[H][H]','[H][H]','O=O'], ['O','O'])`` balances (2 H2 + O2
    -> 2 H2O), whereas ``check_reaction(['[H][H]','O=O'], 'O')`` does NOT (that is
    the unbalanced H2 + O2 -> H2O form and must be flagged).

    This deliberately does NOT judge whether the reaction is chemically feasible,
    its mechanism, or its yield — only that mass is conserved.
    """
    Chem = _rdkit()
    if Chem is None:
        return _check("reaction_balance", None,
                      "RDKit unavailable — cannot count atoms", {})

    # Normalize inputs to lists of SMILES strings.
    if isinstance(reactant_smiles, str):
        reactants = [reactant_smiles]
    elif isinstance(reactant_smiles, (list, tuple)):
        reactants = [str(s) for s in reactant_smiles]
    else:
        return _check("reaction_balance", False,
                      "reactant_smiles must be a SMILES string or list of them", {})

    if isinstance(product_smiles, str):
        products = [product_smiles]
    elif isinstance(product_smiles, (list, tuple)):
        products = [str(s) for s in product_smiles]
    else:
        return _check("reaction_balance", False,
                      "product_smiles must be a SMILES string or list of them", {})

    if not reactants or not products:
        return _check("reaction_balance", False,
                      "need at least one reactant and one product", {})

    left: Counter = Counter()
    right: Counter = Counter()
    bad: list[str] = []

    for s in reactants:
        c = _atom_counts(s)
        if c is None:
            bad.append(f"reactant {s!r}")
        else:
            left.update(c)
    for s in products:
        c = _atom_counts(s)
        if c is None:
            bad.append(f"product {s!r}")
        else:
            right.update(c)

    if bad:
        return _check(
            "reaction_balance", False,
            "could not parse: " + ", ".join(bad),
            {"unparseable": bad},
        )

    elements = sorted(set(left) | set(right))
    delta = {el: int(left.get(el, 0) - right.get(el, 0)) for el in elements}
    imbalanced = {el: d for el, d in delta.items() if d != 0}
    balanced = not imbalanced

    if balanced:
        detail = (
            "Balanced: every element is conserved "
            f"({'; '.join(f'{el}:{left.get(el,0)}' for el in elements)}). "
            "(Mass conservation only — feasibility NOT assessed.)"
        )
    else:
        parts = []
        for el, d in imbalanced.items():
            side = "excess on reactant side" if d > 0 else "excess on product side"
            parts.append(f"{el}: {d:+d} ({side})")
        detail = "NOT balanced — " + "; ".join(parts) + ". (Conservation of mass fails.)"

    return _check(
        "reaction_balance",
        bool(balanced),
        detail,
        {
            "reactant_atoms": dict(left),
            "product_atoms": dict(right),
            "delta_reactant_minus_product": delta,
            "imbalanced_elements": imbalanced,
        },
    )


# ---------------------------------------------------------------------------
# 3. CALCULATION — independently re-run a research_calc calculator
# ---------------------------------------------------------------------------
# Physical sanity bounds (min, max) keyed by the units substring the calculator
# reports. Used to catch nonsense results even when no claimed value is given.
def _extract_primary(result: dict) -> tuple[float | None, str]:
    """Pull the numeric primary value + units string out of a calculator result."""
    if not isinstance(result, dict):
        return None, ""
    units = str(result.get("units", ""))
    val = result.get("value")
    try:
        num = float(val)
        if not math.isfinite(num):
            num = None
    except (TypeError, ValueError):
        num = None
    return num, units


def _sanity_bounds(units: str) -> tuple[float, float, str] | None:
    """Return (lo, hi, description) for a result given its units string, or None.

    Bounds are deliberately loose physical envelopes — they catch gross nonsense
    (a strand 5 metres across, a negative period) without rejecting real answers.
    """
    u = units.lower()
    if "diameter" in u or "mm" in u and "elong" not in u:
        # a real strand diameter: >0 and well under 1 metre (1000 mm)
        return (0.0, 1000.0, "strand diameter must be > 0 and < 1 m")
    if "g/mol" in u:
        return (0.0, 1e12, "molecular weight must be > 0")
    if "period" in u or units.strip().startswith("s"):
        return (0.0, 1e9, "a period/time must be > 0 and finite")
    if "range" in u or units.strip().startswith("m"):
        return (0.0, 1e9, "a distance must be >= 0 and finite")
    if units.strip().startswith("N"):
        return (0.0, 1e15, "a force must be >= 0 and finite")
    return None


def check_calculation(fn_name: str, args: dict | list | None = None,
                      claimed_value: float | None = None,
                      tolerance: float = 0.01) -> dict:
    """Re-run a research_calc calculator independently and compare to a claim.

    ``fn_name`` is the name of a function in research_calc (e.g. ``strand_sizing``,
    ``load_case``, ``mol_properties``, ``pendulum_swing``). ``args`` is passed as
    kwargs (dict) or positional args (list). The recomputed primary value is
    sanity-bounded (e.g. a diameter must be > 0 and < 1 m) and, if
    ``claimed_value`` is given, compared within a relative ``tolerance`` (default
    1%). passed=False on mismatch, out-of-bounds, or calculator error.
    """
    if _rc is None:
        return _check("calculation", None, "research_calc unavailable — cannot recompute",
                      {"fn": str(fn_name)})

    fn: Callable | None = getattr(_rc, str(fn_name), None)
    if fn is None or not callable(fn):
        return _check("calculation", False, f"no such calculator: {fn_name!r}",
                      {"fn": str(fn_name)})

    # Run the real calculator.
    try:
        if isinstance(args, dict):
            result = fn(**args)
        elif isinstance(args, (list, tuple)):
            result = fn(*args)
        elif args is None:
            result = fn()
        else:
            result = fn(args)
    except Exception as exc:
        return _check("calculation", False, f"{fn_name} raised: {exc}",
                      {"fn": str(fn_name), "args": args})

    if isinstance(result, dict) and result.get("error"):
        return _check("calculation", False,
                      f"{fn_name} returned an error: {result.get('error')}",
                      {"fn": str(fn_name), "args": args, "result_error": result.get("error")})

    recomputed, units = _extract_primary(result)
    evidence: dict[str, Any] = {
        "fn": str(fn_name),
        "args": args,
        "recomputed_value": recomputed,
        "units": units,
    }

    if recomputed is None:
        # Non-scalar primary (e.g. a comparison table). Nothing numeric to bound.
        return _check(
            "calculation", None,
            f"{fn_name} ran but returned a non-scalar primary value ({units!r}); "
            "nothing numeric to verify",
            evidence,
        )

    # Physical sanity bound.
    bounds = _sanity_bounds(units)
    if bounds is not None:
        lo, hi, desc = bounds
        if not (lo <= recomputed <= hi):
            return _check(
                "calculation", False,
                f"{fn_name} = {recomputed:g} {units} is OUTSIDE the physical bound "
                f"[{lo:g}, {hi:g}] — {desc}",
                {**evidence, "bound": [lo, hi], "bound_desc": desc},
            )
        evidence["bound"] = [lo, hi]
        evidence["bound_desc"] = desc

    # Compare to the claim, if any.
    if claimed_value is not None:
        try:
            claimed = float(claimed_value)
        except (TypeError, ValueError):
            return _check("calculation", False,
                          f"claimed_value {claimed_value!r} is not numeric", evidence)
        evidence["claimed_value"] = claimed
        denom = abs(claimed) if abs(claimed) > 1e-12 else 1.0
        rel_err = abs(recomputed - claimed) / denom
        evidence["relative_error"] = round(rel_err, 6)
        matches = rel_err <= tolerance
        detail = (
            f"{fn_name} recomputes to {recomputed:g} {units}; claimed {claimed:g} "
            f"-> relative error {rel_err*100:.3f}% "
            + ("(within" if matches else "(EXCEEDS")
            + f" {tolerance*100:g}% tolerance)"
        )
        return _check("calculation", bool(matches), detail, evidence)

    # No claim: passing means it ran and is physically sane.
    return _check(
        "calculation", True,
        f"{fn_name} recomputes to {recomputed:g} {units} (physically in-bounds; "
        "no claimed value to compare)",
        evidence,
    )


# ---------------------------------------------------------------------------
# 4. UNITS — light dimensional sanity
# ---------------------------------------------------------------------------
def check_units(quantity: float, expected_dim: str) -> dict:
    """Light dimensional sanity for a scalar quantity.

    Supported ``expected_dim`` (case-insensitive): 'length'/'distance',
    'mass', 'time'/'period', 'probability', 'percent'/'percentage',
    'temperature_k'/'kelvin', 'angle_deg', 'count', 'nonnegative', 'finite'.
    Unknown dims fall back to a finiteness check (passed=None if truly unknown).
    """
    try:
        q = float(quantity)
    except (TypeError, ValueError):
        return _check("units", False, f"{quantity!r} is not a number",
                      {"quantity": str(quantity), "expected_dim": expected_dim})

    dim = str(expected_dim or "").strip().lower()
    finite = math.isfinite(q)
    ev = {"quantity": q, "expected_dim": dim}

    if not finite:
        return _check("units", False, f"{q} is not finite (inf/nan)", ev)

    if dim in ("length", "distance", "mass", "nonnegative", "count"):
        ok = q >= 0
        return _check("units", ok,
                      f"{dim} = {q:g} is {'valid (>= 0)' if ok else 'INVALID (negative)'}", ev)
    if dim in ("time", "period", "duration"):
        ok = q >= 0
        return _check("units", ok,
                      f"{dim} = {q:g} s is {'valid (>= 0)' if ok else 'INVALID (negative time)'}", ev)
    if dim in ("probability", "prob"):
        ok = 0.0 <= q <= 1.0
        return _check("units", ok,
                      f"probability = {q:g} {'is in [0,1]' if ok else 'is OUTSIDE [0,1]'}", ev)
    if dim in ("percent", "percentage", "pct"):
        ok = 0.0 <= q <= 100.0
        return _check("units", ok,
                      f"percentage = {q:g}% {'is in [0,100]' if ok else 'is OUTSIDE [0,100]'}", ev)
    if dim in ("temperature_k", "kelvin", "temp_k"):
        ok = q >= 0
        return _check("units", ok,
                      f"absolute temperature = {q:g} K {'is >= 0' if ok else 'is BELOW absolute zero'}", ev)
    if dim in ("angle_deg", "degrees", "deg"):
        ok = -360.0 <= q <= 360.0
        return _check("units", ok,
                      f"angle = {q:g} deg {'is within +/-360' if ok else 'is out of a sane range'}", ev)
    if dim in ("finite", ""):
        return _check("units", True, f"{q:g} is finite", ev)

    # Unknown dimension — honest indeterminate (we at least confirmed finiteness).
    return _check("units", None,
                  f"unknown dimension {expected_dim!r}; value {q:g} is finite but not "
                  "dimension-checked", ev)


# ---------------------------------------------------------------------------
# 5. CODE — delegate to the code sandbox (defensive import)
# ---------------------------------------------------------------------------
def check_code(code: str, expect: str | None = None) -> dict:
    """Run code in the sandbox (server.code_lab.run_code) and verify it executes.

    Imported DEFENSIVELY: the parallel agent builds ``code_lab``; if it is not yet
    present we return passed=None ("code sandbox unavailable") rather than faking a
    result. passed=True if the code runs without error; if ``expect`` is given, the
    trimmed stdout must contain it.
    """
    # Defensive import — the sandbox module may not exist yet.
    run_code = None
    try:  # pragma: no cover - depends on sibling agent
        from .code_lab import run_code as _run  # type: ignore
        run_code = _run
    except Exception:
        try:
            from code_lab import run_code as _run  # type: ignore
            run_code = _run
        except Exception:
            run_code = None

    if run_code is None or not callable(run_code):
        return _check("code", None, "code sandbox unavailable (server.code_lab.run_code not found)",
                      {"code_len": len(str(code or ""))})

    try:
        result = run_code(str(code))
    except Exception as exc:
        return _check("code", False, f"code sandbox raised: {exc}", {"error": str(exc)})

    # Interpret a variety of plausible return shapes from run_code defensively.
    ok = None
    stdout = ""
    err = ""
    if isinstance(result, dict):
        stdout = str(result.get("stdout", result.get("output", "")))
        err = str(result.get("error", result.get("stderr", "")) or "")
        if "ok" in result:
            ok = bool(result.get("ok"))
        elif "success" in result:
            ok = bool(result.get("success"))
        else:
            ok = not err
    else:
        stdout = str(result)
        ok = True

    evidence = {"stdout": stdout[:2000], "error": err[:2000]}

    if ok is False or err:
        return _check("code", False, f"code failed to run: {err or 'error reported by sandbox'}",
                      evidence)

    if expect is not None:
        exp = str(expect).strip()
        matched = exp in stdout
        evidence["expected"] = exp
        return _check(
            "code",
            bool(matched),
            (f"code ran; output contains expected {exp!r}" if matched
             else f"code ran but output did NOT contain expected {exp!r}"),
            evidence,
        )

    return _check("code", True, "code ran without error", evidence)


# ---------------------------------------------------------------------------
# 6. CROSS-CHECK — second-pass MODEL REVIEW (supplements, never replaces)
# ---------------------------------------------------------------------------
async def cross_check_claim(text: str, router) -> dict:
    """SECOND-PASS model review: ask the model to FLAG dubious factual claims.

    This SUPPLEMENTS the real checks above and is explicitly labelled
    "model review" — it is not authoritative and never overrides a determinate
    check. Returns passed=None always (a review, not a verdict); the flagged
    claims live in the evidence. ``router`` must expose the async
    ``generate(messages, path)`` interface of server.llm_router.Router.
    """
    text = str(text or "").strip()
    if not text:
        return _check("model_review", None, "no text to review", {"flags": []})
    if router is None or not hasattr(router, "generate"):
        return _check("model_review", None, "no model router available for cross-check",
                      {"flags": []})

    system = (
        "You are a meticulous scientific fact-checker. Read the text and list ONLY "
        "the specific factual or scientific claims that are DUBIOUS, WRONG, or "
        "unsupported. Be concrete: quote or paraphrase each suspect claim and say "
        "briefly why it is doubtful. If nothing is clearly wrong, reply exactly "
        "'NO CLEAR ERRORS'. Do not pad. One claim per line, prefixed with '- '."
    )
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": text},
    ]

    try:
        review, tier = await router.generate(messages, path="deep")
    except Exception as exc:
        return _check("model_review", None, f"model cross-check unavailable: {exc}",
                      {"flags": []})

    review = str(review or "").strip()
    flags: list[str] = []
    if review and "no clear errors" not in review.lower():
        for line in review.splitlines():
            ln = line.strip().lstrip("-•* ").strip()
            if ln:
                flags.append(ln)

    detail = (
        f"model review ({tier}): no claims flagged as clearly wrong"
        if not flags else
        f"model review ({tier}) flagged {len(flags)} dubious claim(s) — SUPPLEMENTARY, "
        "not a verified failure"
    )
    return _check("model_review", None, detail, {"flags": flags, "tier": tier, "raw": review[:2000]})


# ---------------------------------------------------------------------------
# 7. REPORT — aggregate into a score + verdict
# ---------------------------------------------------------------------------
def report(checks: list) -> dict:
    """Aggregate checks into {score, verdict, checks, summary}.

    ``score`` = fraction of DETERMINATE checks (passed is True/False) that passed.
    Indeterminate checks (passed is None) are listed but do NOT count for or
    against the score. Verdict:

      * "verified"   — determinate checks exist and ALL passed
      * "partial"    — some determinate checks passed, some failed
      * "failed"     — determinate checks exist and NONE passed
      * "unverified" — no determinate checks at all (everything indeterminate)
    """
    if not isinstance(checks, list):
        checks = [checks] if isinstance(checks, dict) else []

    determinate = [c for c in checks if isinstance(c, dict) and c.get("passed") is not None]
    indeterminate = [c for c in checks if isinstance(c, dict) and c.get("passed") is None]
    passed = [c for c in determinate if c.get("passed") is True]
    failed = [c for c in determinate if c.get("passed") is False]

    n_det = len(determinate)
    score = (len(passed) / n_det) if n_det else 0.0

    if n_det == 0:
        verdict = "unverified"
    elif not failed:
        verdict = "verified"
    elif not passed:
        verdict = "failed"
    else:
        verdict = "partial"

    summary = (
        f"{len(passed)}/{n_det} determinate checks passed "
        f"({len(indeterminate)} indeterminate/None) -> {verdict} (score {score:.2f})"
    )
    if failed:
        summary += ". Failures: " + "; ".join(
            f"{c.get('name')}: {c.get('detail')}" for c in failed
        )

    return {
        "score": round(score, 4),
        "verdict": verdict,
        "checks": checks,
        "counts": {
            "passed": len(passed),
            "failed": len(failed),
            "indeterminate": len(indeterminate),
            "total": len(checks),
        },
        "summary": summary,
    }


__all__ = [
    "check_molecule",
    "check_reaction",
    "check_calculation",
    "check_units",
    "check_code",
    "cross_check_claim",
    "report",
]
