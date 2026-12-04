"""Engineering report export (Markdown) and result export (JSON / CSV) from stored results."""
from __future__ import annotations

import csv
import io

from fastapi import APIRouter, HTTPException
from fastapi.responses import PlainTextResponse

from app.analysis.report import build_report
from app.api.deps import ReportRequest, jobs, runs

router = APIRouter(prefix="/api/reports", tags=["reports"])


def _result(job_id: str | None) -> dict | None:
    if not job_id:
        return None
    job = jobs.get(job_id)
    if job is None or job.get("status") != "done":
        raise HTTPException(409, f"job {job_id} has no finished result")
    return job["result"]


@router.post("/markdown", response_class=PlainTextResponse)
def report_markdown(req: ReportRequest) -> str:
    run = runs.get(req.run_id)
    if run is None:
        raise HTTPException(404, f"no stored run {req.run_id}")
    return build_report(req.resolve(), run, _result(req.diagnosis_job), _result(req.comparison_job),
                        _result(req.analysis_job))


@router.get("/comparison/{job_id}.csv", response_class=PlainTextResponse)
def comparison_csv(job_id: str) -> str:
    c = _result(job_id)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["action_id", "name", "feasible", "reasons", "good_units_mean", "good_units_ci_lo", "good_units_ci_hi",
                "delta_good_mean", "delta_good_ci_lo", "delta_good_ci_hi", "share_meeting_demand",
                "flow_time_mean_min", "wip_avg", "handler_distance_per_unit_m", "capex_usd", "opex_usd_per_year",
                "constraint_after", "seed", "replications", "provenance"])
    for a in c["actions"]:
        if not a["feasible"]:
            w.writerow([a["id"], a["name"], False, "; ".join(a["reasons"])] + [""] * 10
                       + [a["capex_usd"], a["opex_usd_per_year"], "", c["seed"], c["replications"], "SYNTHETIC"])
            continue
        k, d = a["kpis"], a["delta"]
        w.writerow([a["id"], a["name"], True, "", k["good_units"]["mean"], k["good_units"]["lo"], k["good_units"]["hi"],
                    d["good_units"]["mean"], d["good_units"]["lo"], d["good_units"]["hi"], k["share_meeting_demand"],
                    k["flow_time_mean"]["mean"], k["wip_avg"]["mean"], k["handler_distance_per_unit_m"]["mean"],
                    a["capex_usd"], a["opex_usd_per_year"], ";".join(a["constraint"]["primary"]), c["seed"],
                    c["replications"], "SYNTHETIC simulated result"])
    return buf.getvalue()
