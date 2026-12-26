import { useRef, useState } from "react";
import { floorStudyNames, type Navigate } from "../app/studioRoute";
import "./studio-start.css";

const tour = import.meta.env.MODE === "portfolio" ? "../" : "/factoryflow-v1/";
const filmUrl = tour + "assets/studio-film.mp4";
const captionsUrl = tour + "assets/studio-film.vtt";
const posterUrl = tour + "assets/assembly-line.webp";

export const studyCards = [
  { id: "queue", name: "Forming-line queue", question: "Would a second press clear the queue before cutoff?", image: "forming-press", type: "Capacity" },
  { id: "repair", name: "Conveyor repair", question: "How many minutes could shorter repairs recover?", image: "conveyor", type: "Maintenance" },
  { id: "ramp", name: "Test and pack shift replay", question: "Why did a shift miss its shipping target?", image: "test-pack", type: "Shift performance" },
  { id: "hall", name: "Brownfield hall planning", question: "Where can a new line fit while existing departments stay available?", image: "forming-press", type: "Factory planning" },
];
export const lineTools = [
  ["overview", "Line overview", "Review the active line and its operating targets."],
  ["build", "Build line", "Set the stations, buffers, shifts, and staffing."],
  ["layout", "Layout & flow", "Move equipment, compare the change, and see where part lead time goes."],
  ["scenarios", "Management cases", "Compare current demand, growth, and a tester outage."],
  ["lab", "Compare improvements", "Run paired trials and compare service, cost, and return."],
  ["diagnose", "Diagnose constraints", "Inspect station loads, queues, and blocked time."],
  ["factory", "3D line replay", "Trace parts and equipment through a simulated shift."],
  ["report", "Engineering report", "Generate and export the evidence for a decision."],
  ["about", "Methods & assumptions", "Review model scope, data sources, and verification."],
];

function StudyCards({ go }: { go: Navigate }) {
  return <div className="studio-cards">{studyCards.map(s =>
    <button className="study-card" key={s.id} onClick={() => go(s.id, "", s.id === "ramp" ? new URLSearchParams({pilot:"labor"}) : undefined)}>
      <img src={`${import.meta.env.BASE_URL}studio-images/${s.image}.webp`} alt="" />
      <span className="study-body"><small>{s.type}</small><strong>{s.name}</strong><span>{s.question}</span><b aria-hidden="true">↗</b></span>
    </button>)}</div>;
}

function lastStudy() {
  try {
    const params = new URLSearchParams(sessionStorage.getItem("factoryflow.last-study") ?? "");
    const card = studyCards.find(s => s.id === params.get("view"));
    if (!card) return null;
    const windowId = params.get("window") ?? "";
    const name = windowId && (card.id === "repair" || card.id === "queue") ? floorStudyNames[card.id] : card.name;
    return {view: card.id, windowId, params, name};
  } catch { return null; }
}

export function StudioHome({ go }: { go: Navigate }) {
  const film = useRef<HTMLVideoElement>(null);
  const [watching, setWatching] = useState(false);
  const [error, setError] = useState(false);
  const resume = lastStudy();
  function watch() {
    setWatching(true);
    film.current?.play().catch(() => film.current?.focus());
  }
  return <div className="studio-start">
    <section className="studio-hero">
      <div className="hero-copy"><h1>Where does your line lose time?</h1>
        <p>Replay a shift, see where parts wait, and test a change before you take it to the floor.</p>
        <div className="start-actions"><button className="start-primary" onClick={() => go("studies")}>Try a demo <span aria-hidden="true">→</span></button>
          <button onClick={() => go("floor")}>Connect plant data</button></div>
      </div>
      <div className="studio-film">
        <video ref={film} controls={watching} playsInline preload="none" poster={posterUrl}
          aria-label="FactoryFlow studio introduction" onPlay={() => setWatching(true)} onError={() => setError(true)}>
          <source src={filmUrl} type="video/mp4" />
          <track kind="captions" srcLang="en" label="English" src={captionsUrl} />
        </video>
        {!watching && <button className="film-cover" onClick={watch}><span className="film-play" aria-hidden="true">▶</span><span>Watch the studio in action <small>3 min · CC</small></span></button>}
        {error && <a className="film-fallback" href={filmUrl}>Open the introduction film</a>}
      </div>
    </section>
    {resume && <div className="resume-study"><button onClick={() => go(resume.view, resume.windowId, resume.params)}>Resume last study →</button>
      <span>{resume.name}{resume.windowId && " · " + resume.windowId}{resume.params.has("run") && " · Results"}</span></div>}
    <section className="studio-block"><div className="studio-section-head"><h2>Demo studies</h2><span>Synthetic plant data</span></div><StudyCards go={go}/></section>
    <div className="studio-model-entry"><div><h2>Working on a line design?</h2><p>Build the process, size buffers, and compare equipment or staffing changes.</p></div><button onClick={() => go("model")}>Open line modeling →</button></div>
  </div>;
}

export function StudyLibrary({ go }: { go: Navigate }) {
  return <div className="studio-start"><header className="studio-page-title"><h1>Studies</h1>
    <p>Answer one production question with a baseline, a trial, and a result. Choose a synthetic example or start with a shift from your plant.</p>
    <button onClick={() => go("floor")}>Select plant data</button></header>
    <StudyCards go={go}/>
    <div className="studio-model-entry"><div><h2>Assembly line through test and pack</h2><p>Follow upstream handoffs into a downstream workcell and compare shipments at cutoff.</p></div><button onClick={() => go("linked")}>Open integrated shift →</button></div></div>;
}

export function ModelTools({ go }: { go: Navigate }) {
  return <div className="studio-start"><header className="studio-page-title"><h1>Line modeling</h1><p>Define how the line works, then test changes to its stations, material flow, and staffing.</p></header>
    <div className="line-tools">{lineTools.map(([id,name,description]) => <button key={id} onClick={() => go(id)}><strong>{name}</strong><span>{description}</span></button>)}</div></div>;
}
