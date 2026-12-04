"""Validated factory configuration (spec sections 3 and 4).

Units: minutes for time, meters for space, units for production, USD for money.
Every station, buffer, link, route node and failure mode has a stable string ID.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveFloat, model_validator

DATA_DIR = Path(__file__).resolve().parents[3] / "data"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Rect(Strict):
    """Axis-aligned footprint on the floor plan: centre (x, y), width along x, depth along y."""

    x: float
    y: float
    w: PositiveFloat
    d: PositiveFloat

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return self.x - self.w / 2, self.y - self.d / 2, self.x + self.w / 2, self.y + self.d / 2

    @property
    def area(self) -> float:
        return self.w * self.d


class TaskComponent(Strict):
    """One element of a station's cycle, lognormal in minutes (positive support)."""

    id: str
    name: str
    mean_min: PositiveFloat
    cv: float = Field(ge=0, le=2)


class FailureMode(Strict):
    """Operation-dependent failure: time to failure is exponential in busy (processing) minutes.

    After a failure the station waits `response_min` for a technician (state `failed`), then is
    repaired for a lognormal time (state `repairing`). The interrupted part stays in the fixture
    and its remaining processing time resumes after repair (preempt-resume, no scrap).
    """

    id: str
    name: str
    mtbf_op_min: PositiveFloat
    response_min: float = Field(ge=0)
    repair_mean_min: PositiveFloat
    repair_cv: float = Field(ge=0, le=2)


class Station(Strict):
    id: str
    name: str
    process: str
    servers: int = Field(default=1, ge=1, le=4)
    components: list[TaskComponent] = Field(min_length=1)
    failures: list[FailureMode] = []
    footprint: Rect
    node: str  # route node where the material handler picks up or drops off

    @property
    def mean_cycle_min(self) -> float:
        return sum(c.mean_min for c in self.components)


class Buffer(Strict):
    """A finite WIP location. `conveyor`: a lane whose capacity counts parts in transit and queued
    at its end. `staging`: an outbound spot at a station, emptied by the handler. `rack`: an inbound
    rack at a station, filled by the handler."""

    id: str
    kind: Literal["conveyor", "staging", "rack"]
    capacity: int = Field(ge=0, le=50)
    footprint: Rect
    node: str | None = None  # route node the handler serves this buffer from (staging and rack)


class Link(Strict):
    """Material transfer between consecutive stations."""

    id: str
    from_station: str
    to_station: str
    mode: Literal["conveyor", "handler"]
    buffer: str | None = None  # conveyor lane (mode conveyor)
    out_buffer: str | None = None  # staging at the upstream station (mode handler)
    in_buffer: str | None = None  # rack at the downstream station (mode handler)

    @model_validator(mode="after")
    def _fields_match_mode(self) -> Link:
        if self.mode == "conveyor" and (not self.buffer or self.out_buffer or self.in_buffer):
            raise ValueError(f"link {self.id}: a conveyor link needs `buffer` only")
        if self.mode == "handler" and (self.buffer or not self.out_buffer or not self.in_buffer):
            raise ValueError(f"link {self.id}: a handler link needs `out_buffer` and `in_buffer`")
        return self


class Handler(Strict):
    id: str
    name: str
    speed_m_per_min: PositiveFloat
    pickup_min: float = Field(ge=0)
    drop_min: float = Field(ge=0)
    home_node: str


class Transport(Strict):
    conveyor_speed_m_per_min: PositiveFloat
    conveyor_pitch_m: PositiveFloat  # lane length one part occupies
    rack_slot_area_m2: PositiveFloat  # floor area one rack position needs
    handler: Handler


class Node(Strict):
    id: str
    x: float
    y: float


class KeepOut(Strict):
    id: str
    name: str
    rect: Rect


class Layout(Strict):
    width_m: PositiveFloat
    depth_m: PositiveFloat
    clearance_m: float = Field(ge=0)  # design assumption between equipment, not a legal standard
    aisles: list[Rect]
    keep_out: list[KeepOut] = []
    nodes: list[Node]
    edges: list[tuple[str, str]]


class Calendar(Strict):
    shift_clock_min: PositiveFloat
    planned_break_min: float = Field(ge=0)
    scheduled_min: PositiveFloat
    warmup_min: float = Field(ge=0)
    shifts_per_year: int = Field(ge=1, le=1100)
    # Production after the shipping cutoff (the end of the scheduled minutes). Units made then ship
    # late, as backlog recovery; they never count toward same-shift delivery. Left out when 0.
    overtime_after_cutoff_min: float = Field(default=0.0, ge=0, le=240, exclude_if=lambda v: not v)

    @model_validator(mode="after")
    def _scheduled_is_clock_minus_break(self) -> Calendar:
        if abs(self.shift_clock_min - self.planned_break_min - self.scheduled_min) > 1e-9:
            raise ValueError("scheduled_min must equal shift_clock_min - planned_break_min")
        return self


class Economics(Strict):
    contribution_per_unit_usd: PositiveFloat
    horizon_years: int = Field(ge=1, le=20)
    discount_rate: float = Field(ge=0, le=1)
    overproduction_sold: bool = False  # default: units beyond demand earn nothing
    # Optional contractual penalty per unit short of demand. It is separate from lost contribution
    # (which the margin model already counts) and is 0 by default.
    service_penalty_usd_per_unit_short: float = Field(default=0.0, ge=0)
    capital_budget_usd: float | None = Field(default=None, ge=0)  # None = no capital limit


