from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from app.api import shift_events
from app.main import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(shift_events, "DATABASE", tmp_path / "events.sqlite3")
    return TestClient(app)


PATH = "/api/bay04/shifts"
SHIFT = {"shift_id": "shift-1", "source": "fixture", "source_kind": "synthetic",
         "start": "2026-12-03T08:00:00-06:00", "end": "2026-12-03T09:00:00-06:00"}
ARRIVAL = {"part_id": "A1", "event_type": "s4_complete", "timestamp": "2026-12-03T14:01:00Z"}
SHIP = {**ARRIVAL, "event_type": "bay04_ship", "timestamp": "2026-12-03T14:10:00Z"}


def test_incremental_observations_are_atomic_and_allow_out_of_order_delivery(client):
    def submit(events, **overrides):
        return client.post(PATH, json=SHIFT | {"events": events} | overrides)

    assert submit([SHIP]).status_code == 200
    assert submit([ARRIVAL], source="different").status_code == 409
    assert submit([ARRIVAL | {"timestamp": "2026-12-03T14:11:00Z"}]).status_code == 409
    assert submit([ARRIVAL]).json()["inserted"] == 1
    assert submit([ARRIVAL | {"part_id": "B2"}, SHIP | {"timestamp": "2026-12-03T14:12:00Z"}]).status_code == 409
    assert len(client.get(PATH + "/shift-1").json()["events"]) == 2
    assert submit([SHIP], complete=True).json()["duplicates"] == 1
    assert submit([ARRIVAL | {"timestamp": "2026-12-03T08:01:00-06:00"}]).json()["duplicates"] == 1
    assert submit([ARRIVAL | {"part_id": "B2"}]).status_code == 409
    assert client.get(PATH).json()[0]["complete"] is True
    assert submit([ARRIVAL | {"timestamp": "2026-12-03T14:01:00"}]).status_code == 422
    assert submit([ARRIVAL | {"timestamp": "2026-12-03T15:01:00Z"}]).status_code == 422
    assert client.get(PATH + "/missing").status_code == 404


def test_concurrent_retries_insert_each_event_once(client):
    def upload(_):
        response = client.post(PATH, json=SHIFT | {"events": [ARRIVAL, SHIP]})
        assert response.status_code == 200, response.text
        return response.json()["inserted"]

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sum(pool.map(upload, range(4))) == 2


def test_epoch_inputs_require_an_explicit_zone_in_the_export(client):
    batch = SHIFT | {"events": [ARRIVAL]}
    for field in ("start", "end"):
        stamp = int(datetime.fromisoformat(SHIFT[field]).timestamp())
        assert client.post(PATH, json=batch | {field: stamp}).status_code == 422
    epoch = str(int(datetime.fromisoformat(ARRIVAL["timestamp"]).timestamp()))
    response = client.post(PATH, json=batch | {"events": [ARRIVAL | {"timestamp": epoch}]})
    assert response.status_code == 422
    assert client.get(PATH).json() == []
