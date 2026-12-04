import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../app/state";
import { Section, num } from "../components/common";
import BufferAllocation from "../components/BufferAllocation";
import HandlerDispatch from "../components/HandlerDispatch";
import LayoutTransfer from "../components/LayoutTransfer";
import NewLineEstimate from "../components/NewLineEstimate";
import ResultsView from "../components/ResultsView";
import { LinePreview, StationTable } from "../components/LineBuilder";
import { type BuildResult, type LineSpec, type LineTemplate, MAX_STATIONS, addStation, buildLine, fetchTemplates, validateSpec } from "../services/line";
import type { Project } from "../types";

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function LineField({ label, value, onChange, error, step = 1, tip, suffix }: {
  label: string; value: number | undefined; onChange: (v: number) => void; error?: string; step?: number; tip: string; suffix?: string;
}) {
  return (
    <label className="field" title={error ?? tip}>
      <span className="tip">{label}</span>
      <span className="field-input">
        <input type="number" step={step} value={value == null || Number.isNaN(value) ? "" : value} aria-invalid={!!error} className={error ? "bad" : undefined}
          onChange={(e) => onChange(e.target.value.trim() === "" ? NaN : parseFloat(e.target.value))} />
        {suffix && <span className="suffix">{suffix}</span>}
      </span>
    </label>
  );
}

