import csv
import io
import zipfile
from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

from app.analysis.hall_exports import packet
from app.analysis.hall_planning import BENCHMARK_EVALUATOR, case, study
from app.analysis.hall_planning import decision
from app.main import app
from app.simulation.planning_hall import evaluator_hash, network, replay, verify_plan


@pytest.fixture(scope="module")
def reference():
    hall = case()
    return study(65000, 2, {name: spec["orders"] for name, spec in hall["families"].items()})


def test_network_and_one_order_against_hand_calculation():
    hall = case()
    paths = network(hall)
    # N3 to S3 = 16 m west + 18 m across + 16 m east.
    assert paths["N3"]["S3"] == 50
    assert network(hall, 2)["N3"]["S3"] == 30
    assert "S3" not in network(hall, closed=0)["N3"]
    result = replay(hall, {"cut":"N3","test":"S3"}, None, [("A",0,[("cut",3),("test",2)])])
    assert result["empty_m"] == 16
    assert result["loaded_m"] == 50
    assert result["mean_lead_min"] == pytest.approx(5 + (50+16)/48 + .8)


def test_default_frontier_meets_brief_and_exposes_closure_tradeoff(reference):
    assert evaluator_hash() == BENCHMARK_EVALUATOR
    assert reference["baseline"]["max_adjacent_bays"] == 1
    two, one, cheap = reference["choices"]
    assert one["means"]["loaded_m"] < two["means"]["loaded_m"] < reference["baseline"]["means"]["loaded_m"]
    assert cheap["checks"]["cost_usd"] < one["checks"]["cost_usd"] < two["checks"]["cost_usd"] <= 65000
    assert all(two["checks"]["all_machines_reachable_after_closure"].values())
    assert not all(one["checks"]["all_machines_reachable_after_closure"].values())
    for c in reference["choices"]:
        assert c["checks"]["area_m2"] == 96
        assert c["checks"]["moves"] and all(m["online_peers"] for m in c["checks"]["moves"])
        assert [r["orders"] for r in c["runs"]] == [52]*5
        assert c["plan"]["forecast_loaded_m"] == c["means"]["loaded_m"]
    assert sum(row["loads"] for row in reference["flow"]) == (28+16)*3 + 8*2
    for priority, index in [("access",1),("travel",2),("cost",3)]:
        assert decision(reference["choices"], priority, reference["baseline"]["means"])["option"] == index


def test_acceptance_rejects_wrong_move_order_unaffordable_cost_and_occupied_space(reference):
    valid = reference["choices"][0]["plan"]
    mutations = [dict(moves=valid["moves"][::-1]), dict(reserved=["N1","N2"]), dict(crossing=2)]
    for mutation in mutations:
        with pytest.raises(ValueError):
            verify_plan(case(), valid | mutation, 65000, 2)
    with pytest.raises(ValueError):
        verify_plan(case(), valid, 63999, 2)


def test_equivalent_json_order_books_replay_identically(reference):
    reordered = dict(reversed(list(reference["mix"].items())))
    assert study(65000, 2, reordered) == reference


def test_download_tables_and_drawings_describe_same_options(reference):
    with zipfile.ZipFile(io.BytesIO(packet(reference))) as archive:
        rows = list(csv.DictReader(io.StringIO(archive.read("options.csv").decode("utf-8-sig"))))
        assert len(rows) == len(reference["choices"])
        for c,row in zip(reference["choices"],rows,strict=True):
            assert float(row["Cost USD"]) == c["checks"]["cost_usd"]
            dxf = archive.read(row["Folder"]+"/layout.dxf").decode()
            for m,s in c["plan"]["positions"].items():
                assert f"{s} {m}\r\n" in dxf
            for s in c["plan"]["reserved"]:
                assert f"{s} LINE\r\n" in dxf


def test_budget_and_hall_inputs_drive_the_api():
    http = TestClient(app)
    hall = http.get("/api/planning/hall").json()
    mix = {name: m["orders"] for name,m in hall["families"].items()}
    brief = dict(budget_usd=0, span=2, mix=mix)
    first = http.post("/api/planning/study",json=brief).json()
    assert first["eligible_layouts"] == 0 and first["choices"] == []
    assert http.post("/api/planning/study",json=brief | {"mix":{"Unknown":1}}).status_code == 422
    imported = deepcopy(hall)
    imported["families"] = {"Trial":{"orders":1,"route":["C1","T2"]}}
    imported["name"] = "Pilot hall"
    trial = http.post("/api/planning/study",json=brief | {"hall":imported,"span":1,"mix":{"Trial":1}}).json()
    assert trial["hall"]["name"] == "Pilot hall"
    assert trial["flow"] == [{"origin":"C1","destination":"T2","loads":1}]
    assert trial["choices"][0]["checks"]["moves"] == []
    imported["machines"]["C1"]["home"] = "N8"
    assert http.post("/api/planning/hall",json=imported).status_code == 422
