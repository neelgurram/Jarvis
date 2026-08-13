"""IMPACT & COLLISION physics — the simulator for events, not materials.

JARVIS had two "simulators" and neither could answer "simulate someone punching
someone": ``simulation.py`` works out how a MATERIAL is manufactured, and
``scenario.py`` tests a STRAND under load. Asked for a punch, the agent had no
honest option, so it improvised — at worst producing a confident lecture on
spider silk instead of the thing that was asked for.

This module covers the missing case: a body hitting another body. All of it is
textbook impulse-momentum mechanics that can be checked by hand.

    kinetic energy      E   = 1/2 m v^2
    momentum / impulse  J   = m dv                      (dv = v for a dead stop)
    average force       F   = J / dt
    peak force          F_p ~ (pi/2) F                  (half-sine impulse shape)
    target acceleration a   = F / m_target,  in g = a / 9.81
    two-body collision  v'  = (m1 v1 + m2 v2) / (m1 + m2)   (perfectly inelastic)
    energy absorbed     dE  = E_before - E_after

HONESTY BOUNDARY — this is the whole point of the module:
  * The mechanics above are EXACT for the stated model.
  * EFFECTIVE STRIKING MASS is the dominant uncertainty in any strike (it is not
    the mass of the fist — it is how much of the arm and body is committed
    behind it). It is reported as an explicit assumption, and every result is
    given as a RANGE across plausible values, never a single false-precision
    figure.
  * Contact time dominates the force result (F = J/dt) and is likewise reported.
  * This is rigid-body mechanics. It says nothing about tissue damage, injury
    severity, or medical outcome, and must never be presented as doing so.
"""
from __future__ import annotations

import logging
import math

log = logging.getLogger("jarvis.impact")

G = 9.81

# Documented, sourced-in-spirit defaults. Each is a RANGE because the honest
# answer to "how hard is a punch" is a range, not a number.
STRIKES = {
    # name: (effective mass kg lo/hi, speed m/s lo/hi, contact ms lo/hi)
    "punch":      ((2.0, 4.0), (6.0, 9.5), (10.0, 20.0)),
    "jab":        ((1.0, 2.0), (5.0, 8.0), (10.0, 20.0)),
    "cross":      ((2.5, 4.5), (7.0, 11.0), (8.0, 16.0)),
    "hook":       ((2.5, 5.0), (6.0, 10.0), (8.0, 16.0)),
    "kick":       ((3.0, 6.0), (8.0, 14.0), (10.0, 25.0)),
    "headbutt":   ((4.0, 6.0), (3.0, 6.0), (10.0, 20.0)),
    "slap":       ((0.7, 1.5), (10.0, 20.0), (3.0, 8.0)),
}
# Rough target masses for the struck part — used for acceleration only.
TARGETS = {"head": 4.5, "jaw": 4.5, "body": 40.0, "torso": 40.0, "chest": 40.0}


def _rng(lo: float, hi: float) -> tuple[float, float]:
    return (min(lo, hi), max(lo, hi))


def strike(kind: str = "punch", mass_kg: float | None = None,
           speed_ms: float | None = None, contact_ms: float | None = None,
           target: str = "head") -> dict:
    """Simulate a strike (punch/kick/slap). Returns real numbers + assumptions.

    Any parameter the caller supplies overrides the range for that quantity and
    is reported as given rather than assumed.
    """
    key = str(kind or "punch").lower().strip()
    m_r, v_r, t_r = STRIKES.get(key, STRIKES["punch"])
    assumed: list[str] = []
    given: list[str] = []

    if mass_kg is not None and mass_kg > 0:
        m_r = _rng(float(mass_kg), float(mass_kg)); given.append(f"effective mass {mass_kg:g} kg")
    else:
        assumed.append(f"effective striking mass {m_r[0]:g}-{m_r[1]:g} kg")
    if speed_ms is not None and speed_ms > 0:
        v_r = _rng(float(speed_ms), float(speed_ms)); given.append(f"speed {speed_ms:g} m/s")
    else:
        assumed.append(f"impact speed {v_r[0]:g}-{v_r[1]:g} m/s")
    if contact_ms is not None and contact_ms > 0:
        t_r = _rng(float(contact_ms), float(contact_ms)); given.append(f"contact {contact_ms:g} ms")
    else:
        assumed.append(f"contact time {t_r[0]:g}-{t_r[1]:g} ms")

    # Energy and momentum bounds.
    e_lo, e_hi = 0.5 * m_r[0] * v_r[0] ** 2, 0.5 * m_r[1] * v_r[1] ** 2
    j_lo, j_hi = m_r[0] * v_r[0], m_r[1] * v_r[1]
    # Force is highest with the biggest impulse and the SHORTEST contact.
    f_lo = j_lo / (t_r[1] / 1000.0)
    f_hi = j_hi / (t_r[0] / 1000.0)
    peak_lo, peak_hi = f_lo * math.pi / 2, f_hi * math.pi / 2

    t_mass = TARGETS.get(str(target).lower().strip(), TARGETS["head"])
    a_lo, a_hi = f_lo / t_mass / G, f_hi / t_mass / G

    steps = [
        f"Strike type: {key}; target: {target}",
        "Kinetic energy  E = 1/2 m v^2  -> "
        f"{e_lo:.0f}-{e_hi:.0f} J",
        "Momentum/impulse J = m v  -> "
        f"{j_lo:.1f}-{j_hi:.1f} kg m/s",
        "Average force   F = J / dt  -> "
        f"{f_lo:.0f}-{f_hi:.0f} N",
        "Peak force  ~ (pi/2) x average (half-sine impulse) -> "
        f"{peak_lo:.0f}-{peak_hi:.0f} N",
        f"Target acceleration a = F / m_target ({t_mass:g} kg) -> "
        f"{a_lo:.0f}-{a_hi:.0f} g",
    ]
    if given:
        steps.insert(1, "Given: " + "; ".join(given))
    if assumed:
        steps.insert(1 + bool(given), "Assumed: " + "; ".join(assumed))
    steps.append(
        "Rigid-body mechanics only — this does NOT predict injury, damage or "
        "medical outcome."
    )

    return {
        "kind": "strike",
        "event": key,
        "target": target,
        "energy_J": [round(e_lo, 1), round(e_hi, 1)],
        "impulse_kgms": [round(j_lo, 2), round(j_hi, 2)],
        "avg_force_N": [round(f_lo), round(f_hi)],
        "peak_force_N": [round(peak_lo), round(peak_hi)],
        "target_accel_g": [round(a_lo), round(a_hi)],
        "value": round((peak_lo + peak_hi) / 2),
        "units": "N (peak force, midpoint)",
        "assumptions": assumed,
        "given": given,
        "steps": steps,
        "caveat": "Rigid-body mechanics; not an injury model.",
    }


