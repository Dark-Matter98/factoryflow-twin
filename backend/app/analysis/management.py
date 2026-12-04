"""Management decision analysis for the named scenarios (spec v2 sections 21.3 and 21.4).

Two kinds of evidence, each labelled with its uncertainty type:
- **Physical evaluation** at configured parameters: R paired replications per option (common random
  numbers), giving good units, shift attainment, shortfall, blocking/starving/downtime, WIP, flow
  time and handler load. Operational (aleatory) variation only.
- **Nested economics**: M posterior draws x R replications (parameter and operational uncertainty
  together), giving incremental NPV distributions, P(meet demand) and decision confidence.

Two management modes come from the same runs:
- Mode 1, economic optimum: feasible, budget-feasible options ranked by expected NPV, with a
  documented tie rule (paired NPV interval contains 0, or the gap is below the materiality amount).
- Mode 2, service-constrained: options whose P(meet demand) is below the target are excluded first;
  if none remains, the result says NO TESTED ACTION MEETS THE SERVICE TARGET.

Scenario C is analysed per incident: immediate responses (no CAPEX, no lead time) on the disrupted
shift, the backlog it leaves, and preventive investments valued separately.
"""
from __future__ import annotations

import numpy as np

from app.analysis.economics import active_fraction
from app.analysis.recommendations import BASELINE, make_design, rank, simulate_nested
from app.analysis.service import capacity_status, service_stats
from app.analysis.stats import mean_ci
from app.models.factory import Factory
from app.models.options import is_immediate, load_options, option_project, options_sha256
from app.models.scenario import Overtime, Project, apply_action
from app.models.scenarios import load_scenario
from app.services.jobs import project_hash
from app.services.run_service import run_batch

NONE_MEETS = "NO TESTED ACTION MEETS THE SERVICE TARGET"


def _event_cost(a) -> float:
    """One-off cost of a per-event response (overtime used on one shift)."""
    if isinstance(a, Overtime):
        return a.cost_per_shift_usd if a.use == "per_event" else 0.0
    return sum(_event_cost(m) for m in getattr(a, "members", []))


def _station_rows(f: Factory, ks: list[dict]) -> list[dict]:
    out = []
    for i, st in enumerate(f.stations):
        fr = [k["stations"][i]["state_fractions"] for k in ks]
        row = {"station": st.id, "servers": st.servers}
        for s in ("busy", "blocked", "starved"):
            row[s] = float(np.mean([x[s] for x in fr]))
        row["down"] = float(np.mean([x["failed"] + x["repairing"] for x in fr]))
        out.append(row)
    return out


def physical(project: Project, seed: int = 42, reps: int = 30, ids: list[str] | None = None) -> dict:
    """Paired replications at configured parameters for every option (or `ids`)."""
    f, D = project.factory, project.factory.demand_units_per_shift
    acts = [a for a in project.actions if ids is None or a.id in ids]
    applied = {a.id: apply_action(f, a) for a in acts if a.type != "do_nothing"}
    runnable = [(BASELINE, f)] + [(i, ap.factory) for i, ap in applied.items() if ap.feasible]
    ks_all = run_batch([(fx, seed, r) for _, fx in runnable for r in range(reps)])
    ks = {name: ks_all[j * reps:(j + 1) * reps] for j, (name, _) in enumerate(runnable)}
    base_g = np.array([k["good_units"] for k in ks[BASELINE]], dtype=float)
    base_states = _station_rows(f, ks[BASELINE])

    def busiest(rows):
        return max(rows, key=lambda r: r["busy"] + r["down"])["station"]

    rows = []
    for a in acts:
        row = {"id": a.id, "name": a.name, "type": a.type, "capex_usd": a.capex_usd,
               "opex_usd_per_year": a.opex_usd_per_year, "lead_time_weeks": a.lead_time_weeks,
               "event_cost_usd": _event_cost(a), "immediate": is_immediate(a), "assumption": a.assumption}
        ap = applied.get(a.id)
        if ap is not None and not ap.feasible:
            rows.append(row | {"status": "infeasible", "reasons": ap.reasons, "changes": ap.changes})
            continue
        fx = f if ap is None else ap.factory
        kk = ks[BASELINE] if ap is None else ks[a.id]
        g = np.array([k["good_units"] for k in kk], dtype=float)
        late = np.array([k.get("good_units_after_cutoff", 0) for k in kk], dtype=float)
        st_rows = _station_rows(fx, kk)
        row |= {
            "status": "feasible", "changes": [] if ap is None else ap.changes,
            "service": service_stats(g, D), "delta_good_units": mean_ci(g - base_g),
            "good_units_after_cutoff": mean_ci(late) if late.any() else None,
            "stations": st_rows, "most_loaded_station": busiest(st_rows),
            "constraint_moves": f"{busiest(base_states)} -> {busiest(st_rows)}",
            "wip_avg": float(np.mean([k["wip"]["avg"] for k in kk])),
            "flow_time_min": float(np.nanmean([k["flow_time_min"]["mean"] for k in kk])),
            "handler_utilization": float(np.mean([k["handler"]["utilization"] for k in kk])),
            "handler_m_per_unit": float(np.mean([k["handler"]["distance_per_unit_m"] for k in kk])),
            "goods": g.tolist(), "late_goods": late.tolist(),
        }
        rows.append(row)
    return {"demand": D, "seed": seed, "replications": reps, "rows": rows,
            "uncertainty": "operational (aleatory) only: configured parameters, paired replications"}


