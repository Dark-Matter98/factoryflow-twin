"""Small statistics helpers: t intervals and paired bootstrap (bootstrap adapted from the archived
benchmark's `evaluate.py`)."""
from __future__ import annotations

import math

import numpy as np
from scipy import stats


def mean_ci(values, level: float = 0.95) -> dict:
    """Mean with a t interval. With one value the interval is undefined (None)."""
    x = np.asarray(values, dtype=float)
    n = x.size
    m = float(x.mean()) if n else math.nan
    if n < 2:
        return {"mean": m, "lo": None, "hi": None, "sd": None, "n": int(n)}
    sd = float(x.std(ddof=1))
    h = float(stats.t.ppf(0.5 + level / 2, n - 1) * sd / math.sqrt(n))
    return {"mean": m, "lo": m - h, "hi": m + h, "sd": sd, "n": int(n)}


def bootstrap_ci(values, n: int = 5000, seed: int = 0, level: float = 0.95) -> tuple[float, float]:
    """Percentile bootstrap interval for the mean."""
    x = np.asarray(values, dtype=float)
    rng = np.random.default_rng(seed)
    means = x[rng.integers(0, len(x), size=(n, len(x)))].mean(axis=1)
    tail = (1 - level) / 2 * 100
    return float(np.percentile(means, tail)), float(np.percentile(means, 100 - tail))


def quantiles(values, qs=(0.05, 0.5, 0.95)) -> dict:
    x = np.asarray(values, dtype=float)
    return {f"p{int(q * 100):02d}": float(np.quantile(x, q)) for q in qs}
