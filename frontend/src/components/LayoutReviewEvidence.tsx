import { useEffect, useRef, useState } from "react";
import type { Project, Action, CI } from "../types";
import { type ValidateResult } from "../services/api";
import { downloadText } from "../services/download";
import { readOperations, readStream, type LayoutReview, type RecordedStream, type Stream } from "../services/layoutReview";
import { Section, num, pct, usd } from "./common";
import ValueStreamMap from "./ValueStreamMap";

const example = "/examples/mes-operation-history.csv";
const measures = [
  ["good_units", "Good units per shift", 1],
  ["flow_time_mean", "Mean flow time (min)", 2],
  ["wip_avg", "Average work in process (parts)", 2],
  ["handler_distance_per_unit_m", "Handler travel (m/good unit)", 2],
  ["handler_utilization", "Handler utilization (fraction)", 3],
] as const;

function difference(value: CI | undefined, digits: number) {
  if (value?.mean == null) return "n/a";
  return `${num(value.mean, digits)} (${num(value.lo, digits)} to ${num(value.hi, digits)})`;
}

export default function LayoutReviewEvidence({ project, seed, action, review, check, referenceRoutes }: {
  project: Project; seed: number; action: Action; review: LayoutReview | null; check: ValidateResult | null;
  referenceRoutes: ValidateResult["routes"] | null;
}) {
  const [team, setTeam] = useState("");
  const [revision, setRevision] = useState("");
  const [notes, setNotes] = useState("");
  const [noteFor, setNoteFor] = useState("");
  const layoutKey = JSON.stringify(action);
  const currentNotes = noteFor === layoutKey ? notes : "";
  const [sourceKind, setSourceKind] = useState("Synthetic");
  const [recorded, setRecorded] = useState<{ stream: RecordedStream; label: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const [today, setToday] = useState<Stream | null>(null);
  const [shown, setShown] = useState("");
  useEffect(() => {
    let active = true;
    readStream(project, seed).then(s => {if (active) setToday(s);}).catch(e => {if (active) setError((e as Error).message);});
    return () => {active = false;};
  }, [project, seed]);
  const reference = review?.actions.find(a => a.id === "reference");
  const trial = review?.actions.find(a => a.id === "proposal");
  const sources: {name: string; stream: Stream}[] = [];
  if (reference && trial) sources.push({name: "Current", stream: reference.stream}, {name: "Proposed", stream: trial.stream});
  else if (today) sources.push({name: "Current", stream: today});
  if (recorded) sources.push({name: recorded.label, stream: recorded.stream});
  const route = project.factory.stations;
  const mapped = sources.find(s => s.name === shown) ?? sources[0];
  const metricRows = measures.map(([key, label, digits]) =>
    [label, num(reference?.kpis?.[key]?.mean, digits), num(trial?.kpis?.[key]?.mean, digits), difference(trial?.delta?.[key], digits)]);
  const streamRows = route.flatMap((s, i) => {
    const rows = [];
    if (i) rows.push([`${route[i-1].id} → ${s.id} handoff`, ...sources.map(src => num(src.stream.stations[i].handoff_before_min, 2))]);
    rows.push([`${s.id} · ${s.name}`, ...sources.map(src => num(src.stream.stations[i].operation_min, 2))]);
    return rows;
  });
  streamRows.push(["First start to final completion", ...sources.map(src => num(src.stream.lead_min, 2))]);
  const split = [["processing","Active processing"],["stopped","Interrupted during operation"],
    ["transfer","In transfer"],["waiting","Other handoff time (queues, blocking, pickup)"]] as const;
  const splitRows = split.map(([key,label]) => [label, num(reference?.stream.breakdown?.[key],2), num(trial?.stream.breakdown?.[key],2)]);
  const table = (headers: string[], rows: string[][]) => <div className="table-wrap"><table>
    <thead><tr>{headers.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody></table></div>;
  const streamHeaders = ["Operation or handoff (min/part)", ...sources.map(s => s.name)];
  const metricHeaders = ["Measure", "Current", "Proposed", "Paired change (95% interval)"];
  const demand = project.factory.demand_units_per_shift;
  const service = `Demand is ${demand} units per shift. Shifts meeting demand: current ${pct(reference?.kpis?.share_meeting_demand)}, proposed ${pct(trial?.kpis?.share_meeting_demand)}.`;
  const method = "Operation elapsed time includes stops during service. Handoffs include blocking, queues and transport. Times cover one pass from the first operation start to final completion.";
  const cohort = sources.map(({name, stream}) => `${name}: ${stream.complete} complete parts`).join(" · ");
  const importSummary = recorded && `${recorded.stream.work_orders} work orders, ${recorded.stream.incomplete} incomplete part histories excluded, ${recorded.stream.duplicates} identical rows ignored.`;

  async function importHistory(selected?: File) {
    setError(""); setRecorded(null); setImporting(true);
    try {
      let content: string;
      if (selected) {
        if (selected.size > 8_000_000) throw Error("Select a CSV under 8 MB.");
        content = await selected.text();
      } else {
        const response = await fetch(example);
        if (!response.ok) throw Error("Could not read the example operation history.");
        content = await response.text();
      }
      const stream = await readOperations(project, content);
      const label = selected ? `${sourceKind} · ${selected.name}` : "Synthetic MES example";
      setRecorded({stream, label});
      setShown(label);
    } catch (e) { setError((e as Error).message); } finally { setImporting(false); }
  }

  function exportRecord() {
    if (!check) return;
    const routes = Object.entries(check.routes).map(([id, r]) =>
      `${r.from} → ${r.to}: ${num(referenceRoutes?.[id]?.length_m, 2)} → ${num(r.length_m, 2)} m`);
    const lines = ["FactoryFlow layout review", project.factory.meta.name, action.name,
      `Design team: ${team || "Unassigned"} | Drawing revision: ${revision || "Unspecified"}`,
      `Project provenance: ${project.provenance}`, `Relocation CAPEX assumption: ${usd(action.capex_usd)}`,
      `Floor envelope: ${project.factory.layout.width_m} × ${project.factory.layout.depth_m} m. Modeled clearance: ${project.factory.layout.clearance_m} m.`,
      check.layout_feasible ? "Modeled geometry checks passed." : "Revise geometry before simulation.",
      ...check.layout_issues.map(i => i.message), ...routes, "",
      ...(review ? [`Simulation: ${review.replications} paired shifts, seed ${review.seed}, model fingerprint ${review.project_hash}.`,
        service, metricHeaders.join(" | "), ...metricRows.map(r => r.join(" | ")), ""] : ["Simulation pending.", ""]),
      ...(sources.length ? ["Value stream", method, ...(reference || today ? ["Simulated timings use replication 0."] : []),
        cohort, ...(importSummary ? [importSummary] : []), streamHeaders.join(" | "), ...streamRows.map(r => r.join(" | ")), ""] : []),
      ...(review ? ["Simulated minutes per finished part | Current | Proposed", ...splitRows.map(r => r.join(" | ")), ""] : []),
      "Design decision and open actions", currentNotes || "Awaiting team review."];
    downloadText("factoryflow-layout-review.txt", lines.join("\n"), "text/plain");
  }

  return <>
    {review && <Section title="Layout decision">
      <p>{service} Both layouts use the same {review.replications} shift seeds.</p>
      {table(metricHeaders, metricRows)}
      <p className="muted small">The interval describes the mean proposed-minus-current change across simulated shifts.</p>
    </Section>}
    <Section title="Value stream">
      {mapped && <>
        {sources.length > 1 && <div className="controls"><label className="field">Map<select value={mapped.name} onChange={e => setShown(e.target.value)}>
          {sources.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}</select></label></div>}
        <ValueStreamMap factory={project.factory} stream={mapped.stream} title={`${mapped.name}${mapped.stream === recorded?.stream ? "" : " state"} · ${project.factory.meta.name}`}/></>}
      <p>{method}</p>
      {review && table(["Simulated minutes per finished part", "Current", "Proposed"], splitRows)}
      <details><summary>Import MES operation history</summary>
        <p>Export one row per completed operation, with work order, part ID, active station ID, start and completion. Use timestamps with UTC offsets. Align breaks and shift boundaries before comparing recorded and modeled minutes.</p>
        <div className="controls"><label className="field">File provenance<select value={sourceKind} disabled={importing} onChange={e => setSourceKind(e.target.value)}>
          <option>Synthetic</option><option>Plant export</option></select></label>
          <button disabled={importing} onClick={() => file.current?.click()}>Import operation CSV</button>
          <button disabled={importing} onClick={() => void importHistory()}>Load synthetic MES example</button>
          <a href={example} download>Example CSV</a></div>
        <input ref={file} hidden type="file" accept=".csv,text/csv" onChange={e => {const f = e.target.files?.[0]; e.target.value = ""; if (f) void importHistory(f);}} />
      </details>
      {error && <p role="alert" className="error">{error}</p>}
      {sources.length > 0 && <><p>{cohort}. {importSummary}</p>
        {<p className="muted small">The simulated map follows parts finished in the first shift, including their earlier operations during warm-up.</p>}
        {table(streamHeaders, streamRows)}</>}
    </Section>
    <Section title="Design team review">
      <div className="controls"><label className="field">Design team<input value={team} onChange={e => setTeam(e.target.value)}/></label>
        <label className="field">Drawing revision<input value={revision} onChange={e => setRevision(e.target.value)}/></label></div>
      <label className="field">Decision, open issue and owner<textarea rows={3} value={currentNotes} onChange={e => {setNoteFor(layoutKey); setNotes(e.target.value);}}
        placeholder="Describe the change to trial or revise, the evidence, and who will check it on the floor." /></label>
      <button disabled={!check || importing} onClick={exportRecord}>Download review record</button>
    </Section>
  </>;
}
