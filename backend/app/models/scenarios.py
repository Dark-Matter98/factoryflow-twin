"""Named management scenarios (spec v2 section 21.2): A_CURRENT_100, B_GROWTH_110, B_GROWTH_120 and
C_S5_OUTAGE_100.

A scenario file names a base project by path and SHA-256 and carries only overrides: the demand
target and any fixed-time outages. Physical line parameters, the release policy, the shift length
and the random-stream policy come from the base project unchanged, so B differs from A only in
demand, and C differs from A only in the outage.

The base hash is taken over the file with line endings normalized to LF, so it is the same on a
Windows checkout (CRLF) and a Linux one.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.factory import DATA_DIR, Outage
from app.models.scenario import Project

SCENARIO_DIR = DATA_DIR / "scenarios"
ROOT = DATA_DIR.parent
SCENARIO_IDS = ("A_CURRENT_100", "B_GROWTH_110", "B_GROWTH_120", "C_S5_OUTAGE_100")


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Overrides(_Strict):
    """The only fields a scenario may change. Anything else is a different project, not a scenario."""

    demand_units_per_shift: int | None = Field(default=None, ge=1, le=10_000)
    outages: list[Outage] | None = None


class RunPlan(_Strict):
    seed: int = 42
    replications: int = Field(default=30, ge=1, le=1000)


class ScenarioConfig(_Strict):
    schema_version: Literal["1.0"] = "1.0"
    scenario_id: str = Field(pattern=r"^[A-Z][A-Z0-9_]{2,40}$")
    family: Literal["A", "B", "C"]
    title: str
    question: str
    synthetic: bool = True
    label: str  # shown next to every result, e.g. "SYNTHETIC case; hypothetical stress test"
    base_project: str  # path relative to the repository root
    base_project_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    overrides: Overrides
    run_plan: RunPlan = RunPlan()
    notes: list[str] = []


def file_sha256(path: Path) -> str:
    """SHA-256 of a text file with CRLF normalized to LF."""
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def load_scenario(ref: str | Path) -> ScenarioConfig:
    """Load by scenario ID (from data/scenarios/) or by path."""
    p = Path(ref)
    if not p.suffix:
        p = SCENARIO_DIR / f"{ref}.json"
    return ScenarioConfig.model_validate(json.loads(p.read_text(encoding="utf-8")))


def list_scenarios() -> list[ScenarioConfig]:
    return [load_scenario(sid) for sid in SCENARIO_IDS]


def resolve(cfg: ScenarioConfig, base: Project | None = None) -> Project:
    """The scenario's project: the base project with the overrides applied.

    Without `base`, the base file is read and its hash checked; a mismatch means the base project
    changed after the scenario was written, and the scenario is refused rather than silently rerun.
    """
    if base is None:
        path = ROOT / cfg.base_project
        got = file_sha256(path)
        if got != cfg.base_project_sha256:
            raise ValueError(f"scenario {cfg.scenario_id}: base project {cfg.base_project} has SHA-256 "
                             f"{got[:12]}..., the scenario expects {cfg.base_project_sha256[:12]}...")
        base = Project.model_validate(json.loads(path.read_text(encoding="utf-8")))
    d = base.model_dump()
    ov = cfg.overrides
    if ov.demand_units_per_shift is not None:
        d["factory"]["demand_units_per_shift"] = ov.demand_units_per_shift
    if ov.outages is not None:
        d["factory"]["outages"] = [o.model_dump() for o in ov.outages]
    return Project.model_validate(d)


def scenario_project(scenario_id: str) -> Project:
    return resolve(load_scenario(scenario_id))
