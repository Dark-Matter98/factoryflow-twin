"""The full decision analysis behind the dashboard and the report: ranking under uncertainty,
sensitivity, switch points, measurement priority and the recommendation text (spec 7 and 8)."""
from __future__ import annotations

import time

import numpy as np

from app.analysis import sensitivity as sens
from app.analysis.measurement import decision_params, evppi_table, suggestion
from app.analysis.recommendations import BASELINE, make_design, rank, simulate_nested
from app.analysis.uncertainty import build_posterior, load_observations, posterior_summary
from app.models.scenario import MAX_ROBOT_COMPONENT_REDUCTION_PCT, Project, apply_action
from app.services.jobs import project_hash

MODES = {
    "quick": {"draws": 20, "reps": 5, "effect_levels": 5, "label": "Quick preview: 20 draws x 5 replications"},
    "detailed": {"draws": 60, "reps": 8, "effect_levels": 7, "label": "Detailed: 60 draws x 8 replications"},
    "smoke": {"draws": 8, "reps": 2, "effect_levels": 3, "label": "Smoke test only: 8 draws x 2 replications"},
}


def _fmt_usd(x: float) -> str:
    return f"{'-' if x < 0 else ''}${abs(x):,.0f}"


def analyze(project: Project, mode: str = "quick", seed: int = 42, service_threshold: float | None = None,
            observations=None, progress=None) -> dict:
    t_start = time.perf_counter()
    cfg = MODES[mode]
    f = project.factory
    obs = observations or load_observations()
    post = build_posterior(f, obs)
    design = make_design(project, seed, cfg["draws"], cfg["reps"], observations=obs)
    acts = {a.id: a for a in project.actions}
    infeasible, ids = {}, [BASELINE]
    for a in project.actions:
        if a.type == "do_nothing":
            continue
        ap = apply_action(f, a)
        if ap.feasible:
            ids.append(a.id)
        else:
            infeasible[a.id] = ap.reasons

    def step(msg):
        if progress:
            progress(msg)

    step("main nested simulation")
    goods = simulate_nested(project, design, ids)
    ranking = rank(project, goods, service_threshold=service_threshold, infeasible=infeasible)
    npvs = ranking.pop("_npv")
    rec = ranking["recommended"]
    D = f.demand_units_per_shift

    step("demand sweep")
    demands = list(range(max(1, int(D * 0.8)), int(D * 1.3) + 1))
    dsweep = sens.demand_sweep(project, goods, demands, infeasible=infeasible, service_threshold=service_threshold)
    for r in dsweep["rows"]:
        r.pop("p_meet", None)

    step("effect sweeps")
    effect_sweeps = []
    for aid in ids[1:]:
        a = acts[aid]
        rng_ = getattr(a, "effect_range_pct", None)
        if rng_:
            hi = max(rng_[1] * 1.5, getattr(a, "max_reduction_pct", rng_[1]))
            if a.type == "process_improvement":
                hi = min(hi, a.max_reduction_pct)
            elif a.type == "robot_assist":
                hi = min(hi, MAX_ROBOT_COMPONENT_REDUCTION_PCT)
            levels = np.linspace(0.0, hi, cfg["effect_levels"])
            effect_sweeps.append(sens.effect_sweep(project, design, goods, aid, levels, infeasible=infeasible))

    step("availability sweep")
    modes = [m.id for st in f.stations for m in st.failures]
    avail = [sens.availability_sweep(project, design, ids, m, [0.5, 1.0, 1.5], goods=goods, infeasible=infeasible)
             for m in modes]

    step("tornado")
    torn = sens.tornado(project, design, goods, rec, infeasible=infeasible) if rec else None
    if torn and acts[rec].type == "do_nothing":
        runner = ranking["ranking"][1] if len(ranking["ranking"]) > 1 else None
        torn = sens.tornado(project, design, goods, runner, infeasible=infeasible) if runner else None

    step("two-factor grid")
    s4_actions = [a for a in ids[1:] if getattr(acts[a], "effect_range_pct", None)]
    two = sens.two_factor(project, design, goods, list(range(int(D * 0.9), int(D * 1.25) + 1, 5)),
                          [0.5, 1.0, 1.5], s4_actions, infeasible=infeasible) if s4_actions else None

    step("measurement priority")
    eligible = [r["id"] for r in ranking["rows"] if r["status"] == "eligible"]
    vt = evppi_table(decision_params(design.theta, design.effects), {a: npvs[a] for a in eligible}, seed=seed)
    vt["reliability"] = "low (few draws; use the detailed mode)" if cfg["draws"] < 40 else "moderate"
    for r in vt["rows"][:5]:
        r["suggestion"] = suggestion(r["parameter"], f, post, project.actions)

    cost = sens.cost_switch(ranking)
    text = recommendation_text(project, ranking, goods, dsweep, effect_sweeps, avail, cost, vt)
    return {
        "mode": mode, "mode_label": cfg["label"], "seed": seed, "draws": cfg["draws"], "reps": cfg["reps"],
        "runtime_s": round(time.perf_counter() - t_start, 1),
        "uncertainty_types": {
            "aleatory": "operational variation across replications (processing times, failures, repairs)",
            "epistemic": "posterior uncertainty of cycle-time, failure-rate and repair parameters from "
                         "synthetic observations, plus each action's effect range",
            "scenario": "controllable assumptions (demand, costs, contribution, horizon) shown as sensitivities",
        },
        "posterior": posterior_summary(f, post, obs),
        "ranking": ranking,
        "baseline_good_draw_means": goods[BASELINE].mean(axis=1).tolist(),
        "npv_draws": {a: npvs[a].tolist() for a in eligible},
        "demand_sweep": dsweep,
        "effect_sweeps": effect_sweeps,
        "availability_sweeps": avail,
        "cost_switch": cost,
        "tornado": torn,
        "two_factor": two,
        "measurement_priority": vt,
        "recommendation": text,
        "provenance": "SYNTHETIC demonstration case: simulated results from synthetic inputs, not plant data.",
        "project_hash": project_hash(project),
    }


