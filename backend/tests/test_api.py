"""Phase 5: API endpoints, validation errors, runs, trace chunks, jobs and report."""
import time

import pytest
from fastapi.testclient import TestClient

from app.api import deps
from app.main import app
from app.models.scenario import load_demo_project
from app.services.jobs import JobManager
from app.services.runs_store import RunStore
from app.services.storage import ProjectStore


@pytest.fixture(autouse=True)
def isolated_stores(tmp_path, monkeypatch):
    monkeypatch.setattr(deps, "projects", ProjectStore(tmp_path / "projects"))
    monkeypatch.setattr(deps, "runs", RunStore(tmp_path / "runs"))
    monkeypatch.setattr(deps, "jobs", JobManager(tmp_path / "cache"))
    for mod in ("app.api.factory", "app.api.runs", "app.api.scenarios", "app.api.reports"):
        m = __import__(mod, fromlist=["x"])
        for name in ("projects", "runs", "jobs"):
            if hasattr(m, name):
                monkeypatch.setattr(m, name, getattr(deps, name))


client = TestClient(app)


def _wait(job):
    for _ in range(600):
        if job["status"] in ("done", "error"):
            return job
        time.sleep(0.1)
        job = client.get(f"/api/jobs/{job['job_id']}").json()
    raise AssertionError("job timed out")


def test_health_reports_demo_factory():
    body = client.get("/api/health").json()
    assert body["status"] == "ok" and body["stations"] == 6 and body["synthetic"] is True


def test_projects_round_trip_and_demo_is_read_only():
    p = client.get("/api/projects/demo").json()
    assert p["factory"]["meta"]["synthetic"] is True
    assert client.put("/api/projects/demo", json=p).status_code == 400
    assert client.put("/api/projects/plant-b", json=p).json() == {"saved": "plant-b"}
    assert client.get("/api/projects").json() == ["demo", "plant-b"]
    assert client.post("/api/projects/plant-b/duplicate", json={"new_name": "plant c"}).json() == {"saved": "plant-c"}


def test_invalid_inputs_get_clear_errors():
    p = load_demo_project().model_dump()
    p["factory"]["stations"][0]["components"][0]["mean_min"] = -2
    r = client.post("/api/validate", json={"project": p})
    assert r.status_code == 422 and "mean_min" in r.json()["detail"]
    p = load_demo_project().model_dump()
    p["factory"]["links"][0]["buffer"] = "NOPE"
    r = client.post("/api/validate", json={"project": p})
    assert r.status_code == 422 and "unknown buffer" in r.json()["detail"]
    assert client.post("/api/runs", json={"scenario": "A9"}).status_code == 400
    assert client.post("/api/runs", json={"seed": -1}).status_code == 422


def test_layout_collision_is_reported_and_blocks_the_run():
    p = load_demo_project().model_dump()
    a5 = next(a for a in p["actions"] if a["id"] == "A5")
    a5["station_moves"]["S5"] = {"x": 12.0, "y": 4.6, "w": 3.2, "d": 2.6}
    v = client.post("/api/validate", json={"project": p}).json()
    row = next(a for a in v["actions"] if a["id"] == "A5")
    assert not row["feasible"] and any("overlap" in m for m in row["reasons"])
    r = client.post("/api/runs", json={"project": p, "scenario": "A5"})
    assert r.status_code == 400 and r.json()["detail"]["reasons"]


def test_run_trace_chunks_and_kpis_agree():
    run = client.post("/api/runs", json={"scenario": "A3", "seed": 42}).json()
    assert run["run_id"].endswith("-A3-seed42-rep0") and all(c["passed"] for c in run["checks"])
    events, off = [], 0
    while off is not None:
        ch = client.get(f"/api/runs/{run['run_id']}/trace", params={"offset": off, "limit": 3000}).json()
        events += ch["events"]
        off = ch["next_offset"]
    assert len(events) == run["trace_events"]
    t0, t1 = run["window_min"]
    fin = sum(1 for e in events if e[2] == "part_finished" and t0 < e[0] <= t1)
    assert fin == run["kpis"]["good_units"]
    again = client.post("/api/runs", json={"scenario": "A3", "seed": 42}).json()
    assert again["kpis"] == run["kpis"]


