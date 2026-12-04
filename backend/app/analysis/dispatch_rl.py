"""Handler dispatching: fixed rules against a learned policy (workstream W3a, decision D40).

The decision: each time the shared handler is free and several transfers wait, which one it takes.
Every policy runs the same seed and replication indices (common random numbers), so policies are
compared by paired differences in good units per shift.

The learned policy is a small network that scores each waiting transfer (`simulation/dispatch.py`).
It is trained by reinforcement: play whole shifts, use good units as the reward, and move the
weights toward the perturbations that earned more (evolution strategies with antithetic pairs and
rank shaping). No gradients and no ML library are needed. Seeds used for training, for choosing the
checkpoint and for the final test are disjoint.
"""
from __future__ import annotations

from collections.abc import Sequence

import numpy as np

from app.analysis.stats import mean_ci
from app.models.factory import Factory
from app.services import run_service
from app.simulation.dispatch import N_WEIGHTS
from app.simulation.line import LineModel, simulate
from app.simulation.metrics import compute_kpis


def _run(args) -> list[float]:
    f, policy, seed, reps = args
    return [float(compute_kpis(simulate(f, seed=seed, replication=r, dispatch=policy))["good_units"]) for r in reps]


def good_units(f: Factory, policies: Sequence, seed: int, reps: int, parallel: bool = True) -> list[np.ndarray]:
    """Good units per replication for each policy, on the same replications."""
    idx = list(range(reps))
    piece = max(1, -(-reps * len(policies) // (run_service._workers() * 2))) if parallel else reps
    tasks = [(pi, (f, p, seed, idx[i:i + piece])) for pi, p in enumerate(policies) for i in range(0, reps, piece)]
    outs = run_service._pool_map(_run, [t for _, t in tasks], 1) if parallel else [_run(t) for _, t in tasks]
    res: list[list[float]] = [[] for _ in policies]
    for (pi, _), o in zip(tasks, outs, strict=True):
        res[pi].extend(o)
    return [np.array(r) for r in res]


def compare(f: Factory, policies: dict, seed: int, reps: int, reference: str, parallel: bool = True) -> dict:
    """Each policy's mean good units and its paired difference against the reference policy."""
    names = list(policies)
    g = dict(zip(names, good_units(f, [policies[n] for n in names], seed, reps, parallel), strict=True))
    demand = f.demand_units_per_shift
    return {n: {"good_units": mean_ci(g[n], 0.95), "share_meeting_demand": float((g[n] >= demand).mean()),
                "vs_reference": mean_ci(g[n] - g[reference], 0.95)} for n in names}


def settled(f: Factory, run_in_shifts: int = 1) -> Factory:
    """The same line, measured after it has filled: the warm-up is extended by whole shifts (D44).

    With a saturated handler the line is still filling after the standard 120-minute warm-up, so a
    policy that keeps fewer parts in the line finishes more units in the first shift without making
    more per shift afterwards. On the settled line good units per shift is the sustained rate.
    """
    cal = f.calendar
    return f.model_copy(update={"calendar": cal.model_copy(update={"warmup_min": cal.warmup_min + run_in_shifts * cal.scheduled_min})})


def _use(args) -> list[list[float]]:
    f, policy, seed, reps = args
    h, out = f.transport.handler, []
    for rep in reps:
        m = LineModel(f, seed, rep, None, policy)
        start: list[float] = []

        def snap(m=m, start=start):
            yield m.env.timeout(m.t0)
            start.extend([m.n_released, m.finished, m.handler.trips, m.handler.distance_m, m.handler.loaded_distance_m])

        m.env.process(snap())
        m.run()
        minutes = m.t_end - m.t0
        trips = m.handler.trips - start[2]
        dist, loaded = m.handler.distance_m - start[3], m.handler.loaded_distance_m - start[4]
        empty = (dist - loaded) / h.speed_m_per_min
        busy = empty + loaded / h.speed_m_per_min + trips * (h.pickup_min + h.drop_min)
        out.append([m.finished_in_window, m.n_released - start[0], trips, start[0] - start[1], m.n_released - m.finished,
                    empty / minutes, 1.0 - busy / minutes])
    return out


USE_FIELDS = ("good_units", "released", "trips", "parts_in_line_at_start", "parts_in_line_at_cutoff", "empty_travel_share",
              "idle_share")


def handler_use(f: Factory, policies: dict, seed: int, reps: int, parallel: bool = True) -> dict:
    """Per policy, means over the shifts of: good units, parts released, handler trips, parts in the line at the
    start and at the cutoff of the measured shift, and the shares of the shift the handler drives empty and waits."""
    names, idx = list(policies), list(range(reps))
    piece = max(1, -(-reps * len(names) // (run_service._workers() * 2))) if parallel else reps
    tasks = [(n, (f, policies[n], seed, idx[i:i + piece])) for n in names for i in range(0, reps, piece)]
    outs = run_service._pool_map(_use, [t for _, t in tasks], 1) if parallel else [_use(t) for _, t in tasks]
    rows: dict[str, list] = {n: [] for n in names}
    for (n, _), o in zip(tasks, outs, strict=True):
        rows[n].extend(o)
    return {n: dict(zip(USE_FIELDS, np.mean(rows[n], axis=0).tolist(), strict=True)) for n in names}


def train(f: Factory, seed: int, iterations: int = 40, pairs: int = 16, shifts: int = 8, sigma: float = 0.3,
          lr: float = 0.2, init_seed: int = 0, val_seed: int | None = None, val_shifts: int = 30,
          log=None, init_weights=None, fixed: dict | None = None, val_every: int = 5, parallel: bool = True) -> dict:
    """Evolution strategies on the scorer's weights.

    Each iteration draws `pairs` perturbations, plays each and its mirror image on the same `shifts`
    training shifts (new shifts every iteration), and steps along the rank-weighted perturbations.
    Every `val_every` iterations the current weights are scored on the validation shifts; the best-scoring
    weights are returned. The validation seed must not be the test seed.

    `init_weights` starts from given weights (for example `dispatch.nearest_weights`), and the start is
    then scored on the validation shifts too, so a run that never improves returns its start.
    `fixed` holds inputs at constants for every candidate (see `MlpPolicy`).
    """
    rng = np.random.default_rng(init_seed)
    w = rng.normal(0.0, 0.1, N_WEIGHTS) if init_weights is None else np.asarray(init_weights, dtype=float).copy()

    def spec(x):
        return ("mlp", x.tolist(), fixed) if fixed else ("mlp", x.tolist())

    best = {"score": -np.inf, "weights": w.copy(), "iteration": 0}
    history = []
    if init_weights is not None and val_seed is not None:
        best["score"] = float(good_units(f, [spec(w)], val_seed, val_shifts, parallel)[0].mean())
        history.append({"iteration": 0, "validation": best["score"]})
    for it in range(1, iterations + 1):
        eps = rng.normal(0.0, 1.0, (pairs, w.size))
        cands = [spec(w + sgn * sigma * e) for e in eps for sgn in (1, -1)]
        outs = good_units(f, cands, seed + it, shifts, parallel)
        score = np.array([o.mean() for o in outs]).reshape(pairs, 2)
        ranks = score.ravel().argsort().argsort().reshape(pairs, 2) / (2 * pairs - 1) - 0.5
        w = w + lr / (pairs * sigma) * ((ranks[:, 0] - ranks[:, 1])[:, None] * eps).sum(axis=0) * sigma
        row = {"iteration": it, "train_mean": float(score.mean()), "train_best": float(score.max())}
        if val_seed is not None and (it % val_every == 0 or it == iterations):
            v = float(good_units(f, [spec(w)], val_seed, val_shifts, parallel)[0].mean())
            row["validation"] = v
            if v > best["score"]:
                best = {"score": v, "weights": w.copy(), "iteration": it}
        history.append(row)
        if log:
            log(row)
    if val_seed is None:
        best = {"score": float("nan"), "weights": w.copy(), "iteration": iterations}
    return {"weights": best["weights"].tolist(), "chosen_iteration": best["iteration"], "validation": best["score"],
            "history": history, "fixed": fixed,
            "settings": {"seed": seed, "iterations": iterations, "pairs": pairs, "shifts": shifts,
                         "sigma": sigma, "lr": lr, "init_seed": init_seed, "val_seed": val_seed,
                         "val_shifts": val_shifts, "started_from_given_weights": init_weights is not None}}


BUSY_LIMIT = 0.93    # below this share of the shift busy, and
SPREAD_LIMIT = 0.5   # with nearest within this many units of first come first served, dispatching is said not to matter
NO_CLOCK = {9: 0.0}  # the learned policy does not see the time of day (D44)
QUICK_LABELS = {"fcfs": "First come, first served", "nearest": "Nearest pickup first", "learned": "Learned for this line"}


def quick_dispatch(spec, seed: int = 42, handler_everywhere: bool = False, iterations: int = 30, pairs: int = 16,
                   shifts: int = 6, screen_reps: int = 30, test_reps: int = 100, parallel: bool = True) -> dict:
    """For the line as entered (or with the handler on every gap): first come first served, nearest and a policy
    trained here, on settled shifts the training never saw.

    Sized for an interactive request. Seeds: `seed` screens the handler's load, `seed + 1` chooses the checkpoint,
    `seed + 2` is the test, training shifts start at `seed + 1000`. The policy is trained only when dispatching
    can matter. `scripts/run_dispatch_settled.py` is the long study.
    """
    import time

    from app.analysis import placement
    from app.simulation.dispatch import nearest_weights

    base = placement.baseline_design(spec)
    design = (base[0], *([1] * (len(base) - 1))) if handler_everywhere else base
    f = placement.build(spec, design)
    out = {"stations": spec.station_ids(), "demand": spec.demand_units_per_shift, "design": list(design),
           "design_label": placement.describe(spec, design), "handler_gaps": int(sum(design[1:])),
           "handler_everywhere": handler_everywhere, "busy_limit": BUSY_LIMIT, "spread_limit": SPREAD_LIMIT,
           "matters": False, "policies": [], "training": None, "screen": None,
           "test": {"seed": seed + 2, "replications": test_reps, "level": 0.95},
           "label": "Simulation result for the line as entered, on shifts measured after the line has run for one shift. "
                    "The learned policy is trained in this request with a short budget and only for this line. "
                    "Not validated against a real plant."}
    if out["handler_gaps"] < 2:
        return out  # with fewer than two handler gaps the handler never has two transfers to choose from
    fs = settled(f)
    sc = handler_use(fs, {"fcfs": "fcfs", "nearest": "nearest"}, seed, screen_reps, parallel)
    busy = 1.0 - sc["fcfs"]["idle_share"]
    spread = sc["nearest"]["good_units"] - sc["fcfs"]["good_units"]
    out["screen"] = {"seed": seed, "replications": screen_reps, "handler_busy_share": busy, "nearest_minus_fcfs": spread}
    out["matters"] = bool(busy >= BUSY_LIMIT or abs(spread) > SPREAD_LIMIT)
    policies: dict = {"fcfs": "fcfs", "nearest": "nearest"}
    if out["matters"] and iterations > 0:
        t0 = time.time()
        tr = train(fs, seed + 1000, iterations=iterations, pairs=pairs, shifts=shifts, val_seed=seed + 1, val_shifts=30,
                   val_every=5, init_weights=nearest_weights(), fixed=NO_CLOCK, parallel=parallel)
        policies["learned"] = ("mlp", tr["weights"], NO_CLOCK)
        out["training"] = {"iterations": iterations, "shifts_played": iterations * pairs * 2 * shifts,
                           "chosen_iteration": tr["chosen_iteration"], "kept_the_start": tr["chosen_iteration"] == 0,
                           "seconds": round(time.time() - t0, 1)}
    names = list(policies)
    g = dict(zip(names, good_units(fs, [policies[n] for n in names], seed + 2, test_reps, parallel), strict=True))
    use = handler_use(fs, policies, seed + 2, min(test_reps, 40), parallel)
    out["policies"] = [{"id": n, "label": QUICK_LABELS[n], "good_units": mean_ci(g[n], 0.95),
                        "share_meeting_demand": float((g[n] >= spec.demand_units_per_shift).mean()),
                        "vs_fcfs": mean_ci(g[n] - g["fcfs"], 0.95), "vs_nearest": mean_ci(g[n] - g["nearest"], 0.95),
                        "handler_busy_share": 1.0 - use[n]["idle_share"], "empty_travel_share": use[n]["empty_travel_share"],
                        "parts_in_line": use[n]["parts_in_line_at_cutoff"]} for n in names]
    return out


STUDY_CASES = {"demo_all_handler": ("demo", (3, 1, 1, 1, 1, 1)), "template_five_gaps": ("eight_station", (4, 0, 1, 1, 1, 1, 1, 0))}


def study_case(case: str, policy: str):
    """A study line (D44) as a spec with the study design, settled, and the named policy for it.

    `policy` is "fcfs", "nearest" or "learned"; the learned weights are the shipped study policy in
    `data/policies/dispatch_study.json` (trained for that line only).
    """
    import json

    from app.analysis import placement
    from app.models.linespec import LineSpec, load_templates
    from app.services.jobs import ROOT

    if case not in STUDY_CASES:
        raise ValueError(f"unknown study case {case!r}; known: {', '.join(STUDY_CASES)}")
    template_id, design = STUDY_CASES[case]
    spec = LineSpec.model_validate(next(t for t in load_templates() if t["template_id"] == template_id)["spec"])
    spec = placement.design_spec(spec, design)
    if policy in ("fcfs", "nearest"):
        return spec, policy
    if policy != "learned":
        raise ValueError(f"unknown policy {policy!r}; known: fcfs, nearest, learned")
    doc = json.loads((ROOT / "data" / "policies" / "dispatch_study.json").read_text(encoding="utf-8"))[case]
    return spec, ("mlp", doc["weights"], {int(k): v for k, v in doc["fixed_inputs"].items()})
