"""Background jobs for long analyses (diagnosis, comparison, decision analysis) with a disk cache.

Results are cached by a hash of (kind, project JSON, parameters), so the same request returns the
same stored result. The shipped results in `results/` are registered at start-up when their project
hash matches.
"""
from __future__ import annotations

import hashlib
import json
import threading
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from app import MODEL_VERSION
from app.models.scenario import Project

ROOT = Path(__file__).resolve().parents[3]
CACHE_DIR = ROOT / "user_data" / "cache"


def project_hash(p: Project) -> str:
    """Hash of the project and the model version, so results from older model code never match."""
    return hashlib.sha256((MODEL_VERSION + p.model_dump_json()).encode()).hexdigest()[:16]


def cache_key(kind: str, p: Project, params: dict) -> str:
    raw = json.dumps({"kind": kind, "project": project_hash(p), "params": params}, sort_keys=True)
    return f"{kind}-{hashlib.sha256(raw.encode()).hexdigest()[:20]}"


class JobManager:
    def __init__(self, cache_dir: Path | None = None, workers: int = 2):
        self.cache_dir = cache_dir or CACHE_DIR
        self.pool = ThreadPoolExecutor(max_workers=workers)
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()

    def _cache_path(self, key: str) -> Path:
        return self.cache_dir / f"{key}.json"

    def cached(self, key: str) -> Any | None:
        p = self._cache_path(key)
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    def store(self, key: str, result: Any) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._cache_path(key).write_text(json.dumps(result), encoding="utf-8")

    def discard(self, key: str) -> None:
        self._cache_path(key).unlink(missing_ok=True)
        with self.lock:
            self.jobs.pop(key, None)

    def submit(self, key: str, fn: Callable[[Callable[[str], None]], Any], label: str) -> dict:
        hit = self.cached(key)
        with self.lock:
            if hit is not None:
                job = {"job_id": key, "status": "done", "progress": "cached", "label": label, "result": hit}
                self.jobs[key] = job
                return job
            if key in self.jobs and self.jobs[key]["status"] in ("queued", "running"):
                return self.jobs[key]
            job = {"job_id": key, "status": "queued", "progress": "", "label": label, "result": None,
                   "error": None, "run_token": uuid.uuid4().hex[:8]}
            self.jobs[key] = job

        def progress(msg: str) -> None:
            job["progress"] = msg

        def run() -> None:
            job["status"] = "running"
            try:
                res = fn(progress)
                self.store(key, res)
                job["result"], job["status"] = res, "done"
            except Exception as e:  # reported to the client, never swallowed
                job["status"], job["error"] = "error", f"{type(e).__name__}: {e}"
                job["trace"] = traceback.format_exc(limit=5)

        self.pool.submit(run)
        return job

    def get(self, job_id: str) -> dict | None:
        job = self.jobs.get(job_id)
        if job is None:
            hit = self.cached(job_id)
            if hit is not None:
                return {"job_id": job_id, "status": "done", "progress": "cached", "result": hit}
        return job
