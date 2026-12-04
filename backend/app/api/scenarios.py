"""Long analyses as background jobs: diagnosis, paired comparison and the decision analysis."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.analysis.compare import compare
from app.analysis.diagnosis import diagnose
from app.api.deps import AnalysisRequest, CompareRequest, DiagnoseRequest, jobs
from app.services.decision_service import analyze
from app.services.jobs import cache_key, project_hash
from app.services.run_service import replicate

router = APIRouter(prefix="/api", tags=["analysis"])


def _job_view(job: dict) -> dict:
    return {k: v for k, v in job.items() if k not in ("trace",)}


@router.post("/diagnose")
def submit_diagnose(req: DiagnoseRequest) -> dict:
    p = req.resolve()
    params = {"seed": req.seed, "reps": req.reps}
    key = cache_key("diagnose", p, params)

    # A result stored before the per-shift values existed (the shipped demo diagnosis, older cache
    # files): add the values by re-running only the baseline shifts. Runs are deterministic per
    # (seed, replication), so they must reproduce the stored mean; otherwise the entry is recomputed.
    hit = jobs.cached(key)
    if hit is not None and "good_units_per_replication" not in hit:
        good = [float(k["good_units"]) for k in replicate(p.factory, req.seed, req.reps)]
        if abs(sum(good) / len(good) - hit["good_units"]["mean"]) < 1e-9:
            jobs.store(key, hit | {"good_units_per_replication": good})
        else:
            jobs.discard(key)

    def run(progress):
        progress(f"{req.reps} replications x 16 configurations")
        return diagnose(p.factory, seed=req.seed, reps=req.reps) | {"project_hash": project_hash(p)}

    return _job_view(jobs.submit(key, run, "diagnosis"))


@router.post("/compare")
def submit_compare(req: CompareRequest) -> dict:
    p = req.resolve()
    params = {"seed": req.seed, "reps": req.reps, "action_ids": req.action_ids}
    key = cache_key("compare", p, params)

    def run(progress):
        progress("paired replications for every feasible action")
        return compare(p, seed=req.seed, reps=req.reps, action_ids=req.action_ids) | {"project_hash": project_hash(p)}

    return _job_view(jobs.submit(key, run, "comparison"))


@router.post("/analysis")
def submit_analysis(req: AnalysisRequest) -> dict:
    p = req.resolve()
    params = {"mode": req.mode, "seed": req.seed, "service_threshold": req.service_threshold}
    key = cache_key("analysis", p, params)
    return _job_view(jobs.submit(key, lambda progress: analyze(p, mode=req.mode, seed=req.seed,
                                                               service_threshold=req.service_threshold,
                                                               progress=progress), f"decision analysis ({req.mode})"))


@router.get("/jobs/{job_id}")
def get_job(job_id: str) -> dict:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(404, f"no job {job_id}")
    return _job_view(job)