def test_jobs_and_report_end_to_end():
    run = client.post("/api/runs", json={}).json()
    d = _wait(client.post("/api/diagnose", json={"reps": 3}).json())
    c = _wait(client.post("/api/compare", json={"reps": 2}).json())
    assert d["status"] == "done" and c["status"] == "done"
    assert d["result"]["hypothesis"]["primary"]
    md = client.post("/api/reports/markdown", json={"run_id": run["run_id"], "diagnosis_job": d["job_id"],
                                                     "comparison_job": c["job_id"]}).text
    assert "Synthetic demonstration case" in md and "PASS `material_conservation`" in md
    csv = client.get(f"/api/reports/comparison/{c['job_id']}.csv").text
    assert csv.splitlines()[0].startswith("action_id,name,feasible")
    again = client.post("/api/compare", json={"reps": 2}).json()
    assert again["status"] == "done" and again["progress"] == "cached"


def test_scenario_catalog_lists_exports_and_imports():
    cat = client.get("/api/scenarios").json()
    assert [c["config"]["scenario_id"] for c in cat] == [
        "A_CURRENT_100", "B_GROWTH_110", "B_GROWTH_120", "C_S5_OUTAGE_100"]
    assert [c["demand"] for c in cat] == [100, 110, 120, 100]
    assert cat[3]["outages"][0]["start_shift_min"] == 180
    c = client.get("/api/scenarios/C_S5_OUTAGE_100").json()
    assert c["project"]["factory"]["outages"][0]["station"] == "S5"
    back = client.post("/api/scenarios/validate", json=c["config"]).json()
    assert back["project_hash"] == c["project_hash"]
    bad = dict(c["config"], base_project_sha256="0" * 64)
    r = client.post("/api/scenarios/validate", json=bad)
    assert r.status_code == 400 and "SHA-256" in r.json()["detail"]
    r = client.post("/api/scenarios/validate", json=dict(c["config"], overrides={"mtbf": 1}))
    assert r.status_code == 422
    assert client.get("/api/scenarios/NOPE").status_code == 404


def test_scenario_option_projects_and_stored_management():
    r = client.get("/api/scenarios/C_S5_OUTAGE_100/project?group=immediate")
    assert r.status_code == 200
    assert [a["id"] for a in r.json()["project"]["actions"]] == ["A0", "R30", "R60", "R90", "K6"]
    assert client.get("/api/scenarios/C_S5_OUTAGE_100/project?group=nope").status_code == 400
    m = client.get("/api/scenarios/A_CURRENT_100/management")
    if m.status_code == 200:
        assert m.json()["economic_optimum"]["tie"]["effectively_tied"]


def test_diagnosis_carries_per_shift_values():
    d = _wait(client.post("/api/diagnose", json={"reps": 4, "seed": 7}).json())["result"]
    per = d["good_units_per_replication"]
    assert len(per) == d["replications"] == 4 and d["seed"] == 7
    assert sum(per) / len(per) == pytest.approx(d["good_units"]["mean"])
    assert sum(g >= 100 for g in per) / len(per) == pytest.approx(d["share_meeting_demand"])


def test_stored_diagnosis_without_per_shift_values_is_completed_not_changed():
    from app.api.deps import demo, jobs
    from app.services.jobs import cache_key

    params = {"seed": 11, "reps": 3}
    full = _wait(client.post("/api/diagnose", json=params).json())["result"]
    key = cache_key("diagnose", demo(), params)
    old = {k: v for k, v in full.items() if k != "good_units_per_replication"}
    jobs.store(key, old)
    again = _wait(client.post("/api/diagnose", json=params).json())["result"]
    assert again == full
    # A stored entry that the model no longer reproduces is recomputed rather than patched.
    jobs.store(key, old | {"good_units": old["good_units"] | {"mean": old["good_units"]["mean"] + 1}})
    assert _wait(client.post("/api/diagnose", json=params).json())["result"] == full
