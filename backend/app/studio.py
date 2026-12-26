"""Serve the built studio, its product guide and the local simulation API."""
from urllib.parse import urlencode

from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.main import app
from app.services.jobs import ROOT

dist = ROOT / "frontend" / "dist"
if not (dist / "index.html").is_file():
    raise RuntimeError("Build the studio first with npm run build in frontend/.")


@app.get("/factoryflow-v1/demo/", include_in_schema=False)
@app.get("/factoryflow-v1/demo/index.html", include_in_schema=False)
def enter_study(pilot: str = "") -> RedirectResponse:
    query = {"view": "ramp"}
    if pilot:
        query["pilot"] = pilot
    return RedirectResponse("/?" + urlencode(query), status_code=307)


@app.get("/factoryflow-v1/", include_in_schema=False)
@app.get("/factoryflow-v1/index.html", include_in_schema=False)
def tour():
    return FileResponse(ROOT / "index.html")


@app.get("/factoryflow-v1/page.css", include_in_schema=False)
def tour_styles():
    return FileResponse(ROOT / "page.css")


@app.get("/factoryflow-v1/page.js", include_in_schema=False)
def tour_script():
    return FileResponse(ROOT / "page.js")


@app.get("/factoryflow-v1/results.js", include_in_schema=False)
def tour_results():
    return FileResponse(ROOT / "results.js")


@app.get("/factoryflow-v1/studio/", include_in_schema=False)
def open_studio():
    return RedirectResponse("/")


app.mount("/factoryflow-v1/demo", StaticFiles(directory=dist / "ramp-review"), name="study-assets")
app.mount("/", StaticFiles(directory=dist, html=True), name="studio")
