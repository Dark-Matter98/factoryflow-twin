"""Line builder: templates, and a line spec turned into a validated project with a generated floor plan."""
from __future__ import annotations

import math

from fastapi import APIRouter, HTTPException
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveFloat, ValidationError, model_validator

from app.analysis import buffer_search, dispatch_rl, new_line, placement
from app.analysis.diagnosis import effective_capacity
from app.models.layout import check_layout
from app.models.linespec import LineSpec, build_project, load_templates
from app.models.scenario import Project

router = APIRouter(prefix="/api/line", tags=["line builder"])


def _readable(e: ValidationError) -> list[str]:
    return [f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}".lstrip(": ") for err in e.errors()]


@router.get("/templates")
def templates() -> list[dict]:
    return load_templates()


@router.post("/build")
def build(spec: LineSpec) -> dict:
    """Spec in (422 on schema errors), validated project out, or 400 with the reasons it is not buildable."""
    try:
        project = Project.model_validate(build_project(spec))
    except ValidationError as e:
        reasons = _readable(e)
        raise HTTPException(400, {"message": "the line cannot be built", "reasons": reasons}) from e
    f = project.factory
    issues = check_layout(f)
    if issues:
        raise HTTPException(400, {"message": "the generated floor plan breaks a layout rule",
                                  "reasons": [f"{i.code}: {i.message}" for i in issues]})
    cap = effective_capacity(f)
    worst = max(cap, key=lambda r: r["effective_cycle_min"] / r["servers"])
    return {"project": project.model_dump(), "shape": spec.resolved_shape(), "layout_feasible": True,
            "capacity": cap, "takt_min": f.takt_min, "highest_load_station": worst["station_id"],
            "floor_m": [f.layout.width_m, f.layout.depth_m]}


# Processes whose cycle is set by a machine. They are given the "automated" learning prior (little
# learning); every other process is treated as manual. A request can override this per station.
AUTOMATED_PROCESSES = frozenset({"machining", "cutting", "press", "welding", "test"})


class ReferenceStation(BaseModel):
    """A mature station of the same process on an existing line: how it ran against its own standard."""
    model_config = ConfigDict(extra="forbid")
    process: str = Field(min_length=1, max_length=30)
    ratio: float = Field(gt=0.2, lt=5.0)  # observed median cycle time / standard time


class PilotCycles(BaseModel):
    """Cycle times of the first units built, one row per station, all rows covering the same units."""
    model_config = ConfigDict(extra="forbid")
    first_unit: int = Field(default=1, ge=1, le=1_000_000)
    cycles_min: list[list[PositiveFloat]]


class EstimateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    spec: LineSpec
    manual: list[bool] | None = None  # per station; default from the process (see AUTOMATED_PROCESSES)
    references: list[ReferenceStation] = Field(default=[], max_length=200)
    pilot: PilotCycles | None = None
    trust_in_references: float = Field(default=0.8, ge=0.1, le=1.0)
    seed: int = Field(default=42, ge=0, le=2**31 - 1)

    @model_validator(mode="after")
    def _shapes(self) -> EstimateRequest:
        n = len(self.spec.stations)
        if self.manual is not None and len(self.manual) != n:
            raise ValueError(f"manual needs one value per station ({n}), got {len(self.manual)}")
        if self.pilot is not None:
            rows = self.pilot.cycles_min
            if len(rows) != n:
                raise ValueError(f"pilot cycles need one row per station ({n}), got {len(rows)}")
            if len({len(r) for r in rows}) != 1 or not rows[0]:
                raise ValueError("every station needs the same number of pilot cycles, at least one")
            if len(rows[0]) > 5000:
                raise ValueError("at most 5000 pilot cycles per station")
        return self


@router.post("/estimate")
def estimate(req: EstimateRequest) -> dict:
    """Cycle times and ramp forecast of a new line from standards, reference stations and pilot cycles (W1)."""
    st = req.spec.stations
    processes = [s.process for s in st]
    families = sorted(set(processes) | {r.process for r in req.references})
    manual = req.manual if req.manual is not None else [p not in AUTOMATED_PROCESSES for p in processes]
    log_y = None if req.pilot is None else [[math.log(c) for c in row] for row in req.pilot.cycles_min]
    out = new_line.estimate(
        standard=[s.mean_cycle_min for s in st], family=[families.index(p) for p in processes], manual=manual,
        demand=req.spec.demand_units_per_shift,
        ref_ratio=[math.log(r.ratio) for r in req.references] or None,
        ref_family=[families.index(r.process) for r in req.references] or None,
        log_y=log_y, first_unit=req.pilot.first_unit if req.pilot else 1, machines=[s.machines for s in st],
        shift_min=req.spec.shift_minutes, robust_weight=1.0 - req.trust_in_references, seed=req.seed)
    ids = req.spec.station_ids()
    counts = {p: sum(r.process == p for r in req.references) for p in set(processes)}
    for row, sid, s in zip(out["stations"], ids, st):
        row |= {"station_id": sid, "name": s.name, "process": s.process, "machines": s.machines,
                "reference_stations": counts[s.process]}
    return out | {"trust_in_references": req.trust_in_references, "synthetic_inputs": req.spec.synthetic}


class BufferRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    spec: LineSpec
    seed: int = Field(default=42, ge=0, le=2**31 - 2)


