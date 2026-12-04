"""A simple line spec for the line builder, and the automatic floor plan that turns it into a Factory.

A user describes a serial line the way a production engineer would: per station a cycle time (or
task elements), the number of machines and an optional failure mode; per gap a buffer size and how
parts move (conveyor or material handler). `layout_autogen` places the equipment on a straight or
U-shaped floor plan with one aisle, puts the handler's route nodes on the aisle centre line and
chains them with route edges, so the generated factory passes `check_layout` for 2 to 10 stations.

Geometry (metres). Stations are 2.4 m wide per machine and 2.2 m deep. A conveyor lane is at least
1.6 m long and long enough for its capacity at the conveyor pitch. A handler gap holds an outbound
staging spot beside the upstream station, 1.6 m of free floor, and an inbound rack beside the
downstream station, sized for its capacity. In a U layout the top row runs left to right, the
bottom row right to left, and the aisle lies between them; a conveyor at the turn runs outside the
aisle's end. The geometry is a generated design assumption, not a survey of a real floor.
"""
from __future__ import annotations

import json
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveFloat, model_validator

from app.models.factory import DATA_DIR, Economics, Factory, load_factory

ID_PATTERN = r"^[A-Za-z][A-Za-z0-9_]{0,15}$"

STATION_W_PER_MACHINE = 2.4
STATION_D = 2.2
CONVEYOR_MIN_LEN = 1.6
CONVEYOR_D = 0.6
STAGING_D = 0.8
RACK_D = 1.2
HANDLER_FREE_GAP = 1.6
AISLE_D = 2.4
ROW_TO_AISLE = 0.4
MARGIN = 1.0
CLEARANCE = 0.5
STRAIGHT_MAX_STATIONS = 5  # "auto" shape: straight up to this many stations, U-shaped beyond


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TaskSpec(_Strict):
    """One element of a station's cycle (lognormal, minutes)."""

    id: str | None = Field(default=None, pattern=ID_PATTERN)
    name: str = Field(default="Cycle", min_length=1, max_length=60)
    mean_min: PositiveFloat
    cv: float = Field(default=0.15, ge=0, le=2)


class FailureSpec(_Strict):
    """Operation-dependent failures: MTBF counts busy minutes; MTTR is response plus repair."""

    id: str | None = Field(default=None, pattern=ID_PATTERN)
    name: str = Field(default="Equipment fault", min_length=1, max_length=60)
    mtbf_min: PositiveFloat
    mttr_min: PositiveFloat
    response_min: float = Field(default=0.0, ge=0)
    repair_cv: float = Field(default=0.5, ge=0, le=2)

    @model_validator(mode="after")
    def _repair_positive(self) -> FailureSpec:
        if self.mttr_min <= self.response_min:
            raise ValueError(f"MTTR ({self.mttr_min} min) must be longer than the response time "
                             f"({self.response_min} min), because MTTR = response + repair")
        return self


class StationSpec(_Strict):
    """A station: either one cycle time (mean and CV) or a list of task elements."""

    id: str | None = Field(default=None, pattern=ID_PATTERN)
    name: str = Field(min_length=1, max_length=60)
    process: str = Field(default="assembly", min_length=1, max_length=30)
    cycle_mean_min: PositiveFloat | None = None
    cycle_cv: float = Field(default=0.15, ge=0, le=2)
    tasks: list[TaskSpec] | None = Field(default=None, min_length=1, max_length=12)
    machines: int = Field(default=1, ge=1, le=4)
    failures: list[FailureSpec] = Field(default=[], max_length=3)

    @model_validator(mode="after")
    def _one_cycle_form(self) -> StationSpec:
        if (self.cycle_mean_min is None) == (self.tasks is None):
            raise ValueError(f"station {self.name}: give either cycle_mean_min or tasks, not both or neither")
        return self

    def task_list(self) -> list[TaskSpec]:
        return self.tasks or [TaskSpec(id="main", name="Cycle", mean_min=self.cycle_mean_min, cv=self.cycle_cv)]

    @property
    def mean_cycle_min(self) -> float:
        return sum(t.mean_min for t in self.task_list())


class GapSpec(_Strict):
    """The transfer between two consecutive stations and its buffer.

    conveyor: `buffer` is the lane capacity (parts in transit plus queued at its end).
    handler: `buffer` is the inbound rack at the downstream station; `staging` is the outbound spot.
    """

    buffer: int = Field(ge=0, le=50)
    transfer: Literal["conveyor", "handler"] = "conveyor"
    staging: int = Field(default=1, ge=1, le=10)


