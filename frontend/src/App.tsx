import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { StoreProvider, useStore } from "./app/state";
import { floorStudyNames, viewLink, type Navigate } from "./app/studioRoute";
import { ErrorBoundary, SyntheticBadge } from "./components/common";
import About from "./pages/About";
import BuildLine from "./pages/BuildLine";
import Diagnose from "./pages/Diagnose";
import LayoutEditor from "./pages/LayoutEditor";
import IntegratedShift from "./pages/IntegratedShift";
import HallPlanning from "./pages/HallPlanning";
import FloorData, { FloorStudy } from "./pages/FloorData";
import Overview from "./pages/Overview";
import Report from "./pages/Report";
import ScenarioLab from "./pages/ScenarioLab";
import Scenarios from "./pages/Scenarios";
import { ModelTools, StudioHome, StudyLibrary, lineTools, studyCards } from "./pages/StudioStart";
import { saveProject, validateProject } from "./services/api";
import type { Project } from "./types";

// The 3D view pulls in three.js; load it only when the tab opens.
const Factory3D = lazy(() => import("./pages/Factory3D"));
const DESTINATIONS = [["home","Home"],["floor","Plant data"],["studies","Studies"],["model","Line modeling"]] as const;
const names = new Map<string,string>([...DESTINATIONS.map(([id,name]): [string,string] => [id,name]),
  ...lineTools.map(([id,name]): [string,string] => [id,name]), ...studyCards.map(s => [s.id,s.name] as [string,string]), ["linked","Integrated shift"]]);
const isLine = (id: string) => id === "model" || lineTools.some(([key]) => key === id);
function readLocation() {
  const query = new URLSearchParams(location.search);
  const id = query.get("view") ?? (query.has("pilot") ? "ramp" : "home");
  return {id:names.has(id) ? id : "home", windowId:query.get("window") ?? "", query};
}

function ProjectBar({ linked }: { linked: boolean }) {
  const s = useStore();
  const file = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const exportJson = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(s.project, null, 1)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "factoryflow_project.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const importJson = async (fl: File) => {
    try {
      const p = JSON.parse(await fl.text()) as Project;
      await validateProject({ project: p });
      s.setProject(p, false);
      setMsg(`Imported ${fl.name}; press Run Comparison to simulate it.`);
    } catch (e) {
      setMsg(`Import rejected: ${(e as Error).message}`);
    }
  };
  const save = async () => {
    const name = window.prompt("Save project as (letters, digits, dashes):");
    if (!name || !s.project) return;
    try {
      setMsg(`Saved as ${(await saveProject(name, s.project)).saved}`);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div className="projectbar">
      {linked ? <strong>Line scenario project</strong> : <SyntheticBadge />}
      <span className="muted">{s.isDemo ? "Shipped demo project" : "Edited project (not the shipped demo)"}</span>
      <button onClick={() => s.resetDemo()}>Reset to demo</button>
      <button onClick={save} disabled={!s.project}>Save as…</button>
      <button onClick={exportJson} disabled={!s.project}>Export project JSON</button>
      <button onClick={() => file.current?.click()}>Import project JSON</button>
      <input ref={file} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])} />
      {msg && <span className="muted" role="status">{msg}</span>}
    </div>
  );
}

