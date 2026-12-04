"""Projects (factory configuration + actions): load, save, duplicate, validate, layout checks."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.analysis.diagnosis import effective_capacity
from app.api.deps import ProjectRef, projects
from app.models.layout import RouteGraph, check_layout
from app.models.scenario import Project, apply_action

router = APIRouter(prefix="/api", tags=["projects"])


@router.get("/projects")
def list_projects() -> list[str]:
    return projects.list()


@router.get("/projects/{name}")
def get_project(name: str) -> Project:
    try:
        return projects.load(name)
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(404, str(e)) from e


@router.put("/projects/{name}")
def save_project(name: str, project: Project) -> dict:
    if name == "demo":
        raise HTTPException(400, "the shipped demo is read-only; save under another name")
    try:
        return {"saved": projects.save(name, project)}
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


class DuplicateBody(BaseModel):
    new_name: str


@router.post("/projects/{name}/duplicate")
def duplicate_project(name: str, body: DuplicateBody) -> dict:
    try:
        return {"saved": projects.duplicate(name, body.new_name)}
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(400, str(e)) from e


@router.delete("/projects/{name}")
def delete_project(name: str) -> dict:
    try:
        projects.delete(name)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"deleted": name}


@router.post("/validate")
def validate(ref: ProjectRef) -> dict:
    """Schema validation happens on parsing (422 on failure). This adds the physical checks."""
    p = ref.resolve()
    f = p.factory
    g = RouteGraph(f)
    issues = [{"code": i.code, "message": i.message} for i in check_layout(f)]
    actions = []
    for a in p.actions:
        ap = apply_action(f, a)
        actions.append({"id": a.id, "name": a.name, "type": a.type, "feasible": ap.feasible, "reasons": ap.reasons,
                        "changes": ap.changes, "equipment_area_change_m2": ap.equipment_area_change_m2,
                        "layout": ap.factory.layout.model_dump() if ap.factory else None})
    routes = {}
    for ln in f.links:
        if ln.mode == "handler":
            na, nb = f.buffer(ln.out_buffer).node, f.buffer(ln.in_buffer).node
            length, nodes = g.path(na, nb)
            routes[ln.id] = {"from": ln.out_buffer, "to": ln.in_buffer, "length_m": length, "nodes": nodes,
                             "loaded_travel_min": length / f.transport.handler.speed_m_per_min}
    return {"layout_feasible": not issues, "layout_issues": issues, "actions": actions, "routes": routes,
            "capacity": effective_capacity(f), "takt_min": f.takt_min}
