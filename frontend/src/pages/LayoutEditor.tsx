import { useEffect, useMemo, useRef, useState } from "react";
import { NumberField, Section, ci, num, usd } from "../components/common";
import { type ValidateResult, fetchProject, submitCompare, validateProject, waitJob } from "../services/api";
import type { Action, Comparison, Factory, Project, Rect } from "../types";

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
    assumption: "Equipment moved in the layout editor; affects the model only through route lengths and handler travel.",
    space_impact: `${Object.keys(station_moves).length} stations, ${Object.keys(buffer_footprints).length} buffers moved`,
    station_moves, buffer_footprints, node_moves,
  };
}

export default function LayoutEditor() {
  const [base, setBase] = useState<Project | null>(null);
  const [f, setF] = useState<Factory | null>(null);
  const [sel, setSel] = useState<Item | null>(null);
  const [withNode, setWithNode] = useState(true);
  const [check, setCheck] = useState<ValidateResult | null>(null);
  const [baseRoutes, setBaseRoutes] = useState<ValidateResult["routes"] | null>(null);
  const [capex, setCapex] = useState(20000);
  const [cmp, setCmp] = useState<Comparison | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const tick = useRef(0);

  useEffect(() => {
    fetchProject("demo").then((p) => { setBase(p); setF(structuredClone(p.factory)); return validateProject({ project: p }); })
      .then((v) => setBaseRoutes(v.routes)).catch((e) => setErr((e as Error).message));
  }, []);

  useEffect(() => { // validate the edited layout on the server (debounced)
    if (!base || !f) return;
    const my = ++tick.current;
    const h = setTimeout(() => {
      validateProject({ project: { ...base, factory: f } }).then((v) => my === tick.current && setCheck(v))
        .catch((e) => my === tick.current && setErr((e as Error).message));
    }, 250);
    return () => clearTimeout(h);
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
    setF(g); setCmp(null);
  };

  const compare = async () => {
    if (!base || !f) return;
    setErr(null); setBusy("submitting");
    try {
      const a = layoutAction(base.factory, f, capex);
      const p: Project = { ...base, actions: [...base.actions.filter((x) => x.type === "do_nothing"), a] };
      const job = await submitCompare({ project: p, seed: 42, reps: 30, action_ids: ["L1"] } as Parameters<typeof submitCompare>[0]);
      const done = await waitJob<Comparison>(job, (j) => setBusy(j.progress || j.status));
      setCmp(done.result);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  if (!f || !base) return <div className="page"><p className="muted">Loading the layout…</p>{err && <p className="error">{err}</p>}</div>;
  const W = f.layout.width_m, D = f.layout.depth_m, sc = 900 / W;
  const R = (r: Rect, cls: string, key: string, onClick?: () => void, label?: string) => (
    <g key={key} onClick={onClick} style={{ cursor: onClick ? "pointer" : undefined }}>
      <rect x={(r.x - r.w / 2) * sc} y={(r.y - r.d / 2) * sc} width={r.w * sc} height={r.d * sc} className={cls} />
      {label && <text x={r.x * sc} y={r.y * sc + 4} textAnchor="middle" className="plan-label">{label}</text>}
    </g>
  );
  const nodes = Object.fromEntries(f.layout.nodes.map((n) => [n.id, n]));
  const l1 = cmp?.actions.find((x) => x.id === "L1") as (Comparison["actions"][number] & { delta?: Record<string, { mean: number; lo: number | null; hi: number | null }>; reasons?: string[]; feasible?: boolean }) | undefined;
  return (
    <div className="page">
      <Section title="Layout & Flow: floor plan editor" aside={<span className="muted small">clearances and aisles are design assumptions, not certified safety standards</span>}>
        <svg viewBox={`0 0 ${W * sc} ${D * sc}`} className="plan" role="img" aria-label="floor plan">
          <rect x={0} y={0} width={W * sc} height={D * sc} className="plan-floor" />
          {f.layout.aisles.map((a, i) => R(a, "plan-aisle", `a${i}`))}
          {f.layout.keep_out.map((k) => R(k.rect, "plan-keepout", k.id, undefined, k.name))}
          {f.layout.edges.map(([a, b]) => <line key={a + b} x1={nodes[a].x * sc} y1={nodes[a].y * sc} x2={nodes[b].x * sc} y2={nodes[b].y * sc} className="plan-edge" />)}
          {f.buffers.map((b) => R(b.footprint, `plan-buffer ${sel?.id === b.id ? "sel" : ""}`, b.id, () => setSel({ kind: "buffer", id: b.id }), b.id))}
          {f.stations.map((s) => R(s.footprint, `plan-station ${sel?.id === s.id ? "sel" : ""}`, s.id, () => setSel({ kind: "station", id: s.id }), s.id))}
          {f.layout.nodes.map((n) => <circle key={n.id} cx={n.x * sc} cy={n.y * sc} r={3} className="plan-node" />)}
        </svg>
        <div className="controls">
          {sel && rect ? (
            <>
              <b>{sel.kind} {sel.id}</b>
              <NumberField label="x (m)" value={rect.x} step={0.25} onChange={(v) => move("x", v)} />
              <NumberField label="y (m)" value={rect.y} step={0.25} onChange={(v) => move("y", v)} />
              <label className="field"><span>Move its route node too</span><input type="checkbox" checked={withNode} onChange={(e) => setWithNode(e.target.checked)} /></label>
            </>
          ) : <span className="muted">Click a station or buffer to move it.</span>}
          <button onClick={() => { setF(structuredClone(base.factory)); setCmp(null); }}>Reset layout</button>
        </div>
      </Section>
      <div className="grid2">
        <Section title="Feasibility (checked by the backend)">
          {!check ? <p className="muted">checking…</p> : check.layout_feasible ? <p data-testid="layout-ok">Feasible: no overlap, bounds, aisle or connectivity issue.</p> : (
            <ul data-testid="layout-issues">{check.layout_issues.map((i, k) => <li key={k} className="error">{i.code}: {i.message}</li>)}</ul>
          )}
          <div className="table-wrap"><table><thead><tr><th>Handler route</th><th>Length now (m)</th><th>Demo (m)</th><th>Loaded travel (min)</th></tr></thead>
            <tbody>{check && Object.entries(check.routes).map(([k, r]) => (
              <tr key={k}><td>{r.from} → {r.to}</td><td>{num(r.length_m, 1)}</td><td>{num(baseRoutes?.[k]?.length_m, 1)}</td><td>{num(r.loaded_travel_min, 2)}</td></tr>))}</tbody></table></div>
        </Section>
        <Section title="Simulate this layout (paired, 30 replications)">
          <NumberField label="Assumed relocation CAPEX" value={capex} step={1000} min={0} onChange={setCapex} suffix="USD" />
          <button onClick={compare} disabled={!!busy || !check?.layout_feasible}>Run paired comparison</button>
          {busy && <span className="muted"> Running: {busy}</span>}
          {err && <p role="alert" className="error">{err}</p>}
          {l1 && (l1.feasible === false ? <p className="error">Infeasible: {(l1.reasons ?? []).join("; ")}</p> : l1.delta && (
            <ul data-testid="layout-result">
              <li>Good units/shift vs demo: {ci(l1.delta.good_units, 2, true)}</li>
              <li>Handler distance per unit (m): {ci(l1.delta.handler_distance_per_unit_m, 2, true)}</li>
              <li>Handler utilization: {ci(l1.delta.handler_utilization, 3, true)}</li>
              <li>CAPEX {usd(capex)} (assumption). Economics of layout options are in Scenarios A/B/C.</li>
            </ul>))}
        </Section>
      </div>
    </div>
  );
}