class TransportSpec(_Strict):
    conveyor_speed_m_per_min: PositiveFloat = 9.0
    conveyor_pitch_m: PositiveFloat = 0.35
    rack_slot_area_m2: PositiveFloat = 0.36
    handler_name: str = "Material handler with cart"
    handler_speed_m_per_min: PositiveFloat = 42.0
    pickup_min: float = Field(default=0.4, ge=0)
    drop_min: float = Field(default=0.4, ge=0)


class LineSpec(_Strict):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=400)
    synthetic: bool = True  # the values are assumptions, not floor data (R4 brings fitted data)
    shape: Literal["auto", "straight", "u"] = "auto"
    turn_after: int | None = Field(default=None, ge=1, le=9)  # U layout: stations in the top row
    stations: list[StationSpec] = Field(min_length=2, max_length=10)
    gaps: list[GapSpec]
    demand_units_per_shift: int = Field(ge=1, le=10_000)
    shift_minutes: PositiveFloat = Field(default=450.0, le=1440)  # scheduled production minutes
    planned_break_min: float = Field(default=30.0, ge=0, le=240)
    warmup_min: float = Field(default=120.0, ge=0, le=1440)
    shifts_per_year: int = Field(default=250, ge=1, le=1100)
    transport: TransportSpec = TransportSpec()
    economics: Economics = Economics(contribution_per_unit_usd=80.0, horizon_years=3, discount_rate=0.10)

    @model_validator(mode="after")
    def _consistent(self) -> LineSpec:
        n = len(self.stations)
        if len(self.gaps) != n - 1:
            raise ValueError(f"{n} stations need {n - 1} gaps (one between each pair), got {len(self.gaps)}")
        ids = self.station_ids()
        dup = sorted({i for i in ids if ids.count(i) > 1})
        if dup:
            raise ValueError(f"station IDs must be unique; repeated: {', '.join(dup)}")
        if self.turn_after is not None and not 1 <= self.turn_after <= n - 1:
            raise ValueError(f"turn_after must be between 1 and {n - 1} for {n} stations")
        return self

    def station_ids(self) -> list[str]:
        return [s.id or f"S{i + 1}" for i, s in enumerate(self.stations)]

    def resolved_shape(self) -> Literal["straight", "u"]:
        if self.shape != "auto":
            return self.shape
        return "straight" if len(self.stations) <= STRAIGHT_MAX_STATIONS else "u"


def _ceil1(x: float) -> float:
    """Round up to 0.1 m, so a footprint never falls short of the space its capacity needs."""
    return math.ceil(x * 10 - 1e-6) / 10


def _r(v: float) -> float:
    """Every size is a multiple of 0.1 m, so every coordinate is a multiple of 0.025 m: rounding to
    3 decimals only removes float noise and never opens or closes a gap between touching items."""
    return round(v, 3)


def _rect(x: float, y: float, w: float, d: float) -> dict:
    return {"x": _r(x), "y": _r(y), "w": _r(w), "d": _r(d)}


class _Item:
    """One footprint in a row, placed along x."""

    def __init__(self, kind: str, ref: str, w: float, d: float):
        self.kind, self.ref, self.w, self.d = kind, ref, w, d
        self.x = 0.0


def _place(items: list[_Item], start: float, direction: int, gaps: list[float]) -> None:
    """Place items edge to edge along x from `start`, leaving gaps[i] after item i."""
    edge = start
    for i, it in enumerate(items):
        it.x = edge + direction * it.w / 2
        edge += direction * (it.w + (gaps[i] if i < len(gaps) else 0.0))


