"""Cycle time of a new line from limited information (W1; design and expectations in D21 to D23).

Model, on the log scale, for station s of process family k(s) with standard time E_s:

    log cycle_sj ~ Normal(mu_s, sigma_s^2)                 pilot cycles j without a short stop
    mu_s - log E_s ~ Normal(beta_k, tau^2)                 if the station follows its family (z_s = 1)
                   ~ Normal(0, OMEGA^2)                    if it does not (z_s = 0, prior prob. ROBUST_WEIGHT)
    reference ratio_r ~ Normal(beta_k(r), tau^2)           stations of that family on existing lines
    beta_k ~ Normal(0, OMEGA^2),  tau^2 ~ InvGamma
    sigma_s^2 ~ InvGamma(a0, b),  b ~ Gamma centred on the assumed CV   (variability learned across the line)

    mean cycle time_s = exp(mu_s + sigma_s^2 / 2) * (1 + stop share_s * mean stop cost)

With no pilot cycles the estimate is the standard time corrected by what reference stations of the
same family show; pilot cycles then update it. The z_s mixture is the robust prior used for
historical data that may not represent the new case (Schmidli et al. 2014). Short stops are kept
apart from the base cycle, as in OEE practice and in time study allowances (D23).

Every conditional is conjugate, so a Gibbs sampler fits it. Arrays carry a leading "lines"
dimension, so many independent lines are fitted at once (used by the validation).

The generator below makes lines with known true values. Its numbers are SYNTHETIC assumptions (D21).
"""
from __future__ import annotations

import math
import warnings
from dataclasses import dataclass

import numpy as np
from scipy import stats

from app.analysis.uncertainty import prior_from_standard

OMEGA = 0.30  # prior sd of a log bias: standards may be off by tens of percent
TAU_A, TAU_B = 2.0, 0.01  # weak InvGamma prior on tau^2 (prior mode of tau about 0.06)
ASSUMED_CV = 0.15  # cycle-time CV assumed before any cycle is seen
SCALE_SHAPE = 2.0  # Gamma shape of the shared variance scale b; its prior mean matches ASSUMED_CV (D22)
ROBUST_WEIGHT = 0.20  # prior probability that a station does not follow its family (D23)
STOP_FLAG = 2.0  # a cycle longer than this many station medians is a short stop (D23)
STOP_PRIOR = (0.5, 0.5)  # Jeffreys prior on the line's share of cycles with a stop
STOP_POOL = 50.0  # pseudo-cycles tying a station's stop share to the line's
STOP_COST_PRIOR = 1.5  # one prior stop costing this many base cycles
N_LEVELS = (0, 3, 10, 30)


@dataclass(frozen=True)
class Draws:
    """Posterior draws, shape (draws, lines, stations)."""
    mean_time: np.ndarray  # mean cycle time, including the stop allowance when it is modelled
    mu: np.ndarray
    sigma: np.ndarray
    stop_share: np.ndarray | None = None  # share of cycles with a short stop; None when not modelled
    stops_flagged: np.ndarray | None = None  # (lines, stations) pilot cycles flagged as stops

    def summary(self, level: float = 0.90) -> dict[str, np.ndarray]:
        lo, hi = np.quantile(self.mean_time, [(1 - level) / 2, (1 + level) / 2], axis=0)
        return {"estimate": self.mean_time.mean(axis=0), "lo": lo, "hi": hi}

    def bottleneck(self, level: float = 0.90) -> dict[str, np.ndarray]:
        """The slowest station's mean cycle time, from the joint draws."""
        b = self.mean_time.max(axis=2)
        lo, hi = np.quantile(b, [(1 - level) / 2, (1 + level) / 2], axis=0)
        return {"estimate": b.mean(axis=0), "lo": lo, "hi": hi}

    def rhat(self) -> np.ndarray:
        """Split R-hat of each station's log mean time, (lines, stations). Near 1 means the chain mixed."""
        x = np.log(self.mean_time)
        h = x.shape[0] // 2
        halves = np.stack([x[:h], x[h:2 * h]])  # (2, h, lines, stations)
        w = halves.var(axis=1, ddof=1).mean(axis=0)
        between = h * halves.mean(axis=1).var(axis=0, ddof=1)
        return np.sqrt(((h - 1) / h * w + between / h) / np.maximum(w, 1e-300))


