import { useEffect, useMemo, useRef, useState } from "react";
import { floorStudyNames, type Navigate } from "../app/studioRoute";
import { Kpi } from "../components/common";
import {
  getStudyWindow, listFloorWindows, receiveFloorCsv, receiveFloorJson, runFloorScenario,
  type Binding, type FloorDetail, type FloorResult, type FloorWindow, type ScenarioSettings, type SignalKind,
} from "../services/floorData";
import { studyCards } from "./StudioStart";

type StudyKind = keyof typeof floorStudyNames;
const sample = "/examples/floor-observations.json";
const names: Record<SignalKind, string> = {
  part_arrival: "Part arrivals", cycle_duration: "Cycle durations", machine_state: "Machine states",
};
const number = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });
const stamp = (iso: string) => iso.replace("T", " ").replace(/(?:\.0+)?(?:\+00:00|Z)$/, "");

interface SignalStream extends Binding { key: string; kind: SignalKind; count: number }
function groupStreams(events: FloorDetail["events"]) {
  const streams = new Map<string, SignalStream>();
  for (const {source, asset_id, kind} of events) {
    const key = JSON.stringify([source, asset_id, kind]);
    const prior = streams.get(key);
    if (prior) prior.count++;
    else streams.set(key, {key, source, asset_id, kind, count: 1});
  }
  return [...streams.values()];
}

function useWindow(id: string) {
  const [data, setData] = useState<FloorDetail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    getStudyWindow(id).then(value => { if (active) setData(value); }, e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [id]);
  return { data, error };
}

function WindowInfo({ data, streams }: { data: FloorDetail; streams: SignalStream[] }) {
  const [limit, setLimit] = useState(50);
  return <div className="floor-window">
    <p><strong>{data.window_id}</strong> · {data.source_kind === "synthetic" ? "Synthetic data" : "Plant data (source-declared)"} · {data.complete ? "Sealed" : "Open"}</p>
    <p>{stamp(data.start)} to {stamp(data.end)} UTC</p>
    <div className="table-wrap"><table aria-label="Available streams"><thead><tr><th>Asset</th><th>Source</th><th>Signal</th><th>Readings</th></tr></thead>
      <tbody>{streams.map(s => <tr key={s.key}><td>{s.asset_id}</td><td>{s.source}</td><td>{names[s.kind]}</td><td>{s.count}</td></tr>)}</tbody>
    </table></div>
    <details><summary>Inspect {data.events.length} readings</summary><div className="table-wrap"><table aria-label="Floor observations">
      <thead><tr><th>Time (UTC)</th><th>Asset / source</th><th>Event ID</th><th>Signal</th><th>Value</th></tr></thead><tbody>
        {data.events.slice(0, limit).map(e => <tr key={JSON.stringify([e.source, e.event_id])}><td>{stamp(e.timestamp)}</td><td>{e.asset_id} · {e.source}</td>
          <td>{e.event_id}</td><td>{names[e.kind]}</td><td>{e.kind === "part_arrival" ? e.part_id : e.kind === "machine_state" ? e.state : e.value + " " + e.unit}</td></tr>)}
      </tbody></table></div>{data.events.length > limit && <button onClick={() => setLimit(limit + 50)}>Show more readings</button>}</details>
  </div>;
}

function StreamSelect({ label, options, selected, onChange }: {
  label: string; options: SignalStream[]; selected: string; onChange: (key: string) => void;
}) {
  return <label className="field">{label}<select required value={selected} onChange={e => onChange(e.target.value)}>
    {!options.some(o => o.key === selected) && <option value="">Select a signal</option>}
    {options.map(o => <option key={o.key} value={o.key}>{o.asset_id} · {o.source}</option>)}
  </select></label>;
}

