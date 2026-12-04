import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchRecordedShift, getJson, importShiftBatch, listRecordedShifts,
  type Handoffs, type RecordedShift,
} from "../services/api";
import { disposition, type CellComparison, type PartOutcome } from "../services/bay04";
import { Kpi } from "./common";

type ShiftDetail = Awaited<ReturnType<typeof fetchRecordedShift>>;
type Compare = (feed: Handoffs) => CellComparison;
const samplePath = "/examples/bay04-shift.json";

// The API normalizes every timestamp to UTC with six fractional digits.
function elapsed(start: string, stamp: string) {
  const subMillisecond = (iso: string) => Number(iso.slice(23, 26)) / 1000;
  return (Date.parse(stamp) - Date.parse(start) + subMillisecond(stamp) - subMillisecond(start)) / 60000;
}

function utcStamp(stamp: string) {
  return stamp.replace("T", " ").replace("+00:00", "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function modeled(row: PartOutcome, observedMinute?: number) {
  if (row.status !== "shipped" || row.minute === null || observedMinute === undefined) return disposition(row);
  const difference = row.minute - observedMinute;
  return <>{disposition(row)}<br /><small>{Math.abs(difference).toFixed(2)} min {difference < 0 ? "early" : difference > 0 ? "late" : "difference"}</small></>;
}

function ShiftReplay({ shift, seed, compare }: { shift: ShiftDetail; seed: number; compare: Compare }) {
  const [replay, setReplay] = useState<CellComparison | null>(null);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(100);
  const { arrivals, shipments, unmatched } = useMemo(() => {
    const arrivals = shift.events.filter(e => e.event_type === "s4_complete");
    const ids = new Set(arrivals.map(e => e.part_id));
    const shipments = new Map(shift.events.filter(e => e.event_type === "bay04_ship").map(e => [e.part_id, e.timestamp]));
    const unmatched = [...shipments].filter(([id]) => !ids.has(id));
    return { arrivals, shipments, unmatched };
  }, [shift]);
  const minutes = elapsed(shift.start, shift.end);
  const ledgers = useMemo(() => replay && [replay.baseline, replay.trial].map(
    plan => new Map(plan.ledger.map(row => [row.partId, row])),
  ), [replay]);
  function run() {
    setError("");
    try {
      setReplay(compare({
        factory: shift.source, seed, replication: 0, minutes,
        arrivals: arrivals.map(e => ({ part_id: e.part_id, minute: elapsed(shift.start, e.timestamp) })),
      }));
    } catch (e) {
      setReplay(null);
      setError((e as Error).message);
    }
  }
  return <section aria-label="Selected shift">
    <h3>{shift.shift_id} · {shift.complete ? "Completed record" : "Open record"}</h3>
    <p>{shift.source_kind === "synthetic" ? "Synthetic events" : "Plant events (source-declared)"} · {shift.source}<br />
      {utcStamp(shift.start)} to {utcStamp(shift.end)} UTC · {Number(minutes.toFixed(6))} working minutes</p>
    {!shift.complete && <p>Counts are provisional. Import the remaining events and mark the shift complete to enable replay.</p>}
    <div className="kpis">
      <Kpi label="S4 handoffs" value={arrivals.length} />
      <Kpi label="All recorded shipments" value={shipments.size} />
      <Kpi label="Shipments with an S4 handoff" value={shipments.size - unmatched.length} />
      <Kpi label="Shipments without an S4 handoff" value={unmatched.length} />
    </div>
    <h3>Replay the recorded arrivals</h3>
    <p>Baseline and trial start with an empty Bay 04, use unlimited staging and treat the entire production window as working time.
      Both use the same S4 timestamps and sampled cycle times. This retrospective replay uses arrivals already observed.</p>
    <button className="primary" onClick={run} disabled={!shift.complete}>Replay recorded arrivals</button>
    {error && <p role="alert" className="error">{error}</p>}
    {replay && <>
      <h4>Shipment comparison at cutoff</h4>
      <p>Bay 04 timing source · {replay.pilot} · seed {seed}, replication 0</p>
      {replay.trial.constraints.length > 0 && <p>Trial feasibility limits · {replay.trial.constraints.join(", ")}</p>}
      <div className="table-wrap"><table aria-label="Shipment comparison at cutoff">
        <thead><tr><th>Operating plan</th><th>Modeled shipped</th><th>Recorded shipped from these handoffs</th>
          <th>IDs shipped in both</th><th>Modeled rejects</th><th>Modeled in cell</th></tr></thead>
        <tbody>{[replay.baseline, replay.trial].map((plan, i) => <tr key={i}>
          <td>{i === 0 ? "Baseline" : "Trial"} · {plan.plan}</td><td>{plan.shipped}</td><td>{shipments.size - unmatched.length}</td>
          <td>{plan.ledger.filter(row => row.status === "shipped" && shipments.has(row.partId)).length}</td>
          <td>{plan.rejected}</td><td>{plan.remaining}</td></tr>)}</tbody>
      </table></div>
    </>}
    <h4>Parts with an in-window S4 handoff</h4>
    {arrivals.length === 0 ? <p>No S4 completions recorded.</p> : <div className="table-wrap">
      <table aria-label="Handoff reconciliation"><thead><tr><th>Part ID</th><th>S4 completion (UTC)</th><th>Recorded shipment (UTC)</th>
        {replay && <><th>Baseline from shift start</th><th>Trial from shift start</th></>}</tr></thead>
        <tbody>{arrivals.slice(0, limit).map(event => {
          const id = event.part_id;
          const shipped = shipments.get(id);
          const observedMinute = shipped === undefined ? undefined : elapsed(shift.start, shipped);
          return <tr key={id}><td>{id}</td><td>{utcStamp(event.timestamp)}<br /><small>{elapsed(shift.start, event.timestamp).toFixed(2)} min</small></td>
            <td>{shipped ? <>{utcStamp(shipped)}<br /><small>{observedMinute!.toFixed(2)} min</small></> : "No shipment recorded"}</td>
            {ledgers?.map((ledger, i) => <td key={i}>{modeled(ledger.get(id)!, observedMinute)}</td>)}</tr>;
        })}</tbody>
      </table></div>}
    {unmatched.length > 0 && <>
      <h4>Shipments without an in-window S4 handoff</h4>
      <p>These IDs may reflect carry-in or a missing handoff. They count toward total shipments and are excluded from the empty-start replay.</p>
      <div className="table-wrap"><table aria-label="Unmatched shipments">
        <thead><tr><th>Part ID</th><th>Recorded shipment (UTC)</th></tr></thead>
        <tbody>{unmatched.slice(0, limit).map(([id, stamp]) => <tr key={id}><td>{id}</td><td>{utcStamp(stamp)}</td></tr>)}</tbody>
      </table></div>
    </>}
    {Math.max(arrivals.length, unmatched.length) > limit && <button onClick={() => setLimit(limit + 100)}>Show more parts</button>}
  </section>;
}

export default function RecordedShiftPanel({ seed, compare }: { seed: number; compare: Compare }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [list, setList] = useState<RecordedShift[]>([]);
  const [selected, setSelected] = useState("");
  const [record, setRecord] = useState<ShiftDetail | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    listRecordedShifts().then(rows => { if (active) setList(rows); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function load(id: string, refreshList: boolean) {
    setRecord(null);
    setSelected(id);
    if (refreshList) setList(await listRecordedShifts());
    if (id) setRecord(await fetchRecordedShift(id));
  }

  async function act(operation: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    setError("");
    try { await operation(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function ingest(batch: unknown) {
    const receipt = await importShiftBatch(batch);
    setNotice(`${receipt.shift_id} · ${receipt.inserted} new events · ${receipt.duplicates} duplicates`);
    await load(receipt.shift_id, true);
  }

  return <section className="recorded-shifts" aria-label="Recorded shift events">
    <h2>Factory event receiver</h2>
    <p>Import S4 completions and Bay 04 good shipments from a JSON export, or open a shift already received by the local studio.</p>
    <div className="btns">
      <button disabled={busy} onClick={() => fileInput.current?.click()}>Import JSON batch</button>
      <input ref={fileInput} type="file" aria-label="Event batch file" accept=".json,application/json" hidden onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void act(async () => ingest(JSON.parse(await file.text())));
      }} />
      <button disabled={busy} onClick={() => act(async () => ingest(await getJson<unknown>(samplePath)))}>Load synthetic sample</button>
    </div>
    <div className="controls">
      <label className="field">Stored shift
        <select disabled={busy || !list.length} value={selected} onChange={e => act(() => load(e.target.value, false))}>
          <option value="">{list.length ? "Select a shift" : "No shifts loaded"}</option>
          {list.map(s => <option key={s.shift_id} value={s.shift_id}>{s.shift_id} · {s.source_kind} · {s.complete ? "completed" : "open"}</option>)}
        </select>
      </label>
      <button disabled={busy} onClick={() => act(() => load(selected, true))}>Reload shifts</button>
    </div>
    <details><summary>Connect a shift export</summary>
      <p>Send batches to <code>POST /api/bay04/shifts</code> or import the same JSON file here.
        Keep the shift ID, source, source kind and production window fixed across batches. Include a UTC offset on every timestamp.
        Use one part ID across both event types. Set <code>complete</code> to true after all expected events arrive.
        Exact retries are safe. A conflicting timestamp rejects the whole batch.</p>
      <a href={samplePath} download>Download the synthetic JSON example</a>
    </details>
    {busy && <p role="status">Loading shift events…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {record && <ShiftReplay key={`${record.shift_id}:${seed}`} shift={record} seed={seed} compare={compare} />}
  </section>;
}