@router.post("/buffers")
def buffers(req: BufferRequest) -> dict:
    """Buffer allocation at the line's slot total: simple splits and a short search, re-tested on another seed (W2)."""
    if len(req.spec.stations) < 3:
        raise HTTPException(400, {"message": "buffer allocation needs at least 3 stations (2 gaps)",
                                  "reasons": ["with one gap there is nothing to move"]})
    try:
        f = Project.model_validate(build_project(req.spec)).factory
    except ValidationError as e:
        raise HTTPException(400, {"message": "the line cannot be built", "reasons": _readable(e)}) from e
    if min(buffer_search.current_allocation(f)) < 1:
        raise HTTPException(400, {"message": "every gap needs at least 1 buffer slot for this comparison",
                                  "reasons": ["a gap with 0 slots is a direct hand-off, which the search does not move"]})
    out = buffer_search.quick_compare(f, seed=req.seed)
    return out | {"stations": req.spec.station_ids(), "synthetic_inputs": req.spec.synthetic}


class BufferCurveRequest(BufferRequest):
    lane_usd_per_m: float | None = Field(default=None, ge=0, le=1e6)
    rack_usd_per_slot: float | None = Field(default=None, ge=0, le=1e6)


@router.post("/buffers/curve")
def buffers_curve(req: BufferCurveRequest) -> dict:
    """Output against total buffer slots and buffer CAPEX, with lane and rack slots priced separately (W2)."""
    try:
        f = Project.model_validate(build_project(req.spec)).factory
    except ValidationError as e:
        raise HTTPException(400, {"message": "the line cannot be built", "reasons": _readable(e)}) from e
    if min(buffer_search.current_allocation(f)) < 1:
        raise HTTPException(400, {"message": "every gap needs at least 1 buffer slot for this curve",
                                  "reasons": ["the curve starts from 1 slot per gap"]})
    prices = {k: v for k, v in (("lane_usd_per_m", req.lane_usd_per_m), ("rack_usd_per_slot", req.rack_usd_per_slot))
              if v is not None}
    out = buffer_search.quick_curve(f, seed=req.seed, prices=prices)
    return out | {"stations": req.spec.station_ids(), "synthetic_inputs": req.spec.synthetic}


class PlacementRequest(BufferCurveRequest):
    handler_usd_per_year: float | None = Field(default=None, ge=0, le=1e7)


@router.post("/placement")
def placement_designs(req: PlacementRequest) -> dict:
    """Every floor shape times conveyor or handler per gap: output against floor area and cost (W2)."""
    if len(req.spec.stations) < 3:
        raise HTTPException(400, {"message": "placement needs at least 3 stations",
                                  "reasons": ["a 2-station line has one shape"]})
    prices = {k: v for k, v in (("lane_usd_per_m", req.lane_usd_per_m), ("rack_usd_per_slot", req.rack_usd_per_slot),
                                ("handler_usd_per_year", req.handler_usd_per_year)) if v is not None}
    try:
        return placement.quick_placement(req.spec, seed=req.seed, prices=prices) | {"synthetic_inputs": req.spec.synthetic}
    except ValueError as e:
        raise HTTPException(400, {"message": "the line cannot be built", "reasons": [str(e)]}) from e


class DispatchRequest(BufferRequest):
    handler_everywhere: bool = False  # try the line with the one handler on every gap
    training_iterations: int = Field(default=30, ge=0, le=80)


@router.post("/dispatch")
def dispatch_policies(req: DispatchRequest) -> dict:
    """Which waiting transfer the handler takes: first come first served, nearest, and a policy trained here (W3a)."""
    if len(req.spec.stations) < 3:
        raise HTTPException(400, {"message": "dispatching needs at least 3 stations",
                                  "reasons": ["with one gap the handler never has two transfers to choose from"]})
    try:
        out = dispatch_rl.quick_dispatch(req.spec, seed=req.seed, handler_everywhere=req.handler_everywhere,
                                         iterations=req.training_iterations)
    except ValueError as e:
        raise HTTPException(400, {"message": "the line cannot be built", "reasons": [str(e)]}) from e
    return out | {"synthetic_inputs": req.spec.synthetic}


class DispatchReplayRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case: Literal["demo_all_handler", "template_five_gaps"] = "demo_all_handler"
    policy: Literal["fcfs", "nearest", "learned"] = "nearest"
    seed: int = Field(default=42, ge=0, le=2**31 - 2)
    replication: int = Field(default=0, ge=0, le=100_000)


@router.post("/dispatch/replay")
def dispatch_replay(req: DispatchReplayRequest) -> dict:
    """One settled shift of a study line under a handler rule, stored as a run for the 3D replay (W3a)."""
    from app.api.deps import runs

    try:
        spec, policy = dispatch_rl.study_case(req.case, req.policy)
        project = Project.model_validate(build_project(spec))
    except (ValueError, FileNotFoundError) as e:
        raise HTTPException(400, {"message": "the study case cannot be loaded", "reasons": [str(e)]}) from e
    project = project.model_copy(update={"factory": dispatch_rl.settled(project.factory)})
    doc = runs.run(project, "baseline", req.seed, req.replication, dispatch=policy, dispatch_name=req.policy)
    return {k: v for k, v in doc.items() if k != "trace"} | {"trace_events": len(doc["trace"]["events"])}
