"""Phase 3: every action changes the intended model variables; infeasible actions are rejected."""
import pytest

from app.analysis.compare import compare
from app.models.layout import RouteGraph
from app.models.scenario import Project, apply_action, load_demo_project
from app.services.storage import ProjectStore
from app.simulation.line import simulate
from app.simulation.metrics import compute_kpis

P = load_demo_project()
ACT = {a.id: a for a in P.actions}


def _apply(aid, **changes):
    a = ACT[aid].model_copy(update=changes) if changes else ACT[aid]
    return apply_action(P.factory, a)


def test_do_nothing_is_the_baseline():
    r = _apply("A0")
    assert r.feasible and r.factory.model_dump() == P.factory.model_dump()


def test_standard_work_changes_only_s4_times():
    f = _apply("A1").factory
    for s0, s1 in zip(P.factory.stations, f.stations, strict=True):
        for c0, c1 in zip(s0.components, s1.components, strict=True):
            if s0.id == "S4":
                assert c1.mean_min == pytest.approx(c0.mean_min * 0.92)
                assert c1.cv == pytest.approx(c0.cv * 0.85)
            else:
                assert (c1.mean_min, c1.cv) == (c0.mean_min, c0.cv)


def test_robot_targets_one_task_element_and_adds_its_own_failures():
    f = _apply("A2").factory
    s4 = f.station("S4")
    comp = {c.id: c for c in s4.components}
    assert comp["fasten"].mean_min == pytest.approx(2.4 * 0.6) and comp["fasten"].cv == 0.10
    assert comp["load"].mean_min == 1.0 and comp["check"].mean_min == 0.8
    assert [m.id for m in s4.failures] == ["S4_robot"]
    assert s4.footprint.area > P.factory.station("S4").footprint.area
    rows = simulate(f, seed=42).trace.rows
    assert any(r[2] == "machine_failed" and r[11] == "S4_robot" for r in rows)


def test_parallel_tester_gives_real_concurrent_service():
    f = _apply("A3").factory
    assert f.station("S5").servers == 2
    rows = simulate(f, seed=42).trace.rows
    busy, peak = set(), 0
    for r in rows:
        if r[4] == "S5" and r[2] == "process_start":
            busy.add(r[5])
        elif r[4] == "S5" and r[2] == "process_end":
            busy.discard(r[5])
        peak = max(peak, len(busy))
    assert peak == 2


def test_buffer_expansion_changes_finite_capacity_behaviour():
    f = _apply("A4").factory
    assert f.buffer("B45").capacity == 5
    peaks = [next(b for b in compute_kpis(simulate(f, seed=42, replication=r))["buffers"]
                  if b["buffer_id"] == "B45")["max_occupancy"] for r in range(5)]
    assert max(peaks) > 2  # the old capacity is exceeded, the new one never is (trace checks)


def test_layout_change_shortens_handler_paths():
    f = _apply("A5").factory
    g0, g1 = RouteGraph(P.factory), RouteGraph(f)
    assert g1.path("N_S5", "N_B56")[0] < g0.path("N_S5", "N_B56")[0]
    k0 = compute_kpis(simulate(P.factory, seed=42))["handler"]["distance_per_unit_m"]
    k1 = compute_kpis(simulate(f, seed=42))["handler"]["distance_per_unit_m"]
    assert k1 < k0


@pytest.mark.parametrize("aid, changes, code", [
    ("A1", {"mean_reduction_pct": 30}, "ceiling"),
    ("A2", {"component_reduction_pct": 90}, "plausibility"),
    ("A4", {"buffer_footprint": None, "new_capacity": 5}, "buffer_space"),
    ("A5", {"station_moves": {"S5": {"x": 12.0, "y": 4.6, "w": 3.2, "d": 2.6}}}, "overlap"),
    ("A5", {"station_moves": {"S5": {"x": 23.5, "y": 4.4, "w": 3.2, "d": 2.6}}}, "out_of_bounds"),
    ("A5", {"edges": [["N_S1", "N_S2"]]}, "route_disconnected"),
    ("A3", {"station_footprint": {"x": 20.5, "y": 6.0, "w": 5.0, "d": 3.0}}, "aisle_blocked"),
])
def test_infeasible_actions_are_rejected_with_reasons(aid, changes, code):
    a = type(ACT[aid]).model_validate({**ACT[aid].model_dump(), **changes})
    r = apply_action(P.factory, a)
    assert not r.feasible and r.factory is None
    assert any(code in m for m in r.reasons), r.reasons


def test_infeasible_action_is_never_simulated_or_compared():
    bad = ACT["A5"].model_validate({**ACT["A5"].model_dump(), "id": "BAD",
                                    "station_moves": {"S5": {"x": 12.0, "y": 4.6, "w": 3.2, "d": 2.6}}})
    proj = Project.model_validate({**P.model_dump(), "actions": [ACT["A0"].model_dump(), bad.model_dump()]})
    c = compare(proj, seed=1, reps=2, migration=False)
    row = next(a for a in c["actions"] if a["id"] == "BAD")
    assert not row["feasible"] and "kpis" not in row and row["reasons"]


def test_project_store_round_trip(tmp_path):
    st = ProjectStore(tmp_path)
    st.save("My Plant v2", P)
    assert st.list() == ["demo", "my-plant-v2"]
    assert st.load("my-plant-v2").model_dump() == P.model_dump()
    st.duplicate("my-plant-v2", "copy")
    assert "copy" in st.list()
    with pytest.raises(ValueError):
        st.delete("demo")
