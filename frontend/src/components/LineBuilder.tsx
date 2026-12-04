import { useEffect, useState } from "react";
import {
  type GapSpec, type LineSpec, type StationSpec, MAX_STATIONS, MIN_STATIONS, cycleOf, moveStation, removeStation, setCycle, setFailure,
} from "../services/line";
import type { Factory } from "../types";

const PROCESSES = ["kitting", "machining", "cutting", "press", "welding", "subassembly", "assembly", "fastening", "finishing", "test", "pack", "other"];

/** A number cell that keeps what the user is typing; invalid text is reported as NaN (or null when blank). */
function NumCell({ value, onChange, error, step = 0.1, label, blankable = false, disabled = false, title }: {
  value: number | undefined; onChange: (v: number | null) => void; error?: string; step?: number; label: string;
  blankable?: boolean; disabled?: boolean; title?: string;
}) {
  const [text, setText] = useState(value == null || Number.isNaN(value) ? "" : String(value));
  useEffect(() => {
    const cur = text.trim() === "" ? undefined : parseFloat(text);
    if (value !== cur && !(value != null && cur != null && Number.isNaN(value) && Number.isNaN(cur))) {
      setText(value == null || Number.isNaN(value) ? "" : String(+value.toFixed(4)));
    }
  }, [value]);
  return (
    <input type="number" inputMode="decimal" step={step} value={text} aria-label={label} aria-invalid={!!error} disabled={disabled}
      className={error ? "bad" : undefined} title={error ?? title}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.trim();
        onChange(t === "" ? (blankable ? null : NaN) : parseFloat(t));
      }} />
  );
}

const Th = ({ label, tip }: { label: string; tip: string }) => <th title={tip}><span className="tip">{label}</span></th>;