def layout_autogen(spec: LineSpec) -> Factory:
    """The Factory for a line spec: stations, buffers, links, route graph and floor plan."""
    sids = spec.station_ids()
    n = len(sids)
    tp = spec.transport
    shape = spec.resolved_shape()
    k_top = n if shape == "straight" else (spec.turn_after or math.ceil(n / 2))

    stations, buffers, links = [], [], []
    st_w = [STATION_W_PER_MACHINE * s.machines for s in spec.stations]
    rows: dict[str, list[_Item]] = {"top": [], "bottom": []}
    row_gaps: dict[str, list[float]] = {"top": [], "bottom": []}
    turn_conveyor: str | None = None

    def row_of(i: int) -> str:
        return "top" if i < k_top else "bottom"

    def add(row: str, item: _Item, gap_after: float = 0.0) -> None:
        rows[row].append(item)
        row_gaps[row].append(gap_after)

    for i, s in enumerate(spec.stations):
        add(row_of(i), _Item("station", sids[i], st_w[i], STATION_D))
        if i == n - 1:
            break
        g = spec.gaps[i]
        lid = f"L{i + 1}{i + 2}"
        turn = row_of(i) != row_of(i + 1)
        if g.transfer == "conveyor":
            bid = f"B{i + 1}{i + 2}"
            length = max(CONVEYOR_MIN_LEN, _ceil1(g.buffer * tp.conveyor_pitch_m))
            buffers.append({"id": bid, "kind": "conveyor", "capacity": g.buffer, "length": length})
            links.append({"id": lid, "from_station": sids[i], "to_station": sids[i + 1], "mode": "conveyor",
                          "buffer": bid})
            if turn:
                turn_conveyor = bid
            else:
                add(row_of(i), _Item("buffer", bid, length, CONVEYOR_D))
        else:
            oid, bid = f"O{i + 1}", f"B{i + 1}{i + 2}"
            o_w = max(0.8, _ceil1(g.staging * tp.rack_slot_area_m2 / STAGING_D))
            r_w = max(0.8, _ceil1(g.buffer * tp.rack_slot_area_m2 / RACK_D))
            buffers.append({"id": oid, "kind": "staging", "capacity": g.staging, "node": f"N_{oid}"})
            buffers.append({"id": bid, "kind": "rack", "capacity": g.buffer, "node": f"N_{bid}"})
            links.append({"id": lid, "from_station": sids[i], "to_station": sids[i + 1], "mode": "handler",
                          "out_buffer": oid, "in_buffer": bid})
            # Staging touches the upstream station; the rack touches the downstream one. In a row the
            # free gap between them keeps the clearance; across the turn the aisle separates them.
            add(row_of(i), _Item("buffer", oid, o_w, STAGING_D), 0.0 if turn else HANDLER_FREE_GAP)
            add(row_of(i + 1), _Item("buffer", bid, r_w, RACK_D))

    # Rows: in a U the top row runs left to right and the bottom row right to left from the same end.
    top_len = sum(it.w for it in rows["top"]) + sum(row_gaps["top"][:-1])
    _place(rows["top"], MARGIN, +1, row_gaps["top"])
    x_right = MARGIN + top_len
    if rows["bottom"]:
        _place(rows["bottom"], x_right, -1, row_gaps["bottom"])
        min_x = min(it.x - it.w / 2 for it in rows["bottom"])
        if min_x < MARGIN:
            shift = MARGIN - min_x
            for it in rows["top"] + rows["bottom"]:
                it.x += shift
            x_right += shift

    # y positions: bottom row, aisle, top row (a straight line has only the aisle and the top row).
    # A turn conveyor spans the rows, so the rows move apart when its capacity needs a longer lane.
    extra = 0.0
    if turn_conveyor:
        lane = next(b["length"] for b in buffers if b["id"] == turn_conveyor)
        extra = max(0.0, lane - (STATION_D + 2 * ROW_TO_AISLE + AISLE_D))
    if shape == "u":
        y_bottom = MARGIN + STATION_D / 2
        y_aisle = y_bottom + STATION_D / 2 + ROW_TO_AISLE + extra / 2 + AISLE_D / 2
    else:
        y_bottom = None
        y_aisle = MARGIN + AISLE_D / 2
    y_top = y_aisle + AISLE_D / 2 + ROW_TO_AISLE + extra / 2 + STATION_D / 2
    depth = y_top + STATION_D / 2 + MARGIN

    pos: dict[str, tuple[float, float, float, float]] = {}
    for row, y in (("top", y_top), ("bottom", y_bottom)):
        for it in rows[row]:
            pos[it.ref] = (it.x, y, it.w, it.d)

    nodes: list[dict] = []
    for i, s in enumerate(spec.stations):
        x, y, w, d = pos[sids[i]]
        comps = [{"id": t.id or ("main" if len(s.task_list()) == 1 else f"t{j + 1}"), "name": t.name,
                  "mean_min": t.mean_min, "cv": t.cv} for j, t in enumerate(s.task_list())]
        fails = [{"id": fm.id or f"{sids[i]}_f{j + 1}", "name": fm.name, "mtbf_op_min": fm.mtbf_min,
                  "response_min": fm.response_min, "repair_mean_min": fm.mttr_min - fm.response_min,
                  "repair_cv": fm.repair_cv} for j, fm in enumerate(s.failures)]
        stations.append({"id": sids[i], "name": s.name, "process": s.process, "servers": s.machines,
                         "components": comps, "failures": fails,
                         "footprint": _rect(x, y, w, d), "node": f"N_{sids[i]}"})
        nodes.append({"id": f"N_{sids[i]}", "x": _r(x), "y": _r(y_aisle)})
    out_buffers = []
    for b in buffers:
        if b["id"] == turn_conveyor:
            fp = _rect(x_right + CONVEYOR_D / 2, (y_bottom + y_top) / 2, CONVEYOR_D, y_top - y_bottom)
        else:
            fp = _rect(*pos[b["id"]])
        nb = {"id": b["id"], "kind": b["kind"], "capacity": b["capacity"], "footprint": fp}
        if "node" in b:
            nb["node"] = b["node"]
            nodes.append({"id": b["node"], "x": fp["x"], "y": _r(y_aisle)})
        out_buffers.append(nb)

    chain = sorted(nodes, key=lambda nd: (nd["x"], nd["id"]))
    edges = [[a["id"], b["id"]] for a, b in zip(chain, chain[1:], strict=False)]
    xs = [nd["x"] for nd in nodes]
    aisle_x0 = max(0.2, min(xs) - 1.0)
    aisle_x1 = max(xs) + 1.0
    if turn_conveyor:
        aisle_x1 = min(aisle_x1, x_right)  # the turn conveyor runs outside the aisle's end
    extent = max([x_right + (CONVEYOR_D if turn_conveyor else 0.0), aisle_x1] +
                 [it.x + it.w / 2 for r in rows.values() for it in r])
    width = extent + MARGIN
    staging_nodes = [b["node"] for b in buffers if b["kind"] == "staging"]
    home = staging_nodes[0] if staging_nodes else f"N_{sids[0]}"

    cfg = {
        "meta": {"name": spec.name, "synthetic": spec.synthetic, "version": "linebuilder-1",
                 "description": spec.description or f"{n}-station serial line from the line builder "
                                                    f"({'U-shaped' if shape == 'u' else 'straight'} layout)."},
        "calendar": {"shift_clock_min": spec.shift_minutes + spec.planned_break_min,
                     "planned_break_min": spec.planned_break_min, "scheduled_min": spec.shift_minutes,
                     "warmup_min": spec.warmup_min, "shifts_per_year": spec.shifts_per_year},
        "demand_units_per_shift": spec.demand_units_per_shift,
        "stations": stations, "buffers": out_buffers, "links": links,
        "transport": {"conveyor_speed_m_per_min": tp.conveyor_speed_m_per_min, "conveyor_pitch_m": tp.conveyor_pitch_m,
                      "rack_slot_area_m2": tp.rack_slot_area_m2,
                      "handler": {"id": "H1", "name": tp.handler_name, "speed_m_per_min": tp.handler_speed_m_per_min,
                                  "pickup_min": tp.pickup_min, "drop_min": tp.drop_min, "home_node": home}},
        "layout": {"width_m": _r(width), "depth_m": _r(depth), "clearance_m": CLEARANCE,
                   "aisles": [_rect((aisle_x0 + aisle_x1) / 2, y_aisle, aisle_x1 - aisle_x0, AISLE_D)],
                   "keep_out": [], "nodes": nodes, "edges": edges},
        "economics": spec.economics.model_dump(),
    }
    return Factory.model_validate(cfg)