function Results({ result }: { result: FloorResult }) {
  if (result.scenario === "repair") return <section aria-label="Repair results">
    <h2>Downtime in this window</h2>
    <p>With repairs {number(result.reduction_pct)}% shorter, this asset could recover <strong>{number(result.recovered_minutes)} minutes</strong> of availability in this window.</p>
    <div className="kpis">
      <Kpi label="Recorded fault time" value={number(result.fault_minutes) + " min"} />
      <Kpi label="Trial fault time" value={number(result.trial_fault_minutes) + " min"} />
      <Kpi label="Potential time recovered" value={number(result.recovered_minutes) + " min"} />
    </div>
    <p>{result.transitions} state readings · {number(result.running_minutes)} min running · {number(result.idle_minutes)} min idle
      {" · "}{number(result.unknown_minutes)} min unknown before the first reading. Extra shipments depend on the rest of the line.</p>
  </section>;
  return <section aria-label="Queue results"><h2>Modeled flow at cutoff</h2>
    <p>By cutoff, one machine completes <strong>{result.baseline.completed}</strong> of {result.arrivals} parts.
      The trial completes <strong>{result.trial.completed}</strong>. Total time parts spend waiting goes from {number(result.baseline.queue_part_minutes)} to {number(result.trial.queue_part_minutes)} part-minutes.</p>
    <div className="table-wrap"><table aria-label="Queue comparison"><thead><tr><th>Configuration</th><th>Completed</th>
      <th>In service</th><th>Waiting at cutoff</th><th>Peak queue</th><th>Total wait (part-min)</th></tr></thead>
      <tbody>{[result.baseline, result.trial].map((row, i) => <tr key={i}><td>{i === 0 ? "Baseline" : "Trial"} · {row.servers} {row.servers === 1 ? "machine" : "machines"}</td>
        <td>{row.completed}</td><td>{row.in_process}</td><td>{row.waiting}</td><td>{row.peak_waiting}</td><td>{number(row.queue_part_minutes)}</td></tr>)}</tbody>
    </table></div>
    <p>{result.arrivals} scanned arrivals · median cycle of {number(result.cycle_seconds)} seconds from {result.cycle_samples} measurements.</p>
  </section>;
}

