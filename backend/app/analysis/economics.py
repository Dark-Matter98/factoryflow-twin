"""Contribution-margin investment economics (spec section 7.1).

- Units sold per shift = min(good units, demand) unless overproduction is sold.
- Annual incremental contribution = (sold_action − sold_baseline) × shifts per year × contribution.
- An optional contractual service penalty per unit short is a separate, explicit cash cost (default
  0). Lost contribution is never counted a second time as a shortage penalty.
- CAPEX is paid once at year 0 and is never annualised inside the NPV.
- Benefits and recurring OPEX start when the action is implemented: in year t the active fraction is
  clamp((52 t − lead_time_weeks) / 52, 0, 1).
- NPV = −CAPEX + Σ_{t=1..H} CF_t / (1 + r)^t.
- Payback is the first time cumulative undiscounted cash flow (from −CAPEX) reaches zero,
  interpolated within the year; if it never does inside the horizon, it is "not achieved in horizon".
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class EconInputs:
    contribution_per_unit: float
    shifts_per_year: int
    horizon_years: int
    discount_rate: float
    service_penalty_per_unit_short: float = 0.0


def units_sold(good, demand: int, overproduction_sold: bool = False):
    g = np.asarray(good, dtype=float)
    return g if overproduction_sold else np.minimum(g, demand)


def shortfall(good, demand: int):
    return np.maximum(0.0, demand - np.asarray(good, dtype=float))


def active_fraction(year: int, lead_time_weeks: float) -> float:
    return min(1.0, max(0.0, (52.0 * year - lead_time_weeks) / 52.0))


def cashflows(delta_sold_per_shift: float, delta_short_per_shift: float, capex: float, opex_per_year: float,
              lead_time_weeks: float, e: EconInputs) -> list[float]:
    """Year-0 to year-H incremental cash flows (index 0 = −CAPEX)."""
    annual = delta_sold_per_shift * e.shifts_per_year * e.contribution_per_unit
    annual += -delta_short_per_shift * e.shifts_per_year * e.service_penalty_per_unit_short
    cf = [-capex]
    for t in range(1, e.horizon_years + 1):
        cf.append((annual - opex_per_year) * active_fraction(t, lead_time_weeks))
    return cf


def npv(cf: list[float], rate: float) -> float:
    return float(sum(c / (1 + rate) ** t for t, c in enumerate(cf)))


def payback_years(cf: list[float]) -> float | None:
    """Undiscounted payback in years, or None when not achieved within the horizon."""
    cum = cf[0]
    if cum >= 0:
        return 0.0
    for t in range(1, len(cf)):
        nxt = cum + cf[t]
        if nxt >= 0 and cf[t] > 0:
            return t - 1 + (-cum) / cf[t]
        cum = nxt
    return None


def evaluate(delta_sold_per_shift: float, delta_short_per_shift: float, capex: float, opex_per_year: float,
             lead_time_weeks: float, e: EconInputs) -> dict:
    cf = cashflows(delta_sold_per_shift, delta_short_per_shift, capex, opex_per_year, lead_time_weeks, e)
    pb = payback_years(cf)
    return {
        "cashflows": cf,
        "npv": npv(cf, e.discount_rate),
        "annual_incremental_contribution": delta_sold_per_shift * e.shifts_per_year * e.contribution_per_unit,
        "payback_years": pb,
        "payback_text": "not achieved in horizon" if pb is None else f"{pb:.2f} years",
    }


def npv_vectorized(delta_sold, delta_short, capex: float, opex: float, lead_time_weeks: float,
                   e: EconInputs) -> np.ndarray:
    """NPV for an array of per-shift deltas (same cash-flow rule as `cashflows`)."""
    ds = np.asarray(delta_sold, dtype=float)
    dsh = np.asarray(delta_short, dtype=float)
    annual = ds * e.shifts_per_year * e.contribution_per_unit - dsh * e.shifts_per_year * e.service_penalty_per_unit_short
    disc = sum(active_fraction(t, lead_time_weeks) / (1 + e.discount_rate) ** t for t in range(1, e.horizon_years + 1))
    return -capex + (annual - opex) * disc


def annuity_factor(rate: float, years: int) -> float:
    return years if rate == 0 else (1 - (1 + rate) ** -years) / rate


def isclose(a: float, b: float) -> bool:
    return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-6)
