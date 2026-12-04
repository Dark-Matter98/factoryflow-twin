import { useState } from "react";
import { useStore } from "../app/state";
import { OutputChart, WipBufferChart } from "../charts/Charts";
import { JobLine, Section, ci, num, pct } from "../components/common";
import ResultsView from "../components/ResultsView";
import ProcessFlow, { StateLegend } from "../components/ProcessFlow";

export default function Diagnose({ go }: { go?: (tab: string) => void }) {
  const { project, baseline, diagnosis, analysis } = useStore();
  const [picked, setSel] = useState<string | null>(null);
  if (!project) return null;
  const f = project.factory;
  const d = diagnosis.job?.result;
  // Default to the diagnosed constraint of whatever line is loaded (S4 on the demo).
  const sel = picked && f.stations.some((x) => x.id === picked) ? picked : d?.hypothesis.primary[0] ?? f.stations[0].id;
  const a = analysis.job?.result;
  const st = f.stations.find((s) => s.id === sel);
  const loss = d?.losses.find((r) => r.station_id === sel);
  const cap = d?.capacity.find((c) => c.station_id === sel);
  const probe = d?.sensitivity.find((p) => p.probe === `speed_${sel}`);
  const idx = f.stations.findIndex((s) => s.id === sel);
  const post = a?.posterior;
  return (
    <div className="page">
      <JobLine name="diagnosis" state={diagnosis} />
      <Section title="Process flow" aside={<StateLegend />}>
        <ProcessFlow factory={f} stations={baseline?.kpis.stations} primary={d?.hypothesis.primary} selected={sel} onSelect={setSel} />
        <p className="muted small">Bars: share of the shift in each state for stored run <code>{baseline?.run_id}</code>. Click a station for details.</p>
      </Section>
      {d && (
        <>
          <Section title={`Results: ${d.replications} simulated shifts`}>
            <ResultsView d={d} demand={f.demand_units_per_shift} baseline={baseline} go={go} />
          </Section>
          <details className="card">
            <summary>Station performance table</summary>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Station</th><th>Mean cycle</th><th>Effective cycle (with downtime)</th><th>Isolated capacity</th><th>Availability</th><th>Utilization</th><th>Busy</th><th>Blocked</th><th>Starved</th><th>Down</th><th>5% faster: gain</th></tr></thead>
                <tbody>
                  {d.losses.map((r) => {
                    const c = d.capacity.find((x) => x.station_id === r.station_id)!;
                    const s = f.stations.find((x) => x.id === r.station_id)!;
                    const p = d.sensitivity.find((x) => x.probe === `speed_${r.station_id}`);
                    return (
                      <tr key={r.station_id} className={d.hypothesis.primary.includes(r.station_id) ? "hl" : ""} onClick={() => setSel(r.station_id)}>
                        <td>{r.station_id} {s.name}</td><td>{num(s.components.reduce((x, k) => x + k.mean_min, 0), 2)} min</td>
                        <td>{num(c.effective_cycle_min, 2)} min</td><td>{num(c.isolated_capacity_units, 0)} /shift</td>
                        <td>{pct(r.availability.mean, 1)}</td><td>{pct(r.utilization.mean, 1)}</td><td>{pct(r.busy.mean, 1)}</td>
                        <td>{pct(r.blocked.mean + r.transfer_wait.mean, 1)}</td><td>{pct(r.starved.mean, 1)}</td><td>{pct(r.down.mean, 1)}</td>
                        <td>{p ? ci(p.delta_good_units, 1, true) : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {st && (
        <Section title={`Station ${st.id}: ${st.name}`}>
          <div className="grid2">
            <div>
              <h4>Inputs (synthetic assumptions)</h4>
              <ul>
                {st.components.map((c) => <li key={c.id}>{c.name}: lognormal, mean {c.mean_min} min, CV {c.cv}</li>)}
                <li>Servers: {st.servers}</li>
                {st.failures.length ? st.failures.map((m) => <li key={m.id}>{m.name}: MTBF {m.mtbf_op_min} busy min, response {m.response_min} min, repair {m.repair_mean_min} min (CV {m.repair_cv}); preempt-resume</li>) : <li>No failure modes modelled</li>}
              </ul>
              {cap && <p>Isolated effective capacity {num(cap.isolated_capacity_units, 1)} units/shift ({num(cap.load_vs_takt * 100, 0)}% of takt load).</p>}
              {loss && <p>Busy {pct(loss.busy.mean, 1)}, blocked {pct(loss.blocked.mean + loss.transfer_wait.mean, 1)}, starved {pct(loss.starved.mean, 1)}, down {pct(loss.down.mean, 1)}.</p>}
              {probe && <p>Making {st.id} 5% faster changes line output by {ci(probe.delta_good_units, 2, true)} good units/shift.</p>}
              {idx >= 0 && idx < f.links.length && <p className="muted">Downstream: {f.links[idx].mode === "handler" ? `staging ${f.links[idx].out_buffer} → cart → rack ${f.links[idx].in_buffer}` : `conveyor ${f.links[idx].buffer}`} → {f.links[idx].to_station}.</p>}
            </div>
            <div>
              <h4>Observations and posterior</h4>
              {post ? (
                <table>
                  <thead><tr><th>Element</th><th>n</th><th>Observed mean</th><th>Posterior mean (90% CrI)</th><th>PPC p (mean/SD)</th></tr></thead>
                  <tbody>
                    {post.elements.filter((e) => e.station_id === st.id).map((e) => (
                      <tr key={e.element_id}><td>{e.name}</td><td>{e.n_obs}</td><td>{num(e.obs_mean_min, 2)}</td>
                        <td>{num(e.posterior_mean_min, 2)} ({num(e.ci90[0], 2)} to {num(e.ci90[1], 2)})</td>
                        <td>{e.ppc_p_value ? `${num(e.ppc_p_value.mean, 2)} / ${num(e.ppc_p_value.sd, 2)}` : ""}</td></tr>
                    ))}
                    {post.failure_modes.filter((m) => m.station_id === st.id).map((m) => (
                      <tr key={m.mode_id}><td>{m.name} MTBF</td><td>{m.n_failures} in {m.observed_busy_min} busy min</td><td></td>
                        <td>{num(m.mtbf_posterior_median, 0)} ({num(m.mtbf_ci90[0], 0)} to {num(m.mtbf_ci90[1], 0)}) busy min</td><td></td></tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="muted">Posterior appears when the decision analysis finishes.</p>}
              <p className="muted small">Observations are synthetic (data/demo_observations.csv).</p>
            </div>
          </div>
        </Section>
      )}
      {baseline && (
        <>
          <div className="grid2">
            <Section title="Output vs demand (one stored shift)"><OutputChart ts={baseline.timeseries} /></Section>
            <Section title="WIP and buffer occupancy"><WipBufferChart ts={baseline.timeseries} /></Section>
          </div>
          <Section title="Model verification status">
            <p className="muted small">Checks run on this run's trace. Verification shows the model follows its documented logic; it is <strong>not</strong> validation against a real plant (inputs are synthetic).</p>
            <ul className="checks">{baseline.checks.map((c) => <li key={c.check} className={c.passed ? "pass" : "fail"}>{c.passed ? "PASS" : "FAIL"} {c.check}: {c.detail}</li>)}</ul>
            <p className="muted small">Little's law gap {pct(baseline.kpis.littles_law.rel_gap, 1)} (finite-shift approximation).</p>
          </Section>
        </>
      )}
    </div>
  );
}
