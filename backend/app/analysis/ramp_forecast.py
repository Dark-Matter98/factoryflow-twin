"""When does a new line reach its rate? A learning-curve ramp forecast (W1; design in D25).

Per station, at cumulative unit x:

    log cycle time = a - b * (log x - log X_REF) + Normal(0, sigma^2)

This is Wright's law. exp(a) is the cycle time at unit X_REF and 2^(-b) is the learning rate.
Priors: a ~ Normal(log standard time, LEVEL_SD); b ~ Normal(prior by station type), never below 0;
sigma^2 ~ InvGamma centred on the assumed CV. (a, b) are drawn jointly, because early units make
them strongly correlated, then sigma^2. Arrays carry a leading "lines" dimension.

The forecast plays shifts forward for every posterior draw: a shift makes
`efficiency * shift minutes / slowest station cycle time` units, capped at demand. The result is
the first shift whose capacity reaches demand. `efficiency` stands for blocking, starving and
downtime, which only the DES models; the forward model is checked against the DES separately.

The generator makes ramps with known true curves. Its numbers are SYNTHETIC assumptions (D25).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.special import ndtr, ndtri

from app.analysis.uncertainty import prior_from_standard

X_REF = 1000.0  # the cumulative unit that the standard time is taken to describe (assumption, D25)
LEVEL_SD = 0.20  # prior sd of log(cycle time at X_REF / standard time)
SLOPE_PRIOR = {"manual": (0.20, 0.08), "automated": (0.04, 0.04)}  # mean, sd of b by station type
ASSUMED_CV = 0.15
EFFICIENCY = 0.95  # line output / raw bottleneck capacity (the DES gives 0.96 on the demo line)
HORIZON = 250  # shifts
N_LEVELS = (0, 10, 30, 100)


def learning_rate(b):
    """Cycle time ratio per doubling of cumulative output."""
    return 2.0 ** (-np.asarray(b, dtype=float))


@dataclass(frozen=True)
class CurveDraws:
    """Posterior draws of each station's curve, shape (draws, lines, stations)."""
    a: np.ndarray
    b: np.ndarray
    sigma: np.ndarray

    def cycle_time(self, x: np.ndarray) -> np.ndarray:
        """Mean cycle time at cumulative unit x, where x has shape (draws, lines)."""
        u = np.log(np.maximum(x, 1.0) / X_REF)[..., None]
        return np.exp(self.a - self.b * u + self.sigma**2 / 2)


