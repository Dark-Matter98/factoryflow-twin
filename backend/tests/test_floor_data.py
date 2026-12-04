import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.analysis.floor_data import queue_run
from app.api import floor_data
from app.main import app
from app.services.storage import ROOT

BASE = "/api/floor/windows"
EXAMPLES = ROOT / "frontend/public/examples"
SAMPLE = json.loads((EXAMPLES / "floor-observations.json").read_text())
KEY = BASE + "/" + SAMPLE["window_id"]
QUEUE = {"scenario": "queue", "arrivals": {"source": "Infeed scanner", "asset_id": "Forming infeed"},
         "cycles": {"source": "Press historian", "asset_id": "Hydraulic press 2"}}
REPAIR = {"scenario": "repair", "states": {"source": "Conveyor PLC export", "asset_id": "Discharge conveyor"}}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(floor_data, "DATABASE", tmp_path / "observations.sqlite3")
    return TestClient(app)


def test_shared_receiver_and_two_scenarios(client):
    csv = (EXAMPLES / "floor-press-cycles.csv").read_text()
    receipt = client.post(BASE + "/csv", content=csv, headers={"Content-Type": "text/csv"})
    assert receipt.json()["inserted"] == 3
    assert client.post(KEY + "/scenarios", json=QUEUE).status_code == 409
    sealed = client.post(BASE, json=SAMPLE | {"events": list(reversed(SAMPLE["events"]))}).json()
    assert (sealed["inserted"], sealed["duplicates"], sealed["complete"]) == (10, 3, True)
    assert client.post(BASE + "/csv", content=csv, headers={"Content-Type": "text/csv"}).json()["duplicates"] == 3
    assert len(client.get(KEY).json()["events"]) == 13
    result = client.post(KEY + "/scenarios", json=QUEUE).json()
    assert (result["cycle_seconds"], result["arrivals"]) == (240, 6)
    assert result["baseline"] == {"servers": 1, "completed": 5, "peak_waiting": 4, "queue_part_minutes": 50, "in_process": 1, "waiting": 0}
    assert result["trial"] == {"servers": 2, "completed": 6, "peak_waiting": 3, "queue_part_minutes": 14, "in_process": 0, "waiting": 0}
    assert client.post(KEY + "/scenarios", json=REPAIR).json() == {
        "scenario": "repair", "running_minutes": 9, "idle_minutes": 3, "unknown_minutes": 2, "fault_minutes": 6,
        "trial_fault_minutes": 3, "recovered_minutes": 3, "reduction_pct": 50, "transitions": 4}


def test_asset_bindings_and_state_coverage(client):
    body = deepcopy(SAMPLE)
    for row in body["events"]:
        row["asset_id"] = "A"
    alternate = body["events"][-1] | {"source": "Independent logger", "state": "faulted"}
    body["events"].append(alternate)
    assert client.post(BASE, json=body).is_success
    assert client.post(KEY + "/scenarios", json=QUEUE).status_code == 422
    args = deepcopy(QUEUE)
    for field in ("arrivals", "cycles"):
        args[field]["asset_id"] = "A"
    assert client.post(KEY + "/scenarios", json=args).json()["baseline"]["completed"] == 5
    args = {"scenario": "repair", "states": {"source": "Independent logger", "asset_id": "A"}, "reduction_pct": 100}
    result = client.post(KEY + "/scenarios", json=args).json()
    assert (result["fault_minutes"], result["unknown_minutes"], result["recovered_minutes"]) == (5, 15, 5)


def test_conflict_retry_and_rollback(client):
    open_batch = SAMPLE | {"events": SAMPLE["events"][-2:], "complete": False}
    with ThreadPoolExecutor(max_workers=3) as pool:
        assert sum(pool.map(lambda _: client.post(BASE, json=open_batch).json()["inserted"], range(3))) == 2
    last = open_batch["events"][-1]
    for conflict in (last | {"state": "faulted"}, last | {"event_id": "other", "state": "faulted"}):
        assert client.post(BASE, json=open_batch | {"events": [SAMPLE["events"][0], conflict]}).status_code == 409
        assert len(client.get(KEY).json()["events"]) == 2
    assert client.post(BASE, json=open_batch | {"source_kind": "plant"}).status_code == 409
    assert client.post(BASE, json=open_batch | {"events": [], "complete": True}).is_success
    assert client.post(BASE, json=SAMPLE).status_code == 409
    assert len(client.get(KEY).json()["events"]) == 2


def test_invalid_signals_and_csv_are_atomic(client):
    event = SAMPLE["events"][6]
    for changes in ({"unit": "pieces"}, {"timestamp": "2026-12-01T08:00:00"}, {"value": 0}, {"kind": "temperature"},
                    {"timestamp": "2026-12-05T08:00:00Z"}):
        assert client.post(BASE, json=SAMPLE | {"events": [SAMPLE["events"][0], event | changes]}).status_code == 422
    csv = (EXAMPLES / "floor-press-cycles.csv").read_text()
    for invalid in (csv.replace(",300,s", ",bad,s"), csv + "short,row", csv.replace(",false,", ",true,", 1)):
        assert client.post(BASE + "/csv", content=invalid, headers={"Content-Type": "text/csv"}).status_code == 422
    assert client.get(BASE).json() == []


def test_queue_cutoff_and_missing_inputs(client):
    result = queue_run([Decimal(0)] * 4, Decimal(".1"), Decimal(".3"), 1)
    assert (result["completed"], result["in_process"], result["waiting"]) == (3, 1, 0)
    only_arrivals = SAMPLE | {"events": SAMPLE["events"][:6]}
    assert client.post(BASE, json=only_arrivals).is_success
    for settings in (QUEUE, REPAIR):
        assert client.post(KEY + "/scenarios", json=settings).status_code == 422


def test_demo_runs_independently_of_a_plant_window_with_the_same_id(client):
    plant = SAMPLE | {"source_kind": "plant", "events": [], "complete": False}
    assert client.post(BASE, json=plant).is_success
    demo = client.get("/api/floor/demo").json()
    assert demo["source_kind"] == "synthetic" and len(demo["events"]) == 13
    assert client.post("/api/floor/demo/scenarios", json=QUEUE).json()["trial"]["completed"] == 6
    assert client.post("/api/floor/demo/scenarios", json=REPAIR).json()["recovered_minutes"] == 3
    stored = client.get(KEY).json()
    assert (stored["source_kind"], stored["complete"], stored["events"]) == ("plant", False, [])
