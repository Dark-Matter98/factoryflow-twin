"""Improvement actions (spec section 6) and the project file that holds a factory plus its actions.

Every action is applied as a real change to the factory model that the simulation runs. An action
whose changed layout breaks a physical rule, or whose effect is outside its stated plausible range,
is marked infeasible with specific reasons and never enters a ranking.
"""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.factory import Factory, FailureMode, Rect
from app.models.layout import check_layout

MAX_ROBOT_COMPONENT_REDUCTION_PCT = 70.0  # beyond this a robotic speed-up is treated as implausible
MAX_MTBF_FACTOR = 3.0  # beyond this a maintenance programme's reliability gain is treated as implausible


class _ActionBase(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    name: str
    assumption: str
    capex_usd: float = Field(ge=0)
    opex_usd_per_year: float = Field(ge=0)
    lead_time_weeks: float = Field(ge=0, le=104)
    space_impact: str = ""


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid")
    x: float
    y: float


class _Moves(BaseModel):
    """Layout changes shared by several action types."""

    buffer_footprints: dict[str, Rect] = {}
    node_moves: dict[str, Point] = {}


class DoNothing(_ActionBase):
    type: Literal["do_nothing"]


class ProcessImprovement(_ActionBase):
    type: Literal["process_improvement"]
    station: str
    mean_reduction_pct: float = Field(ge=0, le=100)
    cv_reduction_pct: float = Field(default=0, ge=0, le=100)
    max_reduction_pct: float = Field(default=15, ge=0, le=100)
    effect_range_pct: tuple[float, float] | None = None  # epistemic range of the mean reduction


class RobotAssist(_ActionBase, _Moves):
    type: Literal["robot_assist"]
    station: str
    component: str
    component_reduction_pct: float = Field(ge=0, le=100)
    component_cv: float | None = Field(default=None, ge=0, le=2)
    effect_range_pct: tuple[float, float] | None = None  # epistemic range of the element reduction
    added_failure: FailureMode | None = None
    station_footprint: Rect | None = None


class ParallelServer(_ActionBase, _Moves):
    type: Literal["parallel_server"]
    station: str
    add_servers: int = Field(ge=1, le=3)
    station_footprint: Rect | None = None


class BufferCapacity(_ActionBase):
    type: Literal["buffer_capacity"]
    buffer: str
    new_capacity: int = Field(ge=0, le=50)
    buffer_footprint: Rect | None = None


class LayoutChange(_ActionBase, _Moves):
    type: Literal["layout"]
    station_moves: dict[str, Rect] = {}
    edges: list[tuple[str, str]] | None = None


class Overtime(_ActionBase):
    """Real added production time, paid at a premium.

    `before_cutoff`: planned in advance, so the shipping cutoff moves with it (`extend_shift` adds
    minutes to the shift; `break_relief` has relief operators run the line through the planned
    break). `after_cutoff`: reactive overtime after the truck has left; its units ship late as
    backlog recovery and never count toward same-shift delivery.
    `every_shift` overtime is a recurring cost (OPEX per year); `per_event` is paid per incident.
    """

    type: Literal["overtime"]
    extra_min: float = Field(gt=0, le=240)
    timing: Literal["before_cutoff", "after_cutoff"]
    source: Literal["extend_shift", "break_relief"] = "extend_shift"
    use: Literal["every_shift", "per_event"]
    crew_size: int = Field(ge=1, le=50)
    premium_usd_per_crew_hour: float = Field(ge=0)
    energy_usd_per_hour: float = Field(default=0.0, ge=0)
    max_available_min: float = Field(ge=0)  # labour/equipment availability per shift
    shifts_per_year: int = Field(ge=1, le=1100)
    opex_usd_per_year: float = Field(default=0.0, ge=0)  # derived; see the validator

    @property
    def cost_per_shift_usd(self) -> float:
        return self.extra_min / 60 * (self.crew_size * self.premium_usd_per_crew_hour + self.energy_usd_per_hour)

    @model_validator(mode="after")
    def _derived_cost(self) -> Overtime:
        want = self.cost_per_shift_usd * self.shifts_per_year if self.use == "every_shift" else 0.0
        if self.opex_usd_per_year and abs(self.opex_usd_per_year - want) > 0.5:
            raise ValueError(f"{self.id}: opex_usd_per_year {self.opex_usd_per_year} does not match the "
                             f"crew cost {want:.0f}")
        self.opex_usd_per_year = want
        if self.capex_usd:
            raise ValueError(f"{self.id}: overtime has no CAPEX")
        return self


class Reliability(_ActionBase):
    """Maintenance or repair readiness for one failure mode: fewer failures (MTBF factor) and/or
    shorter repairs. `outage_max_min` caps the length of future outage windows on the station
    (a spare-parts kit or on-call specialist); it does not cancel an outage that has started."""

    type: Literal["reliability"]
    station: str
    failure_mode: str
    mtbf_factor: float = Field(default=1.0, ge=1.0, le=10.0)
    repair_factor: float = Field(default=1.0, gt=0, le=1.0)
    response_factor: float = Field(default=1.0, ge=0, le=1.0)
    outage_max_min: float | None = Field(default=None, gt=0)


Single = Annotated[
    DoNothing | ProcessImprovement | RobotAssist | ParallelServer | BufferCapacity | LayoutChange
    | Overtime | Reliability,
    Field(discriminator="type"),
]


class Combination(_ActionBase):
    """Two or three single actions implemented together. Costs add up, the lead time is the longest
    member's, and the combined model must be feasible as a whole."""

    type: Literal["combination"]
    members: list[Single] = Field(min_length=2, max_length=3)
    rationale: str = ""

    @model_validator(mode="after")
    def _derived(self) -> Combination:
        ids = [m.id for m in self.members]
        if len(set(ids)) != len(ids) or any(m.type == "do_nothing" for m in self.members):
            raise ValueError(f"{self.id}: members must be distinct real actions")
        capex = sum(m.capex_usd for m in self.members)
        opex = sum(m.opex_usd_per_year for m in self.members)
        lead = max(m.lead_time_weeks for m in self.members)
        for name, got, want in (("capex_usd", self.capex_usd, capex),
                                ("opex_usd_per_year", self.opex_usd_per_year, opex),
                                ("lead_time_weeks", self.lead_time_weeks, lead)):
            if got and abs(got - want) > 0.5:
                raise ValueError(f"{self.id}: {name} {got} differs from its members' {want}")
        self.capex_usd, self.opex_usd_per_year, self.lead_time_weeks = capex, opex, lead
        return self


Action = Annotated[
    DoNothing | ProcessImprovement | RobotAssist | ParallelServer | BufferCapacity | LayoutChange
    | Overtime | Reliability | Combination,
    Field(discriminator="type"),
]


class Project(BaseModel):
    """A saved project: one factory and its candidate actions."""

    model_config = ConfigDict(extra="forbid")
    schema_version: str = "1.0"
    provenance: str
    factory: Factory
    actions: list[Action]


class Applied(BaseModel):
    action_id: str
    feasible: bool
    reasons: list[str]
    factory: Factory | None
    changes: list[str]
    equipment_area_change_m2: float


def _equipment_area(f: Factory) -> float:
    return sum(s.footprint.area for s in f.stations) + sum(b.footprint.area for b in f.buffers)


def effect_of(a: Action) -> float | None:
    """The action's nominal effect size (percent), for actions that have one."""
    if isinstance(a, ProcessImprovement):
        return a.mean_reduction_pct
    if isinstance(a, RobotAssist):
        return a.component_reduction_pct
    return None


def effect_cap(a: Action) -> float | None:
    """Largest effect (percent) the action may be given before it counts as implausible."""
    if isinstance(a, ProcessImprovement):
        return a.max_reduction_pct
    if isinstance(a, RobotAssist):
        return MAX_ROBOT_COMPONENT_REDUCTION_PCT
    return None


def with_effect(a: Action, pct: float) -> Action:
    if isinstance(a, ProcessImprovement):
        return a.model_copy(update={"mean_reduction_pct": float(pct)})
    if isinstance(a, RobotAssist):
        return a.model_copy(update={"component_reduction_pct": float(pct)})
    return a


def apply_action(base: Factory, a: Action) -> Applied:
    """Return the modified factory and its feasibility. The base factory is not changed."""
    if isinstance(a, Combination):
        f, changes, reasons = base, [], []
        for m in a.members:
            ap = apply_action(f, m)
            changes += [f"[{m.id}] {c}" for c in ap.changes]
            if not ap.feasible:
                reasons += [f"[{m.id}] {r}" for r in ap.reasons]
                break
            f = ap.factory
        if reasons:
            return Applied(action_id=a.id, feasible=False, reasons=reasons, factory=None, changes=changes,
                           equipment_area_change_m2=0.0)
        return Applied(action_id=a.id, feasible=True, reasons=[], factory=f, changes=changes,
                       equipment_area_change_m2=_equipment_area(f) - _equipment_area(base))
    d = base.model_dump()
    st_idx = {s["id"]: i for i, s in enumerate(d["stations"])}
    bf_idx = {b["id"]: i for i, b in enumerate(d["buffers"])}
    nd_idx = {n["id"]: i for i, n in enumerate(d["layout"]["nodes"])}
    reasons: list[str] = []
    changes: list[str] = []

    def station(sid: str) -> dict | None:
        if sid not in st_idx:
            reasons.append(f"unknown station {sid}")
            return None
        return d["stations"][st_idx[sid]]

    def moves(m: _Moves) -> None:
        for bid, r in m.buffer_footprints.items():
            if bid not in bf_idx:
                reasons.append(f"unknown buffer {bid}")
                continue
            d["buffers"][bf_idx[bid]]["footprint"] = r.model_dump()
            changes.append(f"{bid} footprint moved/resized")
        for nid, p in m.node_moves.items():
            if nid not in nd_idx:
                reasons.append(f"unknown route node {nid}")
                continue
            d["layout"]["nodes"][nd_idx[nid]].update(x=p.x, y=p.y)
            changes.append(f"route node {nid} moved to ({p.x}, {p.y})")

    if isinstance(a, DoNothing):
        pass
    elif isinstance(a, ProcessImprovement):
        s = station(a.station)
        if a.mean_reduction_pct > a.max_reduction_pct:
            reasons.append(f"a {a.mean_reduction_pct}% cut exceeds the {a.max_reduction_pct}% ceiling "
                           "stated for this kind of change")
        if s:
            for c in s["components"]:
                c["mean_min"] *= 1 - a.mean_reduction_pct / 100
                c["cv"] *= 1 - a.cv_reduction_pct / 100
            changes.append(f"{a.station} element means -{a.mean_reduction_pct}%, CVs -{a.cv_reduction_pct}%")
    elif isinstance(a, RobotAssist):
        s = station(a.station)
        if a.component_reduction_pct > MAX_ROBOT_COMPONENT_REDUCTION_PCT:
            reasons.append(f"a {a.component_reduction_pct}% cut of one task element is beyond the "
                           f"{MAX_ROBOT_COMPONENT_REDUCTION_PCT:.0f}% plausibility limit for robot assistance")
        if s:
            comp = next((c for c in s["components"] if c["id"] == a.component), None)
            if comp is None:
                reasons.append(f"{a.station} has no task element {a.component}")
            else:
                comp["mean_min"] *= 1 - a.component_reduction_pct / 100
                if a.component_cv is not None:
                    comp["cv"] = a.component_cv
                changes.append(f"{a.station}.{a.component} mean -{a.component_reduction_pct}%"
                               + (f", CV {a.component_cv}" if a.component_cv is not None else ""))
            if a.added_failure:
                s["failures"].append(a.added_failure.model_dump())
                changes.append(f"{a.station} gains failure mode {a.added_failure.id} "
                               f"(MTBF {a.added_failure.mtbf_op_min} busy min)")
            if a.station_footprint:
                s["footprint"] = a.station_footprint.model_dump()
                changes.append(f"{a.station} footprint {a.station_footprint.w} x {a.station_footprint.d} m")
        moves(a)
    elif isinstance(a, ParallelServer):
        s = station(a.station)
        if s:
            s["servers"] += a.add_servers
            changes.append(f"{a.station} servers {s['servers'] - a.add_servers} -> {s['servers']}")
            if a.station_footprint:
                s["footprint"] = a.station_footprint.model_dump()
                changes.append(f"{a.station} footprint {a.station_footprint.w} x {a.station_footprint.d} m")
        moves(a)
    elif isinstance(a, BufferCapacity):
        if a.buffer not in bf_idx:
            reasons.append(f"unknown buffer {a.buffer}")
        else:
            b = d["buffers"][bf_idx[a.buffer]]
            changes.append(f"{a.buffer} capacity {b['capacity']} -> {a.new_capacity}")
            b["capacity"] = a.new_capacity
            if a.buffer_footprint:
                b["footprint"] = a.buffer_footprint.model_dump()
                changes.append(f"{a.buffer} footprint {a.buffer_footprint.w} x {a.buffer_footprint.d} m")
    elif isinstance(a, Overtime):
        cal = d["calendar"]
        if a.extra_min > a.max_available_min:
            reasons.append(f"{a.extra_min:g} min of overtime exceeds the {a.max_available_min:g} min per shift "
                           "that crew and equipment availability allow")
        elif a.timing == "after_cutoff":
            cal["overtime_after_cutoff_min"] = cal.get("overtime_after_cutoff_min", 0.0) + a.extra_min
            changes.append(f"+{a.extra_min:g} min production after the shipping cutoff (late shipment)")
        elif a.source == "break_relief":
            if a.extra_min > cal["planned_break_min"]:
                reasons.append(f"break relief of {a.extra_min:g} min exceeds the {cal['planned_break_min']:g} min break")
            else:
                cal["planned_break_min"] -= a.extra_min
                cal["scheduled_min"] += a.extra_min
                changes.append(f"relief crew runs the line through {a.extra_min:g} min of the break "
                               f"(scheduled {cal['scheduled_min'] - a.extra_min:g} -> {cal['scheduled_min']:g} min)")
        else:
            cal["shift_clock_min"] += a.extra_min
            cal["scheduled_min"] += a.extra_min
            changes.append(f"shift extended by {a.extra_min:g} min before the shipping cutoff "
                           f"(scheduled {cal['scheduled_min'] - a.extra_min:g} -> {cal['scheduled_min']:g} min)")
    elif isinstance(a, Reliability):
        s = station(a.station)
        if a.mtbf_factor > MAX_MTBF_FACTOR:
            reasons.append(f"an MTBF gain of x{a.mtbf_factor:g} is beyond the x{MAX_MTBF_FACTOR:g} plausibility "
                           "limit for a maintenance programme")
        if s:
            fm = next((x for x in s["failures"] if x["id"] == a.failure_mode), None)
            if fm is None:
                reasons.append(f"{a.station} has no failure mode {a.failure_mode}")
            else:
                fm["mtbf_op_min"] *= a.mtbf_factor
                fm["repair_mean_min"] *= a.repair_factor
                fm["response_min"] *= a.response_factor
                changes.append(f"{a.failure_mode}: MTBF x{a.mtbf_factor:g}, repair x{a.repair_factor:g}, "
                               f"response x{a.response_factor:g}")
            if a.outage_max_min is not None:
                for o in d.get("outages", []):
                    if o["station"] == a.station and o["end_shift_min"] - o["start_shift_min"] > a.outage_max_min:
                        o["end_shift_min"] = o["start_shift_min"] + a.outage_max_min
                        changes.append(f"outage {o['id']} shortened to {a.outage_max_min:g} min (repair readiness)")
    elif isinstance(a, LayoutChange):
        for sid, r in a.station_moves.items():
            s = station(sid)
            if s:
                s["footprint"] = r.model_dump()
                changes.append(f"{sid} moved to ({r.x}, {r.y})")
        moves(a)
        if a.edges is not None:
            d["layout"]["edges"] = [list(e) for e in a.edges]
            changes.append(f"route graph redrawn ({len(a.edges)} edges)")

    if reasons:
        return Applied(action_id=a.id, feasible=False, reasons=reasons, factory=None, changes=changes,
                       equipment_area_change_m2=0.0)
    try:
        f = Factory.model_validate(d)
    except ValueError as e:
        return Applied(action_id=a.id, feasible=False, reasons=[f"invalid model after change: {e}"],
                       factory=None, changes=changes, equipment_area_change_m2=0.0)
    issues = check_layout(f)
    reasons = [f"{i.code}: {i.message}" for i in issues]
    return Applied(action_id=a.id, feasible=not reasons, reasons=reasons, factory=f if not reasons else None,
                   changes=changes, equipment_area_change_m2=_equipment_area(f) - _equipment_area(base))


def load_demo_project() -> Project:
    from app.models.factory import load_project

    return Project.model_validate(load_project())