type StudyProps = { study: StudyKind; windowId: string; query: URLSearchParams; go: Navigate };
function Trial({ data, study, windowId, query, go }: StudyProps & { data: FloorDetail }) {
  const streams = useMemo(() => groupStreams(data.events), [data]);
  const arrivals = streams.filter(s => s.kind === "part_arrival");
  const cycles = streams.filter(s => s.kind === "cycle_duration");
  const states = streams.filter(s => s.kind === "machine_state");
  const [feed, setFeed] = useState(query.get("feed") ?? arrivals[0]?.key ?? "");
  const [cycle, setCycle] = useState(query.get("cycle") ?? cycles[0]?.key ?? "");
  const [state, setState] = useState(query.get("state") ?? states[0]?.key ?? "");
  const [trial, setTrial] = useState(query.get("trial") ?? (study === "queue" ? "2" : "50"));
  const [result, setResult] = useState<FloorResult | null>(null);
  const [error, setError] = useState("");
  const running = query.get("run") === "1";
  const settings = useMemo((): ScenarioSettings | null => {
    function binding(key: string, kind: SignalKind) {
      const stream = streams.find(s => s.key === key && s.kind === kind);
      return stream && {source: stream.source, asset_id: stream.asset_id};
    }
    const value = Number(trial);
    if (!trial.trim() || !Number.isFinite(value)) return null;
    if (study === "queue") {
      const arrivals = binding(feed, "part_arrival"), cycles = binding(cycle, "cycle_duration");
      return arrivals && cycles && Number.isInteger(value) && value >= 1 && value <= 16
        ? {scenario: study, arrivals, cycles, trial_servers: value} : null;
    }
    const states = binding(state, "machine_state");
    return states && value >= 0 && value <= 100 ? {scenario: study, states, reduction_pct: value} : null;
  }, [study, streams, feed, cycle, state, trial]);
  useEffect(() => {
    if (!running || !settings || !data.complete) return;
    let active = true;
    runFloorScenario(windowId, settings).then(r => { if (active) setResult(r); }, e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [running, settings, data.complete, windowId]);
  function showTrial(run: boolean) {
    const params = new URLSearchParams({trial});
    if (study === "queue") { params.set("feed", feed); params.set("cycle", cycle); }
    else params.set("state", state);
    if (run) params.set("run", "1");
    go(study, windowId, params);
  }
  return <>
    <section className="card">
      {running ? <>
        {result ? <Results result={result}/> : error ? <p role="alert" className="error">{error}</p>
          : settings && data.complete ? <p role="status">Calculating the comparison…</p> : <p role="alert">Check the selected signals, trial value and window status.</p>}
        {settings && <p className="muted">{settings.scenario === "queue" ? settings.arrivals.asset_id + " → " + settings.cycles.asset_id : settings.states.asset_id} · {data.window_id}</p>}
        <button onClick={() => showTrial(false)}>Change trial</button>
      </> : <form onSubmit={e => { e.preventDefault(); showTrial(true); }}>
        <h2>Set up the trial</h2>
        <div className="fields">{study === "queue" ? <>
          <StreamSelect label="Infeed arrivals" options={arrivals} selected={feed} onChange={setFeed} />
          <StreamSelect label="Processing cycles" options={cycles} selected={cycle} onChange={setCycle} />
          <label className="field">Trial machines<input type="number" required min="1" max="16" step="1" value={trial} onChange={e => setTrial(e.target.value)} /></label>
        </> : <>
          <StreamSelect label="Equipment state" options={states} selected={state} onChange={setState} />
          <label className="field">Shorter repairs (%)<input type="number" required min="0" max="100" step="any" value={trial} onChange={e => setTrial(e.target.value)} /></label>
        </>}</div>
        <p>{study === "queue"
          ? "Replay the same arrivals through one machine and the trial count. Machines start empty, stay available and use the median measured cycle. Parts enter in arrival order with unlimited staging."
          : "Each equipment state lasts until the next reading or cutoff. The trial shortens the time spent faulted by the percentage you enter."}</p>
        {!data.complete && <p>This window is open. Seal it after all sources have delivered their events to run a study.</p>}
        {!settings && <p>Choose matching signals and a valid trial value to run the comparison.</p>}
        <button className="primary" disabled={!settings || !data.complete}>Run scenario</button>
      </form>}
    </section>
    <details className="card"><summary>Source window and readings</summary><WindowInfo data={data} streams={streams}/></details>
    {import.meta.env.MODE === "portfolio" && <p className="muted">{study === "queue"
      ? "This demo displays the local simulation engine’s result for each of the 16 press counts."
      : "The browser applies your repair assumption to the fault time recorded in this synthetic window."}</p>}
    <div><button onClick={() => go("floor", windowId)}>{windowId ? "Back to plant data" : "Use plant data for a study"}</button></div>
  </>;
}

export function FloorStudy(props: StudyProps) {
  const { study, windowId } = props;
  const { data, error } = useWindow(windowId);
  const demo = studyCards.find(card => card.id === study)!;
  return <div className="page floor-data"><header className="studio-page-title">
    <h1>{windowId ? floorStudyNames[study] : demo.name}</h1>
    <p>{windowId ? study === "queue" ? "Compare machine capacity using the arrivals and cycles from your selected window." : "Estimate how much equipment time shorter repairs could recover." : demo.question}</p>
    {data && <span>{windowId ? data.window_id : "Synthetic demo"} · {number((Date.parse(data.end) - Date.parse(data.start)) / 60000)}-minute window</span>}
  </header>{error ? <p role="alert">{error}</p> : data ? <Trial {...props} data={data}/> : <p role="status">Loading the study window…</p>}</div>;
}

function WindowStudies({ id, go }: {id: string; go: Navigate}) {
  const { data, error } = useWindow(id);
  if (!data) return <p role={error ? "alert" : "status"}>{error || "Loading window…"}</p>;
  const streams = groupStreams(data.events);
  const has = (kind: SignalKind) => streams.some(s => s.kind === kind);
  return <section className="card"><h2>Selected window</h2><WindowInfo data={data} streams={streams}/>
    <h3>Start a study with these readings</h3>
    {!data.complete && <p>Send the final batch with <code>complete</code> set to true after all feeds arrive.</p>}
    <div className="window-studies">{(["queue", "repair"] as const).map(kind => {
      const available = kind === "queue" ? has("part_arrival") && has("cycle_duration") : has("machine_state");
      return <div key={kind}><button disabled={!data.complete || !available} onClick={() => go(kind, id)}>{floorStudyNames[kind]}</button>
        <small>{kind === "queue" ? "Requires part arrivals and cycle durations" : "Requires equipment state readings"}</small></div>;
    })}</div>
  </section>;
}

export default function FloorData({ windowId, go }: {windowId: string; go: Navigate}) {
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const [windows, setWindows] = useState<FloorWindow[]>([]);
  const [revision, refresh] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let active = true;
    listFloorWindows().then(rows => { if (active) setWindows(rows); }, e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [revision]);
  async function receive(file: File) {
    setUploading(true); setError(""); setMessage("");
    try {
      const body = await file.text();
      const receipt = file.name.toLowerCase().endsWith(".csv") ? await receiveFloorCsv(body) : await receiveFloorJson(JSON.parse(body));
      if (mounted.current) {
        setMessage(file.name + " · " + receipt.inserted + " new readings · " + receipt.duplicates + " duplicates");
        refresh(n => n + 1);
        go("floor", receipt.window_id);
      }
    } catch (e) { if (mounted.current) setError((e as Error).message); }
    finally { if (mounted.current) setUploading(false); }
  }
  return <div className="page floor-data">
    <header className="studio-page-title"><h1>Plant data</h1><p>Bring in scans, cycle times, and equipment states from a shift. Import a mapped export or send a batch through the API.</p></header>
    <div className="floor-methods"><section className="card"><h2>Import a file</h2>
      <p>Use a CSV or JSON export with the asset, source, event ID, signal type and timestamp for each reading.</p>
      <button className="primary" disabled={uploading} onClick={() => input.current?.click()}>{uploading ? "Importing…" : "Import JSON or CSV"}</button>
      <input type="file" ref={input} aria-label="Plant data file" accept=".csv,.json,text/csv,application/json" hidden onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ""; if (file) void receive(file);
      }} />
      <p><a href={sample} download>Example JSON</a>{" · "}<a href="/examples/floor-press-cycles.csv" download>Example CSV</a></p>
    </section><section className="card"><h2>Send data via API</h2>
      <p>Send batches from your plant’s export process. Use a shared window ID and timestamps with a UTC offset.</p>
      <details><summary>View batch endpoints</summary><p>JSON · <code>POST /api/floor/windows</code></p>
        <p>CSV · <code>POST /api/floor/windows/csv</code></p><p>Send the final batch with <code>complete</code> set to true once all feeds arrive. Identical deliveries can be retried.</p></details>
    </section></div>
    {message && <p role="status">{message}</p>}{error && <p role="alert" className="error">{error}</p>}
    <section className="card"><h2>Reopen a window</h2><div className="controls"><label className="field">Stored window<select value={windowId} disabled={uploading} onChange={e => { setMessage(""); go("floor", e.target.value); }}>
      <option value="">Select a window</option>{windowId && !windows.some(w => w.window_id === windowId) && <option value={windowId}>{windowId}</option>}
      {windows.map(w => <option key={w.window_id} value={w.window_id}>{w.window_id} · {w.source_kind} · {w.complete ? "sealed" : "open"}</option>)}</select></label>
      <button onClick={() => { setError(""); refresh(n => n + 1); }}>Reload windows</button></div></section>
    {windowId && <WindowStudies key={windowId + ":" + revision} id={windowId} go={go}/>}
  </div>;
}
