from fastapi.testclient import TestClient

from app.main import app
from app.models.scenario import load_demo_project


def test_handoffs_follow_upstream_timing_and_exclude_downstream_work():
    client = TestClient(app)
    project = load_demo_project().model_dump(mode="json")

    def handoffs():
        response = client.post("/api/bay04/handoffs", json={"project": project})
        assert response.status_code == 200, response.text
        return response.json()

    feed = handoffs()
    parts = feed["arrivals"]
    assert len(parts) > 1
    assert len({p["part_id"] for p in parts}) == len(parts)
    times = [p["minute"] for p in parts]
    assert times == sorted(times) and 0 < times[0] < times[-1] <= feed["minutes"]

    stations = project["factory"]["stations"]
    stations[4]["components"][0]["mean_min"] *= 10
    assert handoffs() == feed
    stations[3]["components"][0]["mean_min"] *= 10
    assert len(handoffs()["arrivals"]) < len(parts)
    stations[4]["process"] = "inspection"
    assert client.post("/api/bay04/handoffs", json={"project": project}).status_code == 422
