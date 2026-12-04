"""Spec 4.3 items 9-10 and 4.2: reproducibility, KPI reconciliation, Little's law sanity check."""
import hashlib
import json

import pytest

from app.models.factory import load_factory
from app.models.layout import check_layout
from app.simulation.line import simulate
from app.simulation.metrics import compute_kpis


def _digest(res) -> str:
    return hashlib.sha256(json.dumps(res.trace.columnar(), separators=(",", ":")).encode()).hexdigest()


def test_same_seed_same_trace_byte_for_byte():
    f = load_factory()
    assert _digest(simulate(f, seed=42)) == _digest(simulate(f, seed=42))
    assert _digest(simulate(f, seed=42)) != _digest(simulate(f, seed=42, replication=1))


def test_kpis_reconcile_with_events():
    f = load_factory()
    res = simulate(f, seed=42)
    k = compute_kpis(res)
    rows = res.trace.rows
    t0, t1 = res.window
    assert k["good_units"] == sum(1 for r in rows if r[2] == "part_finished" and t0 < r[0] <= t1)
    assert k["good_units"] == res.counters["finished_in_window"]
    for s in k["stations"]:
        assert sum(s["state_fractions"].values()) == pytest.approx(1.0)
        assert 0 <= s["utilization"] <= 1
    assert k["takt_min"] == pytest.approx(4.5)
    assert k["units_sold"] == min(k["good_units"], 100)


def test_littles_law_holds_approximately_on_demo():
    """Finite-shift check, not an identity: mean flow time is ~16% of the 450-min window, so parts
    straddling the window edges bias L vs lambda*W by a few percent. Tolerance: 10%."""
    gaps = [compute_kpis(simulate(load_factory(), seed=42, replication=r))["littles_law"]["rel_gap"]
            for r in range(5)]
    assert max(gaps) < 0.10


def test_demo_layout_is_feasible():
    assert check_layout(load_factory()) == []
