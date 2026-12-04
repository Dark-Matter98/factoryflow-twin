import { useState } from "react";
import {
  type BufferCurve, type BufferPrices, type CostedPoint, costedPoints, curveBuffers, curveHeadline, pricesChanged, usd0,
} from "../services/buffers";
import type { LineSpec } from "../services/line";
import { num, pct } from "./common";

type Axis = "slots" | "capex";

/** Good units per shift against total slots or buffer CAPEX: one dot per design, a 95% band, the configured design as a diamond. */
export function CurveChart({ c, pts, axis }: { c: BufferCurve; pts: CostedPoint[]; axis: Axis }) {
  const xv = (p: CostedPoint) => (axis === "slots" ? p.slots : p.cost);
  const curve = pts.filter((p) => !p.isCurrent).sort((a, b) => xv(a) - xv(b) || a.slots - b.slots);
  const cur = pts.find((p) => p.isCurrent)!;
  const xs = pts.map(xv), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const ys = [...pts.flatMap((p) => [p.good_units.lo, p.good_units.hi]), c.demand];
  const yPad = Math.max(0.2, (Math.max(...ys) - Math.min(...ys)) * 0.08), y0 = Math.min(...ys) - yPad, y1 = Math.max(...ys) + yPad;
  const W = 640, H = 250, left = 44, right = 14, top = 10, bottom = 34;
  const x = (v: number) => left + ((v - x0) / Math.max(1e-9, x1 - x0)) * (W - left - right);
  const y = (v: number) => top + (1 - (v - y0) / (y1 - y0)) * (H - top - bottom);
  const band = [...curve.map((p) => `${x(xv(p))},${y(p.good_units.hi)}`), ...[...curve].reverse().map((p) => `${x(xv(p))},${y(p.good_units.lo)}`)].join(" ");
  const yTicks = [0, 1, 2, 3].map((i) => y0 + yPad + (i * (y1 - y0 - 2 * yPad)) / 3);
  const xTicks = axis === "slots" ? curve.filter((_, i) => i % Math.ceil(curve.length / 10) === 0).map((p) => p.slots) : [0, 1, 2, 3, 4].map((i) => x0 + (i * (x1 - x0)) / 4);
  const tip = (p: CostedPoint) => `${p.slots} slots (${p.allocation.join(", ")}): ${num(p.good_units.mean, 1)} units/shift (95% interval ${num(p.good_units.lo, 1)} to ${num(p.good_units.hi, 1)}), `
    + `${pct(p.share_meeting_demand)} of shifts meet demand, buffers ${usd0(p.cost)}${p.efficient ? "" : "; another design makes as much for no more money"}`;
  const cx = x(xv(cur)), cy = y(cur.good_units.mean);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="intervals" role="img" aria-label={`Good units per shift against ${axis === "slots" ? "total buffer slots" : "buffer CAPEX"}`}>
      {yTicks.map((v) => (
        <g key={v}><line x1={left} x2={W - right} y1={y(v)} y2={y(v)} stroke="#e9ecef" /><text x={left - 6} y={y(v) + 3} className="iv-axis" textAnchor="end">{num(v, 1)}</text></g>
      ))}
      {xTicks.map((v) => <text key={v} x={x(v)} y={H - bottom + 14} className="iv-axis" textAnchor="middle">{axis === "slots" ? v : usd0(v)}</text>)}
      <text x={(left + W - right) / 2} y={H - 4} className="iv-axis" textAnchor="middle">{axis === "slots" ? "total buffer slots" : "buffer CAPEX at the prices above"}</text>
      <line x1={left} x2={W - right} y1={y(c.demand)} y2={y(c.demand)} stroke="#1d2329" strokeDasharray="4 3" />
      <text x={W - right} y={y(c.demand) - 4} className="iv-axis" textAnchor="end">demand {c.demand}</text>
      <polygon points={band} fill="#1971c2" fillOpacity={0.15} />
      <polyline points={curve.map((p) => `${x(xv(p))},${y(p.good_units.mean)}`).join(" ")} fill="none" stroke="#1971c2" strokeWidth={1.5} />
      {curve.map((p) => (
        <circle key={p.slots} data-testid={`curve-${p.slots}`} data-efficient={p.efficient} cx={x(xv(p))} cy={y(p.good_units.mean)} r={4}
          fill={p.efficient ? "#1971c2" : "#fff"} stroke="#1971c2" strokeWidth={1.5}><title>{tip(p)}</title></circle>
      ))}
      <polygon data-testid="curve-current" data-efficient={cur.efficient} points={`${cx},${cy - 7} ${cx + 7},${cy} ${cx},${cy + 7} ${cx - 7},${cy}`} fill="#e8590c" stroke="#fff">
        <title>{`As configured. ${tip(cur)}`}</title></polygon>
    </svg>
  );
}

