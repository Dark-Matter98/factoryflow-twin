"""KPIs computed from the event trace only (spec section 4.2; definitions in docs/KPI_DEFINITIONS.md).

Measurement window: (t0, t1] = the shift after warm-up. State fractions divide time in each state
inside the window by the window length, so the states of one server sum to 1.
"""
from __future__ import annotations

import math
from collections import defaultdict

import numpy as np

from app.simulation.events import FIELDS, HANDLER_STATES, STATION_STATES
from app.simulation.line import SimResult

_I = {k: i for i, k in enumerate(FIELDS)}
T, TYPE, ENT, STN, SRV, BUF, FRM, TO, STATE, RES, DET = (
    _I[k] for k in ("time_min", "event_type", "entity_id", "station_id", "server_id", "buffer_id",
                    "from_location", "to_location", "state_after", "resource_id", "detail"))


def _state_durations(changes: list[tuple[float, str]], t0: float, t1: float) -> dict[str, float]:
    """Time in each state inside [t0, t1] from a time-ordered list of (time, new_state)."""
    out: dict[str, float] = defaultdict(float)
    for (ta, s), (tb, _) in zip(changes, changes[1:] + [(t1, None)], strict=True):
        lo, hi = max(ta, t0), min(tb, t1)
        if hi > lo:
            out[s] += hi - lo
    return out


def _time_avg_level(steps: list[tuple[float, int]], t0: float, t1: float) -> tuple[float, int]:
    """Time-weighted mean and max (inside the window) of a level changed by +/-1 steps."""
    level, area, last = 0, 0.0, t0
    it = iter(steps)
    pending = None
    for t, dv in it:
        if t > t0:
            pending = (t, dv)
            break
        level += dv
    peak = level
    while pending is not None:
        t, dv = pending
        if t > t1:
            break
        area += level * (t - last)
        last = t
        level += dv
        peak = max(peak, level)
        pending = next(it, None)
    area += level * (t1 - last)
    return area / (t1 - t0), peak


