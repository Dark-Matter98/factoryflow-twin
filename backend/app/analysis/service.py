"""Shift-level service statistics (spec v2 section 21.4).

The denominator is completed simulated shifts (replications). With configured parameters, these
numbers carry operational (aleatory) variation only; the decision analysis reports its own
P(meet demand) over parameter and operational uncertainty together, and says so.
"""
from __future__ import annotations

import math

import numpy as np

from app.analysis.stats import mean_ci

MIN_N_FOR_P90 = 20  # below this a 90th-percentile shortfall is not reported (too few shifts)


def wilson(k: int, n: int, z: float = 1.959964) -> tuple[float, float] | None:
    """Wilson score interval for a proportion; None without data."""
    if n == 0:
        return None
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, c - h), min(1.0, c + h)


def capacity_status(s: dict, target: float) -> dict:
    """Classify a service result. A mean at or above demand is never called a capacity shortfall,
    even when some shifts miss (spec v2 21.9 item 3); the target is a management assumption."""
    mean, p = s["good_units"]["mean"], s["p_meet"]
    if p is not None and p >= target:
        code, text = "meets_target", f"meets demand on {p:.0%} of shifts (target {target:.0%})"
    elif mean >= s["demand"]:
        code = "meets_on_average_shift_risk"
        text = (f"meets demand on average ({mean:.1f} vs {s['demand']:g}) but misses it on "
                f"{1 - p:.0%} of shifts (target {target:.0%})")
    else:
        code = "mean_capacity_shortfall"
        text = f"mean output {mean:.1f} is below demand {s['demand']:g}; {p:.0%} of shifts meet it"
    return {"code": code, "text": text, "target": target}


def service_stats(goods, demand: float) -> dict:
    """Good units/shift, P(good >= demand), E[shortfall] and the 90th-percentile shortfall."""
    g = np.asarray(goods, dtype=float)
    n = int(g.size)
    short = np.maximum(0.0, demand - g)
    k = int((g >= demand).sum())
    lo_hi = wilson(k, n)
    return {
        "demand": demand,
        "n_shifts": n,
        "good_units": mean_ci(g),
        "shifts_meeting_demand": k,
        "p_meet": k / n if n else None,
        "p_meet_ci95": list(lo_hi) if lo_hi else None,
        "expected_shortfall": mean_ci(short),
        "p90_shortfall": float(np.quantile(short, 0.9)) if n >= MIN_N_FOR_P90 else None,
        "max_shortfall": float(short.max()) if n else None,
        "uncertainty": "operational (aleatory) variation across simulated shifts, configured parameters",
    }