export default function BuildLine({ go }: { go: (tab: string) => void }) {
  const s = useStore();
  const { lineDraft, setLineDraft } = s;
  const [templates, setTemplates] = useState<LineTemplate[]>([]);
  const [built, setBuilt] = useState<{ key: string; res: BuildResult } | null>(null);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const token = useRef(0);
  const spec = lineDraft?.spec ?? null;
  const templateId = lineDraft?.templateId ?? "";
  const simulated = lineDraft?.simulated ?? null;
  const setSpec = (x: LineSpec, tid = "") => setLineDraft((d) => ({ simulated: null, ...d, spec: x, templateId: tid }));
  const setSimulated = (v: { key: string; project: Project }) => setLineDraft((d) => (d ? { ...d, simulated: v } : d));

  useEffect(() => {
    fetchTemplates().then((ts) => {
      setTemplates(ts);
      // Seed the draft only once: a draft the user already edited (or a template they picked) wins.
      setLineDraft((d) => d ?? { spec: clone(ts[0].spec), templateId: ts[0].template_id, simulated: null });
    }, (e: Error) => setServerErr(e.message));
  }, [setLineDraft]);

  const key = useMemo(() => (spec ? JSON.stringify(spec) : ""), [spec]);
  const errors = useMemo(() => (spec ? validateSpec(spec) : {}), [spec]);
  const clientOk = Object.keys(errors).length === 0;

  // Live server check and floor plan: rebuild shortly after the last edit that passes the client checks.
  useEffect(() => {
    if (!spec || !clientOk) return;
    const my = ++token.current;
    const t = setTimeout(() => {
      buildLine(spec).then((res) => { if (my === token.current) { setBuilt({ key, res }); setServerErr(null); } },
        (e: Error) => { if (my === token.current) setServerErr(e.message); });
    }, 300);
    return () => clearTimeout(t);
  }, [key, clientOk]);

  if (!spec) return <p className="muted">{serverErr ? `Templates failed to load: ${serverErr}` : "Loading templates…"}</p>;

  const upd = (patch: Partial<LineSpec>) => setSpec({ ...spec, ...patch });
  const current = built?.key === key ? built.res : null;
  const lineErrors = Object.entries(errors).filter(([k]) => k.startsWith("line."));
  const nBad = Object.keys(errors).length;

  const simulate = async () => {
    let res = current;
    if (!res) {
      try { res = await buildLine(spec); setBuilt({ key, res }); setServerErr(null); } catch (e) { setServerErr((e as Error).message); return; }
    }
    s.simulate(res.project, 30);
    setSimulated({ key, project: res.project });
  };

  const mine = simulated && s.project === simulated.project;
  const d = mine ? s.diagnosis.job?.result : null;
  const stale = mine && simulated.key !== key;
  const demand = simulated?.project.factory.demand_units_per_shift ?? spec.demand_units_per_shift;

  return (
    <div className="page build">
      <Section title="Build line" aside={
        <div className="btns" role="group" aria-label="templates">
          {templates.map((t) => (
            <button key={t.template_id} className={t.template_id === templateId ? "chipbtn active" : "chipbtn"} title={t.provenance}
              aria-pressed={t.template_id === templateId} onClick={() => setSpec(clone(t.spec), t.template_id)}>{t.title}</button>
          ))}
        </div>}>
        <p className="muted small">Describe your serial line; the floor plan is generated for you.</p>
        <StationTable spec={spec} errors={errors} onChange={(x) => setSpec(x)} />
        <div className="btns">
          <button onClick={() => setSpec(addStation(spec))} disabled={spec.stations.length >= MAX_STATIONS}>+ Station</button>
          {nBad > 0 && <span className="error small" role="status" title={Object.values(errors).join("\n")}>{nBad} input{nBad > 1 ? "s" : ""} to fix</span>}
          {lineErrors.map(([k, m]) => <span key={k} className="error small">{m}</span>)}
        </div>
      </Section>

      <div className="grid2">
        <Section title="Shift and demand">
          <div className="fields">
            <LineField label="Demand" suffix="units/shift" value={spec.demand_units_per_shift} error={errors["line.demand"]} tip="Good units the line must ship per shift"
              onChange={(v) => upd({ demand_units_per_shift: v })} />
            <LineField label="Shift" suffix="min" value={spec.shift_minutes ?? 450} error={errors["line.shift"]} step={10} tip="Scheduled production minutes per shift (breaks excluded)"
              onChange={(v) => upd({ shift_minutes: v })} />
            <LineField label="Warm-up" suffix="min" value={spec.warmup_min ?? 120} error={errors["line.warmup"]} step={10} tip="Simulated time before the measured shift, so the line starts with realistic WIP"
              onChange={(v) => upd({ warmup_min: v })} />
            <LineField label="Margin" suffix="$/unit" value={spec.economics?.contribution_per_unit_usd ?? 80} error={errors["line.margin"]} tip="Contribution margin per good unit (economics)"
              onChange={(v) => upd({ economics: { horizon_years: 3, discount_rate: 0.1, ...spec.economics, contribution_per_unit_usd: v } })} />
            <label className="field" title="Auto: straight up to 5 stations, U-shaped beyond">
              <span className="tip">Layout</span>
              <select value={spec.shape ?? "auto"} onChange={(e) => upd({ shape: e.target.value as LineSpec["shape"], turn_after: undefined })}>
                <option value="auto">auto</option><option value="straight">straight</option><option value="u">U-shaped</option>
              </select>
            </label>
          </div>
          <p className="muted small">{spec.synthetic === false ? "Values from your data." : "Values are assumptions (synthetic) until floor data is imported."}</p>
        </Section>
        <Section title="Floor plan" aside={current ? <span className="muted small" title="Generated aisle, route nodes and footprints; all layout rules pass">
          {current.shape === "u" ? "U-shaped" : "straight"} · {num(current.floor_m[0], 1)} × {num(current.floor_m[1], 1)} m · layout OK</span> : null}>
          {current ? <LinePreview factory={current.project.factory} highlight={current.highest_load_station} />
            : <p className="muted small">{clientOk ? "Generating…" : "Fix the marked inputs to see the floor plan."}</p>}
          {serverErr && <p role="alert" className="error small">{serverErr}</p>}
        </Section>
      </div>

      <NewLineEstimate spec={spec} disabled={!clientOk} />

      <BufferAllocation spec={spec} disabled={!clientOk} />

      <LayoutTransfer spec={spec} disabled={!clientOk} />

      <HandlerDispatch spec={spec} disabled={!clientOk} />

      <section className="card simulate-card">
        <button className="primary big" onClick={simulate} disabled={!clientOk || s.diagnosis.busy && !!mine}
          title="Runs 30 independent shifts of this line in the SimPy model">{s.diagnosis.busy && mine ? "Simulating…" : "Simulate 30 shifts"}</button>
        {mine && (
          <div className="sim-results" aria-live="polite">
            {s.diagnosis.error && <p role="alert" className="error">Simulation failed: {s.diagnosis.error}</p>}
            {s.diagnosis.busy && <p className="muted small">{s.diagnosis.job?.progress ?? "queued"}</p>}
            {d && <ResultsView d={d} demand={demand} baseline={s.baseline} go={go} stale={!!stale} />}
            {stale && <p className="muted small">Edited since this run; simulate again to update.</p>}
            {d && (
              <div className="btns">
                <button onClick={() => go("diagnose")}>Diagnose →</button>
                                <button onClick={() => go("lab")}>Scenario Lab →</button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
