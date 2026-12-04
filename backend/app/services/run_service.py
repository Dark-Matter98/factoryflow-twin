"""Batch execution of simulation runs, in a process pool when the batch is large.

A task is (factory, seed, replication). Workers return KPI dicts only; traces stay in the worker.
Results are identical whether a batch runs in the pool or in this process.
"""
from __future__ import annotations

import os
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool

from app.models.factory import Factory
from app.simulation.line import simulate
from app.simulation.metrics import compute_kpis

POOL_THRESHOLD = 48
_pool: ProcessPoolExecutor | None = None


def _workers() -> int:
    return max(1, min(16, (os.cpu_count() or 2) - 2))


def _get_pool() -> ProcessPoolExecutor:
    global _pool
    if _pool is None:
        _pool = ProcessPoolExecutor(max_workers=_workers())
    return _pool


def shutdown_pool() -> None:
    """Stop the worker processes without waiting for queued work (used on API shutdown)."""
    global _pool
    if _pool is not None:
        _pool.shutdown(wait=False, cancel_futures=True)
        _pool = None


def _pool_map(fn, items, chunksize: int):
    """Map over the pool; if the pool broke (a worker died), rebuild it once and retry."""
    global _pool
    try:
        return list(_get_pool().map(fn, items, chunksize=chunksize))
    except BrokenProcessPool:
        _pool = None
        return list(_get_pool().map(fn, items, chunksize=chunksize))


def _run_one(args: tuple[Factory, int, int]) -> dict:
    f, seed, rep = args
    return compute_kpis(simulate(f, seed=seed, replication=rep))


def run_batch(tasks: list[tuple[Factory, int, int]], parallel: bool | None = None) -> list[dict]:
    use_pool = (len(tasks) >= POOL_THRESHOLD) if parallel is None else parallel
    if not use_pool or _workers() == 1:
        return [_run_one(t) for t in tasks]
    chunk = max(1, len(tasks) // (_workers() * 4))
    return _pool_map(_run_one, tasks, chunk)


def replicate(f: Factory, seed: int, reps: int, parallel: bool | None = None) -> list[dict]:
    return run_batch([(f, seed, r) for r in range(reps)], parallel)


def _run_group(args: tuple[Factory, int, list[int]]) -> list[tuple[int, float, float]]:
    """(good units, mean WIP, mean flow time) for each replication index of one factory."""
    f, seed, reps = args
    out = []
    for r in reps:
        k = compute_kpis(simulate(f, seed=seed, replication=r))
        out.append((k["good_units"], k["wip"]["avg"], k["flow_time_min"]["mean"]))
    return out


def run_groups(groups: list[tuple[Factory, int, list[int]]], parallel: bool | None = None) -> list[list[tuple]]:
    """Run many small groups (one factory, several replications each) with compact results."""
    n = sum(len(g[2]) for g in groups)
    use_pool = (n >= POOL_THRESHOLD) if parallel is None else parallel
    if not use_pool or _workers() == 1:
        return [_run_group(g) for g in groups]
    # A group is one task for one worker. Few groups with many replications each would leave most
    # workers idle, so long groups are cut into pieces and joined again in order. Each replication
    # has its own random streams, so the results do not depend on the cut.
    piece = max(1, -(-n // (_workers() * 2)))
    parts = [(gi, (f, seed, reps[i:i + piece])) for gi, (f, seed, reps) in enumerate(groups)
             for i in range(0, len(reps), piece)]
    out: list[list[tuple]] = [[] for _ in groups]
    for (gi, _), rows in zip(parts, _pool_map(_run_group, [p for _, p in parts], 1), strict=True):
        out[gi].extend(rows)
    return out
