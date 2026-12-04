"""Source-neutral observations. Each scenario binds source and asset to a required signal."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.observation import EventTime, Identifier, WindowId, check_window


class FloorModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Stream(FloorModel):
    source: Identifier
    asset_id: Identifier


class Observation(Stream):
    event_id: Identifier
    timestamp: EventTime


class Arrival(Observation):
    kind: Literal["part_arrival"]
    part_id: Identifier


class Cycle(Observation):
    kind: Literal["cycle_duration"]
    value: float = Field(gt=0, le=86400, strict=True, allow_inf_nan=False)
    unit: Literal["s", "min"]

    @model_validator(mode="after")
    def duration_limit(self):
        if self.unit == "min" and self.value > 1440:
            raise ValueError("A cycle duration may be at most 24 hours.")
        return self


class State(Observation):
    kind: Literal["machine_state"]
    state: Literal["running", "idle", "faulted"]


Signal = Annotated[Arrival | Cycle | State, Field(discriminator="kind")]


class FloorBatch(FloorModel):
    window_id: WindowId
    source_kind: Literal["synthetic", "plant"]
    start: EventTime
    end: EventTime
    complete: bool = Field(default=False, strict=True)
    events: list[Signal] = Field(max_length=20000)

    @model_validator(mode="after")
    def window(self):
        check_window(self.start, self.end, (event.timestamp for event in self.events))
        return self


class QueueScenario(FloorModel):
    scenario: Literal["queue"]
    arrivals: Stream
    cycles: Stream
    trial_servers: int = Field(default=2, ge=1, le=16, strict=True)


class RepairScenario(FloorModel):
    scenario: Literal["repair"]
    states: Stream
    reduction_pct: float = Field(default=50, ge=0, le=100, allow_inf_nan=False)
