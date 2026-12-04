"""One incremental receiver for factory-floor observations and scenario bindings."""
import csv
import io
import json
import sqlite3
from contextlib import closing, contextmanager
from typing import Annotated

from fastapi import APIRouter, Body, HTTPException
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError

from app.analysis.floor_data import evaluate
from app.models.floor_data import FloorBatch, QueueScenario, RepairScenario
from app.models.observation import utc
from app.services.storage import ROOT

router = APIRouter(prefix="/api/floor", tags=["factory floor"])
DATABASE = ROOT / "user_data" / "floor-observations.sqlite3"
DEMO = ROOT / "frontend" / "public" / "examples" / "floor-observations.json"


@contextmanager
def database():
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DATABASE, timeout=15)) as db:
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS windows (
                window_id TEXT PRIMARY KEY, source_kind TEXT NOT NULL, start TEXT NOT NULL,
                end TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS observations (
                window_id TEXT NOT NULL, source TEXT NOT NULL, event_id TEXT NOT NULL, asset_id TEXT NOT NULL,
                kind TEXT NOT NULL, stamp TEXT NOT NULL, payload TEXT NOT NULL,
                PRIMARY KEY (window_id,source,event_id));
            CREATE INDEX IF NOT EXISTS stream_time ON observations (window_id,source,asset_id,kind,stamp);
        """)
        with db:
            yield db


@router.post("/windows")
def ingest(batch: FloorBatch) -> dict:
    meta = (batch.source_kind, utc(batch.start), utc(batch.end))
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT OR IGNORE INTO windows(window_id,source_kind,start,end) VALUES(?,?,?,?)", (batch.window_id, *meta))
        window = db.execute("SELECT source_kind,start,end,complete FROM windows WHERE window_id=?", (batch.window_id,)).fetchone()
        if tuple(window)[:3] != meta:
            raise HTTPException(409, "This window already has different bounds or provenance.")
        inserted = 0
        for event in batch.events:
            stamp = utc(event.timestamp)
            body = event.model_dump(exclude={"timestamp"}) | {"timestamp": stamp}
            payload = json.dumps(body, sort_keys=True)
            key = (batch.window_id, event.source, event.event_id)
            prior = db.execute("SELECT payload FROM observations WHERE window_id=? AND source=? AND event_id=?", key).fetchone()
            if prior:
                if prior[0] != payload:
                    raise HTTPException(409, f"Conflicting event {event.event_id} from {event.source}.")
                continue
            if window["complete"]:
                raise HTTPException(409, "This window is sealed.")
            if event.kind == "machine_state":
                simultaneous = db.execute("""SELECT payload FROM observations WHERE
                    window_id=? AND source=? AND asset_id=? AND kind=? AND stamp=? LIMIT 1""",
                    (batch.window_id, event.source, event.asset_id, event.kind, stamp)).fetchone()
                if simultaneous and json.loads(simultaneous[0])["state"] != event.state:
                    raise HTTPException(409, f"Conflicting machine states at the same instant for {event.asset_id}.")
            db.execute("INSERT INTO observations VALUES(?,?,?,?,?,?,?)", (*key, event.asset_id, event.kind, stamp, payload))
            inserted += 1
        if batch.complete:
            db.execute("UPDATE windows SET complete=1 WHERE window_id=?", (batch.window_id,))
    return {"window_id": batch.window_id, "inserted": inserted, "duplicates": len(batch.events) - inserted,
            "complete": bool(window["complete"] or batch.complete)}


@router.get("/windows")
def windows() -> list[dict]:
    with database() as db:
        return [dict(row) | {"complete": bool(row["complete"])} for row in db.execute("SELECT * FROM windows ORDER BY start DESC,window_id")]


@router.post("/windows/csv")
def ingest_csv(content: Annotated[str, Body(media_type="text/csv")]) -> dict:
    """Adapt a flat export to the exact same validation and transaction as JSON."""
    meta_fields = ("window_id", "source_kind", "start", "end", "complete")
    required = {*meta_fields, "event_id", "source", "asset_id", "timestamp", "kind"}
    reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff"), newline=""), strict=True)
    try:
        fields = reader.fieldnames or []
        if len(set(fields)) != len(fields) or not required.issubset(fields) or set(fields) - required - {"part_id", "value", "unit", "state"}:
            raise ValueError("Use the documented floor CSV header with distinct column names.")
        events = []
        meta = None
        for row in reader:
            if len(events) >= 20000 or None in row or None in row.values():
                raise ValueError(f"Invalid row width or batch size on row {reader.line_num}.")
            current = {key: row.pop(key).strip() for key in meta_fields}
            if current["complete"].lower() not in ("true", "false"):
                raise ValueError("CSV complete must be true or false.")
            current["complete"] = current["complete"].lower() == "true"
            if meta is not None and current != meta:
                raise ValueError("All CSV rows must use the same window metadata.")
            meta = current
            event = {key: value for key, value in row.items() if value.strip()}
            if "value" in event:
                event["value"] = float(event["value"])
            events.append(event)
        if meta is None:
            raise ValueError("Supply at least one observation in a CSV export.")
        batch = FloorBatch.model_validate(meta | {"events": events})
    except ValidationError as exc:
        raise RequestValidationError(exc.errors()) from exc
    except (ValueError, csv.Error) as exc:
        raise HTTPException(422, str(exc)) from exc
    return ingest(batch)


@router.get("/windows/{window_id}")
def read_window(window_id: str) -> dict:
    with database() as db:
        db.execute("BEGIN")
        row = db.execute("SELECT * FROM windows WHERE window_id=?", (window_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Unknown observation window.")
        events = [json.loads(r[0]) for r in db.execute(
            "SELECT payload FROM observations WHERE window_id=? ORDER BY stamp,source,event_id", (window_id,))]
        return dict(row) | {"complete": bool(row["complete"]), "events": events}


def compare(window: dict, settings: QueueScenario | RepairScenario) -> dict:
    if not window["complete"]:
        raise HTTPException(409, "Seal the window before running a retrospective scenario.")
    try:
        return evaluate(window, settings)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


Scenario = Annotated[QueueScenario | RepairScenario, Body(discriminator="scenario")]


@router.post("/windows/{window_id}/scenarios")
def run_scenario(window_id: str, settings: Scenario) -> dict:
    return compare(read_window(window_id), settings)


@router.get("/demo")
def demo_window() -> dict:
    """The bundled example stays independent of customer windows, even with the same ID."""
    batch = FloorBatch.model_validate_json(DEMO.read_bytes())
    events = sorted(batch.events, key=lambda e: (e.timestamp, e.source, e.event_id))
    return batch.model_dump(exclude={"events"}) | {
        "start": utc(batch.start), "end": utc(batch.end),
        "events": [e.model_dump() | {"timestamp": utc(e.timestamp)} for e in events],
    }


@router.post("/demo/scenarios")
def run_demo(settings: Scenario) -> dict:
    return compare(demo_window(), settings)
