import { useState } from "react";
import type { RefObject } from "react";
import { useStore } from "../app/state";
import RecordedShiftPanel from "../components/RecordedShiftPanel";
import { fetchBay04Handoffs, type Handoffs } from "../services/api";
import { compareHandoffs, disposition, type CellComparison } from "../services/bay04";
import type { Project } from "../types";

export default function IntegratedShift({ cell, openCell }: {
  cell: RefObject<HTMLIFrameElement | null>; openCell: () => void;
}) {
  const { project, seed } = useStore();
  const [mode, setMode] = useState<"scenario" | "recorded">("scenario");
  const [replication, setReplication] = useState(0);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [saved, setResult] = useState<{project: Project; feed: Handoffs; cell: CellComparison} | null>(null);
  const result = saved?.project === project && saved?.feed.seed === seed ? saved : null;

  async function run() {
    if (!project) return;
    setError(""); setResult(null); setWorking(true);
    try {
      const feed = await fetchBay04Handoffs(project, seed, replication);
      setResult({project, feed, cell:compareHandoffs(cell.current, feed)});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return <section className="card">
    <h1>Integrated actuator shift</h1>
    <p>Follow each actuator through assembly and fastening (S1–S4), then into Bay 04, the example testing and packing workcell (S5–S6).</p>
    <div className="btns" role="group" aria-label="Handoff source">
      <button aria-pressed={mode === "scenario"} onClick={() => setMode("scenario")}>Synthetic line scenario</button>
      <button aria-pressed={mode === "recorded"} onClick={() => setMode("recorded")}>Recorded shift events</button>
      <button onClick={openCell}>Choose Bay 04 pilot and trial</button>
    </div>
    {mode === "recorded" ? <RecordedShiftPanel seed={seed} compare={feed => compareHandoffs(cell.current, feed)} /> : <>
    <p className="muted">This synthetic layout starts empty. Parts leaving S4 enter unlimited staging immediately.
      Bay 04 uses the active line’s shift length and the applied pilot’s labor, batch, yield and shipping settings.
      Downstream queues do not block S4 in this experiment.</p>
    <p><label>Shift replication <input type="number" min={0} max={100000} step={1} value={Number.isFinite(replication) ? replication : ""}
      disabled={working} onChange={event => {setReplication(event.target.valueAsNumber);setResult(null);}} /></label>
      {" "}<button className="primary" disabled={!project || working || !Number.isInteger(replication) || replication < 0 || replication > 100000}
        onClick={run}>{working ? "Running shift…" : "Run integrated shift"}</button></p>
    {error && <p role="alert" className="error">{error}</p>}
    {result && <>
      <h2>Parts at the shipping cutoff</h2>
      <p>{result.feed.factory} · {result.cell.pilot} · {result.feed.minutes} working minutes · seed {result.feed.seed}, replication {result.feed.replication}</p>
      {result.cell.trial.constraints.length > 0 && <p>Trial feasibility limits · {result.cell.trial.constraints.join(", ")}</p>}
      <table><thead><tr><th>Operating plan</th><th>Received from S4</th><th>Shipped good</th><th>Rejected</th><th>In cell at cutoff</th></tr></thead>
        <tbody>{[result.cell.baseline, result.cell.trial].map((mode, i) => <tr key={i}>
          <td>{i === 0 ? "Baseline" : "Trial"} · {mode.plan}</td><td>{result.feed.arrivals.length}</td>
          <td>{mode.shipped}</td><td>{mode.rejected}</td><td>{mode.remaining}</td></tr>)}</tbody></table>
      <details><summary>Trace individual actuators</summary>
        <table><thead><tr><th>Part ID</th><th>S4 handoff</th><th>Baseline</th><th>Trial</th></tr></thead>
          <tbody>{result.cell.baseline.ledger.map((row, i) => <tr key={row.partId}>
            <td>{row.partId}</td><td>{row.arrival.toFixed(2)} min</td><td>{disposition(row)}</td>
            <td>{disposition(result.cell.trial.ledger[i])}</td></tr>)}</tbody></table>
      </details>
    </>}
    </>}
  </section>;
}
