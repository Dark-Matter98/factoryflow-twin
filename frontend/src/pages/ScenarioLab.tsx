import { useEffect, useState } from "react";
import { useStore } from "../app/state";
import { ComparisonChart, DemandSweepChart, NpvChart, TornadoChart } from "../charts/Charts";
import { JobLine, NumberField, Section, ci, num, pct, usd } from "../components/common";
import { validateProject, type ValidateResult } from "../services/api";
import type { Action, Project } from "../types";

const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));

function ActionEditor({ a, onChange }: { a: Action; onChange: (a: Action) => void }) {
  const set = (k: string, v: unknown) => onChange({ ...a, [k]: v });
  return (
    <div className="action-edit">
      <strong>{a.id}</strong> {a.name}
      <p className="muted small">{a.assumption}</p>
      <div className="fields">
        {a.type !== "do_nothing" && <NumberField label="CAPEX" value={a.capex_usd} step={1000} min={0} suffix="USD" onChange={(v) => set("capex_usd", v)} />}
        {a.type !== "do_nothing" && <NumberField label="OPEX / year" value={a.opex_usd_per_year} step={500} min={0} suffix="USD" onChange={(v) => set("opex_usd_per_year", v)} />}
        {a.type === "process_improvement" && <NumberField label={`${String(a.station)} time cut`} value={a.mean_reduction_pct as number} step={1} min={0} suffix="%" onChange={(v) => set("mean_reduction_pct", v)} />}
        {a.type === "robot_assist" && <NumberField label="Fasten element cut" value={a.component_reduction_pct as number} step={5} min={0} suffix="%" onChange={(v) => set("component_reduction_pct", v)} />}
        {a.type === "buffer_capacity" && <NumberField label="New capacity" value={a.new_capacity as number} step={1} min={0} onChange={(v) => set("new_capacity", Math.round(v))} />}
        {a.type !== "do_nothing" && <NumberField label="Lead time" value={a.lead_time_weeks} step={1} min={0} suffix="weeks" onChange={(v) => set("lead_time_weeks", v)} />}
      </div>
    </div>
  );
}

