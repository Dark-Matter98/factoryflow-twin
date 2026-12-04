import { useEffect, useMemo, useState } from "react";
import { NumberField, Section, ci, num, pct, usd } from "../components/common";
import { waitJob } from "../services/api";
import {
  type DisruptionResult, type GrowthResult, type Management, type ScenarioView, fetchManagement, isDisruption,
  listScenarios, submitManagement,
} from "../services/scenarios";

const STATUS_TEXT: Record<string, string> = {
  meets_target: "meets the service target",
  meets_on_average_shift_risk: "meets demand on average, with shift-level risk",
  mean_capacity_shortfall: "mean capacity shortfall",
};

export function ScenarioCards({ scenarios, selected, onSelect }: {
  scenarios: ScenarioView[]; selected?: string; onSelect?: (id: string) => void;
}) {
  return (
    <div className="scenario-cards">
      {scenarios.map((s) => {
        const b = s.stored_baseline?.service;
        const id = s.config.scenario_id;
        return (
          <button key={id} className={`scenario-card ${selected === id ? "active" : ""}`} onClick={() => onSelect?.(id)}
            aria-pressed={selected === id} data-scenario={id}>
            <div className="sc-id">{id}</div>
            <div className="sc-title">{s.config.title}</div>
            <div className="muted small">{s.config.label}</div>
            {b ? (
              <div className="sc-kpis">
                <span>{num(b.good_units.mean)} good/shift vs {s.demand}</span>
                <span>{b.shifts_meeting_demand}/{b.n_shifts} shifts meet demand</span>
                <span>E[shortfall] {num(b.expected_shortfall.mean, 2)}</span>
              </div>
            ) : <div className="muted small">no stored baseline run</div>}
            {s.outages.map((o) => (
              <div key={o.id} className="badge down">{o.station} outage, shift min {o.start_shift_min} to {o.end_shift_min} (hypothetical)</div>
            ))}
          </button>
        );
      })}
    </div>
  );
}