def compute_kpis(res: SimResult) -> dict:
    f = res.factory
    t0, t1 = res.window
    win = t1 - t0
    rows = res.trace.rows
    demand = f.demand_units_per_shift

    released: dict[str, float] = {}
    finished: dict[str, float] = {}
    wip_steps: list[tuple[float, int]] = []
    server_states: dict[str, list[tuple[float, str]]] = defaultdict(list)
    handler_states: list[tuple[float, str]] = []
    buf_steps: dict[str, list[tuple[float, int]]] = defaultdict(list)
    failures: dict[str, int] = defaultdict(int)
    starts_in_window: dict[str, int] = defaultdict(int)
    moves: list[tuple[float, str, bool]] = []
    transport_steps: list[tuple[float, int]] = []
    for r in rows:
        et, t = r[TYPE], r[T]
        if et == "part_released":
            released[r[ENT]] = t
            wip_steps.append((t, 1))
        elif et == "part_finished":
            finished[r[ENT]] = t
            wip_steps.append((t, -1))
        elif et == "station_state":
            server_states[r[SRV]].append((t, r[STATE]))
        elif et == "handler_state":
            handler_states.append((t, r[STATE]))
        elif et == "buffer_enter":
            buf_steps[r[BUF]].append((t, 1))
        elif et == "buffer_exit":
            buf_steps[r[BUF]].append((t, -1))
        elif et == "machine_failed" and t0 < t <= t1:
            failures[r[SRV]] += 1
        elif et == "process_start" and t0 < t <= t1:
            starts_in_window[r[STN]] += 1
        elif et == "handler_move_start" and t0 <= t < t1:
            moves.append((t, r[DET], r[ENT] is not None))
        elif et == "transfer_start":
            transport_steps.append((t, 1))
        elif et == "transfer_end":
            transport_steps.append((t, -1))

    done = {p: tf for p, tf in finished.items() if t0 < tf <= t1}
    good = len(done)
    flow = np.array([done[p] - released[p] for p in sorted(done)]) if done else np.zeros(0)
    wip_avg, wip_max = _time_avg_level(sorted(wip_steps), t0, t1)
    trans_avg, _ = _time_avg_level(sorted(transport_steps), t0, t1)
    lam = good / win
    flow_mean = float(flow.mean()) if flow.size else math.nan

    # Stations: per-server state fractions, then station averages over its servers.
    stations = []
    for st in f.stations:
        per_server = []
        for k in range(st.servers):
            sid = f"{st.id}.{k + 1}"
            dur = _state_durations(server_states[sid], t0, t1)
            frac = {s: dur.get(s, 0.0) / win for s in STATION_STATES}
            down = dur.get("failed", 0.0) + dur.get("repairing", 0.0)
            avail_time = win - down
            n_fail = failures[sid]
            per_server.append({
                "server_id": sid,
                "state_fractions": frac,
                "utilization": dur.get("busy", 0.0) / avail_time if avail_time > 0 else math.nan,
                "availability": avail_time / win,
                "failures": n_fail,
                "observed_mtbf_op_min": dur.get("busy", 0.0) / n_fail if n_fail else None,
                "observed_mttr_min": down / n_fail if n_fail else None,
            })
        n = len(per_server)
        frac = {s: sum(p["state_fractions"][s] for p in per_server) / n for s in STATION_STATES}
        stations.append({
            "station_id": st.id,
            "name": st.name,
            "servers": st.servers,
            "mean_cycle_min": st.mean_cycle_min,
            "parts_started": starts_in_window[st.id],
            "state_fractions": frac,
            "utilization": float(np.mean([p["utilization"] for p in per_server])),
            "availability": float(np.mean([p["availability"] for p in per_server])),
            "failures": sum(p["failures"] for p in per_server),
            "per_server": per_server,
        })

    buffers = []
    for b in f.buffers:
        avg, peak = _time_avg_level(sorted(buf_steps[b.id]), t0, t1)
        buffers.append({"buffer_id": b.id, "kind": b.kind, "capacity": b.capacity,
                        "avg_occupancy": avg, "max_occupancy": peak})

    hdur = _state_durations(handler_states, t0, t1)
    pos = {n.id: (n.x, n.y) for n in f.layout.nodes}

    def path_len(p: str) -> float:
        nodes = p.split(">")
        return sum(math.dist(pos[a], pos[b]) for a, b in zip(nodes, nodes[1:], strict=False))

    dist_total = sum(path_len(p) for _, p, _ in moves)
    dist_loaded = sum(path_len(p) for _, p, loaded in moves if loaded)
    handler = {
        "handler_id": f.transport.handler.id,
        "state_fractions": {s: hdur.get(s, 0.0) / win for s in HANDLER_STATES},
        "utilization": 1.0 - hdur.get("idle", 0.0) / win,
        "distance_m": dist_total,
        "loaded_distance_m": dist_loaded,
        "distance_per_unit_m": dist_total / good if good else math.nan,
    }

    sold = good if f.economics.overproduction_sold else min(good, demand)
    extra = {}
    if "finished_after_cutoff" in res.counters:  # late units: backlog recovery, not same-shift delivery
        extra["good_units_after_cutoff"] = sum(1 for tf in finished.values() if tf > t1)
    return extra | {
        "run_id": res.run_id,
        "seed": res.seed,
        "replication": res.replication,
        "window_min": [t0, t1],
        "good_units": good,
        "demand_units": demand,
        "units_sold": sold,
        "demand_attainment": good / demand,
        "shortfall_units": max(0, demand - good),
        "meets_demand": good >= demand,
        "throughput_per_hour": good / win * 60,
        "takt_min": f.takt_min,
        "effective_cycle_min": win / good if good else math.inf,
        "flow_time_min": {
            "mean": flow_mean,
            "p50": float(np.percentile(flow, 50)) if flow.size else math.nan,
            "p90": float(np.percentile(flow, 90)) if flow.size else math.nan,
            "max": float(flow.max()) if flow.size else math.nan,
        },
        "wip": {"avg": wip_avg, "max": wip_max, "avg_in_transport": trans_avg},
        "littles_law": {
            "wip_avg": wip_avg,
            "lambda_x_flow": lam * flow_mean if flow.size else math.nan,
            "rel_gap": abs(wip_avg - lam * flow_mean) / wip_avg if flow.size and wip_avg > 0 else math.nan,
        },
        "stations": stations,
        "buffers": buffers,
        "handler": handler,
        "released_total": len(released),
        "finished_total": len(finished),
    }
