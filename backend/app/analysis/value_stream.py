"""Elapsed operation and handoff times for completed units on a single-pass serial route."""
import csv
import io
from collections import defaultdict
from datetime import datetime

from app.models.observation import explicit_zone
from app.simulation.events import FIELDS
from app.simulation.line import SimResult
from app.simulation.metrics import compute_kpis


def summarize(route, histories):
    operation = dict.fromkeys(route, 0.0)
    handoff = dict.fromkeys(route[1:], 0.0)
    complete = incomplete = 0
    for history in histories:
        previous_end = None
        for station in route:
            if station not in history:
                continue
            start, end = history[station]
            if end < start or (previous_end is not None and start < previous_end):
                raise ValueError(f"Operation times overlap or run backwards at {station}.")
            previous_end = end
        if len(history) != len(route):
            incomplete += 1
            continue
        complete += 1
        for i, station in enumerate(route):
            start, end = history[station]
            operation[station] += end - start
            if i:
                handoff[station] += start - history[route[i - 1]][1]
    def average(total):
        return total / complete if complete else None

    return {"complete": complete, "incomplete": incomplete,
            "lead_min": average(sum(operation.values()) + sum(handoff.values())),
            "stations": [{"id": s, "operation_min": average(operation[s]),
                          "handoff_before_min": average(handoff[s]) if s in handoff else None} for s in route]}


def simulated_stream(run: SimResult):
    route = [station.id for station in run.factory.stations]
    t, event, part, station = (FIELDS.index(k) for k in ("time_min", "event_type", "entity_id", "station_id"))
    starts = {}
    transfer_starts = {}
    transfer_minutes = defaultdict(float)
    busy_minutes = defaultdict(float)
    server_state = {}
    active_parts = {}
    last = {}
    server_id, state_after = FIELDS.index("server_id"), FIELDS.index("state_after")
    intervals = defaultdict(dict)
    finished = []
    for row in run.trace.rows:
        key = row[part], row[station]
        kind, server = row[event], row[server_id]
        if kind in ("process_start", "station_state", "process_end"):
            if server in active_parts and server_state.get(server) == "busy":
                busy_minutes[active_parts[server]] += row[t] - last[server]
            last[server] = row[t]
        if kind == "station_state":
            server_state[server] = row[state_after]
        elif kind == "process_start":
            active_parts[server] = row[part]
            starts[key] = row[t]
        elif kind == "process_end":
            del active_parts[server]
            intervals[row[part]][row[station]] = (starts.pop(key), row[t])
        elif kind == "transfer_start":
            transfer_starts[row[part]] = row[t]
        elif kind == "transfer_end":
            transfer_minutes[row[part]] += row[t] - transfer_starts.pop(row[part])
        elif kind == "part_finished" and run.window[0] < row[t] <= run.window[1]:
            finished.append(row[part])
    stream = summarize(route, (intervals[part] for part in finished))
    if finished:
        operation = sum(s["operation_min"] for s in stream["stations"])
        busy = sum(busy_minutes[p] for p in finished) / len(finished)
        transfer = sum(transfer_minutes[p] for p in finished) / len(finished)
        stream["breakdown"] = {"processing": busy, "stopped": max(0, operation - busy), "transfer": transfer,
                               "waiting": max(0, stream["lead_min"] - operation - transfer)}
    kpis = compute_kpis(run)
    levels = {b["buffer_id"]: b for b in kpis["buffers"]}
    for i, (row, kpi) in enumerate(zip(stream["stations"], kpis["stations"], strict=True)):
        row["uptime"] = kpi["availability"]
        if i:
            link = run.factory.links[i - 1]
            held = [levels[b] for b in (link.buffer, link.out_buffer, link.in_buffer) if b]
            row["inventory_before"] = sum(b["avg_occupancy"] for b in held)
            row["inventory_max"] = sum(b["capacity"] for b in held)
    return stream


def operation_history(route: list[str], content: str):
    reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff"), newline=""), strict=True)
    fields = {"work_order", "part_id", "station_id", "started_at", "completed_at"}
    if set(reader.fieldnames or []) != fields or len(reader.fieldnames) != len(fields):
        raise ValueError("Use the five column names in the example operation history.")
    histories = defaultdict(dict)
    duplicates = 0
    for row in reader:
        if reader.line_num > 50001 or None in row or not all(v and v.strip() for v in row.values()):
            raise ValueError(f"Invalid row {reader.line_num}. Supply up to 50,000 complete operation records.")
        order, part, station = (row[k].strip() for k in ("work_order", "part_id", "station_id"))
        if station not in route:
            raise ValueError(f"Row {reader.line_num} has an unknown station {station}. Match the active route.")
        try:
            times = tuple(datetime.fromisoformat(explicit_zone(row[k].strip())).timestamp() / 60
                          for k in ("started_at", "completed_at"))
        except (ValueError, OverflowError, OSError) as exc:
            raise ValueError(f"Row {reader.line_num} needs ISO timestamps with UTC offsets.") from exc
        history = histories[order, part]
        if station in history:
            if history[station] != times:
                raise ValueError(f"Row {reader.line_num} repeats {order}/{part}/{station} with different times. "
                                 "Select a single-pass route before importing.")
            duplicates += 1
        history[station] = times
    if not histories:
        raise ValueError("Supply at least one operation record.")
    return summarize(route, histories.values()) | {"duplicates": duplicates, "work_orders": len({o for o, _ in histories})}
