"""Single simulation runs and their event traces (for KPIs, charts and the 3D replay)."""
from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException, Query, Request

from app.api.deps import RunRequest, runs
from app.services.runs_store import RUN_DIR, ScenarioError

router = APIRouter(prefix="/api/runs", tags=["runs"])


def _public(doc: dict) -> dict:
    return {k: v for k, v in doc.items() if k != "trace"} | {"trace_events": len(doc["trace"]["events"])}


@router.post("")
def create_run(req: RunRequest) -> dict:
    try:
        doc = runs.run(req.resolve(), req.scenario, req.seed, req.replication)
    except ScenarioError as e:
        raise HTTPException(400, {"message": str(e), "reasons": e.reasons}) from e
    return _public(doc)


def _get(run_id: str) -> dict:
    doc = runs.get(run_id)
    if doc is None:
        raise HTTPException(404, f"no stored run {run_id}")
    return doc


@router.get("/{run_id}")
def get_run(run_id: str) -> dict:
    return _public(_get(run_id))


@router.get("/{run_id}/trace")
def get_trace(run_id: str, offset: int = Query(0, ge=0), limit: int = Query(5000, ge=1, le=20000)) -> dict:
    """A chunk of the compact (columnar) trace: field names once, then one array per event."""
    t = _get(run_id)["trace"]
    ev = t["events"]
    return {"run_id": run_id, "fields": t["fields"], "offset": offset, "total": len(ev),
            "events": ev[offset:offset + limit], "next_offset": offset + limit if offset + limit < len(ev) else None}


media = APIRouter(prefix="/api/media", tags=["media"])
MAX_FRAME_BYTES = 3_000_000
MAX_FRAMES = 6000
_NAME = re.compile(r"[A-Za-z0-9_-]{3,120}")


def _frames_dir(name: str):
    if not _NAME.fullmatch(name):
        raise HTTPException(400, "the name must be 3 to 120 letters, digits, dashes or underscores")
    return RUN_DIR.parent / "recordings" / f"{name}_frames"


@media.post("/frame")
async def save_frame(request: Request, name: str = Query(...), index: int = Query(..., ge=0, lt=MAX_FRAMES)) -> dict:
    """One JPEG frame of a 3D recording, kept under user_data/recordings (a local tool; the folder is not in git)."""
    folder = _frames_dir(name)
    body = await request.body()
    if not body or len(body) > MAX_FRAME_BYTES or body[:2] != b"\xff\xd8":
        raise HTTPException(400, "a frame must be a JPEG of at most 3 MB")
    if index == 0 and folder.exists():
        for old in folder.glob("*.jpg"):
            old.unlink()
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{index:05d}.jpg").write_bytes(body)
    return {"frame": index}


@media.post("/video")
def make_video(name: str = Query(...), fps: int = Query(30, ge=1, le=60)) -> dict:
    """Joins the saved frames into an MP4 with ffmpeg, which must be installed and on the PATH."""
    import shutil
    import subprocess

    folder = _frames_dir(name)
    n = len(list(folder.glob("*.jpg"))) if folder.exists() else 0
    if n == 0:
        raise HTTPException(400, "no frames were saved under that name")
    exe = shutil.which("ffmpeg")
    if exe is None:
        raise HTTPException(400, f"ffmpeg is not installed; the {n} frames are in user_data/recordings/{name}_frames")
    out = folder.parent / f"{name}.mp4"
    done = subprocess.run([exe, "-y", "-loglevel", "error", "-framerate", str(fps), "-i", str(folder / "%05d.jpg"),
                           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", str(out)], capture_output=True, text=True)
    if done.returncode != 0:
        raise HTTPException(400, f"ffmpeg failed: {done.stderr[-300:]}")
    return {"path": f"user_data/recordings/{name}.mp4", "frames": n, "bytes": out.stat().st_size}
