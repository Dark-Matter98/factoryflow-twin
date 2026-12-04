import {
  Bar, BarChart, CartesianGrid, ComposedChart, ErrorBar, Legend, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { STATE_COLORS, usd } from "../components/common";
import type { Analysis, CompareAction, LossRow, Probe, TimeSeries } from "../types";

const PALETTE = ["#1971c2", "#e8590c", "#2f9e44", "#7048e8", "#c2255c", "#0c8599", "#868e96"];

export function OutputChart({ ts }: { ts: TimeSeries }) {
  const data = ts.t.map((t, i) => ({ t, good: ts.cum_good[i], released: ts.cum_released[i], demand: ts.demand_line[i] }));
  return (
    <ResponsiveContainer width="100%" height={240}>
      <LineChart data={data} margin={{ left: 0, right: 12, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="t" unit=" min" type="number" domain={[0, "dataMax"]} />
        <YAxis />
        <Tooltip />
        <Legend />
        <Line dataKey="good" name="Good units (cumulative)" stroke={PALETTE[0]} dot={false} />
        <Line dataKey="released" name="Released" stroke={PALETTE[6]} dot={false} strokeDasharray="4 2" />
        <Line dataKey="demand" name="Demand pace" stroke={PALETTE[1]} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function WipBufferChart({ ts }: { ts: TimeSeries }) {
  const ids = Object.keys(ts.buffers);
  const data = ts.t.map((t, i) => Object.fromEntries([["t", t], ["WIP", ts.wip[i]], ...ids.map((b) => [b, ts.buffers[b][i]])]));
  return (
    <ResponsiveContainer width="100%" height={240}>
      <LineChart data={data} margin={{ left: 0, right: 12, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="t" unit=" min" type="number" domain={[0, "dataMax"]} />
        <YAxis allowDecimals={false} />
        <Tooltip />
        <Legend />
        <Line dataKey="WIP" stroke="#212529" dot={false} strokeWidth={2} />
        {ids.map((b, i) => <Line key={b} dataKey={b} stroke={PALETTE[i % PALETTE.length]} dot={false} type="stepAfter" />)}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function StateTimeline({ ts, horizon }: { ts: TimeSeries; horizon: number }) {
  const servers = [...new Set(ts.state_timeline.map((r) => r[0]))].sort();
  const W = 1000, rowH = 18, left = 50;
  return (
    <svg viewBox={`0 0 ${W} ${servers.length * rowH + 24}`} className="timeline" role="img" aria-label="Station state timeline">
      {servers.map((s, i) => (
        <g key={s} transform={`translate(0,${i * rowH})`}>
          <text x={0} y={13} className="tl-label">{s}</text>
          {ts.state_timeline.filter((r) => r[0] === s).map(([, st, a, b], j) => (
            <rect key={j} x={left + (a / horizon) * (W - left)} width={Math.max(0.5, ((b - a) / horizon) * (W - left))} y={2} height={rowH - 4}
              fill={STATE_COLORS[st] ?? "#ccc"}><title>{`${s} ${st} ${a.toFixed(1)}–${b.toFixed(1)} min`}</title></rect>
          ))}
        </g>
      ))}
      {[0, 90, 180, 270, 360, 450].filter((t) => t <= horizon).map((t) => (
        <text key={t} x={left + (t / horizon) * (W - left)} y={servers.length * rowH + 16} className="tl-axis" textAnchor="middle">{t}</text>
      ))}
    </svg>
  );
}

export function LossChart({ losses }: { losses: LossRow[] }) {
  const data = losses.map((r) => ({
    station: r.station_id, busy: r.busy.mean, blocked: r.blocked.mean, transfer_wait: r.transfer_wait.mean,
    starved: r.starved.mean, down: r.down.mean,
  }));
  const keys = ["busy", "blocked", "transfer_wait", "starved", "down"] as const;
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ left: 0, right: 12, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="station" />
        <YAxis tickFormatter={(v) => `${Math.round(v * 100)}%`} domain={[0, 1]} />
        <Tooltip formatter={(v) => `${(Number(v) * 100).toFixed(1)}%`} />
        <Legend />
        {keys.map((k) => <Bar key={k} dataKey={k} stackId="s" fill={STATE_COLORS[k === "down" ? "failed" : k]} name={k.replace("_", " ")} />)}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ProbeChart({ probes }: { probes: Probe[] }) {
  const data = probes.slice(0, 10).map((p) => ({
    label: p.label, mean: p.delta_good_units.mean,
    err: p.delta_good_units.lo == null ? 0 : [p.delta_good_units.mean - p.delta_good_units.lo, p.delta_good_units.hi! - p.delta_good_units.mean],
  }));
  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart data={data} layout="vertical" margin={{ left: 150, right: 16 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis type="number" unit=" u" />
        <YAxis type="category" dataKey="label" width={150} tick={{ fontSize: 11 }} />
        <Tooltip formatter={(v) => `${Number(v).toFixed(2)} good units/shift`} />
        <ReferenceLine x={0} stroke="#495057" />
        <Bar dataKey="mean" fill="#1971c2" name="Gain in good units/shift (95% CI)">
          <ErrorBar dataKey="err" width={4} stroke="#212529" direction="x" />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ComparisonChart({ actions, demand }: { actions: CompareAction[]; demand: number }) {
  const data = actions.filter((a) => a.feasible && a.kpis).map((a) => {
    const g = a.kpis!.good_units;
    return { id: a.id, mean: g.mean, err: g.lo == null ? 0 : [g.mean - g.lo, g.hi! - g.mean] };
  });
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ left: 0, right: 12, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="id" />
        <YAxis domain={[(m: number) => Math.floor(m - 4), (m: number) => Math.ceil(m + 2)]} allowDecimals={false} />
        <Tooltip formatter={(v) => `${Number(v).toFixed(1)} good units/shift`} />
        <ReferenceLine y={demand} stroke="#e8590c" label={{ value: `demand ${demand}`, position: "insideTopRight" }} />
        <Bar dataKey="mean" fill="#2f9e44" name="Good units/shift (95% CI of mean)">
          <ErrorBar dataKey="err" width={6} stroke="#212529" />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function NpvChart({ a }: { a: Analysis }) {
  const data = a.ranking.rows.filter((r) => r.npv).map((r) => ({
    id: r.id, mean: r.npv!.mean, err: [r.npv!.mean - r.npv!.p05, r.npv!.p95 - r.npv!.mean],
  }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ left: 20, right: 12, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="id" />
        <YAxis tickFormatter={(v) => `${Math.round(v / 1000)}k`} />
        <Tooltip formatter={(v) => usd(Number(v))} />
        <ReferenceLine y={0} stroke="#495057" />
        <Bar dataKey="mean" fill="#1971c2" name="E[incremental NPV] (whiskers: 5th to 95th percentile over epistemic draws)">
          <ErrorBar dataKey="err" width={6} stroke="#212529" />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function DemandSweepChart({ a }: { a: Analysis }) {
  const ids = Object.keys(a.demand_sweep.rows[0]?.npv ?? {});
  const data = a.demand_sweep.rows.map((r) => ({ demand: r.demand, ...r.npv }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={data} margin={{ left: 20, right: 12, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="demand" type="number" domain={["dataMin", "dataMax"]} unit=" u" />
        <YAxis tickFormatter={(v) => `${Math.round(v / 1000)}k`} domain={[-60000, "auto"]} allowDataOverflow />
        <Tooltip formatter={(v) => usd(Number(v))} />
        <Legend />
        <ReferenceLine x={a.ranking.demand} stroke="#adb5bd" strokeDasharray="3 3" />
        {ids.map((id, i) => <Line key={id} dataKey={id} stroke={PALETTE[i % PALETTE.length]} dot={false} />)}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function TornadoChart({ t }: { t: NonNullable<Analysis["tornado"]> }) {
  const data = t.drivers.map((d) => ({
    driver: `${d.driver} (${d.low_label} / ${d.high_label})`,
    low: d.npv_low - t.npv_at_base, high: d.npv_high - t.npv_at_base,
  }));
  return (
    <ResponsiveContainer width="100%" height={40 + 34 * data.length}>
      <ComposedChart data={data} layout="vertical" margin={{ left: 200, right: 16 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis type="number" tickFormatter={(v) => `${Math.round(v / 1000)}k`} />
        <YAxis type="category" dataKey="driver" width={200} tick={{ fontSize: 11 }} />
        <Tooltip formatter={(v) => usd(Number(v))} />
        <Legend />
        <ReferenceLine x={0} stroke="#495057" />
        <Bar dataKey="low" fill="#e8590c" name="Change in NPV at low value" />
        <Bar dataKey="high" fill="#1971c2" name="Change in NPV at high value" />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