def flag_stops(log_y: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Cycles longer than STOP_FLAG times the station's median pilot cycle."""
    if log_y.shape[-1] == 0:
        return np.zeros(log_y.shape, dtype=bool)
    y = np.where(valid, log_y, np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # stations without any cycle
        med = np.nanmedian(y, axis=-1, keepdims=True)
    return valid & (np.nan_to_num(y - med, nan=-np.inf) > math.log(STOP_FLAG))


def _sufficient(log_y: np.ndarray, valid: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Count, mean and within sum of squares of each station's valid log cycles."""
    n = valid.sum(axis=-1).astype(float)
    ybar = np.where(valid, log_y, 0.0).sum(axis=-1) / np.maximum(n, 1.0)
    ss = (np.where(valid, log_y - ybar[..., None], 0.0) ** 2).sum(axis=-1)
    return n, ybar, ss


def _stop_allowance(log_y: np.ndarray, valid: np.ndarray, flagged: np.ndarray, ybar: np.ndarray, n_draws: int,
                    rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Draws of each station's stop share (draws, lines, stations) and the line's mean stop cost (draws, lines)."""
    L = log_y.shape[0]
    k_s, n_s = flagged.sum(axis=-1), valid.sum(axis=-1)
    k, n = k_s.sum(axis=1), n_s.sum(axis=1)
    # Line-level share from the pooled count, then each station shrunk toward the line.
    m = rng.beta(STOP_PRIOR[0] + k, STOP_PRIOR[1] + n - k, size=(n_draws, L))
    m = np.clip(m, 1e-9, 1 - 1e-9)[..., None]
    share = rng.beta(m * STOP_POOL + k_s, (1 - m) * STOP_POOL + n_s - k_s)
    share = np.where((n > 0)[None, :, None], share, 0.0)  # no cycle on the line: no allowance
    # Mean stop cost: Bayesian bootstrap over the line's observed stops plus one prior stop.
    width = int(k.max()) + 1 if k.size else 1
    cost = np.full((L, width), STOP_COST_PRIOR)
    present = np.zeros((L, width), dtype=bool)
    present[:, 0] = True
    extra = np.exp(log_y - ybar[..., None]) - 1  # extra time of a cycle, in base cycles
    for i in np.nonzero(k)[0]:
        c = extra[i][flagged[i]]
        cost[i, 1:1 + c.size] = c
        present[i, 1:1 + c.size] = True
    g = rng.exponential(size=(n_draws, L, width)) * present
    return share, (g * cost).sum(axis=-1) / g.sum(axis=-1)


def fit_hierarchical(standard: np.ndarray, family: np.ndarray, log_y: np.ndarray | None = None,
                     ref_ratio: np.ndarray | None = None, ref_family: np.ndarray | None = None,
                     mask: np.ndarray | None = None, robust_weight: float = ROBUST_WEIGHT, stops: bool = True,
                     assumed_cv: float = ASSUMED_CV, iters: int = 1500, burn: int = 300, thin: int = 2,
                     seed: int = 0) -> Draws:
    """Fit the hierarchical model.

    standard:   (lines, stations) standard times in minutes.
    family:     (stations,) family index of each station, 0..K-1.
    log_y:      (lines, stations, n) log pilot cycles, or None when there are none.
    ref_ratio:  (lines, refs) log(median cycle / standard) of reference stations, or None.
    ref_family: (refs,) family index of each reference station.
    mask:       (lines, stations, n) True where log_y holds a real cycle, for uneven pilot counts.
    robust_weight: prior probability that a station does not follow its family (0 trusts references fully).
    stops:      keep short stops apart from the base cycle (see `flag_stops`).
    """
    standard = np.atleast_2d(np.asarray(standard, dtype=float))
    family = np.asarray(family, dtype=int)
    L, S = standard.shape
    n_ref = 0 if ref_ratio is None else np.atleast_2d(ref_ratio).shape[1]
    ref_ratio = np.zeros((L, 0)) if n_ref == 0 else np.atleast_2d(np.asarray(ref_ratio, dtype=float))
    ref_family = np.zeros(0, dtype=int) if n_ref == 0 else np.asarray(ref_family, dtype=int)
    K = int(max(family.max(), ref_family.max() if n_ref else 0)) + 1
    log_y = np.zeros((L, S, 0)) if log_y is None else np.asarray(log_y, dtype=float).reshape(L, S, -1)
    valid = np.ones(log_y.shape, dtype=bool) if mask is None else np.asarray(mask, dtype=bool).reshape(log_y.shape)
    flagged = flag_stops(log_y, valid) if stops else np.zeros(log_y.shape, dtype=bool)
    n, ybar, ss = _sufficient(log_y, valid & ~flagged)
    has = (n > 0).astype(float)
    log_e = np.log(standard)
    p0 = prior_from_standard(1.0, assumed_cv)  # only its (a, b) for sigma^2 are used
    a0, b0 = p0.a, p0.b
    ms = np.eye(K)[family]  # (S, K) station -> family
    mr = np.eye(K)[ref_family] if n_ref else np.zeros((0, K))
    ratio = ybar - log_e  # observed log(median cycle / standard); used only where n > 0

    rng = np.random.default_rng(seed)
    s2 = np.full((L, S), b0 / (a0 - 1))
    b = np.full((L, 1), b0)
    tau2 = np.full(L, TAU_B / (TAU_A - 1))
    beta = np.zeros((L, K))
    keep_mu, keep_s = [], []
    for it in range(iters):
        fam_mean = beta @ ms.T
        t2 = tau2[:, None]
        # z_s | rest, with mu_s integrated out: does the station follow its family?
        # A station without cycles is a pure prediction and keeps the prior probability.
        if robust_weight > 0:
            v = s2 / np.maximum(n, 1.0)
            lp1 = math.log1p(-robust_weight) - 0.5 * np.log(t2 + v) - 0.5 * (ratio - fam_mean) ** 2 / (t2 + v)
            lp0 = math.log(robust_weight) - 0.5 * np.log(OMEGA**2 + v) - 0.5 * ratio**2 / (OMEGA**2 + v)
            p1 = np.where(n > 0, 1 / (1 + np.exp(np.clip(lp0 - lp1, -700, 700))), 1 - robust_weight)
            z = rng.random((L, S)) < p1
        else:
            z = np.ones((L, S), dtype=bool)
        # mu_s | z_s, rest
        prior_mean = log_e + np.where(z, fam_mean, 0.0)
        prior_var = np.where(z, t2, OMEGA**2)
        prec = n / s2 + 1 / prior_var
        mu = (n * ybar / s2 + prior_mean / prior_var) / prec + rng.standard_normal((L, S)) / np.sqrt(prec)
        d = mu - log_e
        # beta_k | rest: informed by references and by stations that have cycles and follow the family.
        # Stations without cycles carry no information; leaving them out is exact and mixes faster.
        wz = has * z
        count = wz @ ms + mr.sum(axis=0)[None, :]
        prec = count / t2 + 1 / OMEGA**2
        beta = ((wz * d) @ ms + ref_ratio @ mr) / t2 / prec + rng.standard_normal((L, K)) / np.sqrt(prec)
        # tau^2 | rest
        resid = (wz * (d - beta @ ms.T) ** 2).sum(axis=1) + ((ref_ratio - beta @ mr.T) ** 2).sum(axis=1)
        tau2 = (TAU_B + resid / 2) / rng.gamma(TAU_A + (wz.sum(axis=1) + n_ref) / 2)
        # sigma_s^2 | rest, then the line's shared variance scale b (it stays at its prior without cycles)
        s2 = (b + (ss + n * (ybar - mu) ** 2) / 2) / rng.gamma(a0 + n / 2)
        b = rng.gamma(SCALE_SHAPE + has.sum(axis=1, keepdims=True) * a0) / (SCALE_SHAPE / b0 + (has / s2).sum(axis=1, keepdims=True))
        if it >= burn and (it - burn) % thin == 0:
            keep_mu.append(mu)
            keep_s.append(np.sqrt(s2))
    m, s = np.array(keep_mu), np.array(keep_s)
    base = np.exp(m + s**2 / 2)
    if not stops:
        return Draws(mean_time=base, mu=m, sigma=s)
    share, cost = _stop_allowance(log_y, valid, flagged, ybar, m.shape[0], rng)
    return Draws(mean_time=base * (1 + share * cost[..., None]), mu=m, sigma=s, stop_share=share,
                 stops_flagged=flagged.sum(axis=-1))


def fit_independent(standard: np.ndarray, log_y: np.ndarray | None = None, assumed_cv: float = ASSUMED_CV,
                    n_draws: int = 600, seed: int = 0) -> Draws:
    """The tool's existing method: one NIG posterior per station, centred on the standard time."""
    standard = np.atleast_2d(np.asarray(standard, dtype=float))
    L, S = standard.shape
    log_y = np.zeros((L, S, 0)) if log_y is None else np.asarray(log_y, dtype=float).reshape(L, S, -1)
    n, ybar, ss = _sufficient(log_y, np.ones(log_y.shape, dtype=bool))
    p = prior_from_standard(1.0, assumed_cv)
    m0 = p.m + np.log(standard)
    kn = p.kappa + n
    mn = (p.kappa * m0 + n * ybar) / kn
    an = p.a + n / 2
    bn = p.b + ss / 2 + p.kappa * n * (ybar - m0) ** 2 / (2 * kn)
    rng = np.random.default_rng(seed)
    s2 = bn / rng.gamma(an, size=(n_draws, L, S))
    mu = mn + np.sqrt(s2 / kn) * rng.standard_normal((n_draws, L, S))
    return Draws(mean_time=np.exp(mu + s2 / 2), mu=mu, sigma=np.sqrt(s2))


def sample_mean(log_y: np.ndarray, level: float = 0.90) -> dict[str, np.ndarray]:
    """Mean of the pilot cycles with a t-interval. Needs at least 2 cycles."""
    y = np.exp(log_y)
    n = y.shape[-1]
    est = y.mean(axis=-1)
    half = stats.t.ppf((1 + level) / 2, n - 1) * y.std(axis=-1, ddof=1) / math.sqrt(n)
    return {"estimate": est, "lo": est - half, "hi": est + half}


# ---- Ground truth generator (SYNTHETIC; numbers fixed in D21 and D23) ------------------------

FAMILIES = ("kitting", "press", "fastening", "test")
STATION_FAMILY = np.array([0, 1, 1, 2, 2, 2, 3, 3])
REFS_PER_FAMILY = 5
BIAS_MEAN, BIAS_SD, STATION_SD = 0.10, 0.15, 0.08
CV_RANGE = (0.08, 0.30)
STANDARD_RANGE = (2.5, 5.0)
ARMS = ("main", "no_family_structure", "micro_stops", "shifted_references", "variable_stops")
STOP_SHARE, STOP_FACTOR = 0.05, 3.0
STOP_SHARE_RANGE, STOP_FACTOR_RANGE = (0.0, 0.10), (2.0, 5.0)
REFERENCE_SHIFT = 0.15


@dataclass(frozen=True)
class Truth:
    arm: str
    standard: np.ndarray  # (lines, stations)
    true_mean: np.ndarray  # (lines, stations) true mean cycle time, minutes
    log_y: np.ndarray  # (lines, stations, n_max) log pilot cycles
    ref_ratio: np.ndarray  # (lines, refs)
    ref_family: np.ndarray  # (refs,)
    family: np.ndarray  # (stations,)


def generate(arm: str = "main", lines: int = 400, n_max: int = 30, seed: int = 20261110) -> Truth:
    if arm not in ARMS:
        raise ValueError(f"unknown arm {arm!r}; choose from {ARMS}")
    rng = np.random.default_rng([seed, ARMS.index(arm)])
    fam, S, K = STATION_FAMILY, STATION_FAMILY.size, len(FAMILIES)
    ref_family = np.repeat(np.arange(K), REFS_PER_FAMILY)
    standard = rng.uniform(*STANDARD_RANGE, size=(lines, S))
    cv = rng.uniform(*CV_RANGE, size=(lines, S))
    sig = np.sqrt(np.log1p(cv**2))
    beta = rng.normal(BIAS_MEAN, BIAS_SD, size=(lines, K))
    if arm == "no_family_structure":
        # Same marginal spread of the bias, but nothing shared within a family.
        total_sd = math.hypot(BIAS_SD, STATION_SD)
        ratio = rng.normal(BIAS_MEAN, total_sd, size=(lines, S))
        ref_ratio = rng.normal(BIAS_MEAN, total_sd, size=(lines, ref_family.size))
    else:
        ratio = beta[:, fam] + rng.normal(0, STATION_SD, size=(lines, S))
        ref_ratio = beta[:, ref_family] + rng.normal(0, STATION_SD, size=(lines, ref_family.size))
    if arm == "shifted_references":
        ratio = ratio + REFERENCE_SHIFT
    # `ratio` is the log of (median cycle / standard), as for the reference stations.
    mu = np.log(standard) + ratio
    log_y = mu[..., None] + sig[..., None] * rng.standard_normal((lines, S, n_max))
    true_mean = np.exp(mu + sig**2 / 2)
    if arm == "micro_stops":
        stop = rng.random((lines, S, n_max)) < STOP_SHARE
        log_y = log_y + stop * math.log(STOP_FACTOR)
        true_mean = true_mean * (1 + STOP_SHARE * (STOP_FACTOR - 1))
    if arm == "variable_stops":
        share = rng.uniform(*STOP_SHARE_RANGE, size=(lines, S))
        factor = rng.uniform(*STOP_FACTOR_RANGE, size=(lines, S))
        stop = rng.random((lines, S, n_max)) < share[..., None]
        log_y = log_y + stop * np.log(factor)[..., None]
        true_mean = true_mean * (1 + share * (factor - 1))
    return Truth(arm=arm, standard=standard, true_mean=true_mean, log_y=log_y, ref_ratio=ref_ratio,
                 ref_family=ref_family, family=fam)


def _score(est: dict[str, np.ndarray], truth: np.ndarray) -> dict[str, float | None]:
    err = np.abs(est["estimate"] / truth - 1)
    out: dict[str, float | None] = {"mape": float(err.mean()), "bias": float((est["estimate"] / truth - 1).mean()),
                                    "coverage": None, "rel_width": None}
    if "lo" in est:
        out["coverage"] = float(((est["lo"] <= truth) & (truth <= est["hi"])).mean())
        out["rel_width"] = float(((est["hi"] - est["lo"]) / truth).mean())
    return out


def validate(arm: str = "main", lines: int = 400, seed: int = 20261110, iters: int = 1500,
             robust_weight: float = ROBUST_WEIGHT, stops: bool = True) -> dict:
    """Error and 90% interval coverage of each method against the known truth, by number of pilot cycles."""
    t = generate(arm, lines=lines, seed=seed)
    true_bn = t.true_mean.max(axis=1)
    rows = []
    for n in N_LEVELS:
        y = t.log_y[..., :n] if n else None
        hier = fit_hierarchical(t.standard, t.family, y, t.ref_ratio, t.ref_family, robust_weight=robust_weight,
                                stops=stops, iters=iters, seed=seed + n)
        ind = fit_independent(t.standard, y, seed=seed + n)
        rhat = hier.rhat()
        methods = {
            "engineer": {"station": _score({"estimate": t.standard}, t.true_mean),
                         "bottleneck": _score({"estimate": t.standard.max(axis=1)}, true_bn)},
            "independent_prior": {"station": _score(ind.summary(), t.true_mean), "bottleneck": _score(ind.bottleneck(), true_bn)},
            "hierarchical": {"station": _score(hier.summary(), t.true_mean), "bottleneck": _score(hier.bottleneck(), true_bn)},
        }
        if n >= 2:
            sm = sample_mean(y)
            methods["sample_mean"] = {"station": _score(sm, t.true_mean),
                                      "bottleneck": _score({"estimate": sm["estimate"].max(axis=1)}, true_bn)}
        rows.append({"n": n, "methods": methods,
                     "rhat": {"max": float(rhat.max()), "share_below_1_1": float((rhat < 1.1).mean())}})
    return {"arm": arm, "lines": lines, "stations": int(t.family.size), "seed": seed, "level": 0.90,
            "robust_weight": robust_weight, "stops": stops,
            "station_estimates": lines * int(t.family.size), "rows": rows}