def _tie(ranking: dict, materiality: float) -> dict | None:
    """Effectively tied when the paired NPV interval of the top two contains 0, or their expected NPVs
    differ by less than the materiality amount. The order of the option list never decides it."""
    t = ranking.get("top_two")
    if not t:
        return None
    d = t["diff"]
    ci_has_zero = d["lo"] is not None and d["lo"] <= 0 <= d["hi"]
    tied = ci_has_zero or abs(d["mean"]) < materiality
    return {"first": t["first"], "second": t["second"], "diff_mean": d["mean"], "diff_ci95": [d["lo"], d["hi"]],
            "p_first_better": t["p_first_better"], "effectively_tied": bool(tied),
            "rule": f"paired 95% interval contains 0, or |difference| < ${materiality:,.0f}",
            "reason": ("interval contains 0" if ci_has_zero else
                       f"gap below ${materiality:,.0f}" if tied else "clear difference")}


def _slim(ranking: dict) -> dict:
    return {k: v for k, v in ranking.items() if k != "_npv"}


def _shortfall(g: np.ndarray, D: int) -> dict:
    s = np.maximum(0.0, D - g.ravel())
    return {"expected": float(s.mean()), "p90": float(np.quantile(s, 0.9)), "n": int(s.size)}


def _mode_summary(project: Project, goods: dict, D: int, target: float, materiality: float,
                  infeasible: dict) -> dict:
    m1 = rank(project, goods, demand=D, infeasible=infeasible)
    m2 = rank(project, goods, demand=D, service_threshold=target, infeasible=infeasible)
    tie = _tie(m1, materiality)
    top = m1["recommended"]
    if top is None:
        head1 = "no feasible option"
    elif tie and tie["effectively_tied"]:
        head1 = f"effectively tied: {tie['first']} and {tie['second']}"
    elif project_action(project, top).type == "do_nothing":
        head1 = "no action is the economic optimum"
    else:
        head1 = f"{top} is the economic optimum"
    rows1 = {r["id"]: r for r in m1["rows"]}
    if top is not None and rows1[top]["p_meet_demand"] < target:
        head1 += f" (economically attractive but insufficient: P(meet) {rows1[top]['p_meet_demand']:.0%} < {target:.0%})"
    if m2["recommended"] is None:
        head2 = NONE_MEETS
    else:
        head2 = f"{m2['recommended']} is the least-cost service-compliant plan (highest E[NPV] among eligible)"
    for r in m1["rows"]:
        if r["status"] == "eligible":
            g = goods[BASELINE] if project_action(project, r["id"]).type == "do_nothing" else goods[r["id"]]
            r["shortfall"] = _shortfall(g, D)
    closest = None
    if m2["recommended"] is None:
        el = [r for r in m1["rows"] if r["status"] == "eligible"]
        if el:
            c = max(el, key=lambda r: (r["p_meet_demand"], r["npv"]["mean"]))
            closest = {"id": c["id"], "p_meet_demand": c["p_meet_demand"], "expected_shortfall": c["shortfall"]["expected"],
                       "npv_mean": c["npv"]["mean"]}
    return {"demand": D, "service_target": target, "economic_optimum": {"headline": head1, "tie": tie, **_slim(m1)},
            "service_constrained": {"headline": head2, "closest_to_target": closest, **_slim(m2)}}


