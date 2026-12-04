"""Small hand-checkable factories for tests."""
from __future__ import annotations

import copy

from app.models.factory import Factory, load_project


def tiny_line(times, *, cvs=None, caps=None, modes=None, failures=None, servers=None, warmup=120.0,
              scheduled=450.0, conveyor_len=1.6, conveyor_speed=8.0, handler_speed=40.0, pickup=0.5,
              drop=0.5, gap_m=10.0, staging=1) -> Factory:
    """A serial line with one station per entry of `times` (minutes, one task element each).

    Links are conveyors by default; `modes[i] == "handler"` makes link i a handler link whose rack
    node is `gap_m` metres along the aisle from the staging node.
    """
    n = len(times)
    cvs = cvs or [0.0] * n
    caps = caps or [2] * (n - 1)
    modes = modes or ["conveyor"] * (n - 1)
    servers = servers or [1] * n
    failures = failures or [[] for _ in range(n)]
    stations, buffers, links, nodes, edges = [], [], [], [], []
    x = 2.0
    for i in range(n):
        sid = f"S{i + 1}"
        nodes.append({"id": f"N_{sid}", "x": x, "y": 2.0})
        stations.append({
            "id": sid, "name": sid, "process": "test", "servers": servers[i],
            "components": [{"id": "c", "name": "c", "mean_min": times[i], "cv": cvs[i]}],
            "failures": failures[i],
            "footprint": {"x": x, "y": 5.0, "w": 1.0, "d": 1.0}, "node": f"N_{sid}",
        })
        if i < n - 1:
            lid = f"L{i + 1}{i + 2}"
            if modes[i] == "conveyor":
                bid = f"B{i + 1}{i + 2}"
                buffers.append({"id": bid, "kind": "conveyor", "capacity": caps[i],
                                "footprint": {"x": x + 1.0, "y": 5.0, "w": conveyor_len, "d": 0.4}})
                links.append({"id": lid, "from_station": sid, "to_station": f"S{i + 2}",
                              "mode": "conveyor", "buffer": bid})
                x += 3.0
            else:
                o, b = f"O{i + 1}", f"B{i + 1}{i + 2}"
                nodes.append({"id": f"N_{o}", "x": x + 0.5, "y": 2.0})
                nodes.append({"id": f"N_{b}", "x": x + 0.5 + gap_m, "y": 2.0})
                buffers.append({"id": o, "kind": "staging", "capacity": staging, "node": f"N_{o}",
                                "footprint": {"x": x + 0.5, "y": 6.0, "w": 0.6, "d": 0.6}})
                buffers.append({"id": b, "kind": "rack", "capacity": caps[i], "node": f"N_{b}",
                                "footprint": {"x": x + 0.5 + gap_m, "y": 6.0, "w": 0.6, "d": 0.6}})
                links.append({"id": lid, "from_station": sid, "to_station": f"S{i + 2}",
                              "mode": "handler", "out_buffer": o, "in_buffer": b})
                x += gap_m + 1.0
    ids = sorted(nodes, key=lambda nd: nd["x"])
    edges = [[a["id"], b["id"]] for a, b in zip(ids, ids[1:], strict=False)]
    home = next((nd["id"] for nd in nodes if nd["id"].startswith("N_O")), nodes[0]["id"])
    cfg = {
        "meta": {"name": "tiny", "synthetic": True, "description": "test", "version": "t"},
        "calendar": {"shift_clock_min": scheduled + 30, "planned_break_min": 30, "scheduled_min": scheduled,
                     "warmup_min": warmup, "shifts_per_year": 250},
        "demand_units_per_shift": 100,
        "stations": stations, "buffers": buffers, "links": links,
        "transport": {"conveyor_speed_m_per_min": conveyor_speed, "conveyor_pitch_m": 0.3,
                      "rack_slot_area_m2": 0.36,
                      "handler": {"id": "H1", "name": "h", "speed_m_per_min": handler_speed,
                                  "pickup_min": pickup, "drop_min": drop, "home_node": home}},
        "layout": {"width_m": x + 5, "depth_m": 10.0, "clearance_m": 0.2,
                   "aisles": [{"x": (x + 5) / 2, "y": 2.0, "w": x + 4, "d": 2.0}],
                   "nodes": nodes, "edges": edges},
        "economics": {"contribution_per_unit_usd": 80, "horizon_years": 3, "discount_rate": 0.1},
    }
    return Factory.model_validate(cfg)


def demo_factory_dict() -> dict:
    return copy.deepcopy(load_project()["factory"])
