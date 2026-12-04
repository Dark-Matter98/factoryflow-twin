import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useStore } from "../app/state";
import { LossChart, ProbeChart, StateTimeline } from "../charts/Charts";
import { gaugeArc, histogramBins, nextSeed, pickShifts, shareMeeting } from "../charts/results";
import type { Diagnosis, RunDoc } from "../types";
import { num, pct } from "./common";
import { StateLegend } from "./ProcessFlow";

const MEET = "#2b8a3e", MISS = "#c92a2a";

export function ShiftHistogram({ values, demand, picked }: { values: number[]; demand: number; picked?: number | null }) {
  const bins = useMemo(() => histogramBins(values, demand), [values, demand]);
  // The demand line sits on the left edge of the first bin that meets demand.
  const edge = bins.find((b) => b.meets)?.label;
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={bins} margin={{ left: 0, right: 12, top: 18, bottom: 14 }} barCategoryGap={1}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" label={{ value: "good units per shift", position: "insideBottom", offset: -8, fontSize: 12 }} tick={{ fontSize: 11 }} />
        <YAxis allowDecimals={false} label={{ value: "shifts", angle: -90, position: "insideLeft", fontSize: 12 }} />
        <Tooltip formatter={(v) => [`${v} shift${Number(v) === 1 ? "" : "s"}`, "count"]} labelFormatter={(l) => `${l} good units`} />
        <Bar dataKey="count" isAnimationActive={false}>
          {bins.map((b) => (
            <Cell key={b.label} fill={b.meets ? MEET : MISS} fillOpacity={picked != null && !b.reps.includes(picked) ? 0.45 : 1} />
          ))}
        </Bar>
        {edge && <ReferenceLine x={edge} stroke="#1d2329" strokeDasharray="5 3" label={{ value: `demand ${demand}`, position: "top", fontSize: 12 }} />}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function MeetGauge({ p, n }: { p: number; n: number }) {
  const tone = p >= 0.95 ? MEET : p >= 0.5 ? "#c76a00" : MISS;
  return (
    <svg viewBox="0 0 200 124" className="gauge" role="img" aria-label={`P(meet demand) ${pct(p)}`}>
      <path d={gaugeArc(1, 100, 100, 80)} fill="none" stroke="#e3e7eb" strokeWidth={16} strokeLinecap="round" />
      {p > 0 && <path d={gaugeArc(p, 100, 100, 80)} fill="none" stroke={tone} strokeWidth={16} strokeLinecap="round" data-testid="gauge-fill" />}
      {/* 95% service target tick */}
      <line x1={100 + 68 * Math.cos(Math.PI * 0.05)} y1={100 - 68 * Math.sin(Math.PI * 0.05)} x2={100 + 92 * Math.cos(Math.PI * 0.05)} y2={100 - 92 * Math.sin(Math.PI * 0.05)} stroke="#1d2329" strokeWidth={2}>
        <title>95% service target</title>
      </line>
      <text x={100} y={92} textAnchor="middle" className="gauge-value" data-testid="gauge-value">{pct(p)}</text>
      <text x={100} y={116} textAnchor="middle" className="gauge-label">P(meet demand), {n} shifts</text>
    </svg>
  );
}

/** One headline sentence, built only from the diagnosis numbers. */
export function headline(d: Diagnosis, demand: number): string {
  const n = d.replications, met = Math.round(d.share_meeting_demand * n);
  const c = d.hypothesis.primary;
  return `Meets demand of ${demand} in ${met} of ${n} simulated shifts${c.length ? `; ${c.join(" and ")} limit${c.length === 1 ? "s" : ""} output` : ""}.`;
}

/**
 * Charts-first results of the replicated diagnosis: spread of output, P(meet demand), where time
 * goes, and one shift's state timeline. Everything else sits behind "Show details".
 */
export default function ResultsView({ d, demand, baseline, go, stale }: {
  d: Diagnosis; demand: number; baseline: RunDoc | null; go?: (tab: string) => void; stale?: boolean;
}) {
  const s = useStore();
  const values = d.good_units_per_replication;
  const picks = useMemo(() => (values ? pickShifts(values) : null), [values]);
  const [shift, setShift] = useState<{ rep: number; run: RunDoc } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // A new result set makes the picked shift meaningless.
  useEffect(() => { setShift(null); setErr(null); }, [d]);

  const run = shift?.run ?? baseline;
  const rep = shift?.rep ?? baseline?.replication ?? 0;
  const pick = (r: number) => {
    setErr(null);
    s.getShift(r).then((x) => setShift({ rep: r, run: x }), (e: Error) => setErr(e.message));
  };
  const open3d = () => { s.setReplayRequest({ seed: d.seed, replication: rep }); go?.("factory"); };

  return (
    <div className={`results ${stale ? "stale" : ""}`} data-testid="results-view">
      <p className="headline">{headline(d, demand)}</p>
      <div className="results-top">
        <div className="results-hist">
          {values ? <ShiftHistogram values={values} demand={demand} picked={shift?.rep} />
            : <p className="muted small">Per-shift values are not stored for this result. Run again to see the spread.</p>}
          <div className="btns" role="group" aria-label="pick a shift">
            {picks && ([["worst", "Worst"], ["median", "Median"], ["best", "Best"]] as const).map(([k, label]) => (
              <button key={k} className={shift?.rep === picks[k].rep ? "chipbtn active" : "chipbtn"} aria-pressed={shift?.rep === picks[k].rep}
                title={`Shift ${picks[k].rep} of seed ${d.seed}`} onClick={() => pick(picks[k].rep)}>{label} shift · {num(picks[k].units, 0)}</button>
            ))}
            {go && <button onClick={open3d} title={`Replay shift ${rep} of seed ${d.seed} in the 3D factory`}>Open shift {rep} in 3D →</button>}
          </div>
        </div>
        <div className="results-gauge">
          <MeetGauge p={values ? shareMeeting(values, demand) : d.share_meeting_demand} n={d.replications} />
          <div className="btns">
            <button className="primary" disabled={s.diagnosis.busy} onClick={() => s.rerun(nextSeed(d.seed), d.replications)}
              title="Draws a new random seed and simulates the same line again, so you can see how much the results move">New seed · run {d.replications} more shifts</button>
            {d.seed !== 42 && <button disabled={s.diagnosis.busy} onClick={() => s.rerun(42, d.replications)} title="Back to the reproducible default seed">Seed 42</button>}
          </div>
          <p className="muted small" data-testid="seed-line">Seed {d.seed}{d.seed === 42 ? " (default)" : ""}</p>
        </div>
      </div>
      <div className="grid2">
        <div><h4>Where each station's time goes</h4><LossChart losses={d.losses} /></div>
        <div><h4>Output gained by a small change</h4><ProbeChart probes={d.sensitivity.slice(0, 6)} /></div>
      </div>
      {run && (
        <div>
          <h4 className="row-head">Shift {rep} minute by minute <StateLegend /></h4>
          <StateTimeline ts={run.timeseries} horizon={run.factory.calendar.scheduled_min} />
        </div>
      )}
      {err && <p role="alert" className="error small">{err}</p>}
      <details>
        <summary>Show details</summary>
        <ul>{d.hypothesis.statements.map((x, i) => <li key={i}>{x}</li>)}</ul>
        <p className="muted small">
          Mean {num(d.good_units.mean)} good units/shift (95% CI {num(d.good_units.lo)} to {num(d.good_units.hi)}) over {d.replications} independent shifts, seed {d.seed}.
          {" "}{d.hypothesis.label}. Probes are small model changes run on the same random numbers; they are diagnostic, not costed actions.
          {run && <> Timeline run <code>{run.run_id}</code>.</>} Simulated, not validated against a real plant.
        </p>
      </details>
    </div>
  );
}
