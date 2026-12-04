"""Supply the detailed Bay 04 cell with timed parts from the actuator line."""
from fastapi import APIRouter, HTTPException
from pydantic import Field

from app.api.deps import ProjectRef
from app.models.factory import Factory
from app.simulation.events import FIELDS
from app.simulation.line import simulate

router = APIRouter(prefix="/api/bay04", tags=["integrated shift"])


class HandoffRequest(ProjectRef):
    seed: int = Field(default=42, ge=0, le=2**31 - 1)
    replication: int = Field(default=0, ge=0, le=100_000)


@router.post("/handoffs")
def handoffs(request: HandoffRequest) -> dict:
    factory = request.resolve().factory
    stages = [(s.id, s.process) for s in factory.stations]
    if len(stages) != 6 or stages[-3:] != [("S4", "fastening"), ("S5", "test"), ("S6", "pack")]:
        raise HTTPException(422, "Bay 04 requires an actuator line ending in S4 fastening, S5 test and S6 pack.")
    # Both models use minutes since shift start. Open staging lets S4 run independently of Bay 04.
    spec = factory.model_dump()
    spec["stations"] = spec["stations"][:4]
    spec["links"] = spec["links"][:3]
    upstream_buffers = {link.get(key) for link in spec["links"] for key in ("buffer", "in_buffer", "out_buffer")}
    spec["buffers"] = [b for b in spec["buffers"] if b["id"] in upstream_buffers]
    upstream_stations = {s["id"] for s in spec["stations"]}
    spec["outages"] = [o for o in spec.get("outages", []) if o["station"] in upstream_stations]
    spec["calendar"].update(warmup_min=0, overtime_after_cutoff_min=0)
    result = simulate(Factory.model_validate(spec), seed=request.seed, replication=request.replication)
    events = (dict(zip(FIELDS, row, strict=True)) for row in result.trace.rows)
    arrivals = [{"part_id": e["entity_id"], "minute": e["time_min"]}
                for e in events if e["event_type"] == "part_finished"]
    return {"factory": factory.meta.name, "seed": request.seed, "replication": request.replication,
            "minutes": factory.calendar.scheduled_min, "arrivals": arrivals}