def spec_from_factory(f: Factory, name: str | None = None, description: str | None = None) -> LineSpec:
    """The line spec of an existing factory (stations, gaps, calendar, transport, economics).

    The floor plan is not carried over: building the spec generates a new one.
    """
    stations = []
    for s in f.stations:
        stations.append(StationSpec(
            id=s.id, name=s.name, process=s.process, machines=s.servers,
            tasks=[TaskSpec(id=c.id, name=c.name, mean_min=c.mean_min, cv=c.cv) for c in s.components],
            failures=[FailureSpec(id=m.id, name=m.name, mtbf_min=m.mtbf_op_min, mttr_min=m.response_min + m.repair_mean_min,
                                  response_min=m.response_min, repair_cv=m.repair_cv) for m in s.failures]))
    gaps = []
    for ln in f.links:
        if ln.mode == "conveyor":
            gaps.append(GapSpec(buffer=f.buffer(ln.buffer).capacity, transfer="conveyor"))
        else:
            gaps.append(GapSpec(buffer=f.buffer(ln.in_buffer).capacity, transfer="handler",
                                staging=f.buffer(ln.out_buffer).capacity))
    tp, h = f.transport, f.transport.handler
    return LineSpec(
        name=name or f.meta.name, description=description if description is not None else f.meta.description,
        synthetic=f.meta.synthetic, stations=stations, gaps=gaps,
        demand_units_per_shift=f.demand_units_per_shift, shift_minutes=f.calendar.scheduled_min,
        planned_break_min=f.calendar.planned_break_min, warmup_min=f.calendar.warmup_min,
        shifts_per_year=f.calendar.shifts_per_year,
        transport=TransportSpec(conveyor_speed_m_per_min=tp.conveyor_speed_m_per_min, conveyor_pitch_m=tp.conveyor_pitch_m,
                                rack_slot_area_m2=tp.rack_slot_area_m2, handler_name=h.name,
                                handler_speed_m_per_min=h.speed_m_per_min, pickup_min=h.pickup_min, drop_min=h.drop_min),
        economics=f.economics)


