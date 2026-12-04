"""Local persistence of named projects (factory + actions) as validated JSON files.

Projects live in `user_data/projects/` (gitignored). The shipped demo in `data/` is never
overwritten, so reset-to-demo always works.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from app.models.scenario import Project, load_demo_project

ROOT = Path(__file__).resolve().parents[3]
PROJECT_DIR = ROOT / "user_data" / "projects"
_SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:64]
    if not s or not _SLUG.match(s):
        raise ValueError("project name must contain letters or digits")
    return s


class ProjectStore:
    def __init__(self, directory: Path | None = None):
        self.dir = directory or PROJECT_DIR

    def _path(self, name: str) -> Path:
        return self.dir / f"{slug(name)}.json"

    def save(self, name: str, project: Project) -> str:
        self.dir.mkdir(parents=True, exist_ok=True)
        p = self._path(name)
        p.write_text(project.model_dump_json(indent=1), encoding="utf-8")
        return p.stem

    def load(self, name: str) -> Project:
        if slug(name) == "demo":
            return load_demo_project()
        p = self._path(name)
        if not p.exists():
            raise FileNotFoundError(f"no saved project named {name}")
        return Project.model_validate(json.loads(p.read_text(encoding="utf-8")))

    def duplicate(self, name: str, new_name: str) -> str:
        return self.save(new_name, self.load(name))

    def delete(self, name: str) -> None:
        if slug(name) == "demo":
            raise ValueError("the shipped demo cannot be deleted")
        self._path(name).unlink(missing_ok=True)

    def list(self) -> list[str]:
        names = sorted(p.stem for p in self.dir.glob("*.json")) if self.dir.exists() else []
        return ["demo"] + [n for n in names if n != "demo"]
