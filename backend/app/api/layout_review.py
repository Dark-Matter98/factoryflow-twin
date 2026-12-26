"""Check a designer's layout and reconcile simulated and recorded operation histories."""
import csv
import math

from fastapi import APIRouter, HTTPException
from pydantic import Field

from app.analysis.compare import compare
from app.analysis.value_stream import operation_history, simulated_stream
from app.api.deps import DiagnoseRequest, ProjectRef, jobs
from app.models.factory import Factory
from app.models.layout import check_layout
from app.models.scenario import DoNothing, LayoutChange, apply_action
from app.services.jobs import cache_key, project_hash
from app.simulation.line import simulate

router = APIRouter(prefix="/api/layout", tags=["layout review"])


class ProposalRequest(DiagnoseRequest):
    proposal: LayoutChange


class OperationsRequest(ProjectRef):
    csv_text: str = Field(max_length=8_000_000)


class PreviewRequest(ProposalRequest):
    reference_factory: Factory | None = None


@router.post("/operations")
def read_operations(req: OperationsRequest):
    try:
        return operation_history([s.id for s in req.resolve().factory.stations], req.csv_text)
    except (ValueError, csv.Error) as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/stream")
def current_stream(req: DiagnoseRequest):
    """Value stream of one simulated shift on the active layout."""
    factory = req.resolve().factory
    issues = check_layout(factory)
    if issues:
        raise HTTPException(422, {"message": "Revise the active plan", "reasons": [i.message for i in issues]})
    return finite(simulated_stream(simulate(factory, seed=req.seed, replication=0)))


@router.post("/preview")
def preview(req: PreviewRequest):
    reference = req.resolve().factory
    if req.reference_factory is not None and req.reference_factory != reference:
        raise HTTPException(409, "The proposal uses a different reference plan. Rebase it on the active project.")
    applied = apply_action(reference, req.proposal)
    if not applied.feasible:
        raise HTTPException(422, {"message": "Revise this layout", "reasons": applied.reasons})
    return applied.factory


def finite(value):
    """Represent unavailable zero-output KPIs with JSON null."""
    if isinstance(value, dict):
        return {k: finite(v) for k, v in value.items()}
    if isinstance(value, list):
        return [finite(v) for v in value]
    return None if isinstance(value, float) and not math.isfinite(value) else value


@router.post("/review")
def submit_review(req: ProposalRequest):
    p = req.resolve()
    issues = check_layout(p.factory)
    if issues:
        raise HTTPException(422, {"message": "Revise the reference plan", "reasons": [i.message for i in issues]})
    trial = apply_action(p.factory, req.proposal)
    if not trial.feasible:
        raise HTTPException(422, {"message": "Revise this layout", "reasons": trial.reasons})
    # Always provide a distinct baseline row, even for imported projects with no do-nothing action.
    baseline = DoNothing(id="reference", type="do_nothing", name="Current layout", assumption="Active project",
                         capex_usd=0, opex_usd_per_year=0, lead_time_weeks=0)
    proposal = req.proposal.model_copy(update={"id": "proposal"})
    study = p.model_copy(update={"actions": [baseline, proposal]})
    key = cache_key("layout-review-v3", study, {"seed": req.seed, "reps": req.reps})

    def run(progress):
        progress(f"Comparing {req.reps} paired shifts and tracing the first shift")
        result = compare(study, seed=req.seed, reps=req.reps, migration=False)
        for row, factory in zip(result["actions"], (p.factory, trial.factory), strict=True):
            row["stream"] = simulated_stream(simulate(factory, seed=req.seed, replication=0))
        return finite(result | {"project_hash": project_hash(study)})

    return jobs.submit(key, run, "layout review")