def fit_curves(standard: np.ndarray, manual: np.ndarray, log_y: np.ndarray | None = None, first_unit: int = 1,
               level_sd: float | np.ndarray = LEVEL_SD, level_mean: np.ndarray | None = None,
               level_alt: tuple[np.ndarray, float, float] | None = None, assumed_cv: float = ASSUMED_CV, iters: int = 900, burn: int = 300, thin: int = 2, seed: int = 0) -> CurveDraws:
    """Fit Wright's law to each station.

    standard: (lines, stations) standard times, minutes.
    manual:   (stations,) True for manual stations, False for automated ones.
    log_y:    (lines, stations, n) log cycle times of units first_unit .. first_unit + n - 1, or None.
    level_mean: prior mean of the log cycle time at X_REF, (lines, stations); the log standard when None.
    level_alt: (mean, sd, weight) of a second, wider prior component for the level. With it the level
              prior is a two-part mixture, and each station is assigned to a part as the data decide
              (the robust prior of `cycle_estimate`, carried into the ramp model; D28).
    level_sd: prior sd of log(cycle time at X_REF / standard). Pass a smaller value, or one per station,
              when the standard has been corrected with reference stations (`cycle_estimate`).
    """
    standard = np.atleast_2d(np.asarray(standard, dtype=float))
    L, S = standard.shape
    manual = np.asarray(manual, dtype=bool)
    log_y = np.zeros((L, S, 0)) if log_y is None else np.asarray(log_y, dtype=float).reshape(L, S, -1)
    n = log_y.shape[-1]
    x2 = -np.log(np.arange(first_unit, first_unit + n) / X_REF)  # regressor of b; positive before X_REF
    sy, sxy, syy = log_y.sum(axis=-1), (log_y * x2).sum(axis=-1), (log_y**2).sum(axis=-1)
    sx, sxx = float(x2.sum()), float((x2**2).sum())
    # Prior mean of the log cycle time at X_REF: the standard, or a corrected level (see `new_line`).
    a0 = np.log(standard) if level_mean is None else np.broadcast_to(np.asarray(level_mean, dtype=float), (L, S))
    va = np.broadcast_to(np.asarray(level_sd, dtype=float), (L, S)) ** 2
    main_mean, main_var = a0, va
    if level_alt is not None:
        alt_mean = np.broadcast_to(np.asarray(level_alt[0], dtype=float), (L, S))
        alt_var, alt_w = float(level_alt[1]) ** 2, float(level_alt[2])
    b0 = np.where(manual, SLOPE_PRIOR["manual"][0], SLOPE_PRIOR["automated"][0])[None, :]
    sb = np.where(manual, SLOPE_PRIOR["manual"][1], SLOPE_PRIOR["automated"][1])[None, :]
    p = prior_from_standard(1.0, assumed_cv)
    rng = np.random.default_rng(seed)
    s2 = np.full((L, S), p.b / (p.a - 1))
    keep_a, keep_b, keep_s = [], [], []
    b = np.broadcast_to(b0, (L, S)).copy()
    for it in range(iters):
        if level_alt is not None and alt_w > 0:
            # Which prior part does each station follow? Decided with the level integrated out: given b,
            # the mean of (log y + b * log(x / X_REF)) is Normal(level, sigma^2 / n). Without units: the prior weight.
            if n:
                wbar, v = (sy - b * sx) / n, s2 / n
                lp1 = math.log1p(-alt_w) - 0.5 * np.log(main_var + v) - 0.5 * (wbar - main_mean) ** 2 / (main_var + v)
                lp0 = math.log(alt_w) - 0.5 * np.log(alt_var + v) - 0.5 * (wbar - alt_mean) ** 2 / (alt_var + v)
                p1 = 1 / (1 + np.exp(np.clip(lp0 - lp1, -700, 700)))
            else:
                p1 = 1 - alt_w
            z = rng.random((L, S)) < p1
            a0, va = np.where(z, main_mean, alt_mean), np.where(z, main_var, alt_var)
        # (a, b) | sigma^2: a 2 x 2 Gaussian, with b cut at 0. Draw b from its marginal, then a | b.
        p11 = n / s2 + 1 / va
        p12 = sx / s2
        p22 = sxx / s2 + 1 / sb**2
        r1 = sy / s2 + a0 / va
        r2 = sxy / s2 + b0 / sb**2
        det = p11 * p22 - p12**2
        mean_a, mean_b = (p22 * r1 - p12 * r2) / det, (p11 * r2 - p12 * r1) / det
        sd_b = np.sqrt(p11 / det)
        low = ndtr(-mean_b / sd_b)  # probability mass below 0, which is cut off
        b = mean_b + sd_b * ndtri(np.clip(low + (1 - low) * rng.random((L, S)), 1e-12, 1 - 1e-12))
        b = np.maximum(b, 0.0)
        a = mean_a - p12 / p11 * (b - mean_b) + rng.standard_normal((L, S)) / np.sqrt(p11)
        # sigma^2 | a, b
        rss = syy - 2 * a * sy - 2 * b * sxy + n * a**2 + 2 * a * b * sx + b**2 * sxx
        s2 = (p.b + np.maximum(rss, 0.0) / 2) / rng.gamma(p.a + n / 2, size=(L, S))
        if it >= burn and (it - burn) % thin == 0:
            keep_a.append(a)
            keep_b.append(b)
            keep_s.append(np.sqrt(s2))
    return CurveDraws(a=np.array(keep_a), b=np.array(keep_b), sigma=np.array(keep_s))


def reach_shift(cycle_time, demand: np.ndarray, start_unit: float = 1.0, machines: np.ndarray | None = None,
                shift_min: float = 450.0, efficiency: float = EFFICIENCY, horizon: int = HORIZON) -> np.ndarray:
    """First shift whose capacity reaches demand; horizon + 1 when it does not within the horizon.

    cycle_time(x) -> (draws, lines, stations) mean cycle times at cumulative unit x of shape (draws, lines).
    demand: (lines,) units per shift. Returns (draws, lines) integers.
    """
    demand = np.asarray(demand, dtype=float)[None, :]
    probe = cycle_time(np.full((1, demand.shape[1]), start_unit))
    D = probe.shape[0]
    m = 1.0 if machines is None else np.asarray(machines, dtype=float)

    def capacity(x):
        return efficiency * shift_min / (cycle_time(x) / m).max(axis=-1)

    x = np.full((D, demand.shape[1]), float(start_unit))
    reach = np.full(x.shape, horizon + 1, dtype=int)
    done = np.zeros(x.shape, dtype=bool)
    for shift in range(1, horizon + 1):
        cap = capacity(x)
        hit = ~done & (cap >= demand)
        reach[hit] = shift
        done |= hit
        if done.all():
            break
        # Units made this shift, with the curve evaluated at the shift's midpoint.
        made = np.minimum(capacity(x + np.minimum(cap, demand) / 2), demand)
        x = x + made
    return reach