def generic_actions(f: Factory) -> list[dict]:
    """Candidate actions for a built line: do nothing, and standard work at the highest-load station.

    The improvement uses the same SYNTHETIC cost and effect assumptions as the demo's A1. The
    what-if builder (redesign step R3) lets the user compose other actions with their own costs.
    """
    from app.analysis.diagnosis import effective_capacity

    load = max(effective_capacity(f), key=lambda r: r["effective_cycle_min"] / r["servers"])
    st = f.station(load["station_id"])
    return [
        {"id": "A0", "type": "do_nothing", "name": "No investment (baseline)", "assumption": "Keep the line as it is.",
         "capex_usd": 0, "opex_usd_per_year": 0, "lead_time_weeks": 0, "space_impact": "none"},
        {"id": "A1", "type": "process_improvement", "name": f"Standard work at {st.id} ({st.name})",
         "assumption": f"SYNTHETIC placeholder: kaizen at {st.id}, the station with the highest isolated load, cuts "
                       "every task element's mean time by 8% and its variability by 15% (plausible range 4 to 12%). "
                       "Costs are the demo's illustrative assumptions.",
         "station": st.id, "mean_reduction_pct": 8, "cv_reduction_pct": 15, "max_reduction_pct": 15,
         "effect_range_pct": [4, 12], "capex_usd": 9000, "opex_usd_per_year": 1500, "lead_time_weeks": 3,
         "space_impact": "none"},
    ]


TEMPLATE_DIR = DATA_DIR / "line_templates"


def demo_spec() -> LineSpec:
    """The shipped demo line as a spec, in the demo's U shape (four stations on the top row)."""
    spec = spec_from_factory(load_factory(), name="Demo actuator assembly line",
                             description="The six-station demo line, rebuilt by the line builder (synthetic case study).")
    return spec.model_copy(update={"shape": "u", "turn_after": 4})


def load_templates() -> list[dict]:
    """Line-builder templates: the demo line (from `data/demo_factory.json`) and `data/line_templates/`."""
    out = [{"template_id": "demo", "title": "Demo line (6 stations)",
            "provenance": "SYNTHETIC demonstration case (data/demo_factory.json); same stations and parameters.",
            "spec": demo_spec().model_dump(exclude_none=True)}]
    files = []
    for p in TEMPLATE_DIR.glob("*.json"):
        doc = json.loads(p.read_text(encoding="utf-8"))
        doc["spec"] = LineSpec.model_validate(doc["spec"]).model_dump(exclude_none=True)
        files.append(doc)
    return out + sorted(files, key=lambda d: (len(d["spec"]["stations"]), d["template_id"]))


def build_project(spec: LineSpec) -> dict:
    """A project dict (factory plus candidate actions) for the spec; validate with `Project`."""
    f = layout_autogen(spec)
    label = "SYNTHETIC values entered in the line builder" if spec.synthetic else "Values entered in the line builder"
    return {"schema_version": "1.0",
            "provenance": f"{label}; floor plan generated automatically ({spec.resolved_shape()} layout).",
            "factory": f.model_dump(), "actions": generic_actions(f)}
