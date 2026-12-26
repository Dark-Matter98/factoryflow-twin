from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from app.analysis.hall_exports import packet
from app.analysis.hall_planning import case, study
from app.models.planning_hall import Name, PlanningHall, Quantity

router = APIRouter(prefix="/api/planning", tags=["hall planning"])


class Brief(BaseModel):
    model_config = ConfigDict(extra="forbid")
    budget_usd: int = Field(ge=0, le=1_000_000)
    span: int = Field(ge=1, le=8)
    mix: dict[Name, Quantity] = Field(min_length=1, max_length=8)
    hall: PlanningHall | None = None
    priority: Literal["access","travel","cost"] = "access"


@router.get("/hall")
def hall_case():
    return case()


@router.post("/study")
def plan_hall(brief: Brief):
    try:
        return study(brief.budget_usd, brief.span, brief.mix, brief.hall.model_dump() if brief.hall else None,
                     brief.priority)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/hall")
def validate_hall(hall: PlanningHall):
    return hall


@router.post("/files")
def export_study(brief: Brief):
    return Response(packet(plan_hall(brief)), media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="factoryflow-hall-planning.zip"'})
