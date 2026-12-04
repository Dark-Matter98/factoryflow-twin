"""Uncertainty-aware ranking and the recommendation (spec sections 7.2, 7.3 and 8).

Nested design: M epistemic draws (cycle-time, failure-rate and repair posteriors, and each action's
effect range) x R operational replications. Replication r of draw m uses keyed streams indexed
m * R + r for every action, so actions are compared under common random numbers.

- Incremental NPV of action a in draw m uses the mean over its R replications of
  (sold_a − sold_baseline): an expectation over operational variation for that draw's parameters.
  The spread of NPV across draws is the epistemic uncertainty (it also carries some residual
  Monte Carlo noise from the finite R, so intervals are slightly conservative).
- P(meet demand) = share of all M x R simulated shifts with good units >= demand (operational and
  epistemic together).
- Decision confidence = share of draws in which the action has the highest NPV among eligible
  actions. It is NOT the probability of meeting demand.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from app.analysis.economics import EconInputs, npv_vectorized
from app.analysis.stats import mean_ci
from app.analysis.uncertainty import build_posterior, draw_parameters, factory_at, load_observations
from app.models.factory import Factory
from app.models.scenario import Combination, Project, apply_action, effect_cap, with_effect
from app.services.run_service import run_groups
from app.simulation.rng import Kind, keyed_rng

BASELINE = "baseline"


@dataclass
class Design:
    seed: int
    draws: int
    reps: int
    theta: dict[str, np.ndarray]
    effects: dict[str, np.ndarray] = field(default_factory=dict)


def make_design(project: Project, seed: int = 42, draws: int = 40, reps: int = 8,
                observations=None) -> Design:
    post = build_posterior(project.factory, observations or load_observations())
    theta = draw_parameters(post, draws, seed)
    effects = {}
    for i, a in enumerate(project.actions):
        rng = getattr(a, "effect_range_pct", None)
        if rng:
            u = keyed_rng(seed, Kind.POSTERIOR, 4, i).random(draws)
            effects[a.id] = rng[0] + (rng[1] - rng[0]) * u
    return Design(seed, draws, reps, theta, effects)


def simulate_nested(project: Project, d: Design, action_ids: list[str], *, effect_scale: float = 1.0,
                    effect_fixed: dict[str, float] | None = None, transform=None) -> dict[str, np.ndarray]:
    """Good units with shape (M, R) for each requested action id (and `baseline`)."""
    acts = {a.id: a for a in project.actions}
    groups, keys = [], []
    for m in range(d.draws):
        fm = factory_at(project.factory, d.theta, m)
        if transform is not None:
            fm = transform(fm)
        for aid in action_ids:
            if aid == BASELINE or acts[aid].type == "do_nothing":
                f_a = fm
            else:
                a = acts[aid]
                if effect_fixed and aid in effect_fixed:
                    a = with_effect(a, effect_fixed[aid])
                elif aid in d.effects:
                    # Scaled effects are capped at the action's stated plausible maximum.
                    a = with_effect(a, min(d.effects[aid][m] * effect_scale, effect_cap(a)))
                elif isinstance(a, Combination):
                    # Members share the epistemic effect draw of the same single action.
                    a = a.model_copy(update={"members": [
                        with_effect(x, min(d.effects[x.id][m] * effect_scale, effect_cap(x)))
                        if x.id in d.effects else x for x in a.members]})
                ap = apply_action(fm, a)
                if not ap.feasible:
                    raise ValueError(f"{aid} infeasible in draw {m}: {ap.reasons}")
                f_a = ap.factory
            groups.append((f_a, d.seed, [m * d.reps + r for r in range(d.reps)]))
            keys.append((aid, m))
    res = run_groups(groups)
    out = {aid: np.zeros((d.draws, d.reps)) for aid in action_ids}
    for (aid, m), rows in zip(keys, res, strict=True):
        out[aid][m] = [g for g, _, _ in rows]
    return out


def econ_inputs(f: Factory, **over) -> EconInputs:
    e = f.economics
    return EconInputs(
        contribution_per_unit=over.get("contribution", e.contribution_per_unit_usd),
        shifts_per_year=f.calendar.shifts_per_year,
        horizon_years=over.get("horizon", e.horizon_years),
        discount_rate=over.get("rate", e.discount_rate),
        service_penalty_per_unit_short=e.service_penalty_usd_per_unit_short,
    )


def npv_draws(project: Project, goods: dict[str, np.ndarray], aid: str, demand: int, econ: EconInputs,
              capex_scale: float = 1.0, opex_scale: float = 1.0) -> np.ndarray:
    """Incremental NPV per draw of one action against the baseline."""
    a = next(x for x in project.actions if x.id == aid)
    base = goods[BASELINE]
    g = goods[aid] if a.type != "do_nothing" else base
    sold_over = project.factory.economics.overproduction_sold
    sold = (lambda x: x) if sold_over else (lambda x: np.minimum(x, demand))
    short = lambda x: np.maximum(0, demand - x)  # noqa: E731
    dsold = (sold(g) - sold(base)).mean(axis=1)
    dshort = (short(g) - short(base)).mean(axis=1)
    return npv_vectorized(dsold, dshort, a.capex_usd * capex_scale, a.opex_usd_per_year * opex_scale,
                          a.lead_time_weeks, econ)


def rank(project: Project, goods: dict[str, np.ndarray], demand: int | None = None,
         econ: EconInputs | None = None, service_threshold: float | None = None,
         budget: float | None = None, capex_scale: dict[str, float] | None = None,
         opex_scale: float = 1.0, infeasible: dict[str, list[str]] | None = None) -> dict:
    f = project.factory
    D = demand or f.demand_units_per_shift
    econ = econ or econ_inputs(f)
    budget = f.economics.capital_budget_usd if budget is None else budget
    capex_scale = capex_scale or {}
    infeasible = infeasible or {}
    rows, npvs = [], {}
    for a in project.actions:
        row = {"id": a.id, "name": a.name, "type": a.type, "capex_usd": a.capex_usd * capex_scale.get(a.id, 1.0),
               "opex_usd_per_year": a.opex_usd_per_year * opex_scale, "lead_time_weeks": a.lead_time_weeks}
        if a.id in infeasible or (a.type != "do_nothing" and a.id not in goods):
            row.update(status="infeasible", reasons=infeasible.get(a.id, ["not simulated"]))
            rows.append(row)
            continue
        g = goods[BASELINE] if a.type == "do_nothing" else goods[a.id]
        v = npv_draws(project, goods, a.id, D, econ, capex_scale.get(a.id, 1.0), opex_scale)
        npvs[a.id] = v
        gm = g.mean(axis=1)
        row.update(
            status="eligible",
            good_units={"mean": float(g.mean()), "p05": float(np.quantile(gm, 0.05)),
                        "p95": float(np.quantile(gm, 0.95))},
            p_meet_demand=float((g >= D).mean()),
            npv={"mean": float(v.mean()), "p05": float(np.quantile(v, 0.05)), "p95": float(np.quantile(v, 0.95)),
                 "p_negative": float((v < 0).mean())},
        )
        if budget is not None and row["capex_usd"] > budget:
            row.update(status="over_budget", reasons=[f"CAPEX {row['capex_usd']:,.0f} exceeds budget {budget:,.0f}"])
        if service_threshold is not None and row["status"] == "eligible" and row["p_meet_demand"] < service_threshold:
            row.update(status="below_service", reasons=[f"P(meet demand) {row['p_meet_demand']:.0%} is below "
                                                         f"the required {service_threshold:.0%}"])
        rows.append(row)
    eligible = [r for r in rows if r["status"] == "eligible"]
    eligible.sort(key=lambda r: -r["npv"]["mean"])
    for i, r in enumerate(eligible):
        r["rank"] = i + 1
    # Decision confidence: share of draws in which each eligible action has the highest NPV.
    if eligible:
        mat = np.vstack([npvs[r["id"]] for r in eligible])
        best = mat.max(axis=0)
        winners = (mat >= best - 1e-9)
        share = winners / winners.sum(axis=0)
        for i, r in enumerate(eligible):
            r["decision_confidence"] = float(share[i].mean())
    tie = None
    if len(eligible) >= 2:
        a1, a2 = eligible[0]["id"], eligible[1]["id"]
        diff = npvs[a1] - npvs[a2]
        p = float((diff > 0).mean())
        tie = {"first": a1, "second": a2, "diff": mean_ci(diff), "p_first_better": p,
               "fragile": p < 0.8}
    result = {
        "demand": D,
        "service_threshold": service_threshold,
        "budget": budget,
        "recommended": eligible[0]["id"] if eligible else None,
        "no_action_meets_requirement": service_threshold is not None and not eligible,
        "ranking": [r["id"] for r in eligible],
        "rows": rows,
        "top_two": tie,
        "decision_confidence_definition": "share of epistemic draws in which the action has the highest "
                                          "incremental NPV among eligible actions (not the chance of meeting demand)",
    }
    result["_npv"] = npvs
    return result


def run_decision(project: Project, seed: int = 42, draws: int = 40, reps: int = 8, design: Design | None = None,
                 service_threshold: float | None = None) -> tuple[Design, dict[str, np.ndarray], dict, dict]:
    """Simulate every feasible action under the nested design and rank them."""
    d = design or make_design(project, seed, draws, reps)
    infeasible = {}
    ids = [BASELINE]
    for a in project.actions:
        if a.type == "do_nothing":
            continue
        ap = apply_action(project.factory, a)
        if ap.feasible:
            ids.append(a.id)
        else:
            infeasible[a.id] = ap.reasons
    goods = simulate_nested(project, d, ids)
    ranking = rank(project, goods, service_threshold=service_threshold, infeasible=infeasible)
    return d, goods, ranking, infeasible
