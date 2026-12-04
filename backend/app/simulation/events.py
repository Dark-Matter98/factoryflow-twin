"""Authoritative event trace (spec section 9.5).

Every event has a simulation time in minutes and a strictly increasing sequence number that breaks
ties. Part IDs persist from release to completion. The browser replays this trace; it never decides
production on its own.
"""
from __future__ import annotations

from dataclasses import dataclass, field

FIELDS = (
    "time_min", "sequence", "event_type", "entity_id", "station_id", "server_id", "buffer_id",
    "from_location", "to_location", "state_after", "resource_id", "detail",
)

EVENT_TYPES = (
    "part_released",       # a new part enters the system at the first station
    "process_start",       # a server starts (or resumes after nothing) work on a part
    "process_end",         # a server finishes a part's processing
    "buffer_enter",        # a part enters a buffer (conveyor end, staging spot or rack)
    "buffer_exit",         # a part leaves a buffer
    "transfer_requested",  # a staged part has a downstream slot and asks the handler
    "transfer_start",      # a part leaves its origin (onto a conveyor or onto the handler's cart)
    "transfer_end",        # a part arrives at its destination buffer
    "handler_move_start",  # the handler starts travelling along `detail` (route node IDs, '>'-joined)
    "handler_move_end",
    "handler_state",       # handler state transition (`state_after`)
    "machine_failed",      # a failure mode (`detail`) stops a server
    "repair_started",
    "repair_completed",
    "outage_start",        # a fixed-time outage window (`detail` = outage ID) opens on a server
    "outage_end",          # ... and closes; `entity_id` is the part held on the server, if any
    "part_finished",       # a good unit completes the last station
    "station_state",       # server state transition (`state_after`)
)

STATION_STATES = ("starved", "busy", "blocked", "transfer_wait", "failed", "repairing")
HANDLER_STATES = ("idle", "to_pickup", "picking", "loaded_travel", "dropping")


@dataclass
class Trace:
    run_id: str
    rows: list[tuple] = field(default_factory=list)

    def emit(self, t: float, etype: str, *, entity: str | None = None, station: str | None = None,
             server: str | None = None, buffer: str | None = None, frm: str | None = None,
             to: str | None = None, state: str | None = None, resource: str | None = None,
             detail: str | None = None) -> None:
        self.rows.append((round(t, 6), len(self.rows), etype, entity, station, server, buffer,
                          frm, to, state, resource, detail))

    def as_dicts(self) -> list[dict]:
        return [dict(zip(FIELDS, r, strict=True)) for r in self.rows]

    def columnar(self) -> dict:
        """Compact encoding for the browser: field names once, then one array per event."""
        return {"run_id": self.run_id, "fields": list(FIELDS), "events": [list(r) for r in self.rows]}
