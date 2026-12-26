import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { viewLink, type Navigate } from "../app/studioRoute";
import { FloorStudy } from "../pages/FloorData";
import { StudioHome, StudyLibrary, ModelTools, studyCards, lineTools } from "../pages/StudioStart";
import { ErrorBoundary } from "../components/common";
import "../styles.css";

const destinations = [["home", "Home"], ["floor", "Plant data"], ["studies", "Studies"], ["model", "Line modeling"]];
const names = new Map([...destinations, ...studyCards.map(s => [s.id, s.name]), ...lineTools.map(([id, name]) => [id, name]), ["linked", "Integrated shift"]].map(([id, name]) => [id, name]));
const setup = "https://github.com/Dark-Matter98/factoryflow-twin#run-the-full-studio";
const go: Navigate = (id, windowId, trial) => location.assign(viewLink(id, windowId, trial));

function FullStudio({view}: {view: string}) {
  const plant = view === "floor";
  const tool = lineTools.find(([id]) => id === view);
  return <div className="studio-start"><header className="studio-page-title">
    <h1>{plant ? "Plant data" : names.get(view)}</h1>
    <p>{plant ? "Run FactoryFlow on your computer to import a CSV or JSON export, receive batches through the API, and reopen a saved shift." :
      view === "linked" ? "In the local studio, follow each actuator from upstream assembly into test and pack, then compare shipments at cutoff." :
      view === "hall" ? "In the local studio, search machine layouts that free floor space for a new line, then compare cost, forklift travel and access." :
      tool?.[2] + " This tool runs in the local line model."}</p>
    <a href={setup}>Run the full studio →</a>
  </header>{plant && <section className="card"><h2>Try a shift with synthetic data</h2>
    <p>Explore six infeed scans, three press cycles, and four conveyor state readings in a 20-minute window.</p>
    <a href={viewLink("queue")}>Open forming-line queue</a>{" · "}<a href={viewLink("repair")}>Open conveyor repair</a></section>}
  <a href="../index.html#workflows">Explore the illustrated workflow guide</a></div>;
}

function PortfolioStudio() {
  const query = new URLSearchParams(location.search);
  const requested = query.get("view") ?? (query.has("pilot") ? "ramp" : "home");
  const tab = query.has("window") ? "floor" : names.has(requested) ? requested : "home";
  const floorStudy = tab === "queue" || tab === "repair" ? tab : undefined;
  const study = !!floorStudy || tab === "ramp" || tab === "linked" || tab === "hall";
  const group = study ? "studies" : lineTools.some(([id]) => tab === id) ? "model" : tab;
  useEffect(() => {
    document.title = names.get(tab) + " · FactoryFlow";
    if (floorStudy || tab === "ramp") {
      try { sessionStorage.setItem("factoryflow.last-study", location.search); } catch { /* Storage is optional. */ }
    }
  }, [floorStudy, tab]);
  const cell = useRef<HTMLIFrameElement>(null);
  const [cellReady, setCellReady] = useState(false);
  useEffect(() => {
    if (tab !== "ramp") return;
    function applied(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== cell.current?.contentWindow ||
          event.data !== "factoryflow:applied-pilot") return;
      const url = new URL(location.href);
      url.searchParams.delete("pilot");
      url.searchParams.set("view", "ramp");
      history.replaceState(null, "", url);
      try { sessionStorage.setItem("factoryflow.last-study", url.search); } catch { /* Storage is optional. */ }
    }
    window.addEventListener("message", applied);
    return () => window.removeEventListener("message", applied);
  }, [tab]);
  const pilot = new URLSearchParams({embedded:"1"});
  if (query.has("pilot")) pilot.set("pilot", query.get("pilot")!);
  return <div className="studio-shell"><header className="studio-header">
    <a className="studio-brand" href={viewLink("home")}><i aria-hidden="true"/>FactoryFlow <span>Twin Studio</span></a>
    <nav aria-label="Studio destinations">{destinations.map(([id, label]) =>
      <a key={id} href={viewLink(id)} aria-current={id === group ? "page" : undefined}>{label}</a>)}</nav>
  </header>
  {group !== tab && <nav className="studio-trail" aria-label="Breadcrumb"><a href={viewLink(group)}>Back to {names.get(group)?.toLowerCase()}</a><span aria-hidden="true">/</span><span>{names.get(tab)}</span></nav>}
  <main className={tab === "ramp" ? "ramp-workspace" : undefined}><ErrorBoundary>
    {tab === "home" ? <StudioHome go={go}/> : tab === "studies" ? <StudyLibrary go={go}/> :
      floorStudy ? <FloorStudy study={floorStudy} windowId="" query={query} go={go}/> :
      tab === "ramp" ? <>
        {!cellReady && <p className="cell-loading" role="status">Opening the testing and packing workcell…</p>}
        <iframe ref={cell} className="ramp-frame" title="Test and pack shift replay"
          style={{visibility: cellReady ? "visible" : "hidden"}} onLoad={() => setCellReady(true)}
          src={"../demo/index.html?" + pilot} allowFullScreen/>
      </> :
      tab === "model" ? <ModelTools go={go}/> : <FullStudio view={tab}/>}
  </ErrorBoundary></main>
  <footer className="studio-public-footer"><a href="../index.html">Product guide &amp; visual credits</a><a href={setup}>Source &amp; local setup</a></footer>
  </div>;
}

createRoot(document.getElementById("root")!).render(<PortfolioStudio/>);