function Shell({ tab, windowId, query, cellEntry, setTab }: {
  tab: string; windowId: string; query: URLSearchParams; cellEntry: {pilot: string; visit: number}; setTab: Navigate;
}) {
  const group = isLine(tab) ? "model" : ["home","floor"].includes(tab) ? tab : "studies";
  const floorStudy = tab === "queue" || tab === "repair" ? tab : undefined;
  const title = floorStudy && windowId ? floorStudyNames[floorStudy] : names.get(tab);
  const [lastWindow, setLastWindow] = useState(windowId);
  useEffect(() => {
    if (tab === "floor" || windowId) setLastWindow(windowId);
  }, [tab, windowId]);
  useEffect(() => {
    if (floorStudy || tab === "ramp" || tab === "hall") {
      try { sessionStorage.setItem("factoryflow.last-study", location.search); } catch { /* Storage can be disabled. */ }
    }
    document.title = title + " · FactoryFlow";
  }, [tab, floorStudy, title, query]);
  const cell = useRef<HTMLIFrameElement>(null);
  const [cellOpened, setCellOpened] = useState(false);
  const needsCell = tab === "ramp" || tab === "linked";
  useEffect(() => { if (needsCell) setCellOpened(true); }, [needsCell]);
  const [loadedVisit, setLoadedVisit] = useState(-1);
  const cellParams = new URLSearchParams({embedded:"1"});
  if (cellEntry.pilot) cellParams.set("pilot", cellEntry.pilot);
  useEffect(() => {
    function onApplied(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== cell.current?.contentWindow || event.data !== "factoryflow:applied-pilot") return;
      const url = new URL(location.href);
      url.searchParams.delete("pilot");
      if (tab === "ramp") url.searchParams.set("view", "ramp");
      history.replaceState(null, "", url);
      if (tab === "ramp") {
        try { sessionStorage.setItem("factoryflow.last-study", url.search); } catch { /* Storage can be disabled. */ }
      }
    }
    window.addEventListener("message", onApplied);
    return () => window.removeEventListener("message", onApplied);
  }, [tab]);
  function link(e: React.MouseEvent<HTMLAnchorElement>, id:string, selected = "") {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault(); setTab(id, selected);
  }
  return (
    <div className="studio-shell">
      <header className="studio-header">
        <a className="studio-brand" href={viewLink("home")} onClick={e => link(e,"home")}><i aria-hidden="true"/>FactoryFlow <span>Twin Studio</span></a>
        <nav aria-label="Studio destinations">
          {DESTINATIONS.map(([id, label]) => (
            <a key={id} href={viewLink(id, id === "floor" ? lastWindow : "")} aria-current={group === id ? "page" : undefined}
              onClick={e => link(e, id, id === "floor" ? lastWindow : "")}>{label}</a>
          ))}
        </nav>
      </header>
      {((isLine(tab) && tab !== "model") || tab === "linked") && <ProjectBar linked={tab === "linked"} />}
      {group !== tab && <nav className="studio-trail" aria-label="Breadcrumb"><a href={viewLink(group)} onClick={e => link(e,group)}>Back to {names.get(group)?.toLowerCase()}</a><span aria-hidden="true">/</span><span>{title}</span></nav>}
      <main className={tab === "ramp" ? "ramp-workspace" : undefined}>
        {(needsCell || cellOpened) && <div hidden={tab !== "ramp"}>
          {loadedVisit !== cellEntry.visit && <p className="cell-loading" role="status">Opening the testing and packing workcell…</p>}
          <iframe key={cellEntry.visit} ref={cell} className="ramp-frame" title="Test and pack shift replay"
            style={{visibility: loadedVisit === cellEntry.visit ? "visible" : "hidden"}} onLoad={() => setLoadedVisit(cellEntry.visit)}
            src={"/ramp-review/index.html?" + cellParams} allowFullScreen />
        </div>}
        <ErrorBoundary key={tab}>
          {tab === "linked" && (loadedVisit === cellEntry.visit
            ? <IntegratedShift cell={cell} openCell={() => setTab("ramp")} />
            : <p role="status">Loading the downstream workcell…</p>)}
          {tab === "home" && <StudioHome go={setTab}/>}
          {tab === "studies" && <StudyLibrary go={setTab}/>}
          {tab === "model" && <ModelTools go={setTab}/>}
          {tab === "floor" && <FloorData windowId={windowId} go={setTab}/>}
          {floorStudy && <FloorStudy key={query.toString()} study={floorStudy} windowId={windowId} query={query} go={setTab}/>}
          {tab === "hall" && <HallPlanning/>}
          {tab === "build" && <BuildLine go={setTab} />}
          {tab === "overview" && <Overview go={setTab} />}
          {tab === "scenarios" && <Scenarios onReplay={() => setTab("factory")} />}
          {tab === "diagnose" && <Diagnose go={setTab} />}
          {tab === "lab" && <ScenarioLab />}
          {tab === "factory" && <Suspense fallback={<p className="muted">Loading the 3D view…</p>}><Factory3D /></Suspense>}
          {tab === "layout" && <LayoutEditor />}
          {tab === "report" && <Report />}
          {tab === "about" && <About />}
        </ErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  const [route,setRoute] = useState(readLocation);
  const [cellEntry, setCellEntry] = useState(() => ({pilot: route.query.get("pilot") ?? "", visit: 0}));
  function sync() {
    const next = readLocation();
    const pilot = next.query.get("pilot");
    if (pilot && next.id === "ramp") setCellEntry(previous => ({pilot, visit: previous.visit + 1}));
    setRoute(next);
  }
  useEffect(() => {
    window.addEventListener("popstate",sync);
    return () => window.removeEventListener("popstate",sync);
  }, []);
  function go(id:string, windowId = "", trial?: URLSearchParams) {
    if (!names.has(id)) return;
    const url = viewLink(id,windowId,trial);
    if (url !== location.pathname + location.search) history.pushState(null,"",url);
    sync();
    window.scrollTo(0,0);
  }
  return (
    <StoreProvider active={isLine(route.id) && route.id !== "model"}>
      <Shell tab={route.id} windowId={route.windowId} query={route.query} cellEntry={cellEntry} setTab={go}/>
    </StoreProvider>
  );
}
