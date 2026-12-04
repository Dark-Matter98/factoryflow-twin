"""Sensitivity analysis and recommendation switch points (spec section 8.2, items 4 to 6).

Every switch point comes from recomputed outcomes:
- demand, contribution, discount rate, CAPEX and OPEX change only the economics, so they are
  recomputed from the stored simulated good units (no new simulation is needed: the line runs at
  capacity whatever the demand);
- improvement effectiveness and equipment availability change the line, so those levels are
  re-simulated under the same nested design and common random numbers.
Thresholds between grid points are linear interpolations of the computed NPV differences, and are
reported as such.
"""
from __future__ import annotations

import numpy as np

from app.analysis.recommendations import BASELINE, econ_inputs, npv_draws, rank, simulate_nested
from app.models.factory import Factory
from app.models.scenario import Project


def _interp_cross(xs, diffs) -> float | None:
    """First x where diff changes sign (linear interpolation), or None."""
    for (x0, d0), (x1, d1) in zip(zip(xs, diffs, strict=True), list(zip(xs, diffs, strict=True))[1:], strict=False):
        if d0 == 0:
            return float(x0)
        if d0 * d1 < 0:
            return float(x0 + (x1 - x0) * d0 / (d0 - d1))
    return None


def demand_sweep(project: Project, goods: dict, demands, infeasible=None, **kw) -> dict:
    rows = []
    for D in demands:
        r = rank(project, goods, demand=int(D), infeasible=infeasible, **kw)
        rows.append({"demand": int(D), "recommended": r["recommended"],
                     "npv": {x["id"]: x["npv"]["mean"] for x in r["rows"] if "npv" in x},
                     "p_meet": {x["id"]: x["p_meet_demand"] for x in r["rows"] if "p_meet_demand" in x}})
    switches = []
    for a, b in zip(rows, rows[1:], strict=False):
        if a["recommended"] != b["recommended"]:
            switches.append({"from": a["recommended"], "to": b["recommended"], "between": [a["demand"], b["demand"]]})
    return {"variable": "demand_units_per_shift", "rows": rows, "switches": switches,
            "method": "economics recomputed from stored simulations"}


def effect_sweep(project: Project, design, goods: dict, aid: str, levels, infeasible=None) -> dict:
    """Recompute the ranking with action `aid` at fixed effect sizes (re-simulated)."""
    rows = []
    D = project.factory.demand_units_per_shift
    econ = econ_inputs(project.factory)
    for lv in levels:
        g = dict(goods)
        g[aid] = simulate_nested(project, design, [aid], effect_fixed={aid: float(lv)})[aid]
        r = rank(project, g, infeasible=infeasible)
        alt = [x for x in r["rows"] if "npv" in x and x["id"] != aid and x["status"] == "eligible"]
        best_alt = max(alt, key=lambda x: x["npv"]["mean"])
        rows.append({"effect_pct": float(lv), "recommended": r["recommended"],
                     "npv_action": float(npv_draws(project, g, aid, D, econ).mean()),
                     "best_alternative": best_alt["id"], "npv_best_alternative": best_alt["npv"]["mean"]})
    diffs = [r["npv_action"] - r["npv_best_alternative"] for r in rows]
    cross = _interp_cross([r["effect_pct"] for r in rows], diffs)
    return {"variable": f"effect_pct:{aid}", "action": aid, "rows": rows, "threshold_effect_pct": cross,
            "method": "re-simulated at each effect size (nested design, common random numbers)"}


def availability_sweep(project: Project, design, ids: list[str], mode_id: str, multipliers,
                       goods: dict | None = None, infeasible=None) -> dict:
    """Scale one failure mode's MTBF (all draws) and re-simulate every action."""
    rows = []
    for mult in multipliers:
        if mult == 1.0 and goods is not None:
            g = goods
        else:
            def tf(fm: Factory, mult=mult) -> Factory:
                d = fm.model_dump()
                for st in d["stations"]:
                    for m in st["failures"]:
                        if m["id"] == mode_id:
                            m["mtbf_op_min"] *= mult
                return Factory.model_validate(d)
            g = simulate_nested(project, design, ids, transform=tf)
        r = rank(project, g, infeasible=infeasible)
        rows.append({"mtbf_multiplier": float(mult), "recommended": r["recommended"],
                     "npv": {x["id"]: x["npv"]["mean"] for x in r["rows"] if "npv" in x},
                     "baseline_good_mean": float(g[BASELINE].mean())})
    switches = [{"from": a["recommended"], "to": b["recommended"],
                 "between": [a["mtbf_multiplier"], b["mtbf_multiplier"]]}
                for a, b in zip(rows, rows[1:], strict=False) if a["recommended"] != b["recommended"]]
    return {"variable": f"mtbf_multiplier:{mode_id}", "rows": rows, "switches": switches,
            "method": "re-simulated at each availability level"}


