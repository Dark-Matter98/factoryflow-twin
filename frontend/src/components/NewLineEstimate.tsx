import { useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { LineSpec } from "../services/line";
import {
  type NewLineEstimate as Estimate, type ReferenceStation, estimateNewLine, likelyConstraint, parsePilot, rampHeadline,
} from "../services/newline";
import { num, pct } from "./common";

/** One row per station: the standard time (tick), the estimate (dot) and its 90% interval (bar). */
export function StationIntervals({ e }: { e: Estimate }) {
  const max = Math.max(...e.stations.flatMap((s) => [s.cycle_at_reference_min.hi / s.machines, s.standard_min / s.machines])) * 1.08;
  const W = 640, left = 150, rowH = 26, x = (v: number) => left + (v / max) * (W - left - 46);
  const top = likelyConstraint(e);
  return (
    <svg viewBox={`0 0 ${W} ${e.stations.length * rowH + 26}`} className="intervals" role="img" aria-label="Cycle time per station with 90% interval">
      {e.stations.map((s, i) => {
        const c = s.cycle_at_reference_min, m = s.machines, y = i * rowH + 13;
        return (
          <g key={s.station_id} data-testid={`interval-${s.station_id}`}>
            <text x={0} y={y + 4} className="iv-label">{s.station_id} {s.name.slice(0, 16)}</text>
            <line x1={left} x2={W - 46} y1={y} y2={y} stroke="#e3e7eb" />
            <rect x={x(c.lo / m)} width={Math.max(1, x(c.hi / m) - x(c.lo / m))} y={y - 5} height={10} rx={3}
              fill={top?.station_id === s.station_id ? "#c92a2a" : "#1971c2"} fillOpacity={0.35}>
              <title>{`90% interval ${num(c.lo / m, 2)} to ${num(c.hi / m, 2)} min per unit`}</title>
            </rect>
            <circle cx={x(c.median / m)} cy={y} r={4} fill={top?.station_id === s.station_id ? "#c92a2a" : "#1971c2"} />
            <line x1={x(s.standard_min / m)} x2={x(s.standard_min / m)} y1={y - 9} y2={y + 9} stroke="#1d2329" strokeWidth={2}>
              <title>{`standard ${num(s.standard_min / m, 2)} min per unit`}</title>
            </line>
            <text x={W - 42} y={y + 4} className="iv-value">{num(c.median / m, 2)}</text>
          </g>
        );
      })}
      <text x={left} y={e.stations.length * rowH + 20} className="iv-axis">0</text>
      <text x={W - 46} y={e.stations.length * rowH + 20} className="iv-axis" textAnchor="end">{num(max, 1)} min per unit</text>
    </svg>
  );
}

export function CapacityPath({ e }: { e: Estimate }) {
  const p = e.ramp.capacity_path;
  const data = p.median.map((m, i) => ({ shift: i + 1, median: m, lo: p.lo[i], band: p.hi[i] - p.lo[i] }));
  return (
    <ResponsiveContainer width="100%" height={230}>
      <ComposedChart data={data} margin={{ left: 0, right: 12, top: 16, bottom: 14 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="shift" type="number" domain={[1, data.length]} label={{ value: "shift", position: "insideBottom", offset: -8, fontSize: 12 }} />
        <YAxis label={{ value: "units per shift", angle: -90, position: "insideLeft", fontSize: 12 }} />
        <Tooltip formatter={(v) => [`${Number(v).toFixed(0)} units/shift`, "median capacity"]} labelFormatter={(l) => `shift ${l}`} />
        <Area dataKey="lo" stackId="b" stroke="none" fill="none" isAnimationActive={false} tooltipType="none" />
        <Area dataKey="band" stackId="b" stroke="none" fill="#1971c2" fillOpacity={0.18} isAnimationActive={false} tooltipType="none" />
        <Line dataKey="median" stroke="#1971c2" dot={false} strokeWidth={2} isAnimationActive={false} />
        <ReferenceLine y={e.demand} stroke="#1d2329" strokeDasharray="5 3" label={{ value: `demand ${e.demand}`, position: "insideTopRight", fontSize: 12 }} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/**
 * New line estimate: what the standards, reference stations and pilot cycles say about cycle times
 * and about when the line reaches its demand. Charts first; inputs and caveats are folded.
 */
export default function NewLineEstimate({ spec, disabled }: { spec: LineSpec; disabled?: boolean }) {
  const [refs, setRefs] = useState<ReferenceStation[]>([]);
  const [pilotText, setPilotText] = useState("");
  const [firstUnit, setFirstUnit] = useState(1);
  const [trust, setTrust] = useState(0.8);
  const [res, setRes] = useState<{ key: string; e: Estimate } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const processes = useMemo(() => [...new Set(spec.stations.map((s) => s.process ?? "assembly"))], [spec]);
  const pilot = useMemo(() => parsePilot(pilotText, spec.stations.length), [pilotText, spec.stations.length]);
  const refsOk = refs.every((r) => Number.isFinite(r.ratio) && r.ratio > 0.2 && r.ratio < 5);
  const key = JSON.stringify([spec, refs, pilot.rows, firstUnit, trust]);
  const stale = res !== null && res.key !== key;

  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const e = await estimateNewLine({
        spec, references: refs, trust_in_references: trust,
        ...(pilot.rows ? { pilot: { first_unit: firstUnit, cycles_min: pilot.rows } } : {}),
      });
      setRes({ key, e });
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const e = res?.e;
  const top = e ? likelyConstraint(e) : null;

  return (
    <section className="card newline">
      <div className="card-head">
        <h3>New line estimate</h3>
        <button className="primary" onClick={run} disabled={disabled || busy || !!pilot.error || !refsOk}
          title="Corrects the standard times with reference stations, fits a learning curve, and forecasts when the line reaches demand">
          {busy ? "Estimating…" : "Estimate new line"}</button>
      </div>
      <details open={!e}>
        <summary>What is known so far{refs.length || pilot.rows ? `: ${refs.length} reference station${refs.length === 1 ? "" : "s"}, ${pilot.rows ? pilot.rows[0].length : 0} pilot units` : ""}</summary>
        <div className="grid2">
          <div>
            <h4 title="Mature stations of the same process on existing lines: how their real cycle compared with their own standard time">Reference stations</h4>
            {refs.map((r, i) => (
              <div className="btns ref-row" key={i}>
                <select aria-label={`reference ${i + 1} process`} value={r.process} onChange={(ev) => setRefs(refs.map((x, j) => (j === i ? { ...x, process: ev.target.value } : x)))}>
                  {processes.map((p) => <option key={p}>{p}</option>)}</select>
                <span className="muted small">ran at</span>
                <input type="number" step={0.05} aria-label={`reference ${i + 1} ratio`} value={Number.isNaN(r.ratio) ? "" : r.ratio} className={r.ratio > 0.2 && r.ratio < 5 ? undefined : "bad"}
                  onChange={(ev) => setRefs(refs.map((x, j) => (j === i ? { ...x, ratio: parseFloat(ev.target.value) } : x)))} />
                <span className="muted small">× its standard</span>
                <button aria-label={`remove reference ${i + 1}`} onClick={() => setRefs(refs.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
            <div className="btns">
              <button onClick={() => setRefs([...refs, { process: processes[0], ratio: 1.1 }])}>+ Reference station</button>
              <label className="field inline" title="How far the reference stations are trusted to represent this line. Lower values widen the estimate.">
                <span className="tip">Trust in references {pct(trust)}</span>
                <input type="range" min={0.5} max={1} step={0.05} value={trust} aria-label="trust in references" onChange={(ev) => setTrust(parseFloat(ev.target.value))} />
              </label>
            </div>
          </div>
          <div>
            <h4 title="Cycle times of the first units built. One line per station, in station order; minutes separated by commas.">Pilot cycles (optional)</h4>
            <textarea rows={Math.min(6, Math.max(3, spec.stations.length))} aria-label="pilot cycles" value={pilotText} placeholder={"one line per station, e.g.\n12.1, 10.4, 9.8"}
              className={pilot.error ? "bad" : undefined} onChange={(ev) => setPilotText(ev.target.value)} />
            <div className="btns">
              <label className="field inline" title="The unit number of the first cycle listed"><span className="tip">First unit</span>
                <input type="number" min={1} step={1} value={firstUnit} aria-label="first unit" onChange={(ev) => setFirstUnit(Math.max(1, parseInt(ev.target.value, 10) || 1))} /></label>
              {pilot.error && <span role="alert" className="error small">{pilot.error}</span>}
            </div>
          </div>
        </div>
      </details>
      {err && <p role="alert" className="error">Estimate failed: {err}</p>}
      {e && (
        <div className={`results ${stale ? "stale" : ""}`} data-testid="newline-results">
          <p className="headline">{rampHeadline(e)}</p>
          <div className="grid2">
            <div>
              <h4>Capacity as the line learns (median and 90% band)</h4>
              <CapacityPath e={e} />
            </div>
            <div>
              <h4>Cycle time once practised: estimate against standard <span className="muted small">(tick = standard)</span></h4>
              <StationIntervals e={e} />
              {top && <p className="small">Likely constraint once practised: <strong>{top.station_id}</strong> (slowest in {pct(top.p_slowest_at_reference)} of draws).</p>}
            </div>
          </div>
          {stale && <p className="muted small">Inputs changed since this estimate; estimate again to update.</p>}
          <details>
            <summary>Show details</summary>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Station</th><th>Type</th><th>Standard</th><th>Cycle once practised (90%)</th><th>Learning rate (90%)</th><th>Reference stations</th></tr></thead>
                <tbody>{e.stations.map((s) => (
                  <tr key={s.station_id}><td>{s.station_id} {s.name}</td><td>{s.manual ? "manual" : "automated"}</td><td>{num(s.standard_min, 2)} min</td>
                    <td>{num(s.cycle_at_reference_min.median, 2)} ({num(s.cycle_at_reference_min.lo, 2)} to {num(s.cycle_at_reference_min.hi, 2)}) min</td>
                    <td>{pct(s.learning_rate.median)} ({pct(s.learning_rate.lo)} to {pct(s.learning_rate.hi)})</td><td>{s.reference_stations}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <p className="muted small">
              {e.units_seen} pilot units per station; trust in references {pct(e.trust_in_references)}. "Once practised" means at cumulative unit {e.reference_unit}, which
              the standard time is assumed to describe. Capacity is {e.efficiency} × shift minutes ÷ slowest station cycle; blocking and downtime are only in that factor.
              Each station follows one learning rate with no plateau, so only an automated station can keep the line from its demand in this model.
              {" "}"Simulate 30 shifts" below takes the entered cycle times as exact; this estimate treats them as uncertain standards, so the two can disagree.
              {" "}{e.label}
            </p>
          </details>
        </div>
      )}
    </section>
  );
}
