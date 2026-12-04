"""Engineering report (spec screen 6) as Markdown, built only from stored computed results."""
from __future__ import annotations

from datetime import date

from app.analysis.report_charts import comparison_markdown
from app.models.scenario import Project


def _usd(x) -> str:
    return "n/a" if x is None else f"{'-' if x < 0 else ''}${abs(x):,.0f}"


def _ci(d: dict, fmt: str = "{:.1f}") -> str:
    if d.get("lo") is None:
        return fmt.format(d["mean"])
    return f"{fmt.format(d['mean'])} ({fmt.format(d['lo'])} to {fmt.format(d['hi'])})"


def build_report(project: Project, baseline_run: dict, diagnosis: dict | None, comparison: dict | None,
                 analysis: dict | None) -> str:
    f = project.factory
    k = baseline_run["kpis"]
    L = [f"# Engineering report: {f.meta.name}", "",
         f"Generated {date.today().isoformat()} by FactoryFlow Twin. **Synthetic demonstration case**: every "
         "input is an illustrative assumption and every result is simulated. Nothing here was measured in a real plant.", ""]
    if analysis:
        rec = analysis["recommendation"]
        L += ["## Executive summary", "", f"**{rec['headline']}**", ""] + [p + "\n" for p in rec["paragraphs"]]
    if comparison:
        chart = comparison_markdown(comparison)
        if chart:
            L += [chart, ""]
    L += ["## Case and assumptions", "",
          f"- Shift: {f.calendar.shift_clock_min:g} clock minutes, {f.calendar.planned_break_min:g}-minute planned break, "
          f"{f.calendar.scheduled_min:g} scheduled production minutes; {f.calendar.shifts_per_year} shifts/year.",
          f"- Demand: {f.demand_units_per_shift} good units/shift; takt {f.takt_min:.2f} min.",
          f"- Economics: contribution {_usd(f.economics.contribution_per_unit_usd)}/unit, {f.economics.horizon_years}-year "
          f"horizon, {f.economics.discount_rate:.0%} discount rate; units beyond demand "
          f"{'are' if f.economics.overproduction_sold else 'are not'} sold.",
          f"- Measurement: {f.calendar.warmup_min:g}-minute warm-up, then one shift (steady-state shift context).", "",
          "| Station | Name | Servers | Mean cycle (min) | Failure modes |", "|---|---|---|---|---|"]
    for s in f.stations:
        fm = "; ".join(f"{m.name}: MTBF {m.mtbf_op_min:g} busy min, repair {m.repair_mean_min:g} min" for m in s.failures) or "none"
        L.append(f"| {s.id} | {s.name} | {s.servers} | {s.mean_cycle_min:.2f} | {fm} |")
    L += ["", "## Baseline performance", "",
          f"Single stored run `{baseline_run['run_id']}` (seed {baseline_run['seed']}, replication {baseline_run['replication']}): "
          f"{k['good_units']} good units, demand attainment {k['demand_attainment']:.0%}, mean flow time "
          f"{k['flow_time_min']['mean']:.1f} min, mean WIP {k['wip']['avg']:.1f}, handler utilization {k['handler']['utilization']:.0%}.", ""]
    if diagnosis:
        L += [f"Over {diagnosis['replications']} replications (aleatory variation): {_ci(diagnosis['good_units'])} good "
              f"units/shift; {diagnosis['share_meeting_demand']:.0%} of shifts meet demand.", "",
              "### Constraint evidence", ""] + [f"- {s}" for s in diagnosis["hypothesis"]["statements"]]
        L += ["", "| Station | Busy | Blocked + transfer wait | Starved | Down | Utilization |", "|---|---|---|---|---|---|"]
        for r in diagnosis["losses"]:
            L.append(f"| {r['station_id']} | {r['busy']['mean']:.1%} | {r['blocked']['mean'] + r['transfer_wait']['mean']:.1%} | "
                     f"{r['starved']['mean']:.1%} | {r['down']['mean']:.1%} | {r['utilization']['mean']:.1%} |")
        L += ["", "| Probe (model change, not an action) | Gain in good units/shift (95% CI) |", "|---|---|"]
        for s in diagnosis["sensitivity"][:8]:
            L.append(f"| {s['label']} | {_ci(s['delta_good_units'], '{:+.2f}')} |")
    if comparison:
        L += ["", "## Improvement options: paired simulation comparison", "",
              f"{comparison['replications']} paired replications per option, common random numbers.", "",
              "| Option | Feasible | Good units/shift | Change vs baseline (95% CI) | Flow time change (min) | "
              "Handler distance change (m/unit) | CAPEX | OPEX/yr | Constraint after |", "|---|---|---|---|---|---|---|---|---|"]
        for a in comparison["actions"]:
            if not a["feasible"]:
                L.append(f"| {a['name']} | no: {'; '.join(a['reasons'])} | | | | | {_usd(a['capex_usd'])} | | |")
                continue
            L.append(f"| {a['name']} | yes | {a['kpis']['good_units']['mean']:.1f} | {_ci(a['delta']['good_units'], '{:+.2f}')} | "
                     f"{a['delta']['flow_time_mean']['mean']:+.1f} | {a['delta']['handler_distance_per_unit_m']['mean']:+.1f} | "
                     f"{_usd(a['capex_usd'])} | {_usd(a['opex_usd_per_year'])} | {a['migration']} |")
    if analysis:
        L += ["", "## Decision under uncertainty", "",
              f"{analysis['mode_label']}, seed {analysis['seed']}. Uncertainty types: aleatory = "
              f"{analysis['uncertainty_types']['aleatory']}; epistemic = {analysis['uncertainty_types']['epistemic']}.", "",
              "| Rank | Option | Status | E[incremental NPV] | 90% interval | P(NPV < 0) | P(meet demand) | Decision confidence |",
              "|---|---|---|---|---|---|---|---|"]
        for r in analysis["ranking"]["rows"]:
            if "npv" not in r:
                L.append(f"| | {r['name']} | {r['status']}: {'; '.join(r.get('reasons', []))} | | | | | |")
                continue
            L.append(f"| {r.get('rank', '')} | {r['name']} | {r['status']} | {_usd(r['npv']['mean'])} | "
                     f"{_usd(r['npv']['p05'])} to {_usd(r['npv']['p95'])} | {r['npv']['p_negative']:.0%} | "
                     f"{r['p_meet_demand']:.0%} | {r.get('decision_confidence', 0):.0%} |")
        L += ["", f"Decision confidence: {analysis['ranking']['decision_confidence_definition']}.", ""]
        if analysis.get("tornado"):
            t = analysis["tornado"]
            L += [f"### Drivers of the incremental NPV of {t['action']}", "", "| Driver | Low | NPV at low | High | NPV at high |",
                  "|---|---|---|---|---|"]
            for d in t["drivers"]:
                L.append(f"| {d['driver']} | {d['low_label']} | {_usd(d['npv_low'])} | {d['high_label']} | {_usd(d['npv_high'])} |")
        mp = analysis["measurement_priority"]
        L += ["", "### What to measure next", "", f"Method: {mp['method']} (reliability: {mp.get('reliability', 'n/a')}).", "",
              "| Parameter | Approx. EVPPI | Suggested measurement |", "|---|---|---|"]
        for r in mp["rows"][:5]:
            s = r.get("suggestion", {})
            L.append(f"| {r['parameter']} | {_usd(r['evppi_usd'])} | {s.get('what', '')}: {s.get('suggested', '')} |")
    L += ["", "## Model checks (verification, not validation)", ""]
    for c in baseline_run["checks"]:
        L.append(f"- {'PASS' if c['passed'] else 'FAIL'} `{c['check']}`: {c['detail']}")
    L += ["", "## Limitations", "",
          "- Synthetic inputs; no real-plant validation. Simulation intervals describe model variation, not real-world accuracy.",
          "- Not modelled: scrap and rework, changeovers, operator absence, material shortages, congestion between people and carts, shared repair technicians.",
          "- Action costs and effects are illustrative and editable, not vendor quotes.",
          "- The value-of-information ranking is approximate and indicative; it does not prove it is safe to stop collecting data.",
          "- Layout clearances are design assumptions, not certified safety standards.", ""]
    return "\n".join(L)