export default function ScenarioLab() {
  const s = useStore();
  const { project, comparison, analysis } = s;
  const [check, setCheck] = useState<ValidateResult | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  useEffect(() => {
    if (!project) return;
    const t = setTimeout(() => {
      validateProject(s.isDemo ? { project_name: "demo" } : { project })
        .then((r) => { setCheck(r); setCheckErr(null); }, (e: Error) => setCheckErr(e.message));
    }, 300);
    return () => clearTimeout(t);
  }, [project, s.isDemo]);
  if (!project) return null;
  const f = project.factory;
  const edit = (fn: (p: Project) => void) => { const p = clone(project); fn(p); s.setProject(p, false); };
  const c = comparison.job?.result;
  const a = analysis.job?.result;
  const name = (id: string | null) => project.actions.find((x) => x.id === id)?.name ?? id ?? "none";
  return (
    <div className="page">
      <Section title="Scenario inputs" aside={<button className="primary" onClick={s.runAll} disabled={comparison.busy || analysis.busy}>Run Comparison</button>}>
        <div className="fields">
          <NumberField label="Demand" value={f.demand_units_per_shift} min={1} suffix="units/shift" onChange={(v) => edit((p) => { p.factory.demand_units_per_shift = Math.round(v); })} />
          <NumberField label="Contribution" value={f.economics.contribution_per_unit_usd} min={1} suffix="USD/unit" onChange={(v) => edit((p) => { p.factory.economics.contribution_per_unit_usd = v; })} />
          <NumberField label="Horizon" value={f.economics.horizon_years} min={1} max={20} suffix="years" onChange={(v) => edit((p) => { p.factory.economics.horizon_years = Math.round(v); })} />
          <NumberField label="Discount rate" value={f.economics.discount_rate * 100} step={0.5} min={0} suffix="%" onChange={(v) => edit((p) => { p.factory.economics.discount_rate = v / 100; })} />
          <NumberField label="Capital budget (0 = none)" value={f.economics.capital_budget_usd ?? 0} step={5000} min={0} suffix="USD" onChange={(v) => edit((p) => { p.factory.economics.capital_budget_usd = v > 0 ? v : null; })} />
          <NumberField label="Min. P(meet demand) (0 = none)" value={(s.serviceThreshold ?? 0) * 100} step={5} min={0} max={100} suffix="%" onChange={(v) => s.setServiceThreshold(v > 0 ? v / 100 : null)} />
          <NumberField label="Shifts / year" value={f.calendar.shifts_per_year} min={1} onChange={(v) => edit((p) => { p.factory.calendar.shifts_per_year = Math.round(v); })} />
          <NumberField label="Random seed" value={s.seed} min={0} onChange={(v) => s.setSeed(Math.round(v))} />
          <label className="field"><span>Analysis mode</span>
            <select value={s.mode} onChange={(e) => s.setMode(e.target.value as "quick" | "detailed")}>
              <option value="quick">Quick preview (10 reps; 20 draws x 5)</option>
              <option value="detailed">Detailed (30 reps; 60 draws x 8)</option>
            </select>
          </label>
        </div>
        <details>
          <summary>Line inputs (process times, failures, buffers, handler)</summary>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Station</th><th>Element</th><th>Mean (min)</th><th>CV</th></tr></thead>
              <tbody>
                {f.stations.flatMap((st, si) => st.components.map((cmp, ci_) => (
                  <tr key={st.id + cmp.id}><td>{st.id}</td><td>{cmp.name}</td>
                    <td><input type="number" step={0.05} value={cmp.mean_min} onChange={(e) => edit((p) => { p.factory.stations[si].components[ci_].mean_min = parseFloat(e.target.value); })} /></td>
                    <td><input type="number" step={0.01} value={cmp.cv} onChange={(e) => edit((p) => { p.factory.stations[si].components[ci_].cv = parseFloat(e.target.value); })} /></td></tr>
                )))}
              </tbody>
            </table>
            <table>
              <thead><tr><th>Failure mode</th><th>MTBF (busy min)</th><th>Repair mean (min)</th></tr></thead>
              <tbody>
                {f.stations.flatMap((st, si) => st.failures.map((m, mi) => (
                  <tr key={m.id}><td>{st.id} {m.name}</td>
                    <td><input type="number" step={10} value={m.mtbf_op_min} onChange={(e) => edit((p) => { p.factory.stations[si].failures[mi].mtbf_op_min = parseFloat(e.target.value); })} /></td>
                    <td><input type="number" step={1} value={m.repair_mean_min} onChange={(e) => edit((p) => { p.factory.stations[si].failures[mi].repair_mean_min = parseFloat(e.target.value); })} /></td></tr>
                )))}
              </tbody>
            </table>
            <table>
              <thead><tr><th>Buffer</th><th>Kind</th><th>Capacity</th></tr></thead>
              <tbody>
                {f.buffers.map((b, bi) => (
                  <tr key={b.id}><td>{b.id}</td><td>{b.kind}</td>
                    <td><input type="number" step={1} min={0} value={b.capacity} onChange={(e) => edit((p) => { p.factory.buffers[bi].capacity = parseInt(e.target.value, 10); })} /></td></tr>
                ))}
              </tbody>
            </table>
            <NumberField label="Handler speed" value={f.transport.handler.speed_m_per_min} suffix="m/min" onChange={(v) => edit((p) => { p.factory.transport.handler.speed_m_per_min = v; })} />
          </div>
        </details>
        <details>
          <summary>Improvement actions (assumptions, costs, effects)</summary>
          {project.actions.map((act, i) => <ActionEditor key={act.id} a={act} onChange={(na) => edit((p) => { p.actions[i] = na; })} />)}
        </details>
        {checkErr && <p role="alert" className="error">Invalid input: {checkErr}</p>}
        {check && !check.layout_feasible && <ul className="error">{check.layout_issues.map((i, k) => <li key={k}>Layout: {i.message}</li>)}</ul>}
        {check && check.actions.filter((x) => !x.feasible).map((x) => (
          <p key={x.id} className="warn-text">{x.id} {x.name} is infeasible and will not be ranked: {x.reasons.join("; ")}</p>
        ))}
        {!s.isDemo && <p className="muted small">Inputs changed from the shipped demo: press Run Comparison to re-simulate.</p>}
      </Section>
      <JobLine name="paired comparison" state={comparison} />
      <JobLine name="decision analysis" state={analysis} />
      {c && (
        <Section title="Paired simulation comparison" aside={<span className="muted">{c.replications} paired replications, seed {c.seed}; {c.uncertainty_type}</span>}>
          <ComparisonChart actions={c.actions} demand={f.demand_units_per_shift} />
          <div className="table-wrap">
            <table>
              <thead><tr><th>Option</th><th>Good units/shift</th><th>Change (95% CI)</th><th>Share of shifts meeting demand</th><th>Flow time change</th><th>WIP change</th><th>Handler m/unit change</th><th>Floor area change</th><th>CAPEX</th><th>OPEX/yr</th><th>Constraint after</th></tr></thead>
              <tbody>
                {c.actions.map((x) => x.feasible && x.kpis && x.delta ? (
                  <tr key={x.id}><td>{x.id} {x.name}</td><td>{num(x.kpis.good_units.mean)}</td><td>{ci(x.delta.good_units, 2, true)}</td>
                    <td>{pct(x.kpis.share_meeting_demand)}</td><td>{num(x.delta.flow_time_mean.mean, 1)} min</td><td>{num(x.delta.wip_avg.mean, 2)}</td>
                    <td>{num(x.delta.handler_distance_per_unit_m.mean, 1)}</td><td>{num(x.equipment_area_change_m2, 1)} m²</td>
                    <td>{usd(x.capex_usd)}</td><td>{usd(x.opex_usd_per_year)}</td><td>{x.migration}</td></tr>
                ) : (
                  <tr key={x.id} className="infeasible"><td>{x.id} {x.name}</td><td colSpan={10}>Infeasible: {x.reasons.join("; ")}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      {a && (
        <>
          <Section title="Decision under uncertainty" aside={<span className="muted">{a.mode_label}; seed {a.seed}; {a.runtime_s} s</span>}>
            <h3 className={a.recommendation.tied || a.recommendation.fragile ? "warn-text" : ""}>{a.recommendation.headline}</h3>
            <NpvChart a={a} />
            <div className="table-wrap">
              <table>
                <thead><tr><th>Rank</th><th>Option</th><th>Status</th><th>E[incremental NPV]</th><th>90% interval</th><th>P(NPV &lt; 0)</th><th>P(meet demand)</th><th>Decision confidence</th></tr></thead>
                <tbody>
                  {a.ranking.rows.map((r) => (
                    <tr key={r.id} className={r.id === a.ranking.recommended ? "hl" : r.status !== "eligible" ? "infeasible" : ""}>
                      <td>{r.rank ?? ""}</td><td>{r.id} {r.name}</td><td>{r.status}{r.reasons ? `: ${r.reasons.join("; ")}` : ""}</td>
                      <td>{r.npv ? usd(r.npv.mean) : ""}</td><td>{r.npv ? `${usd(r.npv.p05)} to ${usd(r.npv.p95)}` : ""}</td>
                      <td>{r.npv ? pct(r.npv.p_negative) : ""}</td><td>{r.p_meet_demand != null ? pct(r.p_meet_demand) : ""}</td>
                      <td>{r.decision_confidence != null ? pct(r.decision_confidence) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">Decision confidence: {a.ranking.decision_confidence_definition}. P(meet demand) counts simulated shifts over operational and parameter uncertainty together.</p>
            {a.recommendation.paragraphs.map((p, i) => <p key={i}>{p}</p>)}
          </Section>
          <div className="grid2">
            <Section title="Expected incremental NPV vs demand"><DemandSweepChart a={a} />
              <ul>{a.demand_sweep.switches.map((w, i) => <li key={i}>Between {w.between[0]} and {w.between[1]} units/shift: {name(w.from)} → {name(w.to)}</li>)}</ul>
            </Section>
            {a.tornado && <Section title={`What moves the NPV of ${a.tornado.action}`}><TornadoChart t={a.tornado} /></Section>}
          </div>
          <div className="grid2">
            <Section title="Improvement effect switch points">
              {a.effect_sweeps.map((e) => (
                <div key={e.action}>
                  <h4>{name(e.action)}</h4>
                  <table><thead><tr><th>Effect</th><th>E[NPV]</th><th>Best alternative</th></tr></thead>
                    <tbody>{e.rows.map((r) => <tr key={r.effect_pct}><td>{num(r.effect_pct, 1)}%</td><td>{usd(r.npv_action)}</td><td>{r.best_alternative} {usd(r.npv_best_alternative)}</td></tr>)}</tbody></table>
                  <p className="muted small">{e.threshold_effect_pct != null ? `Crossing at about ${num(e.threshold_effect_pct, 1)}% (interpolated between re-simulated levels).` : "No crossing in the swept range."}</p>
                </div>
              ))}
            </Section>
            {a.two_factor && (
              <Section title="Recommended action: demand × improvement effect">
                <table className="grid-table">
                  <thead><tr><th>Effect scale ↓ / demand →</th>{a.two_factor.demands.map((d) => <th key={d}>{d}</th>)}</tr></thead>
                  <tbody>{a.two_factor.grid.map((g) => <tr key={g.effect_scale}><td>×{g.effect_scale}</td>{g.recommended_by_demand.map((r, i) => <td key={i} className={`cell-${r}`}>{r ?? "–"}</td>)}</tr>)}</tbody>
                </table>
                <p className="muted small">Scale multiplies the sampled effects of {a.two_factor.actions_scaled.join(", ")} (capped at their plausible maxima); re-simulated.</p>
              </Section>
            )}
          </div>
          <Section title="What to measure next" aside={<span className="muted">{a.measurement_priority.method}; reliability {a.measurement_priority.reliability}</span>}>
            <table><thead><tr><th>Uncertain parameter</th><th>Approx. EVPPI</th><th>Measurement</th><th>Current data</th><th>Suggested</th></tr></thead>
              <tbody>{a.measurement_priority.rows.slice(0, 5).map((r) => (
                <tr key={r.parameter}><td>{r.parameter}</td><td>{usd(r.evppi_usd)}</td><td>{r.suggestion?.what}</td><td>{r.suggestion?.current}</td><td>{r.suggestion?.suggested}</td></tr>
              ))}</tbody></table>
            <p className="muted small">Value of resolving every uncertainty (EVPI) about {usd(a.measurement_priority.evpi_usd)}. Indicative; not proof that it is safe to stop collecting data.</p>
          </Section>
        </>
      )}
    </div>
  );
}
