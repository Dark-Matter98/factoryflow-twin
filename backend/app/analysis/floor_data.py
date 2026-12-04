"""Retrospective FIFO and downtime studies over explicit asset streams."""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from heapq import heapreplace
from statistics import median

from app.models.floor_data import QueueScenario, RepairScenario, Stream


def stream_events(events: list[dict], kind: str, stream: Stream) -> list[dict]:
    rows = [e for e in events if (e["kind"], e["asset_id"], e["source"]) == (kind, stream.asset_id, stream.source)]
    if not rows:
        raise ValueError(f"No {kind} observations from {stream.source} for {stream.asset_id} in this window.")
    return rows


def queue_run(arrivals, duration, cutoff, servers):
    available = [Decimal(0)] * servers
    changes = defaultdict(int)
    completed = 0
    total_wait = Decimal(0)
    for arrival in arrivals:
        start = max(arrival, available[0])
        finish = start + duration
        heapreplace(available, finish)
        completed += finish <= cutoff
        if start > arrival:
            changes[arrival] += 1
            changes[start] -= 1
            total_wait += min(start, cutoff) - arrival
    waiting = peak = 0
    for time in sorted(changes):
        if time > cutoff:
            break
        waiting += changes[time]
        peak = max(peak, waiting)
    return {"servers": servers, "completed": completed, "in_process": len(arrivals) - completed - waiting,
            "waiting": waiting, "peak_waiting": peak, "queue_part_minutes": float(total_wait / 60)}


def evaluate(window: dict, settings: QueueScenario | RepairScenario) -> dict:
    start = datetime.fromisoformat(window["start"])
    cutoff = (datetime.fromisoformat(window["end"]) - start).total_seconds()
    events = window["events"]  # Receiver returns timestamp order including late deliveries.

    def at(row):
        return (datetime.fromisoformat(row["timestamp"]) - start).total_seconds()

    if isinstance(settings, QueueScenario):
        arrivals = stream_events(events, "part_arrival", settings.arrivals)
        if len({e["part_id"] for e in arrivals}) != len(arrivals):
            raise ValueError("This single-pass queue requires one arrival per part ID at the selected infeed.")
        cycles = stream_events(events, "cycle_duration", settings.cycles)
        # Decimal seconds keep a completion exactly at the cutoff inclusive for fractional cycle times.
        seconds = median(Decimal(str(e["value"])) * (60 if e["unit"] == "min" else 1) for e in cycles)
        times = [Decimal(str(at(e))) for e in arrivals]
        end = Decimal(str(cutoff))
        return {"scenario": "queue", "arrivals": len(times), "cycle_samples": len(cycles), "cycle_seconds": float(seconds),
                "baseline": queue_run(times, seconds, end, 1),
                "trial": queue_run(times, seconds, end, settings.trial_servers)}

    states = stream_events(events, "machine_state", settings.states)
    seconds = {"running": 0.0, "idle": 0.0, "faulted": 0.0}
    for index, row in enumerate(states):
        following = at(states[index + 1]) if index + 1 < len(states) else cutoff
        seconds[row["state"]] += following - at(row)
    recovered = seconds["faulted"] * settings.reduction_pct / 100
    return {"scenario": "repair", "transitions": len(states), "running_minutes": seconds["running"] / 60,
            "idle_minutes": seconds["idle"] / 60, "unknown_minutes": at(states[0]) / 60,
            "fault_minutes": seconds["faulted"] / 60, "trial_fault_minutes": (seconds["faulted"] - recovered) / 60,
            "recovered_minutes": recovered / 60, "reduction_pct": settings.reduction_pct}