class Outage(Strict):
    """A fixed-time downtime window: a hypothetical stress test, not a record of a real failure.

    Times are shift minutes (0 = start of the measured shift); the simulation clock adds the
    warm-up. While the window is open the affected servers do no processing. A part in service is
    held in the fixture and its remaining time resumes after the window (preempt-resume, as for
    failures); an idle server starts no part. The servers show state `failed` for the whole window.
    A failure repair that overlaps the window carries on; the server resumes only after both end.
    """

    id: str
    station: str
    start_shift_min: float = Field(ge=0)
    end_shift_min: PositiveFloat
    servers: list[int] | None = None  # 1-based server numbers; None = every server of the station
    label: str = ""


class Meta(Strict):
    name: str
    synthetic: bool
    description: str
    version: str


class Factory(Strict):
    meta: Meta
    calendar: Calendar
    demand_units_per_shift: int = Field(ge=1, le=10_000)
    stations: list[Station] = Field(min_length=2)
    buffers: list[Buffer]
    links: list[Link]
    transport: Transport
    layout: Layout
    economics: Economics
    # Left out of the serialized model when empty, so a factory without outages keeps the project
    # hash it had before outages existed (scenario A must hash equal to the archived reference).
    outages: list[Outage] = Field(default=[], exclude_if=lambda v: not v)

    @model_validator(mode="after")
    def _outages_valid(self) -> Factory:
        by_server: dict[tuple[str, int], list[tuple[float, float]]] = {}
        for o in self.outages:
            st = next((s for s in self.stations if s.id == o.station), None)
            if st is None:
                raise ValueError(f"outage {o.id}: unknown station {o.station}")
            if not o.start_shift_min < o.end_shift_min <= self.calendar.scheduled_min:
                raise ValueError(f"outage {o.id}: need 0 <= start < end <= {self.calendar.scheduled_min} "
                                 "shift minutes")
            for k in o.servers or range(1, st.servers + 1):
                if not 1 <= k <= st.servers:
                    raise ValueError(f"outage {o.id}: {o.station} has no server {k}")
                by_server.setdefault((o.station, k), []).append((o.start_shift_min, o.end_shift_min))
        for (sid, k), wins in by_server.items():
            wins.sort()
            if any(b[0] < a[1] for a, b in zip(wins, wins[1:])):
                raise ValueError(f"outages overlap on {sid}.{k}")
        return self

    @model_validator(mode="after")
    def _topology(self) -> Factory:
        sid = [s.id for s in self.stations]
        bid = {b.id: b for b in self.buffers}
        nid = {n.id for n in self.layout.nodes}
        if len(set(sid)) != len(sid) or len(bid) != len(self.buffers):
            raise ValueError("station and buffer IDs must be unique")
        if len(self.links) != len(sid) - 1:
            raise ValueError("a serial line needs one link per consecutive station pair")
        used: list[str] = []
        for i, ln in enumerate(self.links):
            if (ln.from_station, ln.to_station) != (sid[i], sid[i + 1]):
                raise ValueError(f"link {ln.id} must join {sid[i]} -> {sid[i + 1]}")
            refs = [ln.buffer] if ln.mode == "conveyor" else [ln.out_buffer, ln.in_buffer]
            kinds = ["conveyor"] if ln.mode == "conveyor" else ["staging", "rack"]
            for ref, kind in zip(refs, kinds, strict=True):
                if ref not in bid:
                    raise ValueError(f"link {ln.id}: unknown buffer {ref}")
                if bid[ref].kind != kind:
                    raise ValueError(f"link {ln.id}: buffer {ref} must be a {kind}")
                if kind != "conveyor" and bid[ref].node not in nid:
                    raise ValueError(f"buffer {ref}: route node {bid[ref].node} not in the layout")
                used.append(ref)
            if ln.mode == "handler" and bid[ln.out_buffer].capacity < 1:
                raise ValueError(f"link {ln.id}: staging capacity must be at least 1")
        if sorted(used) != sorted(bid):
            raise ValueError("every buffer must belong to exactly one link")
        for s in self.stations:
            if s.node not in nid:
                raise ValueError(f"station {s.id}: route node {s.node} not in the layout")
        if self.transport.handler.home_node not in nid:
            raise ValueError("handler home node not in the layout")
        for a, b in self.layout.edges:
            if a not in nid or b not in nid:
                raise ValueError(f"route edge {a}-{b} references an unknown node")
        return self

    # convenience lookups
    def station(self, sid: str) -> Station:
        return next(s for s in self.stations if s.id == sid)

    def buffer(self, bid: str) -> Buffer:
        return next(b for b in self.buffers if b.id == bid)

    @property
    def takt_min(self) -> float:
        return self.calendar.scheduled_min / self.demand_units_per_shift


def load_factory(path: str | Path | None = None) -> Factory:
    p = Path(path) if path else DATA_DIR / "demo_factory.json"
    return Factory.model_validate(json.loads(p.read_text(encoding="utf-8"))["factory"])


def load_project(path: str | Path | None = None) -> dict:
    p = Path(path) if path else DATA_DIR / "demo_factory.json"
    return json.loads(p.read_text(encoding="utf-8"))
