"""Named management scenarios: list, inspect, export and import (validate) scenario configs."""
from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.analysis.management import analyze_disruption, analyze_growth_or_current
from app.api.deps import jobs
from app.models.options import option_project, options_sha256
from app.models.scenarios import SCENARIO_IDS, ScenarioConfig, load_scenario, resolve, scenario_project
from app.services.jobs import ROOT, cache_key, project_hash

router = APIRouter(prefix="/api/scenarios", tags=["scenarios"])


def _stored_summary(sid: str, ph: str) -> dict | None:
    """The stored no-action run of this scenario, if it was made from the same project."""
    p = ROOT / "results" / "scenarios" / sid / "summary.json"
    if not p.exists():
        return None
    doc = json.loads(p.read_text(encoding="utf-8"))
    if doc.get("project_hash") != ph:
        return None
    return {k: doc[k] for k in ("seed", "replications", "service", "good_units_per_replication",
                                "stations_mean_state_fractions", "trace_checks_passed_all_reps")}


def _view(cfg: ScenarioConfig, with_project: bool = False) -> dict:
    p = resolve(cfg)
    ph = project_hash(p)
    out = {"config": cfg.model_dump(), "project_hash": ph, "demand": p.factory.demand_units_per_shift,
           "outages": [o.model_dump() for o in p.factory.outages], "stored_baseline": _stored_summary(cfg.scenario_id, ph)}
    if with_project:
        out["project"] = p.model_dump()
    return out


@router.get("")
def list_catalog() -> list[dict]:
    return [_view(load_scenario(sid)) for sid in SCENARIO_IDS]


@router.get("/{scenario_id}")
def get_scenario(scenario_id: str) -> dict:
    if scenario_id not in SCENARIO_IDS:
        raise HTTPException(404, f"unknown scenario {scenario_id}; known: {', '.join(SCENARIO_IDS)}")
    return _view(load_scenario(scenario_id), with_project=True)


@router.get("/{scenario_id}/project")
def get_option_project(scenario_id: str, group: str = "candidates") -> dict:
    """The scenario's project with the options its family considers (for runs and replay of an option)."""
    if scenario_id not in SCENARIO_IDS:
        raise HTTPException(404, f"unknown scenario {scenario_id}")
    try:
        p = option_project(scenario_id, group)
    except (ValueError, KeyError, AttributeError) as e:
        raise HTTPException(400, str(e)) from e
    return {"scenario_id": scenario_id, "group": group, "project_hash": project_hash(p), "project": p.model_dump()}


@router.get("/{scenario_id}/management")
def get_management(scenario_id: str) -> dict:
    """The stored management analysis of the scenario (scripts/run_management.py)."""
    p = ROOT / "results" / "management" / f"{scenario_id}.json"
    if scenario_id not in SCENARIO_IDS or not p.exists():
        raise HTTPException(404, f"no stored management analysis for {scenario_id}")
    return json.loads(p.read_text(encoding="utf-8"))


class ManagementRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scenario_id: str
    service_target: float | None = Field(default=None, ge=0, le=1)
    mode: str = Field(default="quick", pattern="^(quick|detailed)$")
    seed: int = Field(default=42, ge=0, le=2**31 - 1)


@router.post("/management")
def submit_management(req: ManagementRequest) -> dict:
    """Recompute the management analysis as a background job (quick: 20 x 5, detailed: 60 x 8)."""
    if req.scenario_id not in SCENARIO_IDS:
        raise HTTPException(404, f"unknown scenario {req.scenario_id}")
    draws, reps = (20, 5) if req.mode == "quick" else (60, 8)
    params = req.model_dump() | {"draws": draws, "reps": reps, "options_sha256": options_sha256()}
    p = scenario_project(req.scenario_id)
    key = cache_key("management", p, params)

    def run(progress):
        if req.scenario_id.startswith("C"):
            return analyze_disruption(req.scenario_id, seed=req.seed, target=req.service_target, progress=progress)
        return analyze_growth_or_current(req.scenario_id, seed=req.seed, draws=draws, reps=reps,
                                         target=req.service_target, progress=progress)

    return jobs.submit(key, run, f"management analysis {req.scenario_id} ({req.mode})")


@router.post("/validate")
def validate_scenario(cfg: ScenarioConfig) -> dict:
    """Import check: the config is valid, its base project hash matches, and it resolves."""
    try:
        return _view(cfg, with_project=True)
    except (ValueError, FileNotFoundError) as e:
        raise HTTPException(400, str(e)) from e
