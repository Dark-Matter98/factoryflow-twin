"""Bottleneck diagnosis (spec section 5, Phase 2).

Three kinds of evidence, kept separate:
1. Isolated effective capacity of each station, from its inputs alone (cycle time, servers,
   expected downtime per busy minute). It ignores blocking and starving.
2. State-loss accounting from the simulation: busy, blocked, transfer wait, starved and down
   fractions, averaged over replications, plus the blocking/starving arrow heuristic
   (Kuo, Lim and Meerkov 1996): blocked_i > starved_{i+1} points the constraint downstream of i.
3. System-level sensitivity: small model probes (a station 5% faster, one more buffer slot, a 10%
   faster handler, 10% fewer failures) run with common random numbers against the same baseline
   replications. The paired gain in good units per shift is the measured marginal effect.

The probes are diagnostic model changes, not feasible or costed actions. High utilization alone is
never reported as the constraint.
"""
from __future__ import annotations

import numpy as np

from app.analysis.stats import mean_ci
from app.models.factory import Factory
from app.services.run_service import run_batch

LOSS_STATES = ("busy", "blocked", "transfer_wait", "starved", "failed", "repairing")


def effective_capacity(f: Factory) -> list[dict]:
    W = f.calendar.scheduled_min
    out = []
    for st in f.stations:
        down_per_busy = sum((m.response_min + m.repair_mean_min) / m.mtbf_op_min for m in st.failures)
        eff = st.mean_cycle_min * (1 + down_per_busy)
        cap = st.servers * W / eff
        out.append({
            "station_id": st.id,
            "mean_cycle_min": st.mean_cycle_min,
            "servers": st.servers,
            "expected_down_per_busy_min": down_per_busy,
            "effective_cycle_min": eff,
            "isolated_capacity_units": cap,
            "load_vs_takt": eff / (st.servers * f.takt_min),
        })
    return out


def station_losses(f: Factory, kpis: list[dict]) -> list[dict]:
    out = []
    for i, st in enumerate(f.stations):
        row = {"station_id": st.id, "name": st.name}
        for s in LOSS_STATES:
            row[s] = mean_ci([k["stations"][i]["state_fractions"][s] for k in kpis])
        row["down"] = mean_ci([k["stations"][i]["state_fractions"]["failed"]
                               + k["stations"][i]["state_fractions"]["repairing"] for k in kpis])
        row["utilization"] = mean_ci([k["stations"][i]["utilization"] for k in kpis])
        row["availability"] = mean_ci([k["stations"][i]["availability"] for k in kpis])
        out.append(row)
    return out


def arrows(losses: list[dict]) -> dict:
    """Blocking/starving arrows between consecutive stations and the stations they point at."""
    n = len(losses)
    blocked = [r["blocked"]["mean"] + r["transfer_wait"]["mean"] for r in losses]
    starved = [r["starved"]["mean"] for r in losses]
    direction = ["downstream" if blocked[i] > starved[i + 1] else "upstream" for i in range(n - 1)]
    candidates = []
    for j in range(n):
        left_ok = j == 0 or direction[j - 1] == "downstream"
        right_ok = j == n - 1 or direction[j] == "upstream"
        if left_ok and right_ok:
            severity = (blocked[j - 1] if j > 0 else 0) + (starved[j + 1] if j < n - 1 else 0) \
                - (blocked[j] + starved[j])
            candidates.append({"station_id": losses[j]["station_id"], "severity": severity})
    candidates.sort(key=lambda c: -c["severity"])
    return {"between": [{"from": losses[i]["station_id"], "to": losses[i + 1]["station_id"],
                         "points": direction[i]} for i in range(n - 1)],
            "candidates": candidates}


def probes(f: Factory, station_speedup: float = 0.05, handler_speedup: float = 0.10,
           failure_reduction: float = 0.10) -> list[tuple[str, str, str, Factory]]:
    """(probe id, target id, label, modified factory) for every diagnostic probe."""
    base = f.model_dump()
    out = []

    def make(mut) -> Factory:
        d = Factory.model_validate(base).model_dump()
        mut(d)
        return Factory.model_validate(d)

    for i, st in enumerate(f.stations):
        def faster(d, i=i):
            for c in d["stations"][i]["components"]:
                c["mean_min"] *= 1 - station_speedup
        out.append((f"speed_{st.id}", st.id, f"Speeding up {st.id} by {station_speedup:.0%}", make(faster)))
    for i, st in enumerate(f.stations):
        if st.failures:
            def fewer(d, i=i):
                for m in d["stations"][i]["failures"]:
                    m["mtbf_op_min"] /= 1 - failure_reduction
            out.append((f"reliability_{st.id}", st.id, f"Cutting {st.id} failures by {failure_reduction:.0%}",
                        make(fewer)))
    for j, b in enumerate(f.buffers):
        if b.kind != "staging":
            def bigger(d, j=j):
                d["buffers"][j]["capacity"] += 1
            out.append((f"buffer_{b.id}", b.id, f"One more slot in {b.id}", make(bigger)))

    def handler(d):
        h = d["transport"]["handler"]
        h["speed_m_per_min"] /= 1 - handler_speedup
        h["pickup_min"] *= 1 - handler_speedup
        h["drop_min"] *= 1 - handler_speedup
    out.append(("handler", f.transport.handler.id, f"Making the handler {handler_speedup:.0%} faster", make(handler)))
    return out