def cost_switch(ranking: dict) -> list[dict]:
    """CAPEX changes at which the recommendation changes. NPV is linear in CAPEX, so these are exact."""
    el = [r for r in ranking["rows"] if r["status"] == "eligible"]
    el.sort(key=lambda r: -r["npv"]["mean"])
    if len(el) < 2:
        return []
    best, second = el[0], el[1]
    out = []
    if best["type"] != "do_nothing":
        gap = best["npv"]["mean"] - second["npv"]["mean"]
        out.append({"action": best["id"], "kind": "capex_increase_to_lose_first_place",
                    "capex_threshold_usd": best["capex_usd"] + gap, "then_preferred": second["id"]})
    for r in el[1:]:
        if r["type"] == "do_nothing":
            continue
        need = r["capex_usd"] - (best["npv"]["mean"] - r["npv"]["mean"])
        out.append({"action": r["id"], "kind": "capex_needed_to_become_first",
                    "capex_threshold_usd": need if need >= 0 else None,
                    "note": None if need >= 0 else "not reachable even at zero CAPEX"})
    return out


def tornado(project: Project, design, goods: dict, aid: str, infeasible=None) -> dict:
    """Low/high values of each driver and the action's expected incremental NPV at each."""
    f = project.factory
    D, econ = f.demand_units_per_shift, econ_inputs(f)
    a = next(x for x in project.actions if x.id == aid)
    base = float(npv_draws(project, goods, aid, D, econ).mean())
    drivers = []

    def add(name, lo_label, hi_label, lo, hi):
        drivers.append({"driver": name, "low_label": lo_label, "high_label": hi_label,
                        "npv_low": float(lo), "npv_high": float(hi), "swing": float(abs(hi - lo))})

    add("Demand", f"{int(D * 0.9)} units", f"{int(D * 1.1)} units",
        npv_draws(project, goods, aid, int(D * 0.9), econ).mean(), npv_draws(project, goods, aid, int(D * 1.1), econ).mean())
    c = f.economics.contribution_per_unit_usd
    add("Contribution per unit", f"${c * 0.75:.0f}", f"${c * 1.25:.0f}",
        npv_draws(project, goods, aid, D, econ_inputs(f, contribution=c * 0.75)).mean(),
        npv_draws(project, goods, aid, D, econ_inputs(f, contribution=c * 1.25)).mean())
    add("Discount rate", "5%", "15%", npv_draws(project, goods, aid, D, econ_inputs(f, rate=0.05)).mean(),
        npv_draws(project, goods, aid, D, econ_inputs(f, rate=0.15)).mean())
    if a.type != "do_nothing":
        add("CAPEX", "-25%", "+25%", npv_draws(project, goods, aid, D, econ, capex_scale=0.75).mean(),
            npv_draws(project, goods, aid, D, econ, capex_scale=1.25).mean())
        if a.opex_usd_per_year > 0:
            add("OPEX", "-25%", "+25%", npv_draws(project, goods, aid, D, econ, opex_scale=0.75).mean(),
                npv_draws(project, goods, aid, D, econ, opex_scale=1.25).mean())
        rng = getattr(a, "effect_range_pct", None)
        if rng:
            vals = []
            for lv in rng:
                g = dict(goods)
                g[aid] = simulate_nested(project, design, [aid], effect_fixed={aid: float(lv)})[aid]
                vals.append(npv_draws(project, g, aid, D, econ).mean())
            add("Improvement effect", f"{rng[0]:g}%", f"{rng[1]:g}%", *vals)
        # Availability of the most uncertain failure mode, and S4 base cycle time: re-simulate baseline + action.
        for mode in [m.id for st in f.stations for m in st.failures]:
            vals = []
            for mult in (0.5, 1.5):
                def tf(fm: Factory, mult=mult, mode=mode) -> Factory:
                    d = fm.model_dump()
                    for st in d["stations"]:
                        for m in st["failures"]:
                            if m["id"] == mode:
                                m["mtbf_op_min"] *= mult
                    return Factory.model_validate(d)
                g = simulate_nested(project, design, [BASELINE, aid], transform=tf)
                vals.append(npv_draws(project, g, aid, D, econ).mean())
            add(f"{mode} MTBF", "x0.5", "x1.5", *vals)
    drivers.sort(key=lambda r: -r["swing"])
    return {"action": aid, "npv_at_base": base, "drivers": drivers,
            "label": "Expected incremental NPV of the action at low/high driver values (others at base)"}


def two_factor(project: Project, design, goods: dict, demands, effect_scales, action_ids: list[str],
               infeasible=None) -> dict:
    """Recommended action over demand x (scale on the S4 improvement effects of `action_ids`)."""
    grid = []
    for sc in effect_scales:
        g = dict(goods)
        if sc != 1.0:
            g.update(simulate_nested(project, design, action_ids, effect_scale=float(sc)))
        row = []
        for D in demands:
            r = rank(project, g, demand=int(D), infeasible=infeasible)
            row.append(r["recommended"])
        grid.append({"effect_scale": float(sc), "recommended_by_demand": row})
    return {"demands": [int(x) for x in demands], "effect_scales": [float(s) for s in effect_scales],
            "actions_scaled": action_ids, "grid": grid,
            "method": "effect sizes of the scaled actions multiplied by the factor in every draw; re-simulated"}


def npv_mean_table(project: Project, goods: dict, demand: int) -> dict[str, float]:
    econ = econ_inputs(project.factory)
    return {a.id: float(npv_draws(project, goods, a.id, demand, econ).mean())
            for a in project.actions if a.id in goods or a.type == "do_nothing"}


__all__ = ["demand_sweep", "effect_sweep", "availability_sweep", "cost_switch", "tornado", "two_factor",
           "npv_mean_table", "np"]