def project_action(project: Project, aid: str):
    return next(a for a in project.actions if a.id == aid)


def demand_switch_table(project: Project, goods: dict, demands, target: float, materiality: float,
                        infeasible: dict) -> list[dict]:
    """Mode 1 and Mode 2 choices at other demand levels, recomputed from the same simulated output.
    Valid because output does not depend on the demand target (demand-only invariant)."""
    out = []
    for D in demands:
        s = _mode_summary(project, goods, int(D), target, materiality, infeasible)
        out.append({"demand": int(D), "economic_optimum": s["economic_optimum"]["recommended"],
                    "economic_headline": s["economic_optimum"]["headline"],
                    "service_constrained": s["service_constrained"]["recommended"],
                    "p_meet_baseline": next(r["p_meet_demand"] for r in s["economic_optimum"]["rows"]
                                            if r["id"] == "A0")})
    return out


def analyze_growth_or_current(scenario_id: str, seed: int = 42, draws: int = 40, reps: int = 8,
                              phys_reps: int = 30, target: float | None = None, progress=None) -> dict:
    """Scenarios A and B: physical evaluation, nested economics, both management modes."""
    say = progress or (lambda _m: None)
    lib = load_options()
    cfg = load_scenario(scenario_id)
    target = lib.assumptions.service_target if target is None else target
    mat = lib.assumptions.materiality_usd
    singles = option_project(scenario_id, "candidates", with_combinations=False, lib=lib)
    D = singles.factory.demand_units_per_shift
    say("physical evaluation of single options")
    phys = physical(singles, seed, phys_reps)
    say("nested economics of single options")
    design = make_design(singles, seed, draws, reps)
    infeasible = {r["id"]: r["reasons"] for r in phys["rows"] if r["status"] == "infeasible"}
    ids = [BASELINE] + [r["id"] for r in phys["rows"] if r["status"] == "feasible" and r["type"] != "do_nothing"]
    goods = simulate_nested(singles, design, ids)
    single_modes = _mode_summary(singles, goods, D, target, mat, infeasible)
    fam = lib.families[cfg.family]
    combos_needed = bool(fam.combinations) and single_modes["service_constrained"]["recommended"] is None
    project = singles
    combo_note = ("no combinations in this family" if not fam.combinations else
                  "combinations evaluated: no single option meets the service target" if combos_needed else
                  "combinations not evaluated: a single option already meets the service target")
    if combos_needed:
        say("combinations")
        project = option_project(scenario_id, "candidates", with_combinations=True, lib=lib)
        cphys = physical(project, seed, phys_reps, ids=fam.combinations)
        phys["rows"] += [r for r in cphys["rows"] if r["id"] in fam.combinations]
        infeasible |= {r["id"]: r["reasons"] for r in cphys["rows"] if r["status"] == "infeasible"}
        ok = [r["id"] for r in cphys["rows"] if r["status"] == "feasible" and r["id"] in fam.combinations]
        if ok:
            goods |= simulate_nested(project, design, ok)
    say("management modes and switch table")
    modes = _mode_summary(project, goods, D, target, mat, infeasible)
    base_row = next(r for r in phys["rows"] if r["type"] == "do_nothing")
    demands = sorted({90, 95, 100, 105, 110, 115, 120, 125, 130, D})
    return {
        "scenario_id": scenario_id, "family": cfg.family, "title": cfg.title, "label": cfg.label,
        "question": cfg.question, "project_hash": project_hash(load_project_for(scenario_id)),
        "analysis_project_hash": project_hash(project), "options_sha256": options_sha256(),
        "seed": seed, "draws": draws, "reps": reps, "phys_reps": phys_reps,
        "service_target": target, "service_target_label": lib.assumptions.service_target_label,
        "baseline_status": capacity_status(base_row["service"], target),
        "physical": phys, "combinations_note": combo_note, **modes,
        "demand_switch_table": demand_switch_table(project, goods, demands, target, mat, infeasible),
        "p_meet_definition": ("economics and modes: share of M x R simulated shifts meeting demand over parameter "
                              "and operational uncertainty together; physical table: share of R configured-parameter "
                              "shifts (operational only). Neither is a ranking confidence."),
    }


