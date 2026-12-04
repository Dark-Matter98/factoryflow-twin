"""Append timestamped S4 and Bay 04 observations to the local twin."""
import sqlite3
from contextlib import closing, contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.observation import EventTime, Identifier, WindowId, check_window, utc
from app.services.jobs import ROOT

router = APIRouter(prefix="/api/bay04/shifts", tags=["factory events"])
DATABASE = ROOT / "user_data" / "bay04-events.sqlite3"


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid")
    part_id: Identifier
    event_type: Literal["s4_complete", "bay04_ship"]
    timestamp: EventTime


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shift_id: WindowId
    source: Identifier
    source_kind: Literal["plant", "synthetic"]
    start: EventTime
    end: EventTime
    complete: bool = False
    events: list[Event] = Field(max_length=20000)

    @model_validator(mode="after")
    def window(self):
        check_window(self.start, self.end, (event.timestamp for event in self.events))
        return self


@contextmanager
def database():
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DATABASE, timeout=15)) as db:
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS shifts (
                shift_id TEXT PRIMARY KEY, source TEXT NOT NULL, source_kind TEXT NOT NULL,
                start TEXT NOT NULL, end TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS events (
                shift_id TEXT NOT NULL, part_id TEXT NOT NULL, event_type TEXT NOT NULL, timestamp TEXT NOT NULL,
                PRIMARY KEY (shift_id, part_id, event_type));
        """)
        with db:
            yield db


@router.post("")
def append_events(batch: Batch) -> dict:
    meta = (batch.source, batch.source_kind, utc(batch.start), utc(batch.end))
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT OR IGNORE INTO shifts(shift_id,source,source_kind,start,end) VALUES(?,?,?,?,?)",
                   (batch.shift_id, *meta))
        row = db.execute("SELECT source,source_kind,start,end,complete FROM shifts WHERE shift_id=?",
                         (batch.shift_id,)).fetchone()
        if tuple(row)[:4] != meta:
            raise HTTPException(409, "That shift ID already has a different source or production window.")
        inserted = 0
        for event in batch.events:
            key = (batch.shift_id, event.part_id, event.event_type)
            stamp = utc(event.timestamp)
            prior = db.execute("SELECT timestamp FROM events WHERE shift_id=? AND part_id=? AND event_type=?", key).fetchone()
            if prior:
                if prior[0] != stamp:
                    raise HTTPException(409, f"Conflicting {event.event_type} timestamp for {event.part_id}.")
                continue
            if row["complete"]:
                raise HTTPException(409, "This completed shift already has its final event record.")
            db.execute("INSERT INTO events VALUES(?,?,?,?)", (*key, stamp))
            inserted += 1
        invalid = db.execute("""
            SELECT a.part_id FROM events a JOIN events b USING (shift_id,part_id)
            WHERE a.shift_id=? AND a.event_type='s4_complete' AND b.event_type='bay04_ship'
              AND b.timestamp < a.timestamp LIMIT 1
        """, (batch.shift_id,)).fetchone()
        if invalid:
            raise HTTPException(409, f"Shipment precedes S4 completion for {invalid[0]}.")
        if batch.complete:
            db.execute("UPDATE shifts SET complete=1 WHERE shift_id=?", (batch.shift_id,))
    return {"shift_id": batch.shift_id, "inserted": inserted, "duplicates": len(batch.events)-inserted,
            "complete": bool(row["complete"] or batch.complete)}


@router.get("")
def list_shifts() -> list[dict]:
    with database() as db:
        return [dict(row) | {"complete": bool(row["complete"])} for row in
                db.execute("SELECT * FROM shifts ORDER BY start DESC,shift_id")]


@router.get("/{shift_id}")
def read_shift(shift_id: str) -> dict:
    with database() as db:
        db.execute("BEGIN")
        shift = db.execute("SELECT * FROM shifts WHERE shift_id=?", (shift_id,)).fetchone()
        if shift is None:
            raise HTTPException(404, "Unknown shift ID.")
        events = db.execute("SELECT part_id,event_type,timestamp FROM events WHERE shift_id=? ORDER BY timestamp,part_id,event_type",
                            (shift_id,)).fetchall()
        return dict(shift) | {"complete": bool(shift["complete"]), "events": [dict(row) for row in events]}
