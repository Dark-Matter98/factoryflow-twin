"""Epistemic parameter uncertainty from limited (synthetic) observations (spec section 8).

- Cycle-time task elements: log times y ~ Normal(mu, sigma^2) with a conjugate Normal-Inverse-Gamma
  prior centred on the configured standard time (NIG code adapted from the archived `bayes.py`).
- Failure modes (D6): the failure rate per busy minute has a Gamma prior with mean 1 / configured
  MTBF and shape 2, updated by the observed failure count over the observed busy minutes.
- Repair times: NIG on log repair durations, centred on the configured repair mean.

Draws use keyed uniforms through inverse CDFs, so a given draw index is reproducible. Every draw is
positive by construction (lognormal times, Gamma rates).
"""
from __future__ import annotations

import csv
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.special import gammaincinv, ndtri

from app.models.factory import DATA_DIR, Factory
from app.simulation.rng import Kind, keyed_rng

PRIOR_KAPPA0 = 2.0
PRIOR_A0 = 3.0
FAILURE_PRIOR_SHAPE = 2.0


@dataclass(frozen=True)
class NIG:
    m: float
    kappa: float
    a: float
    b: float

    def update(self, log_y) -> NIG:
        y = np.asarray(log_y, dtype=float)
        n = y.size
        if n == 0:
            return self
        ybar = float(y.mean())
        ss = float(((y - ybar) ** 2).sum())
        kn = self.kappa + n
        return NIG(m=(self.kappa * self.m + n * ybar) / kn, kappa=kn, a=self.a + n / 2,
                   b=self.b + ss / 2 + self.kappa * n * (ybar - self.m) ** 2 / (2 * kn))

    def draw(self, u1: np.ndarray, u2: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        s2 = self.b / gammaincinv(self.a, u1)  # InvGamma(a, b)
        mu = self.m + np.sqrt(s2 / self.kappa) * ndtri(u2)
        return mu, np.sqrt(s2)


def prior_from_standard(mean: float, cv: float) -> NIG:
    """Prior mean time = the configured standard time; E[sigma^2] matches the configured CV."""
    s2 = math.log1p(max(cv, 0.02) ** 2)
    return NIG(m=math.log(mean) - s2 / 2, kappa=PRIOR_KAPPA0, a=PRIOR_A0, b=s2 * (PRIOR_A0 - 1))


def mean_cv(mu, sig):
    """Lognormal mean and CV from log-scale parameters."""
    return np.exp(mu + sig**2 / 2), np.sqrt(np.expm1(sig**2))


@dataclass
class Observations:
    cycles: dict[tuple[str, str], list[float]]
    exposure: dict[str, float]  # failure mode -> observed busy minutes
    failures: dict[str, list[float]]  # failure mode -> observed repair durations (one per failure)


def load_observations(path: str | Path | None = None) -> Observations:
    p = Path(path) if path else DATA_DIR / "demo_observations.csv"
    cycles: dict[tuple[str, str], list[float]] = {}
    exposure: dict[str, float] = {}
    failures: dict[str, list[float]] = {}
    with open(p, newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            v = float(r["value"])
            if v <= 0:
                raise ValueError(f"non-positive observation: {r}")
            if r["record_type"] == "cycle_time":
                cycles.setdefault((r["station_id"], r["element_id"]), []).append(v)
            elif r["record_type"] == "failure_exposure":
                exposure[r["failure_mode_id"]] = exposure.get(r["failure_mode_id"], 0.0) + v
            elif r["record_type"] == "failure_event":
                failures.setdefault(r["failure_mode_id"], []).append(v)
    return Observations(cycles, exposure, failures)


@dataclass
class Posterior:
    cycle: dict[tuple[str, str], NIG]
    cycle_n: dict[tuple[str, str], int]
    rate: dict[str, tuple[float, float]]  # mode -> (shape, rate) of the Gamma posterior on failures/busy min
    fail_n: dict[str, int]
    fail_exposure: dict[str, float]
    repair: dict[str, NIG]
    repair_n: dict[str, int]


def build_posterior(f: Factory, obs: Observations) -> Posterior:
    cycle, cycle_n, rate, fail_n, expo, repair, repair_n = {}, {}, {}, {}, {}, {}, {}
    for st in f.stations:
        for c in st.components:
            key = (st.id, c.id)
            ys = obs.cycles.get(key, [])
            cycle[key] = prior_from_standard(c.mean_min, c.cv).update(np.log(ys) if ys else [])
            cycle_n[key] = len(ys)
        for m in st.failures:
            n = len(obs.failures.get(m.id, []))
            e = obs.exposure.get(m.id, 0.0)
            rate[m.id] = (FAILURE_PRIOR_SHAPE + n, FAILURE_PRIOR_SHAPE * m.mtbf_op_min + e)
            fail_n[m.id], expo[m.id] = n, e
            rs = obs.failures.get(m.id, [])
            repair[m.id] = prior_from_standard(m.repair_mean_min, m.repair_cv).update(np.log(rs) if rs else [])
            repair_n[m.id] = len(rs)
    return Posterior(cycle, cycle_n, rate, fail_n, expo, repair, repair_n)


def draw_parameters(post: Posterior, n_draws: int, seed: int) -> dict[str, np.ndarray]:
    """Posterior draws as named arrays of length n_draws.

    Names: `cycle:S4.fasten:mean`, `cycle:S4.fasten:cv`, `mtbf:S5_fix`, `repair:S5_fix:mean`, ...
    """
    out: dict[str, np.ndarray] = {}
    for j, (key, g) in enumerate(sorted(post.cycle.items())):
        u = np.clip(keyed_rng(seed, Kind.POSTERIOR, 1, j).random((2, n_draws)), 1e-12, 1 - 1e-12)
        mu, sig = g.draw(u[0], u[1])
        mean, cv = mean_cv(mu, sig)
        out[f"cycle:{key[0]}.{key[1]}:mean"], out[f"cycle:{key[0]}.{key[1]}:cv"] = mean, cv
    for j, (mid, (a, b)) in enumerate(sorted(post.rate.items())):
        u = np.clip(keyed_rng(seed, Kind.POSTERIOR, 2, j).random(n_draws), 1e-12, 1 - 1e-12)
        lam = gammaincinv(a, u) / b
        out[f"mtbf:{mid}"] = 1.0 / lam
        u = np.clip(keyed_rng(seed, Kind.POSTERIOR, 3, j).random((2, n_draws)), 1e-12, 1 - 1e-12)
        mu, sig = post.repair[mid].draw(u[0], u[1])
        mean, cv = mean_cv(mu, sig)
        out[f"repair:{mid}:mean"], out[f"repair:{mid}:cv"] = mean, cv
    return out


def factory_at(f: Factory, theta: dict[str, np.ndarray], m: int) -> Factory:
    """The factory with draw m's parameter values substituted."""
    d = f.model_dump()
    for st in d["stations"]:
        for c in st["components"]:
            k = f"cycle:{st['id']}.{c['id']}"
            if f"{k}:mean" in theta:
                c["mean_min"], c["cv"] = float(theta[f"{k}:mean"][m]), float(min(theta[f"{k}:cv"][m], 2.0))
        for fm in st["failures"]:
            if f"mtbf:{fm['id']}" in theta:
                fm["mtbf_op_min"] = float(theta[f"mtbf:{fm['id']}"][m])
                fm["repair_mean_min"] = float(theta[f"repair:{fm['id']}:mean"][m])
                fm["repair_cv"] = float(min(theta[f"repair:{fm['id']}:cv"][m], 2.0))
    return Factory.model_validate(d)


def posterior_summary(f: Factory, post: Posterior, obs: Observations, n_draws: int = 4000, seed: int = 0) -> dict:
    """Per-parameter posterior means, 90% credible intervals and a posterior predictive check."""
    th = draw_parameters(post, n_draws, seed)
    rng = np.random.default_rng(seed)
    elements = []
    for st in f.stations:
        for c in st.components:
            key = (st.id, c.id)
            mean = th[f"cycle:{st.id}.{c.id}:mean"]
            ys = obs.cycles.get(key, [])
            ppc = None
            if len(ys) >= 3:
                # Posterior predictive p-values of the observed mean and SD of log times: replicate
                # a study of the same size from each posterior draw.
                g = post.cycle[key]
                u = np.clip(rng.random((2, 2000)), 1e-12, 1 - 1e-12)
                mu, sig = g.draw(u[0], u[1])
                rep = mu + sig * rng.standard_normal((len(ys), 2000))
                ly = np.log(ys)
                ppc = {"mean": float(np.mean(rep.mean(axis=0) >= ly.mean())),
                       "sd": float(np.mean(rep.std(axis=0, ddof=1) >= ly.std(ddof=1)))}
            elements.append({
                "station_id": st.id, "element_id": c.id, "name": c.name, "configured_mean_min": c.mean_min,
                "n_obs": len(ys), "obs_mean_min": float(np.mean(ys)) if ys else None,
                "posterior_mean_min": float(mean.mean()),
                "ci90": [float(np.quantile(mean, 0.05)), float(np.quantile(mean, 0.95))],
                "ppc_p_value": ppc,
            })
    modes = []
    for st in f.stations:
        for fm in st.failures:
            mt = th[f"mtbf:{fm.id}"]
            rp = th[f"repair:{fm.id}:mean"]
            modes.append({
                "station_id": st.id, "mode_id": fm.id, "name": fm.name, "configured_mtbf_op_min": fm.mtbf_op_min,
                "n_failures": post.fail_n[fm.id], "observed_busy_min": post.fail_exposure[fm.id],
                "mtbf_posterior_median": float(np.median(mt)),
                "mtbf_ci90": [float(np.quantile(mt, 0.05)), float(np.quantile(mt, 0.95))],
                "repair_posterior_mean": float(rp.mean()),
                "repair_ci90": [float(np.quantile(rp, 0.05)), float(np.quantile(rp, 0.95))],
            })
    return {"label": "Epistemic uncertainty from synthetic observations (data/demo_observations.csv)",
            "elements": elements, "failure_modes": modes}