def load_project_for(scenario_id: str) -> Project:
    from app.models.scenarios import scenario_project

    return scenario_project(scenario_id)


def backlog_trajectory(f: Factory, shifts: int, seed: int, reps: int, demand: int) -> dict:
    """Run `shifts` consecutive shifts as one continuous simulation (WIP carries over; breaks are off
    the clock, D11) and track backlog_k = max(0, backlog_{k-1} + demand - good_k): surplus output
    fills late orders. Outages stay where their shift minutes put them (the first shift)."""
    S = f.calendar.scheduled_min
    d = f.model_dump()
    d["calendar"]["scheduled_min"] = S * shifts
    d["calendar"]["shift_clock_min"] = S * shifts + d["calendar"]["planned_break_min"]
    d["calendar"]["overtime_after_cutoff_min"] = 0
    fl = Factory.model_validate(d)
    from app.simulation.line import simulate

    t0 = fl.calendar.warmup_min
    per = np.zeros((reps, shifts))
    for r in range(reps):
        res = simulate(fl, seed=seed, replication=r)
        for row in res.trace.rows:
            if row[2] == "part_finished" and row[0] > t0:
                k = min(shifts - 1, int((row[0] - t0) // S))
                per[r, k] += 1
    back = np.zeros((reps, shifts))
    for k in range(shifts):
        prev = back[:, k - 1] if k else 0
        back[:, k] = np.maximum(0, prev + demand - per[:, k])
    cleared = [float((back[:, k] == 0).mean()) for k in range(shifts)]
    return {"shifts": shifts, "good_per_shift_mean": per.mean(axis=0).tolist(),
            "backlog_mean": back.mean(axis=0).tolist(), "p_backlog_cleared": cleared,
            "note": "continuous multi-shift run; the outage (if any) is in shift 1 only"}


def analyze_disruption(scenario_id: str = "C_S5_OUTAGE_100", seed: int = 42, reps: int = 30,
                       shifts: int = 6, target: float | None = None, progress=None) -> dict:
    """Scenario C: immediate responses on the disrupted shift, backlog recovery, and preventive
    investments valued separately (they cannot help the shift that is already disrupted)."""
    say = progress or (lambda _m: None)
    lib = load_options()
    A = lib.assumptions
    target = A.service_target if target is None else target
    cfg = load_scenario(scenario_id)
    imm = option_project(scenario_id, "immediate", lib=lib)
    f, D = imm.factory, imm.factory.demand_units_per_shift
    c = f.economics.contribution_per_unit_usd
    say("immediate responses on the disrupted shift")
    ph = physical(imm, seed, reps)
    base = next(r for r in ph["rows"] if r["type"] == "do_nothing")
    bg = np.array(base["goods"])
    for r in ph["rows"]:
        if r["status"] != "feasible":
            continue
        g, late = np.array(r["goods"]), np.array(r["late_goods"])
        short = np.maximum(0, D - g)
        recovered = np.minimum(short, late) if A.late_delivery_accepted else np.zeros_like(short)
        residual = short - recovered
        base_short = np.maximum(0, D - bg)
        # Contribution kept vs no action: same-shift units plus late units the customer accepts.
        kept = (np.minimum(g, D) - np.minimum(bg, D)) + recovered
        r["incident"] = {
            "same_shift_good": mean_ci(g), "p_meet_same_shift": float((g >= D).mean()),
            "shortfall_at_cutoff": mean_ci(short), "late_units_recovered": mean_ci(recovered),
            "backlog_after_response": mean_ci(residual),
            "p_backlog_cleared_by_response": float((residual == 0).mean()),
            "event_cost_usd": r["event_cost_usd"],
            "contribution_kept_usd": float(kept.mean() * c),
            "net_value_vs_no_action_usd": float(kept.mean() * c - r["event_cost_usd"]),
            "baseline_shortfall_mean": float(base_short.mean()),
        }
    feas = [r for r in ph["rows"] if r["status"] == "feasible"]
    same = [r for r in feas if r["incident"]["p_meet_same_shift"] >= target]
    clear = [r for r in feas if r["incident"]["p_backlog_cleared_by_response"] >= target]
    imm_head = (f"{min(same, key=lambda r: r['event_cost_usd'])['id']} is the least-cost response that meets "
                "same-shift delivery" if same else f"{NONE_MEETS} for same-shift delivery")
    best_net = max(feas, key=lambda r: r["incident"]["net_value_vs_no_action_usd"])
    rec_clear = min(clear, key=lambda r: r["event_cost_usd"]) if clear else None
    say("backlog recovery over the following shifts")
    traj = {"no_action": backlog_trajectory(f, shifts, seed, reps, D)}
    say("preventive investments")
    prev = option_project(scenario_id, "preventive", lib=lib)
    a_proj = Project(schema_version=prev.schema_version, provenance=prev.provenance,
                     factory=load_project_for("A_CURRENT_100").factory, actions=prev.actions)
    phc, pha = physical(prev, seed, reps), physical(a_proj, seed, reps)
    e = f.economics
    disc = lambda lead: sum(active_fraction(t, lead) / (1 + e.discount_rate) ** t  # noqa: E731
                            for t in range(1, e.horizon_years + 1))
    prows = []
    for rc, ra in zip(phc["rows"], pha["rows"], strict=True):
        row = {k: rc[k] for k in ("id", "name", "type", "capex_usd", "opex_usd_per_year", "lead_time_weeks",
                                  "status", "immediate", "assumption")}
        row["usable_on_disrupted_shift"] = False if rc["type"] != "do_nothing" else True
        if rc["status"] == "feasible" and rc["type"] != "do_nothing":
            gc, ga = np.array(rc["goods"]), np.array(ra["goods"])
            bc, ba = np.array(base["goods"]), np.array(next(x for x in pha["rows"] if x["type"] == "do_nothing")["goods"])
            inc = float((np.minimum(gc, D) - np.minimum(bc, D)).mean())  # per outage shift
            reg = float((np.minimum(ga, D) - np.minimum(ba, D)).mean())  # per normal shift
            n_ev, spy = A.c_outage_events_per_year, f.calendar.shifts_per_year
            annual = (n_ev * inc + (spy - n_ev) * reg) * c
            npv = -row["capex_usd"] + (annual - row["opex_usd_per_year"]) * disc(row["lead_time_weeks"])
            per_event_value = (inc - reg) * c
            fixed = row["capex_usd"] / disc(row["lead_time_weeks"]) + row["opex_usd_per_year"] - spy * reg * c
            be = fixed / per_event_value if per_event_value > 0 else None
            row |= {"units_saved_per_outage_shift": inc, "units_gained_per_normal_shift": reg,
                    "p_meet_outage_shift": rc["service"]["p_meet"], "p_meet_normal_shift": ra["service"]["p_meet"],
                    "npv_at_assumed_frequency": npv, "assumed_outages_per_year": n_ev,
                    "break_even_outages_per_year": None if be is None else max(0.0, be),
                    "changes": rc["changes"]}
        prows.append(row)
    return {
        "scenario_id": scenario_id, "family": "C", "title": cfg.title, "label": cfg.label, "question": cfg.question,
        "project_hash": project_hash(load_project_for(scenario_id)), "options_sha256": options_sha256(),
        "seed": seed, "phys_reps": reps, "service_target": target,
        "outage": [o.model_dump() for o in f.outages],
        "immediate": {"headline": imm_head, "rows": ph["rows"],
                      "best_net_value": best_net["id"],
                      "least_cost_backlog_clearance": None if rec_clear is None else rec_clear["id"],
                      "rule": "an immediate response needs no CAPEX and no lead time"},
        "backlog_trajectory": traj,
        "preventive": {"rows": prows, "assumed_outages_per_year": A.c_outage_events_per_year,
                       "note": A.c_outage_events_note,
                       "rule": "valued over the horizon from regular-shift and outage-shift effects; "
                               "none can rescue the shift that is already disrupted"},
        "late_delivery_accepted": A.late_delivery_accepted,
    }
