// Layout and transfer (W2): every floor shape times conveyor or handler per gap, against floor area and cost.
// Mirrors POST /api/line/placement (backend/app/api/line.py, analysis/placement.py).
import { getJson } from "./api";
import { type Ci, ciText, usd0 } from "./buffers";
import type { LineSpec } from "./line";

export interface PlacementPrices { lane_usd_per_m: number; rack_usd_per_slot: number; handler_usd_per_year: number }
export interface PlacementDesign {
  design: number[]; label: string; shape: "straight" | "u"; turn_after: number | null; handler_gaps: number;
  area_m2: number; lane_m: number; positions: number; uses_handler: boolean; cost_usd: number;
  good_units: Ci; share_meeting_demand: number; vs_baseline: Ci; efficient: boolean; is_baseline: boolean;
}
export interface HandlerGapRow { handler_gaps: number; designs: number; best: number; worst: number; mean: number }
export interface Placement {
  stations: string[]; demand: number; prices: PlacementPrices; handler_years_factor: number; horizon_years: number; discount_rate: number;
  designs_tried: number; designs_simulated: number; all_shapes: boolean; infeasible: { label: string; reason: string }[]; infeasible_count: number;
  screen: { seed: number; replications: number; shifts_simulated: number; by_handler_gaps: HandlerGapRow[]; shape_spread: { patterns: number; max: number; median: number } };
  baseline: PlacementDesign; designs: PlacementDesign[];
  test: { seed: number; replications: number; level: number }; label: string; synthetic_inputs: boolean;
}
export type CostedDesign = PlacementDesign & { cost: number };

/** With `prices`, the server costs the designs at those prices; without, at its defaults. */
export const placeLine = (spec: LineSpec, prices?: PlacementPrices, seed = 42) =>
  getJson<Placement>("/api/line/placement", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec, seed, ...(prices ?? {}) }) });

export const placementPricesChanged = (p: Placement, prices: PlacementPrices) =>
  (Object.keys(p.prices) as (keyof PlacementPrices)[]).some((k) => p.prices[k] !== prices[k]);

/** Transfer and buffer cost of a design: lanes by built length, rack and staging positions, and the handler once when used. */
export const costOf = (p: Placement, d: PlacementDesign, prices: PlacementPrices) =>
  d.lane_m * prices.lane_usd_per_m + d.positions * prices.rack_usd_per_slot + (d.uses_handler ? prices.handler_usd_per_year * p.handler_years_factor : 0);

/** True where no other design is at least as good on output, floor area and cost and better on one. */
export function efficient3(points: { area: number; cost: number; output: number }[]): boolean[] {
  return points.map((a) => !points.some((b) => b.area <= a.area && b.cost <= a.cost && b.output >= a.output
    && (b.area < a.area || b.cost < a.cost || b.output > a.output)));
}

/** The line as entered first, then the other designs, costed at the given prices with their efficient flags. */
export function costedDesigns(p: Placement, prices: PlacementPrices): CostedDesign[] {
  const all = [p.baseline, ...p.designs].map((d) => ({ ...d, cost: costOf(p, d, prices) }));
  const flags = efficient3(all.map((d) => ({ area: d.area_m2, cost: d.cost, output: d.good_units.mean })));
  return all.map((d, i) => ({ ...d, efficient: flags[i] }));
}

/** Below this share of the best output, a handler count is said to keep up. A wording choice. */
export const KEEPS_UP_SHARE = 0.01;

/** The largest number of handler gaps whose best design still makes within KEEPS_UP_SHARE of the best of all. */
export function handlerLimit(p: Placement): { gaps: number; next: HandlerGapRow | null; best: number } {
  const rows = p.screen.by_handler_gaps, best = Math.max(...rows.map((r) => r.best));
  const ok = rows.filter((r) => r.best >= best * (1 - KEEPS_UP_SHARE)).map((r) => r.handler_gaps);
  const gaps = Math.max(...ok);
  return { gaps, next: rows.find((r) => r.handler_gaps === gaps + 1) ?? null, best };
}

/** One sentence on how many gaps the one handler can serve, or null when no design uses the handler. */
export function handlerSentence(p: Placement): string | null {
  const { gaps, next, best } = handlerLimit(p);
  if (p.screen.by_handler_gaps.every((r) => r.handler_gaps === 0)) return null;
  if (!next) return `The one handler keeps up with every gap of this line: the best design with ${gaps} handler gaps makes within ${(KEEPS_UP_SHARE * 100).toFixed(0)}% of the best of all.`;
  return `The one handler keeps up with ${gaps} gap${gaps === 1 ? "" : "s"}: the best design with ${next.handler_gaps} handler gaps makes ${next.best.toFixed(1)} units/shift against ${best.toFixed(1)} for the best of all.`;
}

/** The headline, built only from the returned numbers and the prices in use. */
export function placementHeadline(p: Placement, prices: PlacementPrices): string {
  const all = costedDesigns(p, prices), base = all[0], others = all.slice(1);
  if (others.length === 0) return `No other design was worth a second look; the line as entered makes ${base.good_units.mean.toFixed(1)} units/shift.`;
  // Cheapest and smallest are taken among the designs that make at most KEEPS_UP_SHARE less than the line as entered.
  const close = others.filter((d) => d.vs_baseline.mean >= -KEEPS_UP_SHARE * base.good_units.mean);
  const within = `within ${(KEEPS_UP_SHARE * 100).toFixed(0)}% of the output as entered`;
  const cheapest = close.length ? close.reduce((a, d) => (d.cost < a.cost ? d : a)) : null;
  const smallest = close.length ? close.reduce((a, d) => (d.area_m2 < a.area_m2 ? d : a)) : null;
  const better = others.filter((d) => d.vs_baseline.lo > 0);
  const most = better.length ? better.reduce((a, d) => (d.vs_baseline.mean > a.vs_baseline.mean ? d : a)) : null;
  const parts: string[] = [];
  if (cheapest && cheapest.cost < base.cost) {
    parts.push(`Cheapest ${within}: "${cheapest.label}" makes ${ciText(cheapest.vs_baseline)} units/shift, for ${usd0(cheapest.cost)} of transfer equipment against ${usd0(base.cost)}.`);
  }
  if (smallest && smallest.area_m2 < base.area_m2 && smallest !== cheapest) {
    parts.push(`Smallest floor ${within}: "${smallest.label}", ${smallest.area_m2.toFixed(0)} m² against ${base.area_m2.toFixed(0)} m² (${ciText(smallest.vs_baseline)} units/shift, ${usd0(smallest.cost)}).`);
  }
  parts.push(most
    ? `Most output: "${most.label}", ${ciText(most.vs_baseline)} units/shift for ${usd0(most.cost)} on ${most.area_m2.toFixed(0)} m².`
    : `No design makes more than the line as entered (${base.good_units.mean.toFixed(1)} units/shift).`);
  return parts.join(" ");
}
