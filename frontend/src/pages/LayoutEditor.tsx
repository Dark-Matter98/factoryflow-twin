import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../app/state";
import { NumberField, Section, num } from "../components/common";
import LayoutReviewEvidence from "../components/LayoutReviewEvidence";
import { type ValidateResult, validateProject, waitJob } from "../services/api";
import { downloadText } from "../services/download";
import { previewLayout, reviewLayout, type LayoutReview } from "../services/layoutReview";
import type { Action, Factory, Project, Rect } from "../types";

type Item = { kind: "station" | "buffer"; id: string };

/** The edited layout as a real layout action: footprints and route nodes move; nothing else changes. */
export function layoutAction(base: Factory, edited: Factory, capex: number): Action {
  const station_moves: Record<string, Rect> = {};
  const buffer_footprints: Record<string, Rect> = {};
  const node_moves: Record<string, { x: number; y: number }> = {};
  edited.stations.forEach((s, i) => { if (JSON.stringify(s.footprint) !== JSON.stringify(base.stations[i].footprint)) station_moves[s.id] = s.footprint; });
  edited.buffers.forEach((b, i) => { if (JSON.stringify(b.footprint) !== JSON.stringify(base.buffers[i].footprint)) buffer_footprints[b.id] = b.footprint; });
  edited.layout.nodes.forEach((n, i) => { const o = base.layout.nodes[i]; if (n.x !== o.x || n.y !== o.y) node_moves[n.id] = { x: n.x, y: n.y }; });
  return {
    id: "L1", type: "layout", name: "Edited layout (Layout & Flow)", capex_usd: capex, opex_usd_per_year: 0, lead_time_weeks: 2,
    assumption: "Edited equipment footprints and route geometry with the operating assumptions of the active project.",
    space_impact: `${Object.keys(station_moves).length} stations, ${Object.keys(buffer_footprints).length} buffers moved`,
    station_moves, buffer_footprints, node_moves,
    ...(JSON.stringify(base.layout.edges) === JSON.stringify(edited.layout.edges) ? {} : {edges: edited.layout.edges}),
  };
}

export default function LayoutEditor() {
  const {project, seed, baselineError} = useStore();
  if (!project) return <p className="muted">{baselineError || "Loading the active project…"}</p>;
  return <LayoutWorkspace key={JSON.stringify([project, seed])} base={project} seed={seed}/>;
}

