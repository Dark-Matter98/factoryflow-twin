"""Single simulation runs for replay: stored trace + KPIs + checks under a stable run ID.

The run ID names the project hash, scenario, seed and replication, so the same request always maps
to the same stored, byte-identical run. The 3D replay and the KPI panel read the same stored run.
"""
from __future__ import annotations

import json
from collections import OrderedDict
from pathlib import Path

from app.analysis.timeseries import timeseries
from app.models.layout import RouteGraph
from app.models.scenario import Project, apply_action
from app.services.jobs import ROOT, project_hash
from app.simulation.line import simulate
from app.simulation.metrics import compute_kpis
from app.simulation.verification import check_trace

RUN_DIR = ROOT / "user_data" / "runs"


class ScenarioError(ValueError):
    def __init__(self, message: str, reasons: list[str] | None = None):
        super().__init__(message)
        self.reasons = reasons or []


class RunStore:
    def __init__(self, directory: Path | None = None, keep: int = 24):
        self.dir = directory or RUN_DIR
        self.mem: OrderedDict[str, dict] = OrderedDict()
        self.keep = keep

    def run(self, project: Project, scenario: str = "baseline", seed: int = 42, replication: int = 0,
            dispatch=None, dispatch_name: str | None = None) -> dict:
        """`dispatch` is a handler dispatching policy (see `simulation/dispatch.py`); it needs a name for the run ID."""
        ph = project_hash(project)
        run_id = f"{ph[:8]}-{scenario}-seed{seed}-rep{replication}" + (f"-{dispatch_name}" if dispatch_name else "")
        got = self.get(run_id)
        if got is not None:
            return got
        f = project.factory
        action = None
        if scenario != "baseline":
            action = next((a for a in project.actions if a.id == scenario), None)
            if action is None:
                raise ScenarioError(f"unknown scenario {scenario}")
            ap = apply_action(f, action)
            if not ap.feasible:
                raise ScenarioError(f"action {scenario} is infeasible", ap.reasons)
            f = ap.factory
        res = simulate(f, seed=seed, replication=replication, run_id=run_id, dispatch=dispatch if dispatch_name else None)
        k = compute_kpis(res)
        g = RouteGraph(f)
        paths = {}
        for ln in f.links:
            if ln.mode == "handler":
                for a_, b_ in ((ln.out_buffer, ln.in_buffer),):
                    na, nb = f.buffer(a_).node, f.buffer(b_).node
                    paths[f"{a_}->{b_}"] = {"length_m": g.path(na, nb)[0], "nodes": g.path(na, nb)[1]}
        doc = {
            "run_id": run_id,
            "project_hash": ph,
            "scenario": scenario,
            "scenario_name": (action.name if action else "Baseline (no investment)") + (f", handler rule: {dispatch_name}" if dispatch_name else ""),
            "seed": seed,
            "replication": replication,
            "synthetic": f.meta.synthetic,
            "window_min": list(res.window),
            "factory": f.model_dump(),
            "kpis": k,
            "checks": check_trace(res, k),
            "timeseries": timeseries(res, step=5.0),
            "handler_paths": paths,
            "trace": res.trace.columnar(),
        }
        self._put(run_id, doc)
        return doc

    def _put(self, run_id: str, doc: dict) -> None:
        self.mem[run_id] = doc
        self.mem.move_to_end(run_id)
        while len(self.mem) > self.keep:
            self.mem.popitem(last=False)
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.dir / f"{run_id}.json").write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")

    def get(self, run_id: str) -> dict | None:
        if run_id in self.mem:
            return self.mem[run_id]
        p = self.dir / f"{run_id}.json"
        if p.exists():
            doc = json.loads(p.read_text(encoding="utf-8"))
            self.mem[run_id] = doc
            return doc
        return None
