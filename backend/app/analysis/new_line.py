"""A new line from limited information: corrected cycle times and a ramp forecast together (W1, D27).

Two stages, because the two models take different data:

1. Level from references. `cycle_estimate.fit_hierarchical` without pilot cycles gives each station's
   cycle time on a practised line: the standard time corrected by the bias that reference stations
   of the same family show. Reference stations are mature, so this is the curve's value at unit X_REF.
2. Curve from ramp cycles. `ramp_forecast.fit_curves` takes that level as its prior and updates the
   level and the learning rate from pilot cycles with their unit numbers.

Cycles from the first units of a ramp must not be given to stage 1: they are slow because of
learning, not because the standard is wrong.
"""
from __future__ import annotations

import numpy as np

from app.analysis import cycle_estimate as ce
from app.analysis import ramp_forecast as rf


def level_prior(standard: np.ndarray, family: np.ndarray, ref_ratio: np.ndarray | None, ref_family: np.ndarray | None,
                iters: int = 1500, seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """Mean and sd of each station's log cycle time on a practised line, if it follows its family.

    This is the informative part of the level prior. The other part (the station does not follow its
    references) is added in `fit` as a wide prior around the standard, so the two-part shape of the
    robust prior is kept instead of being flattened into one wide normal (D28).
    """
    d = ce.fit_hierarchical(standard, family, None, ref_ratio, ref_family, robust_weight=0.0, stops=False, iters=iters, seed=seed)
    return d.mu.mean(axis=0), d.mu.std(axis=0)


def fit(standard: np.ndarray, family: np.ndarray, manual: np.ndarray, ref_ratio: np.ndarray | None = None,
        ref_family: np.ndarray | None = None, log_y: np.ndarray | None = None, first_unit: int = 1,
        robust_weight: float = ce.ROBUST_WEIGHT, iters: int = 900, seed: int = 0) -> rf.CurveDraws:
    """Curves of every station, with the level prior taken from the reference stations."""
    standard = np.atleast_2d(np.asarray(standard, dtype=float))
    mean, sd = level_prior(standard, family, ref_ratio, ref_family, seed=seed)
    alt = (np.log(standard), ce.OMEGA, robust_weight) if robust_weight > 0 else None
    return rf.fit_curves(standard, manual, log_y, first_unit=first_unit, level_mean=mean, level_sd=sd, level_alt=alt,
                         iters=iters, seed=seed + 1)


def estimate(standard, family, manual, demand: float, ref_ratio=None, ref_family=None, log_y=None, first_unit: int = 1,
             machines=None, shift_min: float = 450.0, efficiency: float = rf.EFFICIENCY, robust_weight: float = ce.ROBUST_WEIGHT,
             path_shifts: int = 60, level: float = 0.90, seed: int = 0) -> dict:
    """One line: per-station estimates and the ramp forecast, as plain numbers for the API.

    standard, family, manual, machines: one value per station. log_y: (stations, n) log pilot cycles of
    units first_unit .. first_unit + n - 1, or None. ref_ratio, ref_family: one value per reference station.
    """
    standard = np.asarray(standard, dtype=float)[None, :]
    family, manual = np.asarray(family, dtype=int), np.asarray(manual, dtype=bool)
    refs = None if ref_ratio is None or len(ref_ratio) == 0 else np.asarray(ref_ratio, dtype=float)[None, :]
    y = None if log_y is None else np.asarray(log_y, dtype=float)[None, ...]
    n = 0 if y is None else y.shape[-1]
    d = fit(standard, family, manual, refs, ref_family if refs is not None else None, y, first_unit, robust_weight, seed=seed)
    q = [(1 - level) / 2, 0.5, (1 + level) / 2]
    at_ref = d.cycle_time(np.full((d.a.shape[0], 1), rf.X_REF))[:, 0, :]  # (draws, stations)
    lvl = np.quantile(at_ref, q, axis=0)
    lr = np.quantile(rf.learning_rate(d.b[:, 0, :]), q, axis=0)
    start = first_unit + n
    dem = np.array([float(demand)])
    kw = dict(start_unit=start, machines=machines, shift_min=shift_min, efficiency=efficiency)
    reach = rf.reach_shift(d.cycle_time, dem, **kw)
    s = rf.summarize(reach, level)
    path = np.quantile(rf.capacity_path(d.cycle_time, dem, shifts=path_shifts, **kw)[:, 0, :], q, axis=0)
    m = np.ones(standard.shape[1]) if machines is None else np.asarray(machines, dtype=float)
    slowest = np.bincount((at_ref / m).argmax(axis=1), minlength=standard.shape[1]) / at_ref.shape[0]
    never = float(s["p_not_within_horizon"][0])

    def shift(v: float) -> int | None:
        return None if v > rf.HORIZON else int(round(float(v)))

    return {
        "units_seen": n, "first_unit": first_unit, "demand": float(demand), "level": level, "horizon_shifts": rf.HORIZON,
        "reference_unit": rf.X_REF, "efficiency": efficiency, "robust_weight": robust_weight,
        "stations": [{"index": i, "standard_min": float(standard[0, i]), "manual": bool(manual[i]),
                      "cycle_at_reference_min": {"lo": float(lvl[0, i]), "median": float(lvl[1, i]), "hi": float(lvl[2, i])},
                      "learning_rate": {"lo": float(lr[0, i]), "median": float(lr[1, i]), "hi": float(lr[2, i])},
                      "p_slowest_at_reference": float(slowest[i])} for i in range(standard.shape[1])],
        "ramp": {"reach_shift": {"lo": shift(s["lo"][0]), "median": shift(s["median"][0]), "hi": shift(s["hi"][0])},
                 "p_not_within_horizon": never,
                 "capacity_path": {"lo": path[0].tolist(), "median": path[1].tolist(), "hi": path[2].tolist()}},
        "label": "Model forecast from standards, reference stations and pilot cycles. Not validated against a real plant.",
    }


def validate(lines: int = 300, seed: int = 20261110) -> dict:
    """The joined forecast against the uncorrected one on the `family_bias` ramps (SYNTHETIC)."""
    t = rf.generate("family_bias", lines=lines, seed=seed)
    rows = []
    for n in rf.N_LEVELS:
        truth = rf.reach_shift(lambda x: t.cycle_time(x), t.demand, start_unit=n + 1)[0]
        never = truth > rf.HORIZON
        y = t.log_y[..., :n] if n else None
        fits = {"uncorrected": rf.fit_curves(t.standard, t.manual, y, seed=seed + n),
                "joined": fit(t.standard, t.family, t.manual, t.ref_ratio, t.ref_family, y, seed=seed + n)}
        methods = {}
        for name, d in fits.items():
            s = rf.summarize(rf.reach_shift(d.cycle_time, t.demand, start_unit=n + 1))
            p = s["p_not_within_horizon"]
            reached = ~never
            methods[name] = {
                "coverage": float(((s["lo"] <= truth) & (truth <= s["hi"])).mean()),
                "median_width_shifts": float(np.median(s["hi"] - s["lo"])),
                "brier_never": float(((p - never) ** 2).mean()),
                "mean_p_never": float(p.mean()),
                # Error of the reach shift on the lines that do reach demand, where a shift count exists.
                "median_abs_rel_error_reached": float(np.median(np.abs(s["median"][reached] - truth[reached]) / truth[reached])),
            }
        rows.append({"n": n, "true_share_never": float(never.mean()),
                     "true_reach_median_reached": float(np.median(truth[~never])), "methods": methods})
    return {"arm": "family_bias", "lines": lines, "seed": seed, "level": 0.90, "horizon": rf.HORIZON, "rows": rows}