/** The editable station table: one row per station, with the transfer that leaves it. */
export function StationTable({ spec, errors, onChange }: { spec: LineSpec; errors: Record<string, string>; onChange: (s: LineSpec) => void }) {
  const n = spec.stations.length;
  const setStation = (i: number, s: StationSpec) => onChange({ ...spec, stations: spec.stations.map((x, k) => (k === i ? s : x)) });
  const setGap = (i: number, g: GapSpec) => onChange({ ...spec, gaps: spec.gaps.map((x, k) => (k === i ? g : x)) });
  return (
    <div className="table-wrap">
      <table className="linetable" data-testid="station-table">
        <thead>
          <tr>
            <th>#</th>
            <Th label="Station" tip="Name shown in every view" />
            <Th label="Process" tip="Kind of work; used for labels and, later, the 3D machine model" />
            <Th label="Cycle (min)" tip="Mean cycle time per part on one machine. A station with task elements scales them together." />
            <Th label="CV" tip="Cycle-time variability: standard deviation / mean (lognormal)" />
            <Th label="Machines" tip="Identical parallel machines at the station (1 to 4)" />
            <Th label="MTBF (min)" tip="Mean busy minutes between failures. Blank = no failures." />
            <Th label="MTTR (min)" tip="Mean minutes to restore after a failure: technician response plus repair" />
            <Th label="Buffer →" tip="Parts that fit between this station and the next" />
            <Th label="Transfer" tip="Conveyor lane, or a material handler with a cart (shared by all handler gaps)" />
            <th />
          </tr>
        </thead>
        <tbody>
          {spec.stations.map((s, i) => {
            const f = s.failures?.[0];
            const g = spec.gaps[i];
            const tasks = s.tasks && s.tasks.length > 1 ? s.tasks : null;
            return (
              <tr key={i} data-row={i}>
                <td className="muted">{s.id ?? `S${i + 1}`}</td>
                <td><input className={errors[`s${i}.name`] ? "bad wide" : "wide"} value={s.name} aria-label={`station ${i + 1} name`}
                  title={errors[`s${i}.name`]} onChange={(e) => setStation(i, { ...s, name: e.target.value })} /></td>
                <td><select value={s.process ?? "assembly"} aria-label={`station ${i + 1} process`} onChange={(e) => setStation(i, { ...s, process: e.target.value })}>
                  {[...new Set([s.process ?? "assembly", ...PROCESSES])].map((p) => <option key={p}>{p}</option>)}</select></td>
                <td><NumCell label={`station ${i + 1} cycle`} value={+cycleOf(s).toFixed(4)} error={errors[`s${i}.cycle`]}
                  title={tasks ? tasks.map((t) => `${t.name}: ${t.mean_min} min`).join("\n") : undefined}
                  onChange={(v) => setStation(i, setCycle(s, v ?? NaN))} />{tasks && <span className="muted small" title={tasks.map((t) => t.name).join(", ")}> {tasks.length} tasks</span>}</td>
                <td><NumCell label={`station ${i + 1} cv`} value={tasks ? undefined : s.tasks ? s.tasks[0].cv : s.cycle_cv ?? 0.15} step={0.05}
                  disabled={!!tasks} title={tasks ? "Set per task element" : undefined} error={errors[`s${i}.cv`]}
                  onChange={(v) => setStation(i, s.tasks ? { ...s, tasks: [{ ...s.tasks[0], cv: v ?? NaN }] } : { ...s, cycle_cv: v ?? NaN })} /></td>
                <td><NumCell label={`station ${i + 1} machines`} value={s.machines ?? 1} step={1} error={errors[`s${i}.machines`]}
                  onChange={(v) => setStation(i, { ...s, machines: v ?? NaN })} /></td>
                <td><NumCell label={`station ${i + 1} mtbf`} value={f?.mtbf_min} step={10} blankable error={errors[`s${i}.mtbf`]}
                  title={s.failures && s.failures.length > 1 ? `${s.failures.length} failure modes; first shown` : f?.name}
                  onChange={(v) => setStation(i, setFailure(s, v))} /></td>
                <td><NumCell label={`station ${i + 1} mttr`} value={f?.mttr_min} step={1} disabled={!f} error={errors[`s${i}.mttr`]}
                  title={f ? `Includes ${f.response_min ?? 0} min response` : "Set an MTBF first"}
                  onChange={(v) => f && setStation(i, setFailure(s, f.mtbf_min, v ?? NaN))} /></td>
                <td>{g && <NumCell label={`gap ${i + 1} buffer`} value={g.buffer} step={1} error={errors[`g${i}.buffer`]}
                  onChange={(v) => setGap(i, { ...g, buffer: v ?? NaN })} />}</td>
                <td>{g && <select value={g.transfer} aria-label={`gap ${i + 1} transfer`} onChange={(e) => setGap(i, { ...g, transfer: e.target.value as GapSpec["transfer"] })}>
                  <option value="conveyor">conveyor</option><option value="handler">handler</option></select>}</td>
                <td className="rowbtns">
                  <button aria-label={`move station ${i + 1} up`} title="Move up" disabled={i === 0} onClick={() => onChange(moveStation(spec, i, -1))}>↑</button>
                  <button aria-label={`move station ${i + 1} down`} title="Move down" disabled={i === n - 1} onClick={() => onChange(moveStation(spec, i, 1))}>↓</button>
                  <button aria-label={`remove station ${i + 1}`} title="Remove" disabled={n <= MIN_STATIONS} onClick={() => onChange(removeStation(spec, i))}>✕</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <span className="muted small">{n} of {MAX_STATIONS} stations</span>
    </div>
  );
}

/** A mini floor plan of the generated line: aisle, route, stations, buffers and the flow direction. */
export function LinePreview({ factory, highlight }: { factory: Factory; highlight?: string }) {
  const L = factory.layout;
  const pos = Object.fromEntries(L.nodes.map((nd) => [nd.id, nd]));
  const flow = factory.stations.map((s) => `${s.footprint.x},${s.footprint.y}`).join(" ");
  const font = Math.max(0.45, Math.min(0.8, L.width_m / 40));
  return (
    <svg viewBox={`0 0 ${L.width_m} ${L.depth_m}`} className="preview" role="img" data-testid="line-preview"
      aria-label={`Floor plan ${L.width_m.toFixed(1)} by ${L.depth_m.toFixed(1)} m with ${factory.stations.length} stations`}>
      <rect x={0} y={0} width={L.width_m} height={L.depth_m} className="plan-floor" />
      {L.aisles.map((a, i) => <rect key={i} x={a.x - a.w / 2} y={a.y - a.d / 2} width={a.w} height={a.d} className="plan-aisle"><title>Aisle</title></rect>)}
      {L.edges.map(([a, b]) => <line key={`${a}-${b}`} x1={pos[a].x} y1={pos[a].y} x2={pos[b].x} y2={pos[b].y} className="pv-edge" />)}
      <polyline points={flow} className="pv-flow" markerMid="url(#pv-arrow)" markerEnd="url(#pv-arrow)" />
      {factory.buffers.map((b) => (
        <rect key={b.id} data-buffer={b.id} x={b.footprint.x - b.footprint.w / 2} y={b.footprint.y - b.footprint.d / 2} width={b.footprint.w}
          height={b.footprint.d} className={`pv-buffer ${b.kind}`}><title>{`${b.id}: ${b.kind}, ${b.capacity} parts`}</title></rect>
      ))}
      {factory.stations.map((s) => (
        <g key={s.id} data-station={s.id}>
          <rect x={s.footprint.x - s.footprint.w / 2} y={s.footprint.y - s.footprint.d / 2} width={s.footprint.w} height={s.footprint.d}
            rx={0.15} className={`pv-station ${highlight === s.id ? "hot" : ""}`}>
            <title>{`${s.id} ${s.name}: ${s.components.reduce((a, c) => a + c.mean_min, 0).toFixed(2)} min, ${s.servers} machine${s.servers > 1 ? "s" : ""}${s.failures.length ? ", with failures" : ""}${highlight === s.id ? ". Highest isolated load." : ""}`}</title>
          </rect>
          <text x={s.footprint.x} y={s.footprint.y + font * 0.35} textAnchor="middle" fontSize={font} className="pv-label">{s.id}{s.servers > 1 ? `×${s.servers}` : ""}</text>
        </g>
      ))}
      {L.nodes.map((nd) => <circle key={nd.id} cx={nd.x} cy={nd.y} r={0.12} className="plan-node" />)}
      <defs>
        <marker id="pv-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" className="pv-arrowhead" />
        </marker>
      </defs>
    </svg>
  );
}