function LayoutWorkspace({base, seed}: {base: Project; seed: number}) {
  const [f, setF] = useState<Factory>(base.factory);
  const [sel, setSel] = useState<Item | null>(null);
  const [withNode, setWithNode] = useState(true);
  const [validated, setValidated] = useState<{factory: Factory; result: ValidateResult} | null>(null);
  const check = validated?.factory === f ? validated.result : null;
  const [baseRoutes, setBaseRoutes] = useState<ValidateResult["routes"] | null>(null);
  const [capex, setCapex] = useState(20000);
  const [cmp, setCmp] = useState<LayoutReview | null>(null);
  const [preset, setPreset] = useState<Action | null>(null);
  const [external, setExternal] = useState<Action | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const layouts = [...base.actions.filter(a => a.type === "layout" && a.id !== external?.id), ...(external ? [external] : [])];
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    validateProject({project: {...base, actions: []}}).then(result => {
      if (current) setBaseRoutes(result.routes);
    }).catch(e => current && setErr((e as Error).message));
    return () => {current = false;};
  }, [base]);
  useEffect(() => {
    let current = true;
    const h = setTimeout(() => {
      validateProject({ project: { ...base, factory: f, actions: [] } }).then((result) => {
        if (!current) return;
        setValidated({factory: f, result});
      }).catch((e) => current && setErr((e as Error).message));
    }, 250);
    return () => { current = false; clearTimeout(h); };
  }, [f, base]);

  const rect = useMemo(() => {
    if (!f || !sel) return null;
    return sel.kind === "station" ? f.stations.find((s) => s.id === sel.id)!.footprint : f.buffers.find((b) => b.id === sel.id)!.footprint;
  }, [f, sel]);

  const move = (axis: "x" | "y", v: number) => {
    if (!f || !sel || !rect) return;
    const g = structuredClone(f);
    const delta = v - rect[axis];
    const r = sel.kind === "station" ? g.stations.find((s) => s.id === sel.id)!.footprint : g.buffers.find((b) => b.id === sel.id)!.footprint;
    r[axis] = v;
    if (withNode) {
      const nodeId = sel.kind === "station" ? g.stations.find((s) => s.id === sel.id)!.node : g.buffers.find((b) => b.id === sel.id)!.node;
      const n = g.layout.nodes.find((q) => q.id === nodeId);
      if (n) n[axis] = Math.round((n[axis] + delta) * 100) / 100;
    }
    setF(g); setCmp(null); setErr(null);
  };

  const geometry = layoutAction(base.factory, f, capex);
  let newId = "L1";
  for (let n = 2; base.actions.some(a => a.id === newId); n++) newId = "L" + n;
  const action = {...geometry, id: preset?.id ?? newId, name: preset?.name ?? "Edited floor layout",
    lead_time_weeks: preset?.lead_time_weeks ?? geometry.lead_time_weeks,
    opex_usd_per_year: preset?.opex_usd_per_year ?? 0};
  async function loadProposal(id: string) {
    setErr(null); setCmp(null); setSel(null);
    const chosen = layouts.find(a => a.id === id);
    if (!chosen) { setF(base.factory); setPreset(null); setCapex(20000); return; }
    setBusy("checking proposal");
    try {
      const edited = await previewLayout(base, chosen);
      setF(edited); setPreset(chosen); setCapex(chosen.capex_usd);
    } catch (e) { setErr((e as Error).message); } finally {setBusy(null);}
  }
  async function importProposal(selected: File) {
    setErr(null); setBusy("checking submitted plan");
    try {
      const submitted = JSON.parse(await selected.text()) as Project;
      const candidates = submitted.actions?.filter(a => a.type === "layout");
      if (!submitted.factory || candidates?.length !== 1) throw Error("Choose a proposal project containing its reference factory and one layout action.");
      const candidate = candidates[0];
      const edited = await previewLayout(base, candidate, submitted.factory);
      setExternal(candidate); setPreset(candidate); setF(edited); setCapex(candidate.capex_usd); setSel(null); setCmp(null);
    } catch (e) {
      setErr(`Submission rejected. The displayed layout is still ${preset?.name ?? "the editor draft"}. ${(e as Error).message}`);
    } finally {setBusy(null);}
  }
  function exportProposal() {
    const project = {...base, actions: [...base.actions.filter(a => a.type === "do_nothing" && a.id !== action.id), action]};
    downloadText("factoryflow-layout-proposal.json", JSON.stringify(project, null, 2), "application/json");
  }
  const compare = async () => {
    setErr(null); setCmp(null); setBusy("submitting");
    try {
      const job = await reviewLayout(base, action, seed);
      const done = await waitJob<LayoutReview>(job, (j) => setBusy(j.progress || j.status));
      setCmp(done.result);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  const W = f.layout.width_m, D = f.layout.depth_m, sc = 900 / W;
  const R = (r: Rect, cls: string, key: string, onClick?: () => void, label?: string) => (
    <g key={key} onClick={onClick} style={{ cursor: onClick ? "pointer" : undefined }}>
      <rect x={(r.x - r.w / 2) * sc} y={(r.y - r.d / 2) * sc} width={r.w * sc} height={r.d * sc} className={cls} />
      {label && <text x={r.x * sc} y={r.y * sc + 4} textAnchor="middle" className="plan-label">{label}</text>}
    </g>
  );
  const nodes = Object.fromEntries(f.layout.nodes.map((n) => [n.id, n]));
  return (
    <div className="page">
      <Section title="Floor plan review" aside={<span className="muted small">{base.factory.meta.name} · {W} × {D} m</span>}>
        <div className="controls"><label className="field">Layout proposal<select disabled={!!busy || !baseRoutes} value={preset?.id ?? ""} onChange={e => void loadProposal(e.target.value)}>
          <option value="">Edit the current layout</option>{layouts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <button disabled={!!busy || !baseRoutes} onClick={() => file.current?.click()}>Import design proposal</button>
          <input hidden ref={file} type="file" accept="application/json,.json" onChange={e => {const selected = e.target.files?.[0]; e.target.value = ""; if (selected) void importProposal(selected);}}/>
          <button disabled={!!busy} onClick={exportProposal}>Download proposal project</button></div>
        <p className="muted small">Exchange a proposal project with the line designer. Import checks its reference against the active factory plan before applying the moves. Modeled clearance is {f.layout.clearance_m} m.</p>
        <svg viewBox={`0 0 ${W * sc} ${D * sc}`} className="plan" role="img" aria-label="floor plan">
          <rect x={0} y={0} width={W * sc} height={D * sc} className="plan-floor" />
          {f.layout.aisles.map((a, i) => R(a, "plan-aisle", `a${i}`))}
          {f.layout.keep_out.map((k) => R(k.rect, "plan-keepout", k.id, undefined, k.name))}
          {f.layout.edges.map(([a, b]) => <line key={a + b} x1={nodes[a].x * sc} y1={nodes[a].y * sc} x2={nodes[b].x * sc} y2={nodes[b].y * sc} className="plan-edge" />)}
          {f.buffers.map((b) => R(b.footprint, `plan-buffer ${sel?.id === b.id ? "sel" : ""}`, b.id, () => setSel({ kind: "buffer", id: b.id }), b.id))}
          {f.stations.map((s) => R(s.footprint, `plan-station ${sel?.id === s.id ? "sel" : ""}`, s.id, () => setSel({ kind: "station", id: s.id }), s.id))}
          {f.layout.nodes.map((n) => <circle key={n.id} cx={n.x * sc} cy={n.y * sc} r={3} className="plan-node" />)}
        </svg>
        <fieldset className="controls" disabled={!!busy}>
          {sel && rect ? (
            <>
              <b>{sel.kind} {sel.id}</b>
              <NumberField label="x (m)" value={rect.x} step={0.25} onChange={(v) => move("x", v)} />
              <NumberField label="y (m)" value={rect.y} step={0.25} onChange={(v) => move("y", v)} />
              <label className="field"><span>Move its route node too</span><input type="checkbox" checked={withNode} onChange={(e) => setWithNode(e.target.checked)} /></label>
            </>
          ) : <span className="muted">Click a station or buffer to move it.</span>}
          <button onClick={() => void loadProposal("")}>Reset layout</button>
        </fieldset>
      </Section>
      <div className="grid2">
        <Section title="Feasibility (checked by the backend)">
          {!check ? <p className="muted">checking…</p> : check.layout_feasible ? <p data-testid="layout-ok">Feasible: no overlap, bounds, aisle or connectivity issue.</p> : (
            <ul data-testid="layout-issues">{check.layout_issues.map((i, k) => <li key={k} className="error">{i.code}: {i.message}</li>)}</ul>
          )}
          <div className="table-wrap"><table><thead><tr><th>Handler route</th><th>Proposed (m)</th><th>Reference (m)</th><th>Loaded travel (min)</th></tr></thead>
            <tbody>{check && Object.entries(check.routes).map(([k, r]) => (
              <tr key={k}><td>{r.from} → {r.to}</td><td>{num(r.length_m, 1)}</td><td>{num(baseRoutes?.[k]?.length_m, 1)}</td><td>{num(r.loaded_travel_min, 2)}</td></tr>))}</tbody></table></div>
        </Section>
        <Section title="Simulate this layout (paired, 30 replications)">
          <fieldset disabled={!!busy}><NumberField label="Assumed relocation CAPEX" value={capex} step={1000} min={0} onChange={v => {setCapex(Math.max(0, v)); setCmp(null);}} suffix="USD" /></fieldset>
          <button onClick={compare} disabled={!!busy || !check?.layout_feasible || !baseRoutes}>Run paired comparison</button>
          {busy && <span className="muted"> Running: {busy}</span>}
          {err && <p role="alert" className="error">{err}</p>}
        </Section>
      </div>
      <LayoutReviewEvidence project={base} seed={seed} action={action} review={cmp} check={check} referenceRoutes={baseRoutes}/>
    </div>
  );
}
