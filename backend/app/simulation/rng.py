"""Keyed random streams, adapted from the archived benchmark (`archival_research/line_twin/rng.py`).

Every random quantity comes from a generator seeded by a key that names WHAT is drawn (seed,
replication, station, server, purpose), not by the order in which code asks for it. The k-th
processing time at a station is built from the k-th standard normal of that station's stream under
every scenario, so a baseline and an action run see the same underlying randomness (common random
numbers) while replications stay independent.

Keys are integers only. Python's hash() of a string is salted per process and is never used.
"""
from __future__ import annotations

import enum
import math

import numpy as np


class Kind(enum.IntEnum):
    PROCESS = 1  # standard normals for task-element times
    TTF = 2  # unit exponentials for operating time to failure
    REPAIR = 3  # standard normals for repair times
    POSTERIOR = 4  # epistemic parameter draws
    OBSERVATION = 5  # synthetic time-study and downtime observations


def keyed_rng(seed: int, kind: Kind, *key: int) -> np.random.Generator:
    parts = [int(seed), int(kind), *(int(k) for k in key)]
    if any(p < 0 for p in parts):
        raise ValueError(f"keys must be non-negative integers, got {parts}")
    return np.random.default_rng(np.random.SeedSequence(parts))


class Stream:
    """Buffered scalar draws from one keyed generator (standard normal or unit exponential)."""

    def __init__(self, rng: np.random.Generator, dist: str, block: int = 512):
        self._rng, self._dist, self._block = rng, dist, block
        self._buf = np.empty(0)
        self._i = 0

    def next(self) -> float:
        if self._i >= self._buf.size:
            self._buf = (
                self._rng.standard_normal(self._block)
                if self._dist == "normal"
                else self._rng.standard_exponential(self._block)
            )
            self._i = 0
        v = self._buf[self._i]
        self._i += 1
        return float(v)


def lognormal_from_z(z: float, mean: float, cv: float) -> float:
    """Lognormal value with the given mean and coefficient of variation from a standard normal z."""
    if cv <= 0:
        return float(mean)
    s2 = math.log1p(cv * cv)
    return float(math.exp(math.log(mean) - s2 / 2 + math.sqrt(s2) * z))
