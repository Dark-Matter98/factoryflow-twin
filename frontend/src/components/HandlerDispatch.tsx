import { useState } from "react";
import { ciText } from "../services/buffers";
import { type Dispatch, type DispatchPolicy, compareDispatch, dispatchHeadline } from "../services/dispatch";
import type { LineSpec } from "../services/line";
import { num, pct } from "./common";

const COLOUR: Record<DispatchPolicy["id"], string> = { fcfs: "#868e96", nearest: "#1971c2", learned: "#e8590c" };

/** Good units per settled shift for each policy: one bar with its 95% interval, and the demand line. */
export function DispatchChart({ d }: { d: Dispatch }) {
  const vals = [...d.policies.flatMap((p) => [p.good_units.lo, p.good_units.hi]), d.demand];
  const pad = Math.max(0.5, (Math.max(...vals) - Math.min(...vals)) * 0.15), x0 = Math.min(...vals) - pad, x1 = Math.max(...vals) + pad;
  const W = 640, row = 34, left = 170, right = 150, top = 8, bottom = 30, H = top + bottom + row * d.policies.length;
  const x = (v: number) => left + ((v - x0) / (x1 - x0)) * (W - left - right);
  const ticks = [0, 1, 2, 3, 4].map((i) => x0 + (i * (x1 - x0)) / 4);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="intervals" role="img" aria-label="Good units per shift by dispatching policy">
      {ticks.map((v) => (
        <g key={v}><line x1={x(v)} x2={x(v)} y1={top} y2={H - bottom} stroke="#e9ecef" /><text x={x(v)} y={H - bottom + 14} className="iv-axis" textAnchor="middle">{num(v, 1)}</text></g>
      ))}
      <text x={(left + W - right) / 2} y={H - 3} className="iv-axis" textAnchor="middle">good units per shift (95% interval of the mean)</text>
      <line x1={x(d.demand)} x2={x(d.demand)} y1={top} y2={H - bottom} stroke="#1d2329" strokeDasharray="4 3" />
      <text x={x(d.demand) + 4} y={top + 9} className="iv-axis">demand {d.demand}</text>
      {d.policies.map((p, i) => {
        const cy = top + row * i + row / 2;
        return (
          <g key={p.id} data-testid={`dispatch-${p.id}`}>
            <text x={left - 8} y={cy + 4} className="iv-axis" textAnchor="end">{p.label}</text>
            <rect x={x(x0)} y={cy - 8} width={Math.max(0, x(p.good_units.mean) - x(x0))} height={16} fill={COLOUR[p.id]} fillOpacity={0.3}>
              <title>{`${p.label}: ${num(p.good_units.mean, 1)} units/shift (95% interval ${num(p.good_units.lo, 1)} to ${num(p.good_units.hi, 1)}); handler busy ${pct(p.handler_busy_share)}, driving empty ${pct(p.empty_travel_share)}; ${num(p.parts_in_line, 1)} parts in the line at the cutoff`}</title>
            </rect>
            <line x1={x(p.good_units.lo)} x2={x(p.good_units.hi)} y1={cy} y2={cy} stroke={COLOUR[p.id]} strokeWidth={2} />
            <circle cx={x(p.good_units.mean)} cy={cy} r={4.5} fill={COLOUR[p.id]} />
            <text x={W - right + 8} y={cy + 4} className="iv-axis">{num(p.good_units.mean, 1)}{p.id === "fcfs" ? "" : `  ${ciText(p.vs_fcfs)} vs first come`}</text>
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Which waiting transfer the one handler takes next: first come first served, nearest pickup first, and a small
 * policy trained for this line during the request. Says plainly when the choice makes no difference.
 */
export default function HandlerDispatch({ spec, disabled }: { spec: LineSpec; disabled?: boolean }) {
  const [res, setRes] = useState<{ key: string; d: Dispatch } | null>(null);
  const [busy, setBusy] = useState<null | "entered" | "everywhere">(null);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(spec);
  const stale = res !== null && res.key !== key;
  const run = async (everywhere: boolean) => {
    setBusy(everywhere ? "everywhere" : "entered"); setErr(null);
    try { setRes({ key, d: await compareDispatch(spec, everywhere) }); } catch (x) { setErr((x as Error).message); } finally { setBusy(null); }
  };
  const d = res?.d, off = disabled || busy !== null || spec.stations.length < 3;

  return (
    <section className="card newline buffers">
      <div className="card-head">
        <h3>Handler dispatching</h3>
        <span>
          <button className="primary" onClick={() => run(false)} disabled={off}
            title="Simulates the line as entered under first come first served and nearest first; if the order can matter, trains a small policy for this line and tests all three on other shifts">
            {busy === "entered" ? "Comparing… (up to two minutes)" : "Compare dispatching rules"}</button>{" "}
          <button onClick={() => run(true)} disabled={off}
            title="The same comparison with the one handler serving every gap, where the handler is the constraint">
            {busy === "everywhere" ? "Comparing… (up to two minutes)" : "Try with the handler on every gap"}</button>
        </span>
      </div>
      <p className="muted small">When several transfers wait for the one material handler, which should it take? First come, first served; the nearest pickup; or a policy that learns the order from simulated shifts of this line.</p>
      {err && <p role="alert" className="error">Comparison failed: {err}</p>}
      {d && (
        <div className={`results ${stale ? "stale" : ""}`} data-testid="dispatch-results">
          <p className="headline">{dispatchHeadline(d)}</p>
          {d.policies.length > 0 && <DispatchChart d={d} />}
          <p className="muted small">
            {d.handler_everywhere ? `Design tried: ${d.design_label} (not the line as entered).` : `Line as entered: ${d.design_label}.`}
            {d.policies.length > 0 && ` Tested on ${d.test.replications} shifts${d.training ? " the training never saw" : ""} (seed ${d.test.seed}), each measured after the line has run for one shift, so that parts still filling the line are not counted as output.`}
            {d.training && ` The learned policy is a small network (10 inputs per waiting transfer, 16 units) started from the nearest rule and trained by evolution strategies on ${d.training.shifts_played.toLocaleString("en-US")} simulated shifts in ${num(d.training.seconds, 0)} s`
              + `${d.training.kept_the_start ? "; no checkpoint beat the start, so it is the nearest rule" : `; checkpoint ${d.training.chosen_iteration} of ${d.training.iterations}`}.`}
            {d.handler_gaps >= 2 && !d.training && d.matters === false && ` No policy was trained: under ${pct(d.busy_limit)} busy and with the rules within ${d.spread_limit} units there is nothing to learn.`}
          </p>
          {stale && <p className="muted small">The line changed since this comparison; run it again to update.</p>}
          {d.policies.length > 0 && (
            <details>
              <summary>Show details</summary>
              <table className="grid small" data-testid="dispatch-table">
                <thead><tr><th>Policy</th><th>Units/shift</th><th>Shifts meeting demand</th><th>Against first come</th><th>Against nearest</th><th>Handler busy</th><th>Driving empty</th><th>Parts in line</th></tr></thead>
                <tbody>
                  {d.policies.map((p) => (
                    <tr key={p.id}><td>{p.label}</td><td>{num(p.good_units.mean, 1)}</td><td>{pct(p.share_meeting_demand)}</td>
                      <td>{p.id === "fcfs" ? "" : ciText(p.vs_fcfs)}</td><td>{p.id === "nearest" ? "" : ciText(p.vs_nearest, 2)}</td>
                      <td>{pct(p.handler_busy_share)}</td><td>{pct(p.empty_travel_share)}</td><td>{num(p.parts_in_line, 1)}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="muted small">
                The handler never waits while a transfer is ready; the policies differ only in which one it takes. Differences are paired on the same shifts.
                {" "}Limits: the policy is trained for this line only and with a short budget; the long study (250 training rounds, about 20 minutes a line) added 1.5 to 2.2 units/shift over nearest on two lines with a saturated handler (results/w3a, decisions D45 and D47; replay them in the 3D tab under "Handler study"), so the figure here is a lower bound on what training can reach.
                {" "}Most of what a dispatching rule can gain is the handler's empty driving, shown above. {d.label}
              </p>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