def capacity_path(cycle_time, demand: np.ndarray, start_unit: float = 1.0, machines: np.ndarray | None = None,
                  shift_min: float = 450.0, efficiency: float = EFFICIENCY, shifts: int = 60) -> np.ndarray:
    """Capacity at the start of each shift, (draws, lines, shifts), played forward as in `reach_shift`."""
    demand = np.asarray(demand, dtype=float)[None, :]
    m = 1.0 if machines is None else np.asarray(machines, dtype=float)

    def capacity(x):
        return efficiency * shift_min / (cycle_time(x) / m).max(axis=-1)

    x = np.full((cycle_time(np.full((1, demand.shape[1]), start_unit)).shape[0], demand.shape[1]), float(start_unit))
    out = []
    for _ in range(shifts):
        cap = capacity(x)
        out.append(cap)
        x = x + np.minimum(capacity(x + np.minimum(cap, demand) / 2), demand)
    return np.stack(out, axis=-1)


def summarize(reach: np.ndarray, level: float = 0.90, horizon: int = HORIZON) -> dict[str, np.ndarray]:
    lo, med, hi = np.quantile(reach, [(1 - level) / 2, 0.5, (1 + level) / 2], axis=0)
    return {"median": med, "lo": lo, "hi": hi, "p_not_within_horizon": (reach > horizon).mean(axis=0)}


def least_squares_reach(log_y: np.ndarray, demand: np.ndarray, first_unit: int = 1, **kw) -> np.ndarray:
    """Baseline: log-log least squares per station on the observed units, no prior. Returns (lines,)."""
    n = log_y.shape[-1]
    u = np.log(np.arange(first_unit, first_unit + n) / X_REF)
    uc = u - u.mean()
    slope = (log_y * uc).sum(axis=-1) / (uc**2).sum()
    icpt = log_y.mean(axis=-1) - slope * u.mean()
    s2 = ((log_y - icpt[..., None] - slope[..., None] * u) ** 2).sum(axis=-1) / max(n - 2, 1)

    def ct(x):
        return np.exp(icpt[None] + slope[None] * np.log(np.maximum(x, 1.0) / X_REF)[..., None] + s2[None] / 2)

    return reach_shift(ct, demand, start_unit=first_unit + n, **kw)[0]


# ---- Ground truth generator (SYNTHETIC; numbers fixed in D25) --------------------------------

MANUAL = np.array([True, True, True, True, False, False])
ARMS = ("main", "plateau", "flatter_curves", "family_bias")
LR_MANUAL, LR_AUTOMATED, LR_FLAT = (0.80, 0.92), (0.95, 1.00), (0.90, 0.97)
LEVEL_TRUE_SD = 0.10
MARGIN_RANGE = (0.05, 0.25)
PLATEAU_SHARE = 0.25
# family_bias arm (D27): families of the 6 stations and the D21 bias numbers
FAMILY = np.array([0, 1, 1, 2, 2, 3])
REFS_PER_FAMILY = 5
BIAS_MEAN, BIAS_SD, STATION_SD = 0.10, 0.15, 0.08
STANDARD_RANGE = (2.5, 5.0)


@dataclass(frozen=True)
class RampTruth:
    arm: str
    standard: np.ndarray  # (lines, stations)
    manual: np.ndarray  # (stations,)
    demand: np.ndarray  # (lines,)
    level: np.ndarray  # true mean cycle time at X_REF
    b: np.ndarray
    plateau: np.ndarray  # share of the cycle that does not learn
    log_y: np.ndarray  # (lines, stations, n_max) log cycle times of units 1..n_max
    family: np.ndarray | None = None  # (stations,), family_bias arm only
    ref_ratio: np.ndarray | None = None  # (lines, refs) log(median cycle / standard) of mature reference stations
    ref_family: np.ndarray | None = None

    def cycle_time(self, x: np.ndarray) -> np.ndarray:
        rel = (np.maximum(x, 1.0) / X_REF)[..., None] ** (-self.b)
        return self.level * (self.plateau + (1 - self.plateau) * rel)


