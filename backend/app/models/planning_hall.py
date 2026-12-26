"""Input contract for small two-row halls and exhaustive bay assignment."""
import math
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Name = Annotated[str, StringConstraints(pattern=r"^[A-Za-z][A-Za-z0-9 _-]{0,47}$")]
Bay = Annotated[str, StringConstraints(pattern=r"^[NS][1-8]$")]
Positive = Annotated[float, Field(gt=0, le=10000, allow_inf_nan=False)]
Quantity = Annotated[int, Field(ge=0, le=200)]


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Machine(Record):
    department: Name
    home: Bay
    sites: list[Bay] = Field(min_length=1, max_length=16)
    cycle_min: Positive
    move_usd: int = Field(ge=0, le=1_000_000)
    outage_min: Positive


class Family(Record):
    orders: Quantity
    route: list[Name] = Field(min_length=2, max_length=12)


class PlanningHall(Record):
    name: Name
    basis: Name
    columns: int = Field(ge=2, le=8)
    bay_width_m: Positive
    bay_depth_m: Positive
    aisle_width_m: Positive
    extra_crossing_columns: list[int] = Field(max_length=8)
    crossing_cost_usd: int = Field(ge=0, le=1_000_000)
    shift_min: Positive
    release_window_min: Positive
    forklift_m_per_min: Positive
    handling_min_per_trip: Positive
    machines: dict[Name,Machine] = Field(min_length=2, max_length=8)
    families: dict[Name,Family] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def geometry_and_routes(self):
        if self.aisle_width_m > self.bay_width_m or self.release_window_min > self.shift_min:
            raise ValueError("The aisle must fit the bay width and releases must fit the shift.")
        cross = self.extra_crossing_columns
        if len(set(cross)) != len(cross) or any(i < 1 or i > self.columns for i in cross):
            raise ValueError("Use unique crossing columns inside the building.")
        homes = [m.home for m in self.machines.values()]
        if len(set(homes)) != len(homes):
            raise ValueError("Every installed machine needs its own home bay.")
        for name, m in self.machines.items():
            if (m.home not in m.sites or len(set(m.sites)) != len(m.sites)
                    or any(int(slot[1:]) > self.columns for slot in m.sites)):
                raise ValueError(f"Check the home and allowed bays for {name}.")
        if math.prod(len(m.sites) for m in self.machines.values()) > 100_000:
            raise ValueError("This exhaustive study supports up to 100,000 bay assignments before filtering.")
        if any(m not in self.machines for f in self.families.values() for m in f.route):
            raise ValueError("Every product operation must name an installed machine.")
        return self
