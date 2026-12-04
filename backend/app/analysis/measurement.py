"""What to measure next (spec section 8.3).

Approximate expected value of partial perfect information (EVPPI) per uncertain parameter:
sort the M epistemic draws by the parameter, split them into equal bins, and compare the value of
choosing the best action within each bin with choosing the best action overall. Maximising over
noisy bin means is biased upwards, so the mean EVPPI of randomly permuted parameter values is
subtracted. With tens of draws this is indicative only. A one-step value of information does not
prove that it is safe to stop collecting data.
"""
from __future__ import annotations

import math

import numpy as np

from app.analysis.uncertainty import PRIOR_KAPPA0, Posterior
from app.models.factory import Factory

STUDY_COST_USD_PER_OBSERVED_MIN = 1.0  # engineer time (about 60 USD/h), an editable assumption
STUDY_SETUP_USD = 200.0


def _evppi(x: np.ndarray, V: np.ndarray, n_bins: int) -> float:
    order = np.argsort(x, kind="stable")
    total = 0.0
    for b in np.array_split(order, n_bins):
        total += len(b) * V[:, b].mean(axis=1).max()
    return total / V.shape[1] - V.mean(axis=1).max()


def evppi_table(params: dict[str, np.ndarray], npvs: dict[str, np.ndarray], n_bins: int = 5,
                n_perm: int = 200, seed: int = 0) -> dict:
    ids = list(npvs)
    V = np.vstack([npvs[a] for a in ids])
    M = V.shape[1]
    n_bins = max(2, min(n_bins, M // 4))
    evpi = float(V.max(axis=0).mean() - V.mean(axis=1).max())
    rng = np.random.default_rng(seed)
    rows = []
    for name, x in params.items():
        raw = _evppi(x, V, n_bins)
        perm = float(np.mean([_evppi(rng.permutation(x), V, n_bins) for _ in range(n_perm)]))
        rows.append({"parameter": name, "evppi_usd": max(0.0, raw - perm), "raw_usd": raw, "permutation_bias_usd": perm})
    rows.sort(key=lambda r: -r["evppi_usd"])
    return {"evpi_usd": evpi, "rows": rows, "draws": M, "bins": n_bins,
            "method": "approximate EVPPI: binned regression over epistemic draws, permutation-corrected; indicative"}


def decision_params(theta: dict[str, np.ndarray], effects: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    p = {k: v for k, v in theta.items() if k.endswith(":mean") or k.startswith("mtbf:")}
    p.update({f"effect:{a}": v for a, v in effects.items()})
    return p


def suggestion(name: str, f: Factory, post: Posterior, project_actions) -> dict:
    """Turn a parameter name into a concrete measurement with size, cost assumption and calendar time."""
    if name.startswith("cycle:"):
        sid, cid = name.split(":")[1].split(".")
        st = f.station(sid)
        comp = next(c for c in st.components if c.id == cid)
        n = post.cycle_n[(sid, cid)]
        extra = int(math.ceil(3 * (PRIOR_KAPPA0 + n)))
        cost = STUDY_SETUP_USD + extra * comp.mean_min * STUDY_COST_USD_PER_OBSERVED_MIN
        return {"what": f"time study of {sid} '{comp.name}'", "current": f"{n} cycles observed",
                "suggested": f"about {extra} more cycles (roughly halves the posterior SD of its mean time)",
                "cost_assumption_usd": round(cost), "kind": "time study"}
    if name.startswith("mtbf:"):
        mid = name.split(":")[1]
        st = next(s for s in f.stations if any(m.id == mid for m in s.failures))
        fm = next(m for m in st.failures if m.id == mid)
        a, b = post.rate[mid]
        extra_fail = int(math.ceil(3 * a))
        busy = extra_fail * b / a
        shifts = busy / (0.9 * f.calendar.scheduled_min)
        return {"what": f"downtime log of {st.id} '{fm.name}'",
                "current": f"{post.fail_n[mid]} failures in {post.fail_exposure[mid]:,.0f} busy minutes",
                "suggested": f"log about {extra_fail} more failures (about {busy:,.0f} busy minutes, roughly "
                             f"{shifts:.0f} shifts) to halve the uncertainty of the failure rate",
                "cost_assumption_usd": 0, "kind": "downtime data (calendar time, no study cost assumed)"}
    if name.startswith("repair:"):
        mid = name.split(":")[1]
        n = post.repair_n[mid]
        return {"what": f"repair durations of failure mode {mid}", "current": f"{n} repairs recorded",
                "suggested": f"record about {int(math.ceil(3 * (PRIOR_KAPPA0 + n)))} more repairs",
                "cost_assumption_usd": 0, "kind": "downtime data"}
    if name.startswith("effect:"):
        aid = name.split(":")[1]
        a = next(x for x in project_actions if x.id == aid)
        lo, hi = a.effect_range_pct
        return {"what": f"effect of '{a.name}'", "current": f"engineering range {lo:g}% to {hi:g}%",
                "suggested": "a pilot or vendor trial on the line to narrow the effect range",
                "cost_assumption_usd": None, "kind": "pilot"}
    return {"what": name, "current": "", "suggested": "", "cost_assumption_usd": None, "kind": "other"}