def generate(arm: str = "main", lines: int = 300, n_max: int = 100, seed: int = 20261110) -> RampTruth:
    if arm not in ARMS:
        raise ValueError(f"unknown arm {arm!r}; choose from {ARMS}")
    rng = np.random.default_rng([seed, 100 + ARMS.index(arm)])
    S = MANUAL.size
    standard = rng.uniform(*STANDARD_RANGE, size=(lines, S))
    # A flatter curve through the same point at X_REF starts much closer to the standard time,
    # so these lines reach rate sooner, not later (D26).
    lr_manual = LR_FLAT if arm == "flatter_curves" else LR_MANUAL
    lr = np.where(MANUAL, rng.uniform(*lr_manual, size=(lines, S)), rng.uniform(*LR_AUTOMATED, size=(lines, S)))
    b = -np.log2(lr)
    level = standard * np.exp(rng.normal(0, LEVEL_TRUE_SD, size=(lines, S)))
    family = ref_ratio = ref_family = None
    if arm == "family_bias":
        family, ref_family = FAMILY, np.repeat(np.arange(4), REFS_PER_FAMILY)
        beta = rng.normal(BIAS_MEAN, BIAS_SD, size=(lines, 4))
        level = standard * np.exp(beta[:, family] + rng.normal(0, STATION_SD, size=(lines, S)))
        ref_ratio = beta[:, ref_family] + rng.normal(0, STATION_SD, size=(lines, ref_family.size))
    plateau = np.where(MANUAL, PLATEAU_SHARE, 0.0) * np.ones((lines, S)) if arm == "plateau" else np.zeros((lines, S))
    demand = EFFICIENCY * 450.0 / standard.max(axis=1) / (1 + rng.uniform(*MARGIN_RANGE, size=lines))
    sig = math.sqrt(math.log1p(ASSUMED_CV**2))
    t = RampTruth(arm, standard, MANUAL, demand, level, b, plateau, np.zeros((lines, S, 0)))
    units = np.arange(1, n_max + 1, dtype=float)
    mean = np.stack([t.cycle_time(np.full((1, lines), u))[0] for u in units], axis=-1)  # (lines, S, n_max)
    log_y = np.log(mean) - sig**2 / 2 + sig * rng.standard_normal((lines, S, n_max))
    return RampTruth(arm, standard, MANUAL, demand, level, b, plateau, log_y, family, ref_ratio, ref_family)


def validate(arm: str = "main", lines: int = 300, seed: int = 20261110, iters: int = 900,
             level_sd: float = LEVEL_SD) -> dict:
    """Error and 90% interval coverage of the forecast reach shift against the known truth."""
    t = generate(arm, lines=lines, seed=seed)
    rows = []
    for n in N_LEVELS:
        # Units 1..n are already built, so the forecast and the truth both start at unit n + 1.
        truth = reach_shift(lambda x: t.cycle_time(x), t.demand, start_unit=n + 1)[0]
        d = fit_curves(t.standard, t.manual, t.log_y[..., :n] if n else None, level_sd=level_sd, iters=iters, seed=seed + n)
        s = summarize(reach_shift(d.cycle_time, t.demand, start_unit=n + 1))

        def score(est: np.ndarray) -> dict:
            return {"median_abs_rel_error": float(np.median(np.abs(est - truth) / truth)),
                    "median_error_shifts": float(np.median(est - truth)),
                    "share_says_never": float((est > HORIZON).mean())}

        methods = {"model": score(s["median"]) | {"coverage": float(((s["lo"] <= truth) & (truth <= s["hi"])).mean()),
                                                 "median_width_shifts": float(np.median(s["hi"] - s["lo"]))},
                   "standard_from_day_one": score(np.ones(lines))}
        if n >= 10:
            methods["least_squares"] = score(least_squares_reach(t.log_y[..., :n], t.demand))
        rows.append({"n": n, "true_reach_median": float(np.median(truth)), "true_share_never": float((truth > HORIZON).mean()),
                     "methods": methods})
    return {"arm": arm, "lines": lines, "stations": int(MANUAL.size), "seed": seed, "level": 0.90, "horizon": HORIZON, "level_sd": level_sd, "rows": rows}