def recommendation_text(project, ranking, goods, dsweep, effect_sweeps, avail, cost, vt) -> dict:
    """The spec 7.3 template, filled only from computed results."""
    f = project.factory
    acts = {a.id: a for a in project.actions}
    D, H = f.demand_units_per_shift, f.economics.horizon_years
    rows = {r["id"]: r for r in ranking["rows"]}
    base_row = next(r for r in ranking["rows"] if r["type"] == "do_nothing")
    if ranking["recommended"] is None:
        msg = ("No feasible action meets the requirement" if ranking["no_action_meets_requirement"]
               else "No action could be evaluated")
        return {"headline": msg + ".", "paragraphs": [msg + "."], "switches": [], "fragile": True}
    rec = rows[ranking["recommended"]]
    n_alt = len(ranking["ranking"])
    paras = []
    if rec["type"] == "do_nothing":
        paras.append(f"Recommended action: {rec['name']}. Over the {H}-year horizon at a demand of {D} units/shift, "
                     f"no action has a higher expected incremental NPV than doing nothing among {n_alt} feasible "
                     f"alternatives. Throughput stays at {rec['good_units']['mean']:.1f} good units/shift, with an "
                     f"estimated {rec['p_meet_demand']:.0%} chance of reaching {D} units in a shift.")
    else:
        paras.append(f"Recommended action: {rec['name']}. Over the {H}-year horizon at a demand of {D} units/shift, "
                     f"it has the highest expected incremental NPV ({_fmt_usd(rec['npv']['mean'])}; 90% interval "
                     f"{_fmt_usd(rec['npv']['p05'])} to {_fmt_usd(rec['npv']['p95'])}) among {n_alt} feasible "
                     f"alternatives, including doing nothing. Expected throughput (averaged over parameter uncertainty) changes from "
                     f"{base_row['good_units']['mean']:.1f} to {rec['good_units']['mean']:.1f} good units/shift, with an "
                     f"estimated {rec['p_meet_demand']:.0%} chance of reaching {D} units in a shift "
                     f"(baseline {base_row['p_meet_demand']:.0%}).")
    tt = ranking["top_two"]
    fragile = bool(tt and tt["fragile"])
    tied = bool(tt and tt["diff"]["lo"] is not None and tt["diff"]["lo"] < 0 < tt["diff"]["hi"])
    conf = rec.get("decision_confidence", 0.0)
    headline = f"Recommended: {rec['name']}"
    if tt:
        second = rows[tt["second"]]
        if tied:
            headline = (f"Effectively tied: {rec['name']} and {second['name']} "
                        f"({rec['name']} ranks first on expected NPV)")
            d = tt["diff"]
            paras.append(f"{rec['name']} and {second['name']} are effectively tied: the difference in expected "
                         f"incremental NPV is {_fmt_usd(d['mean'])} (95% interval {_fmt_usd(d['lo'])} to "
                         f"{_fmt_usd(d['hi'])} across epistemic draws), so the order between them is not reliable. "
                         "Prefer the one with the lower downside or cost, or measure first.")
        if fragile:
            paras.append(f"The ranking is fragile: {rec['name']} beats {second['name']} in only "
                         f"{tt['p_first_better']:.0%} of the epistemic draws, and it is the best action in "
                         f"{conf:.0%} of them. The expected values are close relative to their uncertainty.")
        else:
            paras.append(f"{rec['name']} beats {second['name']} in {tt['p_first_better']:.0%} of the epistemic "
                         f"draws (decision confidence {conf:.0%}).")
        if rec["type"] != "do_nothing" and rec["npv"]["p_negative"] > 0.5:
            paras.append(f"Its NPV is negative in {rec['npv']['p_negative']:.0%} of the draws: the expected value is "
                         "carried by the less likely cases where the line falls well short of demand.")
    more_cap = [r for r in ranking["rows"] if r["status"] == "eligible" and r["id"] != rec["id"]
                and r["good_units"]["mean"] > rec["good_units"]["mean"] + 0.5]
    for r in more_cap[:1]:
        paras.append(f"{r['name']} adds more capacity ({r['good_units']['mean']:.1f} good units/shift) but its "
                     f"expected incremental NPV is {_fmt_usd(r['npv']['mean'])}, because units beyond the demand "
                     "of " f"{D} earn nothing in this model.")
    switches = []
    cur = ranking["recommended"]
    up = [s for s in dsweep["switches"] if s["between"][0] >= D and s["from"] == cur]
    down = [s for s in dsweep["switches"] if s["between"][1] <= D and s["to"] == cur]
    if up:
        s = up[0]
        switches.append(f"demand rises to {s['between'][1]} units/shift or more ({acts[s['to']].name} becomes preferred)")
    if down:
        s = down[-1]
        switches.append(f"demand falls to {s['between'][0]} units/shift or less ({acts[s['from']].name} becomes preferred)")
    notes = []
    for es in effect_sweeps:
        a = acts[es["action"]]
        if es["threshold_effect_pct"] is None:
            last = es["rows"][-1]
            if es["action"] != cur and last["recommended"] != es["action"]:
                notes.append(f"Even at a {last['effect_pct']:.0f}% effect, {a.name} is not preferred "
                             f"(expected incremental NPV {_fmt_usd(last['npv_action'])}).")
            continue
        if es["action"] == cur:
            alt = es["rows"][0]["best_alternative"]
            switches.append(f"the effect of {a.name} is below about {es['threshold_effect_pct']:.1f}% "
                            f"({acts[alt].name} becomes preferred)")
        else:
            switches.append(f"the effect of {a.name} exceeds about {es['threshold_effect_pct']:.1f}% "
                            f"({a.name} becomes preferred)")
    mode_names = {m.id: f"{st.id} {m.name.lower()}" for st in f.stations for m in st.failures}
    for av in avail:
        mode = av["variable"].split(":")[1]
        for r in av["rows"]:
            if r["recommended"] != cur and r["recommended"] is not None:
                side = "lower" if r["mtbf_multiplier"] < 1 else "higher"
                switches.append(f"the {mode_names.get(mode, mode)} MTBF is {side} than estimated "
                                f"(at x{r['mtbf_multiplier']:g}, {acts[r['recommended']].name} becomes preferred)")
    for c in cost:
        if c["kind"] == "capex_increase_to_lose_first_place":
            switches.append(f"the CAPEX of {acts[c['action']].name} exceeds {_fmt_usd(c['capex_threshold_usd'])} "
                            f"({acts[c['then_preferred']].name} becomes preferred)")
    if switches:
        paras.append("The choice changes if " + "; or if ".join(switches) + ". (Thresholds come from re-computed "
                     "scenarios; values between grid points are interpolated.)")
    else:
        paras.append("Within the swept ranges of demand, improvement effect and availability, the recommendation "
                     "does not change.")
    paras.extend(notes)
    top = next((r for r in vt["rows"] if r["evppi_usd"] > 0 and "suggestion" in r), None)
    if top:
        s = top["suggestion"]
        paras.append(f"To reduce the remaining uncertainty, measure next: {s['what']} ({s['current']}; "
                     f"{s['suggested']}). Resolving it is worth about {_fmt_usd(top['evppi_usd'])} in expected NPV "
                     f"(approximate EVPPI; the value of resolving every uncertainty is about {_fmt_usd(vt['evpi_usd'])}; "
                     f"reliability {vt.get('reliability', 'moderate')}). "
                     "This is an indicative ranking, not proof that it is safe to stop collecting data.")
    else:
        paras.append("No single uncertain parameter has a measurable value of information at this sample size "
                     "(approximate EVPPI); collecting more data is unlikely to change the choice.")
    paras.append("Estimates rest on a synthetic demonstration case (data/README.md) and the model assumptions in "
                 "docs/MODEL_ASSUMPTIONS.md. They are simulated, not measured plant results.")
    return {"headline": headline, "paragraphs": paras, "switches": switches,
            "fragile": fragile, "tied": tied, "recommended": cur}
