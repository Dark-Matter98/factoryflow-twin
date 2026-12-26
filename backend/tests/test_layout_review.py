from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.analysis.value_stream import operation_history, simulated_stream
from app.main import app
from app.models.scenario import load_demo_project
from app.simulation.line import simulate
from app.simulation.metrics import compute_kpis
from factories import tiny_line

EXAMPLE = Path(__file__).resolve().parents[2] / "frontend/public/examples/mes-operation-history.csv"


def test_completed_cohort_reconciles_to_trace_across_warmup():
    run = simulate(load_demo_project().factory, seed=42)
    kpi = compute_kpis(run)
    stream = simulated_stream(run)
    assert stream["complete"] == kpi["good_units"] > 0
    assert stream["lead_min"] == pytest.approx(kpi["flow_time_min"]["mean"])
    assert all(s["operation_min"] > 0 for s in stream["stations"])
    assert sum(stream["breakdown"].values()) == pytest.approx(stream["lead_min"])
    assert all(v > 0 for v in stream["breakdown"].values())
    levels = {b["buffer_id"]: b for b in kpi["buffers"]}
    s2, s5 = stream["stations"][1], stream["stations"][4]
    assert "inventory_before" not in stream["stations"][0]
    assert (s2["inventory_before"], s2["inventory_max"]) == (levels["B12"]["avg_occupancy"], 4)
    assert s5["inventory_before"] == pytest.approx(levels["O4"]["avg_occupancy"] + levels["B45"]["avg_occupancy"])
    assert s5["inventory_max"] == 3
    assert [s["uptime"] for s in stream["stations"]] == [s["availability"] for s in kpi["stations"]]


def test_export_history_reconciles_and_ignores_retries():
    rows = EXAMPLE.read_text().splitlines()
    text = "\n".join([rows[0], *reversed(rows[1:]), rows[1]])
    result = operation_history([f"S{i}" for i in range(1, 7)], text)
    assert (result["complete"], result["incomplete"], result["duplicates"]) == (2, 1, 1)
    assert result["lead_min"] == pytest.approx(24)
    assert result["stations"][4]["handoff_before_min"] == pytest.approx(5)


def test_uninterrupted_conveyor_line_has_hand_calculable_processing_and_travel():
    factory = tiny_line([2, 2], warmup=0, scheduled=30, conveyor_len=1.6, conveyor_speed=8)
    stream = simulated_stream(simulate(factory))
    assert stream["breakdown"] == pytest.approx({"processing": 4, "transfer": .2, "stopped": 0, "waiting": 0})


def test_import_validates_orders_route_and_clock():
    header = "work_order,part_id,station_id,started_at,completed_at\n"
    row = "O1,P,S1,2026-10-01T08:00:00Z,2026-10-01T08:01:00Z\n"
    other = "O2,P,S2,2026-10-01T08:02:00Z,2026-10-01T08:03:00Z\n"
    res = operation_history(["S1", "S2"], header + row + other)
    assert res["complete"] == 0 and res["incomplete"] == 2 and res["lead_min"] is None
    for bad in [row.replace("Z", ""), row.replace("S1", "X"), row.replace("08:01", "07:59"),
                row + row.replace("08:01", "08:03"), row + other.replace("O2", "O1").replace("08:02", "08:00")]:
        with pytest.raises(ValueError):
            operation_history(["S1", "S2"], header + bad)


def test_submitted_layout_must_match_reference_and_be_feasible():
    client = TestClient(app)
    p = load_demo_project()
    action = next(a for a in p.actions if a.type == "layout").model_dump(mode="json")
    body = {"project": p.model_dump(), "proposal": action, "reference_factory": p.factory.model_dump()}
    result = client.post("/api/layout/preview", json=body)
    assert result.status_code == 200
    assert result.json()["layout"]["edges"] == action["edges"]
    body["reference_factory"]["demand_units_per_shift"] += 1
    assert client.post("/api/layout/preview", json=body).status_code == 409
    del body["reference_factory"]
    action["station_moves"]["S5"]["x"] = -10
    assert "out_of_bounds" in client.post("/api/layout/review", json=body).text


def test_current_stream_matches_the_simulated_first_shift():
    p = load_demo_project()
    response = TestClient(app).post("/api/layout/stream", json={"project": p.model_dump(), "seed": 42})
    assert response.status_code == 200
    assert response.json()["lead_min"] == pytest.approx(simulated_stream(simulate(p.factory, seed=42))["lead_min"])
