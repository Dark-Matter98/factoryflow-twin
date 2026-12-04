import { useStore } from "../app/state";
import { JobLine, Kpi, Section, SyntheticBadge, ci, num, pct, usd } from "../components/common";
import { ScenarioSummary } from "./Scenarios";

export default function Overview({ go }: { go: (tab: string) => void }) {
  const { project, baseline, baselineError, diagnosis, analysis } = useStore();
  if (!project) return <p>Loading project…</p>;
  const f = project.factory;
  const d = diagnosis.job?.result;
  const a = analysis.job?.result;
  const rec = a?.ranking.rows.find((r) => r.id === a.ranking.recommended);
  const base = a?.ranking.rows.find((r) => r.type === "do_nothing");
  const gap = d ? f.demand_units_per_shift - d.good_units.mean : null;
  return (
    <div className="page">
      <div className="hero">
        <div>
          <h1>{f.meta.name}</h1>
          <p className="muted">{f.meta.description}</p>
          <p><SyntheticBadge /> Scenario: baseline line, {f.calendar.scheduled_min} production min/shift, demand {f.demand_units_per_shift} units/shift.</p>
        </div>
        <div className="hero-actions">
          <button onClick={() => go("factory")}>Explore 3D Factory</button>
          <button className="primary" onClick={() => go("lab")}>Compare Improvements</button>
        </div>
      </div>
      <Section title="Three management cases" aside={<button onClick={() => go("scenarios")}>Open Scenarios A/B/C</button>}>
        <ScenarioSummary onOpen={() => go("scenarios")} />
        <p className="muted small">Stored detailed results from scripts/run_management.py. P(meet) includes parameter and operational uncertainty; the service target is a management assumption. The section below is the single-project demo view.</p>
      </Section>
      {baselineError && <p role="alert" className="error">{baselineError}</p>}
      <JobLine name="diagnosis" state={diagnosis} />
      <JobLine name="decision analysis" state={analysis} />
      <div className="kpis">
        <Kpi label="Demand" value={`${f.demand_units_per_shift} units/shift`} sub={`takt ${num(f.calendar.scheduled_min / f.demand_units_per_shift, 2)} min`} />
        <Kpi label="Simulated baseline output" value={d ? `${num(d.good_units.mean)} units/shift` : "…"}
          sub={d ? `configured parameters; 95% CI ${num(d.good_units.lo)} to ${num(d.good_units.hi)} over ${d.replications} replications` : ""} />
        <Kpi label="Output gap vs demand" value={gap == null ? "…" : gap > 0 ? `${num(gap)} short` : `${num(-gap)} above`}
          sub={d ? `on average; ${pct(1 - d.share_meeting_demand)} of simulated shifts still miss demand` : ""} tone={gap != null && gap > 0 ? "bad" : "warn"} />
        <Kpi label="Effective system cycle" value={d ? `${num(d.effective_cycle_min, 2)} min` : "…"} sub="scheduled minutes / good units" />
        <Kpi label="Best feasible action" value={rec ? rec.id : "…"} sub={rec?.name} tone={a?.recommendation.tied ? "warn" : "good"} />
        <Kpi label="Expected incremental NPV" value={rec?.npv ? usd(rec.npv.mean) : "…"}
          sub={rec?.npv ? `90% interval ${usd(rec.npv.p05)} to ${usd(rec.npv.p95)}` : ""} />
        <Kpi label="Chance of meeting demand" value={rec?.p_meet_demand != null ? pct(rec.p_meet_demand) : "…"}
          sub={base?.p_meet_demand != null ? `baseline ${pct(base.p_meet_demand)} (operational + parameter uncertainty)` : ""} />
      </div>
      {a && (
        <Section title="Engineering recommendation" aside={<span className="muted">{a.mode_label}, seed {a.seed}</span>}>
          <h3 className={a.recommendation.tied || a.recommendation.fragile ? "warn-text" : ""}>{a.recommendation.headline}</h3>
          {a.recommendation.paragraphs.map((p, i) => <p key={i}>{p}</p>)}
        </Section>
      )}
      {d && (
        <Section title={gap != null && gap > 0 ? "Why output falls short" : "What limits output (and why some shifts miss demand)"}>
          <ul>{d.hypothesis.statements.map((s, i) => <li key={i}>{s}</li>)}</ul>
          <p className="muted">{d.hypothesis.label}. Baseline flow time {ci(d.flow_time_mean)} min, WIP {ci(d.wip_avg)} units.</p>
        </Section>
      )}
      {baseline && (
        <p className="muted small">Replay run shown elsewhere: <code>{baseline.run_id}</code> ({baseline.kpis.good_units} good units in that single shift).</p>
      )}
    </div>
  );
}