def collision(m1_kg: float, v1_ms: float, m2_kg: float = 0.0, v2_ms: float = 0.0,
              contact_ms: float = 100.0, elastic: bool = False) -> dict:
    """Two-body collision along a line. Momentum is conserved either way.

    Perfectly inelastic (default): they move off together.
    Perfectly elastic: kinetic energy is also conserved.
    """
    m1 = max(1e-6, float(m1_kg))
    m2 = max(0.0, float(m2_kg))
    v1 = float(v1_ms)
    v2 = float(v2_ms)
    dt = max(1e-4, float(contact_ms) / 1000.0)

    p_before = m1 * v1 + m2 * v2
    e_before = 0.5 * m1 * v1 ** 2 + 0.5 * m2 * v2 ** 2

    if elastic and m2 > 0:
        tot = m1 + m2
        v1f = ((m1 - m2) * v1 + 2 * m2 * v2) / tot
        v2f = ((m2 - m1) * v2 + 2 * m1 * v1) / tot
        e_after = 0.5 * m1 * v1f ** 2 + 0.5 * m2 * v2f ** 2
        mode = "perfectly elastic (kinetic energy conserved)"
    else:
        v1f = v2f = (p_before / (m1 + m2)) if (m1 + m2) > 0 else 0.0
        e_after = 0.5 * (m1 + m2) * v1f ** 2
        mode = "perfectly inelastic (they move off together)"

    dv1 = abs(v1f - v1)
    force_on_1 = m1 * dv1 / dt
    absorbed = max(0.0, e_before - e_after)

    steps = [
        f"Collision: {m1:g} kg at {v1:g} m/s into {m2:g} kg at {v2:g} m/s",
        f"Model: {mode}",
        f"Momentum before = {p_before:.1f} kg m/s (conserved)",
        f"Final velocity: body1 {v1f:.2f} m/s, body2 {v2f:.2f} m/s",
        f"Kinetic energy {e_before:.0f} J -> {e_after:.0f} J "
        f"(absorbed/deformation {absorbed:.0f} J)",
        f"Average force on body 1 = m dv / dt = {force_on_1:.0f} N over {contact_ms:g} ms",
        f"Deceleration of body 1 = {dv1 / dt / G:.1f} g",
    ]
    return {
        "kind": "collision",
        "elastic": bool(elastic and m2 > 0),
        "momentum_kgms": round(p_before, 2),
        "v_final_ms": [round(v1f, 3), round(v2f, 3)],
        "energy_before_J": round(e_before, 1),
        "energy_after_J": round(e_after, 1),
        "energy_absorbed_J": round(absorbed, 1),
        "avg_force_N": round(force_on_1),
        "decel_g": round(dv1 / dt / G, 1),
        "value": round(force_on_1),
        "units": "N (average force on body 1)",
        "steps": steps,
        "caveat": "Rigid-body mechanics; real crumple/deformation differs.",
    }


def fall(mass_kg: float, height_m: float, contact_ms: float = 100.0) -> dict:
    """Free fall onto a surface: landing speed, impulse, average force."""
    m = max(1e-6, float(mass_kg))
    h = max(0.0, float(height_m))
    dt = max(1e-4, float(contact_ms) / 1000.0)
    v = math.sqrt(2 * G * h)
    e = m * G * h
    f = m * v / dt
    return {
        "kind": "fall",
        "impact_speed_ms": round(v, 2),
        "energy_J": round(e, 1),
        "avg_force_N": round(f),
        "decel_g": round(v / dt / G, 1),
        "value": round(f),
        "units": "N (average landing force)",
        "steps": [
            f"Fall: {m:g} kg from {h:g} m, stopping in {contact_ms:g} ms",
            f"Impact speed v = sqrt(2 g h) = {v:.2f} m/s",
            f"Energy at impact E = m g h = {e:.0f} J",
            f"Average force F = m v / dt = {f:.0f} N ({v / dt / G:.1f} g)",
            "Stopping distance/time dominates the force — landing soft cuts it "
            "proportionally.",
        ],
        "caveat": "Rigid-body mechanics; not an injury model.",
    }