/**
 * Output against the total number of buffer slots and against what the buffers cost, with lane and
 * rack slots priced separately. The prices are editable and only re-cost the designs; nothing is re-simulated.
 */
export default function SlotsCurve({ spec, disabled }: { spec: LineSpec; disabled?: boolean }) {
  const [res, setRes] = useState<{ key: string; c: BufferCurve } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [axis, setAxis] = useState<Axis>("slots");
  const [prices, setPrices] = useState<BufferPrices | null>(null);
  const key = JSON.stringify(spec);
  const stale = res !== null && res.key !== key;

  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const c = await curveBuffers(spec, prices ?? undefined);
      setRes({ key, c }); setPrices((p) => p ?? c.prices);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const c = res?.c, p = prices ?? c?.prices;
  const pts = c && p ? costedPoints(c, p) : [];
  const cur = pts.find((q) => q.isCurrent);
  const price = (field: keyof BufferPrices, label: string, unit: string) => (
    <label className="field inline">{label}
      <input type="number" min={0} step={50} value={p![field]} aria-label={label}
        onChange={(e) => setPrices({ ...p!, [field]: Math.max(0, Number(e.target.value) || 0) })} /> {unit}
    </label>
  );

  return (
    <div className="slots-curve">
      <div className="card-head">
        <h4>How many slots, and what do they cost?</h4>
        <button onClick={run} disabled={disabled || busy || spec.stations.length < 3}
          title="Builds a design for every slot total, one added slot at a time, and simulates each on shifts the builder did not use">
          {busy ? "Drawing… (up to a minute)" : "Draw slots curve"}</button>
      </div>
      {err && <p role="alert" className="error">Curve failed: {err}</p>}
      {c && p && cur && (
        <div className={`results ${stale ? "stale" : ""}`} data-testid="curve-results">
          <p className="headline">{curveHeadline(c, p)}</p>
          <div className="row" style={{ gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <span role="group" aria-label="Horizontal axis">
              <button className={axis === "slots" ? "primary" : ""} onClick={() => setAxis("slots")}>By slots</button>{" "}
              <button className={axis === "capex" ? "primary" : ""} onClick={() => setAxis("capex")}>By CAPEX</button>
            </span>
            {price("lane_usd_per_m", "Conveyor lane", "$ per m")}
            {price("rack_usd_per_slot", "Rack position", "$ each")}
          </div>
          <CurveChart c={c} pts={pts} axis={axis} />
          <p className="muted small">
            Filled dots: no other design makes as much for less money. Orange diamond: the line as configured ({cur.slots} slots: {cur.lane_slots} lane, {cur.rack_slots} rack; {usd0(cur.cost)}).
            {" "}A lane slot is {num(c.conveyor_pitch_m, 2)} m of conveyor ({usd0(p.lane_usd_per_m * c.conveyor_pitch_m)}); a rack slot is {usd0(p.rack_usd_per_slot)}.
          </p>
          {pricesChanged(c, p) && (
            <p className="muted small" data-testid="curve-reprice">
              These designs were chosen at {usd0(c.prices.lane_usd_per_m)} per m of lane and {usd0(c.prices.rack_usd_per_slot)} per rack position, and are re-costed at the prices above.
              {" "}Draw the curve again to choose designs at the new prices.
            </p>
          )}
          {stale && <p className="muted small">The line changed since this curve; draw it again to update.</p>}
          <details>
            <summary>Show details</summary>
            <p className="muted small">
              Designs were chosen on seed {c.search.seed} ({c.search.replications} shifts per candidate) and simulated on {c.test.replications} other shifts (seed {c.test.seed}).
              The band is the 95% interval of the mean. Prices are assumptions to replace with quotes: the lane price is a list price for zero-pressure accumulation conveyor,
              the rack price comes from the demo line's rack action; installation and floor space are not included. Each design adds the slot with the largest gain per dollar to the one before it. Changing a price re-costs the designs shown; drawing again chooses designs at the new prices.
              {" "}A design is said to make as much as the configured one when it makes at most 0.25% less, and output is called flat when more slots add under 0.25% of it. {c.label}
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
