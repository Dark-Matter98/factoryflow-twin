"""FastAPI application: the decision API over the SimPy line model."""
from __future__ import annotations

import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from app import ISAAC_SIM_STATUS, MODEL_VERSION, __version__
from app.api import bay04, catalog, factory, floor_data, hall_planning, layout_review, line, reports, runs, scenarios, shift_events
from app.api.deps import demo, jobs
from app.services.jobs import ROOT, cache_key, project_hash
from app.services.run_service import shutdown_pool


def seed_shipped_results() -> int:
    """Register results in `results/` (made by the scripts) for the unmodified demo project."""
    p = demo()
    ph, n = project_hash(p), 0
    for path in (ROOT / "results").rglob("*.json"):
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(doc, dict) and doc.get("cache") and doc.get("project_hash") == ph:
            jobs.store(cache_key(doc["cache"]["kind"], p, doc["cache"]["params"]), doc)
            n += 1
    return n


@asynccontextmanager
async def lifespan(_app: FastAPI):
    seed_shipped_results()
    yield
    # Do not block shutdown on running analyses: cancel queued work and stop worker processes.
    jobs.pool.shutdown(wait=False, cancel_futures=True)
    shutdown_pool()


app = FastAPI(title="FactoryFlow Twin API", version=__version__, lifespan=lifespan)
app.mount("/factoryflow-v1/assets", StaticFiles(directory=ROOT / "assets"), name="tour-assets")
app.include_router(factory.router)
app.include_router(runs.router)
app.include_router(runs.media)
app.include_router(scenarios.router)
app.include_router(reports.router)
app.include_router(catalog.router)
app.include_router(line.router)
app.include_router(bay04.router)
app.include_router(shift_events.router)
app.include_router(floor_data.router)
app.include_router(hall_planning.router)
app.include_router(layout_review.router)


@app.exception_handler(RequestValidationError)
async def readable_validation_error(_req: Request, exc: RequestValidationError) -> JSONResponse:
    msgs = []
    for e in exc.errors():
        loc = ".".join(str(x) for x in e["loc"] if x not in ("body",))
        msgs.append(f"{loc}: {e['msg']}")
    return JSONResponse(status_code=422, content={"detail": "; ".join(msgs[:8]), "errors": msgs})


@app.get("/api/health")
def health() -> dict:
    p = demo()
    return {
        "status": "ok",
        "version": __version__,
        "model_version": MODEL_VERSION,
        "factory": p.factory.meta.name,
        "synthetic": p.factory.meta.synthetic,
        "stations": len(p.factory.stations),
        "isaac_sim_status": ISAAC_SIM_STATUS,
    }