/** Side-by-side summary of the stored management result of every scenario (Overview, spec 21.7). */
export function ScenarioSummary({ onOpen }: { onOpen?: (id: string) => void }) {
  const [rows, setRows] = useState<{ s: ScenarioView; m: Management | null }[]>([]);
  useEffect(() => {
    listScenarios().then((ss) => Promise.all(ss.map((s) => fetchManagement(s.config.scenario_id)
      .then((m) => ({ s, m })).catch(() => ({ s, m: null }))))).then(setRows).catch(() => setRows([]));
  }, []);
  if (!rows.length) return <p className="muted">Loading the scenario summary…</p>;
  return (
    <div className="table-wrap">
      <table data-testid="scenario-summary">
        <thead><tr><th>Scenario</th><th>Baseline (configured, 30 shifts)</th><th>Economic optimum</th><th>Service plan (95% target)</th></tr></thead>
        <tbody>{rows.map(({ s, m }) => {
          const b = s.stored_baseline?.service;
          const id = s.config.scenario_id;
          return (
            <tr key={id}>
              <td>{onOpen ? <button className="linklike" onClick={() => onOpen(id)}>{id}</button> : id}<div className="muted small">{s.config.label}</div></td>
              <td>{b ? `${num(b.good_units.mean)} vs demand ${s.demand}; ${b.shifts_meeting_demand}/${b.n_shifts} shifts meet it` : "n/a"}</td>
              {!m ? <td colSpan={2} className="muted">no stored management result</td> : isDisruption(m) ? (
                <><td>Immediate: best net value {m.immediate.best_net_value}; backlog cleared by {m.immediate.least_cost_backlog_clearance ?? "none"}</td>
                  <td>{m.immediate.headline}</td></>
              ) : (<><td>{m.economic_optimum.headline}</td><td>{m.service_constrained.headline}</td></>)}
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

function GrowthView({ m }: { m: GrowthResult }) {
  const phys = useMemo(() => Object.fromEntries(m.physical.rows.map((r) => [r.id, r])), [m]);
  const m2 = useMemo(() => Object.fromEntries(m.service_constrained.rows.map((r) => [r.id, r])), [m]);
  const demands = m.demand_switch_table.map((r) => r.demand);
  const [demand, setDemand] = useState(m.demand_switch_table.find((r) => r.demand === phys.A0?.service?.demand)?.demand ?? demands[0]);
  const sw = m.demand_switch_table.reduce((a, r) => (Math.abs(r.demand - demand) < Math.abs(a.demand - demand) ? r : a));
  const t = m.economic_optimum.tie;
  return (
    <>
      <div className="grid2">
        <Section title="Mode 1: economic optimum">
          <p className="headline" data-testid="mode1">{m.economic_optimum.headline}</p>
          {t && <p className="muted small">Top two {t.first} vs {t.second}: difference {usd(t.diff_mean)} (95% CI {usd(t.diff_ci95[0])} to {usd(t.diff_ci95[1])}); {t.reason}. Rule: {t.rule}.</p>}
        </Section>
        <Section title={`Mode 2: service-constrained (target ${pct(m.service_target)})`}>
          <p className={`headline ${m.service_constrained.recommended ? "" : "warn"}`} data-testid="mode2">{m.service_constrained.headline}</p>
          {m.service_constrained.closest_to_target && (
            <p className="muted small">Closest option: {m.service_constrained.closest_to_target.id}, P(meet) {pct(m.service_constrained.closest_to_target.p_meet_demand)},
              E[shortfall] {num(m.service_constrained.closest_to_target.expected_shortfall, 2)} units/shift.</p>
          )}
          <p className="muted small">The target is a {m.service_target_label}.</p>
        </Section>
      </div>
      <Section title="Options: production and economics" aside={<span className="muted small">{m.combinations_note}</span>}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Option</th><th>Feasible</th><th>Good units/shift (configured)</th><th>Shifts meeting demand</th><th>P(meet), with parameter uncertainty</th>
                <th>E[shortfall]</th><th>p90 shortfall</th><th>E[NPV] (p05 to p95)</th><th>Best in draws</th><th>CAPEX</th><th>OPEX/yr</th><th>Lead (wk)</th><th>Constraint</th><th>Mode 2</th></tr>
            </thead>
            <tbody>
              {m.economic_optimum.rows.map((r) => {
                const p = phys[r.id];
                const s = p?.service;
                return (
                  <tr key={r.id} className={r.id === m.service_constrained.recommended ? "row-service" : r.id === m.economic_optimum.recommended ? "row-econ" : ""}>
                    <td title={p?.assumption}>{r.id} {r.name}</td>
                    <td>{r.status === "infeasible" ? <span className="error" title={(r.reasons ?? []).join("; ")}>no: {(r.reasons ?? [])[0]}</span> : "yes"}</td>
                    <td>{s ? ci(s.good_units) : ""}</td>
                    <td>{s ? `${s.shifts_meeting_demand}/${s.n_shifts}` : ""}</td>
                    <td>{pct(r.p_meet_demand)}</td>
                    <td>{r.shortfall ? num(r.shortfall.expected, 2) : ""}</td>
                    <td>{r.shortfall ? num(r.shortfall.p90, 1) : ""}</td>
                    <td>{r.npv ? `${usd(r.npv.mean)} (${usd(r.npv.p05)} to ${usd(r.npv.p95)})` : ""}</td>
                    <td>{pct(r.decision_confidence)}</td>
                    <td>{usd(r.capex_usd)}</td><td>{usd(r.opex_usd_per_year)}</td><td>{r.lead_time_weeks}</td>
                    <td>{p?.constraint_moves ?? ""}</td>
                    <td>{m2[r.id]?.status === "eligible" ? "eligible" : m2[r.id]?.status?.replace("_", " ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted small">{m.p_meet_definition} {m.physical.uncertainty}. Economics: {m.draws} posterior draws x {m.reps} replications; NPV is the expected 3-year incremental NPV vs no action.</p>
      </Section>
      <Section title="Where the choice changes with demand" aside={<span className="muted small">recomputed from the same runs; output does not depend on the target</span>}>
        <label className="field"><span>Demand {demand} units/shift</span>
          <input type="range" min={Math.min(...demands)} max={Math.max(...demands)} step={1} value={demand} aria-label="demand slider"
            onChange={(e) => setDemand(parseInt(e.target.value, 10))} />
        </label>
        <p data-testid="switch">At demand {sw.demand}: economic optimum <b>{sw.economic_optimum ?? "none"}</b>; service-compliant plan <b>{sw.service_constrained ?? "NO TESTED ACTION MEETS THE SERVICE TARGET"}</b>; baseline P(meet) {pct(sw.p_meet_baseline)}.</p>
        <div className="table-wrap"><table><thead><tr><th>Demand</th>{m.demand_switch_table.map((r) => <th key={r.demand}>{r.demand}</th>)}</tr></thead>
          <tbody>
            <tr><td>Economic optimum</td>{m.demand_switch_table.map((r) => <td key={r.demand}>{r.economic_optimum ?? "none"}</td>)}</tr>
            <tr><td>Service-compliant</td>{m.demand_switch_table.map((r) => <td key={r.demand}>{r.service_constrained ?? "none meets"}</td>)}</tr>
          </tbody></table></div>
      </Section>
    </>
  );
}

function DisruptionView({ m }: { m: DisruptionResult }) {
  const b = m.backlog_trajectory.no_action;
  return (
    <>
      <Section title="Immediate responses on the disrupted shift" aside={<span className="muted small">{m.immediate.rule}</span>}>
        <p className="headline warn" data-testid="c-immediate">{m.immediate.headline}</p>
        <p>Best net value per incident: <b>{m.immediate.best_net_value}</b>. Least-cost response that clears the backlog in at least {pct(m.service_target)} of incidents: <b>{m.immediate.least_cost_backlog_clearance ?? "none"}</b>.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Response</th><th>Same-shift good units</th><th>P(meet same shift)</th><th>Shortfall at cutoff</th><th>Late units recovered</th><th>Backlog after</th><th>Backlog cleared</th><th>Cost</th><th>Net value vs none</th></tr></thead>
          <tbody>{m.immediate.rows.map((r) => r.incident && (
            <tr key={r.id}><td title={r.assumption}>{r.id} {r.name}</td><td>{ci(r.incident.same_shift_good)}</td><td>{pct(r.incident.p_meet_same_shift)}</td>
              <td>{num(r.incident.shortfall_at_cutoff.mean, 2)}</td><td>{num(r.incident.late_units_recovered.mean, 2)}</td>
              <td>{num(r.incident.backlog_after_response.mean, 2)}</td><td>{pct(r.incident.p_backlog_cleared_by_response)}</td>
              <td>{usd(r.incident.event_cost_usd)}</td><td>{usd(r.incident.net_value_vs_no_action_usd)}</td></tr>))}
          </tbody></table></div>
        <p className="muted small">Late units count as recovered only because late delivery is assumed acceptable ({m.late_delivery_accepted ? "yes" : "no"}); same-shift attainment never counts them.</p>
      </Section>
      <div className="grid2">
        <Section title="Backlog with no response (continuous multi-shift run)">
          <div className="table-wrap"><table><thead><tr><th>Shift</th>{b.backlog_mean.map((_, i) => <th key={i}>{i + 1}</th>)}</tr></thead>
            <tbody><tr><td>Mean backlog</td>{b.backlog_mean.map((x, i) => <td key={i}>{num(x)}</td>)}</tr>
              <tr><td>Cleared</td>{b.p_backlog_cleared.map((x, i) => <td key={i}>{pct(x)}</td>)}</tr></tbody></table></div>
          <p className="muted small">{b.note}</p>
        </Section>
        <Section title="Preventive investments (cannot rescue the disrupted shift)">
          <div className="table-wrap"><table><thead><tr><th>Option</th><th>Units saved per outage</th><th>Units per normal shift</th><th>NPV at {m.preventive.assumed_outages_per_year}/yr</th><th>Break-even outages/yr</th><th>Lead (wk)</th></tr></thead>
            <tbody>{m.preventive.rows.filter((r) => r.type !== "do_nothing").map((r) => (
              <tr key={r.id}><td title={r.assumption}>{r.id} {r.name}</td><td>{num(r.units_saved_per_outage_shift, 1)}</td><td>{num(r.units_gained_per_normal_shift, 2)}</td>
                <td>{usd(r.npv_at_assumed_frequency)}</td><td>{num(r.break_even_outages_per_year ?? null, 1)}</td><td>{r.lead_time_weeks}</td></tr>))}
            </tbody></table></div>
          <p className="muted small">{m.preventive.note}</p>
        </Section>
      </div>
    </>
  );
}

export default function Scenarios({ onReplay }: { onReplay?: (scenarioId: string) => void }) {
  const [scenarios, setScenarios] = useState<ScenarioView[]>([]);
  const [sel, setSel] = useState("A_CURRENT_100");
  const [m, setM] = useState<Management | null>(null);
  const [target, setTarget] = useState(95);
  const [mode, setMode] = useState<"quick" | "detailed">("quick");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [source, setSource] = useState("");

  useEffect(() => { listScenarios().then(setScenarios).catch((e) => setErr((e as Error).message)); }, []);
  useEffect(() => {
    setM(null); setErr(null);
    fetchManagement(sel).then((r) => { setM(r); setSource("stored detailed result (scripts/run_management.py)"); })
      .catch(() => setSource("no stored result: press Run"));
  }, [sel]);

  const run = async () => {
    setErr(null); setBusy("submitting");
    try {
      const job = await submitManagement({ scenario_id: sel, service_target: target / 100, mode });
      const done = await waitJob<Management>(job, (j) => setBusy(j.progress || j.status));
      setM(done.result); setSource(`${mode} run ${done.job_id} (${done.progress === "cached" ? "cached" : "computed now"})`);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const cfg = scenarios.find((s) => s.config.scenario_id === sel)?.config;
  return (
    <div className="page">
      <Section title="Management scenarios" aside={<span className="muted small" title="Named, versioned scenario files in data/scenarios/. A built line runs in Diagnose, Scenario Lab and 3D.">demo presets of the demo line</span>}>
        <ScenarioCards scenarios={scenarios} selected={sel} onSelect={setSel} />
      </Section>
      <Section title="Side-by-side summary"><ScenarioSummary onOpen={setSel} /></Section>
      {cfg && (
        <Section title={`${cfg.scenario_id}: ${cfg.title}`} aside={onReplay && <button onClick={() => onReplay(sel)}>Replay in 3D</button>}>
          <p><b>Question:</b> {cfg.question}</p>
          <p className="muted small">{cfg.notes.join(" ")}</p>
          <div className="controls">
            <NumberField label="Service target" value={target} onChange={setTarget} min={50} max={100} step={1} suffix="% of shifts" />
            <label className="field"><span>Mode</span>
              <select value={mode} onChange={(e) => setMode(e.target.value as "quick" | "detailed")}>
                <option value="quick">quick (20 x 5, preview)</option><option value="detailed">detailed (60 x 8)</option>
              </select></label>
            <button onClick={run} disabled={!!busy}>Run</button>
            {busy && <span className="muted" aria-live="polite">Running: {busy}</span>}
          </div>
          {err && <p role="alert" className="error">{err}</p>}
          <p className="muted small">Showing: {source}{m ? `; project ${m.project_hash}` : ""}</p>
          {m && "baseline_status" in m && (
        <p data-testid="baseline-status">Baseline ({STATUS_TEXT[m.baseline_status.code] ?? m.baseline_status.code}): {m.baseline_status.text}.</p>
      )}
        </Section>
      )}
      {m && (isDisruption(m) ? <DisruptionView m={m} /> : <GrowthView m={m} key={m.scenario_id + m.service_target} />)}
    </div>
  );
}