def sensitivity(f: Factory, seed: int, reps: int, base_kpis: list[dict] | None = None) -> list[dict]:
    pr = probes(f)
    tasks = [(f, seed, r) for r in range(reps)] if base_kpis is None else []
    for _, _, _, g in pr:
        tasks += [(g, seed, r) for r in range(reps)]
    res = run_batch(tasks)
    if base_kpis is None:
        base_kpis, res = res[:reps], res[reps:]
    base = np.array([k["good_units"] for k in base_kpis], dtype=float)
    out = []
    for p, (pid, target, label, _) in enumerate(pr):
        g = np.array([k["good_units"] for k in res[p * reps:(p + 1) * reps]], dtype=float)
        d = mean_ci(g - base)
        out.append({"probe": pid, "target": target, "label": label, "delta_good_units": d,
                    "significant": d["lo"] is not None and (d["lo"] > 0 or d["hi"] < 0)})
    out.sort(key=lambda r: -r["delta_good_units"]["mean"])
    return out


def constraint_hypothesis(f: Factory, losses: list[dict], sens: list[dict], arrow: dict) -> dict:
    """Plain-language constraint statement built only from the computed evidence."""
    station_probes = [s for s in sens if s["probe"].startswith(("speed_", "reliability_"))]
    top = station_probes[0]
    tied = [s for s in station_probes[1:]
            if s["delta_good_units"]["hi"] is not None and top["delta_good_units"]["lo"] is not None
            and s["delta_good_units"]["hi"] >= top["delta_good_units"]["lo"]]
    by_id = {r["station_id"]: r for r in losses}

    def describe(sid: str) -> str:
        r = by_id[sid]
        return (f"{sid} is busy {r['busy']['mean']:.0%}, blocked {r['blocked']['mean'] + r['transfer_wait']['mean']:.0%}, "
                f"starved {r['starved']['mean']:.0%} and down {r['down']['mean']:.0%} of the shift")

    def gain(s: dict) -> str:
        d = s["delta_good_units"]
        return f"{d['mean']:+.1f} good units/shift (95% CI {d['lo']:+.1f} to {d['hi']:+.1f})"

    primary = [top["target"]] + [s["target"] for s in tied if s["target"] != top["target"]]
    lines = [f"{top['label']} gives the largest measured gain of any station probe: {gain(top)}."]
    for s in tied:
        lines.append(f"{s['label']} gives {gain(s)}, which overlaps, so the constraint is shared.")
    for sid in dict.fromkeys(primary):
        lines.append(describe(sid) + ".")
    buf = [s for s in sens if s["probe"].startswith("buffer_")]
    if buf and buf[0]["delta_good_units"]["mean"] > 0:
        lines.append(f"The most useful extra buffer slot is at {buf[0]['target']}: {gain(buf[0])}.")
    hnd = next(s for s in sens if s["probe"] == "handler")
    lines.append(f"{hnd['label']} gives {gain(hnd)}"
                 + (", so transport is not a material constraint." if not hnd["significant"] else "."))
    util_top = max(losses, key=lambda r: r["utilization"]["mean"])["station_id"]
    if util_top not in primary:
        lines.append(f"Note: {util_top} has the highest utilization but is not where a small change helps most.")
    if arrow["candidates"]:
        lines.append("Blocking/starving arrows point at " + ", ".join(c["station_id"] for c in arrow["candidates"]) + ".")
    return {"primary": list(dict.fromkeys(primary)), "statements": lines,
            "label": "Constraint hypothesis from simulated evidence (synthetic case)"}


def diagnose(f: Factory, seed: int = 42, reps: int = 30) -> dict:
    base = run_batch([(f, seed, r) for r in range(reps)])
    losses = station_losses(f, base)
    arrow = arrows(losses)
    sens = sensitivity(f, seed, reps, base_kpis=base)
    good = [k["good_units"] for k in base]
    return {
        "seed": seed,
        "replications": reps,
        "uncertainty_type": "aleatory (operational variation across independent replications)",
        "good_units": mean_ci(good),
        # One value per replication, in replication order, so the UI can draw the spread and open any shift.
        "good_units_per_replication": [float(g) for g in good],
        "share_meeting_demand": float(np.mean([g >= f.demand_units_per_shift for g in good])),
        "flow_time_mean": mean_ci([k["flow_time_min"]["mean"] for k in base]),
        "wip_avg": mean_ci([k["wip"]["avg"] for k in base]),
        "handler_utilization": mean_ci([k["handler"]["utilization"] for k in base]),
        "takt_min": f.takt_min,
        "effective_cycle_min": f.calendar.scheduled_min / float(np.mean(good)),
        "capacity": effective_capacity(f),
        "losses": losses,
        "arrows": arrow,
        "sensitivity": sens,
        "hypothesis": constraint_hypothesis(f, losses, sens, arrow),
    }
