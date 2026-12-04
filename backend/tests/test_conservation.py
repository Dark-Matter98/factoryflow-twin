"""Spec 4.3 items 1-4 and 6: conservation, single location, capacities, failure timing, buffer regimes."""
import pytest
from factories import demo_factory_dict, tiny_line

from app.models.factory import Factory, load_factory
from app.simulation.line import simulate
from app.simulation.metrics import compute_kpis
from app.simulation.verification import check_trace


def _assert_all_pass(res):
    failed = [c for c in check_trace(res) if not c["passed"]]
    assert not failed, failed


@pytest.mark.parametrize("rep", range(5))
def test_demo_baseline_trace_passes_every_check(rep):
    _assert_all_pass(simulate(load_factory(), seed=42, replication=rep))


def test_parallel_servers_and_failures_pass_every_check():
    d = demo_factory_dict()
    s5 = next(s for s in d["stations"] if s["id"] == "S5")
    s5["servers"] = 2
    for rep in range(3):
        _assert_all_pass(simulate(Factory.model_validate(d), seed=7, replication=rep))


def test_zero_finite_and_large_buffers_behave_plausibly():
    """Higher capacity never lowers mean output here, and the zero buffer hands parts off directly."""
    out = {}
    for cap in (0, 2, 20):
        f = tiny_line([3.0, 3.2, 3.0], cvs=[0.4, 0.4, 0.4], caps=[cap, cap])
        goods = []
        for rep in range(8):
            res = simulate(f, seed=3, replication=rep)
            _assert_all_pass(res)
            goods.append(compute_kpis(res)["good_units"])
            if cap == 0:
                k = compute_kpis(res)
                assert all(b["max_occupancy"] <= 1 for b in k["buffers"])
        out[cap] = sum(goods) / len(goods)
    assert out[0] < out[2] < out[20]
    # With 20 slots S2 (3.2 min) almost never starves or blocks: output near 450 / 3.2.
    assert out[20] == pytest.approx(450 / 3.2, rel=0.04)


def test_handler_links_conserve_material():
    f = tiny_line([2.0, 2.5, 2.0], cvs=[0.3, 0.3, 0.3], modes=["handler", "handler"], gap_m=15.0)
    for rep in range(3):
        _assert_all_pass(simulate(f, seed=11, replication=rep))
