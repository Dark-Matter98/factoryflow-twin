import { useState } from "react";
import {
  type BufferComparison, bestDesign, bufferHeadline, ciText, compareBuffers, strippedSentence,
} from "../services/buffers";
import type { LineSpec } from "../services/line";
import { num, pct } from "./common";
import SlotsCurve from "./SlotsCurve";

/** One row per split: gain over the current split (dot) with its 95% interval (bar), against a zero line. */
export function GainBars({ b }: { b: BufferComparison }) {
  const rows = b.designs.filter((d) => d.vs_current !== null);
  const top = bestDesign(b);
  const lo = Math.min(0, ...rows.map((d) => d.vs_current!.lo)), hi = Math.max(0, ...rows.map((d) => d.vs_current!.hi));
  const pad = Math.max(0.05, (hi - lo) * 0.08), min = lo - pad, max = hi + pad;
  const W = 640, left = 170, right = 150, rowH = 28, x = (v: number) => left + ((v - min) / (max - min)) * (W - left - right);
  const H = rows.length * rowH + 26;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="intervals" role="img" aria-label="Gain in good units per shift over the current split, with 95% interval">
      <line x1={x(0)} x2={x(0)} y1={2} y2={H - 22} stroke="#1d2329" strokeDasharray="4 3" />
      {rows.map((d, i) => {
        const c = d.vs_current!, y = i * rowH + 14, colour = c.lo > 0 ? "#2b8a3e" : c.hi < 0 ? "#c92a2a" : "#868e96";
        return (
          <g key={d.name} data-testid={`gain-${d.name}`}>
            <text x={0} y={y + 4} className="iv-label" fontWeight={top?.name === d.name ? 700 : 400}>{d.label}</text>
            <rect x={x(c.lo)} width={Math.max(1, x(c.hi) - x(c.lo))} y={y - 5} height={10} rx={3} fill={colour} fillOpacity={0.35}>
              <title>{`95% interval ${ciText(c, 2)} units per shift`}</title>
            </rect>
            <circle cx={x(c.mean)} cy={y} r={4} fill={colour} />
            <text x={W - right + 8} y={y + 4} className="iv-value">{ciText(c)}</text>
          </g>
        );
      })}
      <text x={x(0)} y={H - 6} className="iv-axis" textAnchor="middle">same as current</text>
    </svg>
  );
}

/** Slots per gap for every split, as a small grid: the reader sees where the slots moved. */
export function SlotGrid({ b }: { b: BufferComparison }) {
  const max = Math.max(...b.designs.flatMap((d) => d.allocation));
  return (
    <div className="table-wrap">
      <table className="slot-grid">
        <thead><tr><th>Split</th>{b.buffers.map((id, i) => <th key={id} title={`between ${b.stations[i]} and ${b.stations[i + 1]}`}>{b.stations[i]}→{b.stations[i + 1]}</th>)}
          <th>Units/shift</th><th>Meets demand</th></tr></thead>
        <tbody>{b.designs.map((d) => (
          <tr key={d.name} data-testid={`slots-${d.name}`}><td>{d.label}</td>
            {d.allocation.map((a, i) => <td key={i} style={{ background: `rgba(25, 113, 194, ${0.08 + 0.5 * (a / max)})`, textAlign: "center" }}>{a}</td>)}
            <td>{num(d.good_units.mean, 1)}</td><td>{pct(d.share_meeting_demand)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/**
 * Buffer allocation: where the line's buffer slots should sit. Compares the current split with an
 * even split, a split next to the bottleneck and a short search, on shifts the search did not use.
 */
export default function BufferAllocation({ spec, disabled }: { spec: LineSpec; disabled?: boolean }) {
  const [res, setRes] = useState<{ key: string; b: BufferComparison } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(spec);
  const stale = res !== null && res.key !== key;
  const tooShort = spec.stations.length < 3;

  const run = async () => {
    setBusy(true); setErr(null);
    try { setRes({ key, b: await compareBuffers(spec) }); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const b = res?.b;
  const why = b ? strippedSentence(b) : null;

  return (
    <section className="card newline buffers">
      <div className="card-head">
        <h3>Buffer allocation</h3>
        <button className="primary" onClick={run} disabled={disabled || busy || tooShort}
          title="Simulates the current buffer sizes against an even split, a split next to the bottleneck and a short search, with the same total number of slots">
          {busy ? "Comparing… (up to a minute)" : "Compare buffer splits"}</button>
      </div>
      {!b && !err && <p className="muted small">{tooShort ? "Needs at least 3 stations." : "Same number of buffer slots, placed differently: does it change output?"}</p>}
      {err && <p role="alert" className="error">Comparison failed: {err}</p>}
      {b && (
        <div className={`results ${stale ? "stale" : ""}`} data-testid="buffer-results">
          <p className="headline">{bufferHeadline(b)}</p>
          {why && <p>{why}</p>}
          <div className="grid2">
            <div>
              <h4>Gain over the current split, units per shift (95% interval)</h4>
              <GainBars b={b} />
            </div>
            <div>
              <h4>Slots per gap <span className="muted small">(constraint: {b.bottleneck_station})</span></h4>
              <SlotGrid b={b} />
            </div>
          </div>
          {stale && <p className="muted small">The line changed since this comparison; compare again to update.</p>}
          <details>
            <summary>Show details</summary>
            <p className="muted small">
              Splits were compared on {b.test.replications} simulated shifts (seed {b.test.seed}) that the search did not use; the search ran on seed {b.search.seed},
              {" "}{b.search.shifts_simulated.toLocaleString()} shifts, up to {b.search.replications} per candidate. Differences are paired shift by shift.
              A grey bar is no detected difference. The constraint is the station with the largest busy plus down share.
              This is a short search: it can miss gains under about 0.2 units per shift.
              {" "}Search result against the best simple split: {ciText(b.search_vs_best_simple, 2)} units per shift.
              {" "}Slots away from the constraint are called "almost nothing" when cutting them costs under 0.25% of output.
              {" "}Extra floor needed against the current footprints: {b.designs.map((d) => `${d.label} ${num(d.extra_area_m2, 2)} m²`).join("; ")}.
              {" "}{b.label}
            </p>
          </details>
        </div>
      )}
      <SlotsCurve spec={spec} disabled={disabled} />
    </section>
  );
}
