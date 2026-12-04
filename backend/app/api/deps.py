"""Shared request models and singletons for the API routers."""
from __future__ import annotations

from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.models.scenario import Project, load_demo_project
from app.services.jobs import JobManager
from app.services.runs_store import RunStore
from app.services.storage import ProjectStore

projects = ProjectStore()
runs = RunStore()
jobs = JobManager()


class ProjectRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project: Project | None = None  # an edited project sent by the client
    project_name: str | None = None  # or a saved project ("demo" by default)

    def resolve(self) -> Project:
        if self.project is not None:
            return self.project
        try:
            return projects.load(self.project_name or "demo")
        except (FileNotFoundError, ValueError) as e:
            raise HTTPException(404, str(e)) from e


class RunRequest(ProjectRef):
    scenario: str = "baseline"
    seed: int = Field(default=42, ge=0, le=2**31 - 1)
    replication: int = Field(default=0, ge=0, le=100_000)


class DiagnoseRequest(ProjectRef):
    seed: int = Field(default=42, ge=0, le=2**31 - 1)
    reps: int = Field(default=30, ge=2, le=200)


class CompareRequest(DiagnoseRequest):
    action_ids: list[str] | None = None


class AnalysisRequest(ProjectRef):
    mode: Literal["quick", "detailed"] = "quick"
    seed: int = Field(default=42, ge=0, le=2**31 - 1)
    service_threshold: float | None = Field(default=None, ge=0, le=1)


class ReportRequest(ProjectRef):
    run_id: str
    diagnosis_job: str | None = None
    comparison_job: str | None = None
    analysis_job: str | None = None


def demo() -> Project:
    return load_demo_project()
