"""Paired scenario comparison (spec section 6.4).

The baseline and every feasible action run the same replication seeds, so replication r of every
scenario shares its keyed random streams (common random numbers). Differences are paired per
replication. Infeasible actions are reported with their reasons and are never simulated or ranked.
"""
from __future__ import annotations

import numpy as np

from app.analysis.diagnosis import arrows, probes, station_losses
from app.analysis.stats import mean_ci
from app.models.factory import Factory
from app.models.scenario import Project, apply_action
from app.services.run_service import run_batch


def _summary(f: Factory, ks: list[dict]) -> dict:
    good = [k["good_units"] for k in ks]
    return {
        "good_units": mean_ci(good),
        "share_meeting_demand": float(np.mean([g >= f.demand_units_per_shift for g in good])),
        "flow_time_mean": mean_ci([k["flow_time_min"]["mean"] for k in ks]),
        "wip_avg": mean_ci([k["wip"]["avg"] for k in ks]),
        "handler_utilization": mean_ci([k["handler"]["utilization"] for k in ks]),
        "handler_distance_per_unit_m": mean_ci([k["handler"]["distance_per_unit_m"] for k in ks]),
        "per_replication_good": good,
    }


def _paired(base: list[dict], alt: list[dict], key) -> dict:
    return mean_ci([key(b2) - key(b1) for b1, b2 in zip(base, alt, strict=True)])


def _states(f: Factory, ks: list[dict]) -> list[dict]:
    rows = station_losses(f, ks)
    return [{"station_id": r["station_id"], "busy": r["busy"]["mean"],
             "blocked": r["blocked"]["mean"] + r["transfer_wait"]["mean"],
             "starved": r["starved"]["mean"], "down": r["down"]["mean"],
             "utilization": r["utilization"]["mean"]} for r in rows]


def compare(project: Project, seed: int = 42, reps: int = 30, action_ids: list[str] | None = None,
            migration: bool = True) -> dict:
    base_f = project.factory
    acts = [a for a in project.actions if action_ids is None or a.id in action_ids or a.type == "do_nothing"]
    applied = {a.id: apply_action(base_f, a) for a in acts}
    runnable = [a for a in acts if applied[a.id].feasible and a.type != "do_nothing"]

    # One batch: baseline, every runnable action, and (optionally) station speed probes per scenario.
    scen: list[tuple[str, Factory]] = [("baseline", base_f)] + [(a.id, applied[a.id].factory) for a in runnable]
    jobs: list[tuple[str, str, Factory]] = []
    for sid, f in scen:
        jobs.append((sid, "run", f))
        if migration:
            for pid, _, _, g in probes(f):
                if pid.startswith("speed_"):
                    jobs.append((sid, pid, g))
    flat = run_batch([(f, seed, r) for _, _, f in jobs for r in range(reps)])
    res: dict[tuple[str, str], list[dict]] = {}
    for j, (sid, kind, _) in enumerate(jobs):
        res[(sid, kind)] = flat[j * reps:(j + 1) * reps]

    def constraint(sid: str, f: Factory) -> dict:
        ks = res[(sid, "run")]
        arr = arrows(station_losses(f, ks))
        gains = []
        if migration:
            base_good = np.array([k["good_units"] for k in ks], dtype=float)
            for st in f.stations:
                g = np.array([k["good_units"] for k in res[(sid, f"speed_{st.id}")]], dtype=float)
                gains.append({"station_id": st.id, "delta_good_units": mean_ci(g - base_good)})
            gains.sort(key=lambda x: -x["delta_good_units"]["mean"])
        top = gains[0] if gains else None
        shared = [x["station_id"] for x in gains[1:]
                  if top and x["delta_good_units"]["hi"] is not None and top["delta_good_units"]["lo"] is not None
                  and x["delta_good_units"]["hi"] >= top["delta_good_units"]["lo"]]
        primary = ([top["station_id"]] + shared) if top else [c["station_id"] for c in arr["candidates"][:1]]
        return {"primary": primary, "speed_probe_gains": gains, "arrow_candidates": arr["candidates"]}

    base_ks = res[("baseline", "run")]
    base_constraint = constraint("baseline", base_f)
    out_actions = []
    for a in acts:
        ap = applied[a.id]
        row = {"id": a.id, "name": a.name, "type": a.type, "assumption": a.assumption,
               "feasible": ap.feasible, "reasons": ap.reasons, "changes": ap.changes,
               "capex_usd": a.capex_usd, "opex_usd_per_year": a.opex_usd_per_year,
               "lead_time_weeks": a.lead_time_weeks, "space_impact": a.space_impact,
               "equipment_area_change_m2": ap.equipment_area_change_m2}
        if not ap.feasible:
            out_actions.append(row)
            continue
        sid = "baseline" if a.type == "do_nothing" else a.id
        f, ks = (base_f, base_ks) if sid == "baseline" else (ap.factory, res[(a.id, "run")])
        row["kpis"] = _summary(f, ks)
        row["delta"] = {
            "good_units": _paired(base_ks, ks, lambda k: k["good_units"]),
            "flow_time_mean": _paired(base_ks, ks, lambda k: k["flow_time_min"]["mean"]),
            "wip_avg": _paired(base_ks, ks, lambda k: k["wip"]["avg"]),
            "handler_utilization": _paired(base_ks, ks, lambda k: k["handler"]["utilization"]),
            "handler_distance_per_unit_m": _paired(base_ks, ks, lambda k: k["handler"]["distance_per_unit_m"]),
        }
        row["station_states"] = _states(f, ks)
        row["constraint"] = base_constraint if sid == "baseline" else constraint(sid, f)
        row["migration"] = _migration_text(a.id, base_constraint, row["constraint"])
        out_actions.append(row)
    return {
        "seed": seed, "replications": reps,
        "uncertainty_type": "aleatory: operational variation across paired replications (common random numbers)",
        "demand_units": base_f.demand_units_per_shift,
        "baseline_constraint": base_constraint,
        "actions": out_actions,
    }


def _migration_text(aid: str, before: dict, after: dict) -> str:
    b, a = before["primary"], after["primary"]
    if not b or not a:
        return "Constraint could not be determined."
    if aid == "A0" or a == b:
        return f"The constraint stays at {', '.join(a)}."
    if set(a) & set(b):
        return f"The constraint widens from {', '.join(b)} to {', '.join(a)} (shared)."
    return f"The constraint moves from {', '.join(b)} to {', '.join(a)}."
