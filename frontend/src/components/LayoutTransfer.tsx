import { useState } from "react";
import { ciText, usd0 } from "../services/buffers";
import type { LineSpec } from "../services/line";
import {
  type CostedDesign, type Placement, type PlacementPrices, costedDesigns, handlerSentence, placeLine, placementHeadline, placementPricesChanged,
} from "../services/placement";
import { num, pct } from "./common";

type Axis = "area" | "cost";

/** Good units per shift against floor area or cost: one dot per design with its 95% interval, the line as entered as a diamond. */
export function PlacementChart({ p, pts, axis }: { p: Placement; pts: CostedDesign[]; axis: Axis }) {
  const xv = (d: CostedDesign) => (axis === "area" ? d.area_m2 : d.cost);
  const xs = pts.map(xv), xPad = Math.max(1e-9, (Math.max(...xs) - Math.min(...xs)) * 0.05), x0 = Math.min(...xs) - xPad, x1 = Math.max(...xs) + xPad;
  const ys = [...pts.flatMap((d) => [d.good_units.lo, d.good_units.hi]), p.demand];
  const yPad = Math.max(0.2, (Math.max(...ys) - Math.min(...ys)) * 0.08), y0 = Math.min(...ys) - yPad, y1 = Math.max(...ys) + yPad;
  const W = 640, H = 250, left = 44, right = 14, top = 10, bottom = 34;
  const x = (v: number) => left + ((v - x0) / (x1 - x0)) * (W - left - right);
  const y = (v: number) => top + (1 - (v - y0) / (y1 - y0)) * (H - top - bottom);
  const yTicks = [0, 1, 2, 3].map((i) => y0 + yPad + (i * (y1 - y0 - 2 * yPad)) / 3);
  const xTicks = [0, 1, 2, 3, 4].map((i) => x0 + xPad + (i * (x1 - x0 - 2 * xPad)) / 4);
  const tip = (d: CostedDesign) => `${d.label}: ${num(d.good_units.mean, 1)} units/shift (95% interval ${num(d.good_units.lo, 1)} to ${num(d.good_units.hi, 1)}), `
    + `${pct(d.share_meeting_demand)} of shifts meet demand, ${num(d.area_m2, 0)} m², ${usd0(d.cost)}`
    + `${d.is_baseline ? "" : `, ${ciText(d.vs_baseline)} against the line as entered`}${d.efficient ? "" : "; another design is at least as good on output, floor and cost"}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="intervals" role="img" aria-label={`Good units per shift against ${axis === "area" ? "floor area" : "transfer cost"}`}>
      {yTicks.map((v) => (
        <g key={v}><line x1={left} x2={W - right} y1={y(v)} y2={y(v)} stroke="#e9ecef" /><text x={left - 6} y={y(v) + 3} className="iv-axis" textAnchor="end">{num(v, 1)}</text></g>
      ))}
      {xTicks.map((v) => <text key={v} x={x(v)} y={H - bottom + 14} className="iv-axis" textAnchor="middle">{axis === "area" ? num(v, 0) : usd0(v)}</text>)}
      <text x={(left + W - right) / 2} y={H - 4} className="iv-axis" textAnchor="middle">{axis === "area" ? "floor area, m²" : "transfer and buffer cost at the prices above"}</text>
      <line x1={left} x2={W - right} y1={y(p.demand)} y2={y(p.demand)} stroke="#1d2329" strokeDasharray="4 3" />
      <text x={W - right} y={y(p.demand) - 4} className="iv-axis" textAnchor="end">demand {p.demand}</text>
      {pts.map((d) => {
        const cx = x(xv(d)), cy = y(d.good_units.mean), id = d.design.join("-");
        const colour = d.uses_handler ? "#e8590c" : "#1971c2";
        return (
          <g key={id}>
            <line x1={cx} x2={cx} y1={y(d.good_units.lo)} y2={y(d.good_units.hi)} stroke={colour} strokeOpacity={0.45} />
            {d.is_baseline
              ? <polygon data-testid="place-baseline" data-efficient={d.efficient} points={`${cx},${cy - 7} ${cx + 7},${cy} ${cx},${cy + 7} ${cx - 7},${cy}`} fill="#1d2329" stroke="#fff"><title>{`As entered. ${tip(d)}`}</title></polygon>
              : <circle data-testid={`place-${id}`} data-efficient={d.efficient} cx={cx} cy={cy} r={4.5} fill={d.efficient ? colour : "#fff"} stroke={colour} strokeWidth={1.5}><title>{tip(d)}</title></circle>}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Floor shape and conveyor or handler per gap: every design is simulated, and the designs worth a second
 * look are shown against floor area and cost. The three prices are editable and only re-cost the designs.
 */
export default function LayoutTransfer({ spec, disabled }: { spec: LineSpec; disabled?: boolean }) {
  const [res, setRes] = useState<{ key: string; p: Placement } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [axis, setAxis] = useState<Axis>("area");
  const [prices, setPrices] = useState<PlacementPrices | null>(null);
  const key = JSON.stringify(spec);
  const stale = res !== null && res.key !== key;

  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const p = await placeLine(spec, prices ?? undefined);
      setRes({ key, p }); setPrices((q) => q ?? p.prices);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const p = res?.p, pr = prices ?? p?.prices;
  const pts = p && pr ? costedDesigns(p, pr) : [];
  const price = (field: keyof PlacementPrices, label: string, unit: string, step: number) => (
    <label className="field inline">{label}
      <input type="number" min={0} step={step} value={pr![field]} aria-label={label}
        onChange={(e) => setPrices({ ...pr!, [field]: Math.max(0, Number(e.target.value) || 0) })} /> {unit}
    </label>
  );
  const hs = p ? handlerSentence(p) : null;

  return (
    <section className="card newline buffers">
      <div className="card-head">
        <h3>Layout and transfer</h3>
        <button className="primary" onClick={run} disabled={disabled || busy || spec.stations.length < 3}
          title="Simulates every floor shape (straight, or a U turning after each station) with a conveyor or the handler in each gap, then re-tests the best designs on other shifts">
          {busy ? "Comparing… (up to two minutes)" : "Compare shapes and transfers"}</button>
      </div>
      <p className="muted small">Straight or U-shaped, and a conveyor or the material handler in each gap: which designs give the most output for the floor and the money? Buffer slots stay as entered.</p>
      {err && <p role="alert" className="error">Comparison failed: {err}</p>}
      {p && pr && (
        <div className={`results ${stale ? "stale" : ""}`} data-testid="placement-results">
          <p className="headline">{placementHeadline(p, pr)}</p>
          {hs && <p>{hs}</p>}
          <div className="row" style={{ gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <span role="group" aria-label="Horizontal axis">
              <button className={axis === "area" ? "primary" : ""} onClick={() => setAxis("area")}>By floor area</button>{" "}
              <button className={axis === "cost" ? "primary" : ""} onClick={() => setAxis("cost")}>By cost</button>
            </span>
            {price("lane_usd_per_m", "Conveyor lane", "$ per m", 50)}
            {price("rack_usd_per_slot", "Rack position", "$ each", 50)}
            {price("handler_usd_per_year", "Handler", "$ per year", 1000)}
          </div>
          <PlacementChart p={p} pts={pts} axis={axis} />
          <p className="muted small">
            {pts.length} of {p.designs_simulated} designs shown: the line as entered (black diamond) and the designs no other beat on output, floor and cost together.
            {" "}Blue: conveyors only. Orange: uses the handler. Filled: still unbeaten among the designs shown, on the re-test shifts.
            {" "}The handler is counted once per line, as {usd0(pr.handler_usd_per_year)} a year over {p.horizon_years} years at {pct(p.discount_rate)}: {usd0(pr.handler_usd_per_year * p.handler_years_factor)}.
          </p>
          {placementPricesChanged(p, pr) && (
            <p className="muted small" data-testid="placement-reprice">
              These designs were chosen at {usd0(p.prices.lane_usd_per_m)} per m of lane, {usd0(p.prices.rack_usd_per_slot)} per rack position and {usd0(p.prices.handler_usd_per_year)} a year for the handler, and are re-costed at the prices above.
              {" "}Compare again to choose designs at the new prices.
            </p>
          )}
          {p.infeasible_count > 0 && <p className="muted small">{p.infeasible_count} designs could not be built and were left out, for example {p.infeasible[0].label}: {p.infeasible[0].reason}</p>}
          {stale && <p className="muted small">The line changed since this comparison; run it again to update.</p>}
          <details>
            <summary>Show details</summary>
            <table className="grid small" data-testid="placement-table">
              <thead><tr><th>Design</th><th>Floor m²</th><th>Cost</th><th>Units/shift</th><th>Shifts meeting demand</th><th>Against as entered</th></tr></thead>
              <tbody>
                {[...pts].sort((a, b) => a.cost - b.cost || a.area_m2 - b.area_m2).map((d) => (
                  <tr key={d.design.join("-")}><td>{d.label}{d.is_baseline ? " (as entered)" : ""}</td><td>{num(d.area_m2, 0)}</td><td>{usd0(d.cost)}</td>
                    <td>{num(d.good_units.mean, 1)}</td><td>{pct(d.share_meeting_demand)}</td><td>{d.is_baseline ? "" : ciText(d.vs_baseline)}</td></tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">
              {p.all_shapes ? "Every shape" : "The shape as entered, the straight line and the even U (the line is too long to try every shape here)"} times every conveyor-or-handler pattern
              was simulated on seed {p.screen.seed}, {p.screen.replications} shifts each ({p.screen.shifts_simulated.toLocaleString("en-US")} shifts). The designs shown were then simulated on {p.test.replications} other shifts (seed {p.test.seed});
              the bars are 95% intervals of the mean. With the same transfers, the shape alone moves output by at most {num(p.screen.shape_spread.max, 2)} units/shift.
              {" "}Designs with nearly the same output can swap places from one seed to the next, so read a filled dot as "worth a look". Floor area is the generated floor's width times depth.
              {" "}Prices are assumptions to replace with quotes: a list price for accumulation conveyor, the demo line's rack price, and a material handler's yearly employer cost from BLS wage data. Stations, installation and floor space are not costed.
              {" "}The headline names the cheapest and the smallest design among those that make at most 1% less than the line as entered, and the handler is said to keep up while the best design is within 1% of the best of all. {p.label}
            </p>
          </details>
        </div>
      )}
    </section>
  );
}
