// Buffer allocation (W2): simple splits and a short search at the line's slot total, re-tested on another seed.
// Mirrors POST /api/line/buffers (backend/app/api/line.py).
import { getJson } from "./api";
import type { LineSpec } from "./line";

export interface Ci { mean: number; lo: number; hi: number }
export interface BufferDesign {
  name: "current" | "even" | "concentrated" | "search"; label: string; allocation: number[]; slots: number;
  good_units: Ci; share_meeting_demand: number; vs_current: Ci | null; extra_area_m2: number;
}
export interface BufferComparison {
  buffers: string[]; stations: string[]; budget: number; demand: number; bottleneck_station: string; designs: BufferDesign[];
  best_simple: "current" | "even" | "concentrated"; search_vs_best_simple: Ci;
  stripped: { allocation: number[]; slots_removed: number; vs_current: Ci };
  search: { seed: number; replications: number; shifts_simulated: number; moves: Record<string, number> };
  test: { seed: number; replications: number; level: number };
  label: string; synthetic_inputs: boolean;
}

export const compareBuffers = (spec: LineSpec, seed = 42) =>
  getJson<BufferComparison>("/api/line/buffers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec, seed }) });

const signed = (v: number, d = 1) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}`;
export const ciText = (c: Ci, d = 1) => `${signed(c.mean, d)} (${signed(c.lo, d)} to ${signed(c.hi, d)})`;

/** The design with the largest gain over the current split whose 95% interval is above zero, or null. */
export function bestDesign(b: BufferComparison): BufferDesign | null {
  const better = b.designs.filter((d) => d.vs_current !== null && d.vs_current.lo > 0);
  if (better.length === 0) return null;
  const top = better.reduce((a, d) => (d.vs_current!.mean > a.vs_current!.mean ? d : a));
  if (top.name !== "search") return top;
  // The search is named only when it beats the best simple split with an interval above zero.
  // Otherwise the simple split is the finding, and it is named when it beats the current split itself.
  if (b.search_vs_best_simple.lo > 0) return top;
  return better.find((d) => d.name === b.best_simple) ?? top;
}

/** One sentence for the comparison, built only from the returned numbers. */
export function bufferHeadline(b: BufferComparison): string {
  const top = bestDesign(b);
  if (!top) return `No tested split of the ${b.budget} buffer slots beats the current one; the differences are within noise.`;
  return `"${top.label}" makes ${ciText(top.vs_current!)} units/shift more than the current split, with the same ${b.budget} slots.`;
}

// Output against total buffer slots and buffer CAPEX. Mirrors POST /api/line/buffers/curve.
export interface CurvePoint {
  slots: number; allocation: number[]; good_units: Ci; share_meeting_demand: number; vs_current: Ci;
  extra_area_m2: number; capex_usd: number; lane_slots: number; rack_slots: number; efficient: boolean;
}
export interface BufferPrices { lane_usd_per_m: number; rack_usd_per_slot: number }
export interface BufferCurve {
  buffers: string[]; stations: string[]; kinds: ("conveyor" | "rack")[]; slot_price_usd: number[]; prices: BufferPrices;
  conveyor_pitch_m: number; demand: number; points: CurvePoint[]; current: CurvePoint;
  search: { seed: number; replications: number }; test: { seed: number; replications: number; level: number };
  label: string; synthetic_inputs: boolean;
}
export type CostedPoint = CurvePoint & { cost: number; isCurrent: boolean };

/** With `prices`, the designs are chosen by gain per dollar at those prices; without, at the server's default prices. */
export const curveBuffers = (spec: LineSpec, prices?: BufferPrices, seed = 42) =>
  getJson<BufferCurve>("/api/line/buffers/curve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec, seed, ...(prices ?? {}) }) });

/** True when the prices on screen are not the ones the curve's designs were chosen at. */
export const pricesChanged = (c: BufferCurve, prices: BufferPrices) =>
  prices.lane_usd_per_m !== c.prices.lane_usd_per_m || prices.rack_usd_per_slot !== c.prices.rack_usd_per_slot;

/** Buffer CAPEX of an allocation: a lane slot is one pitch of conveyor, a rack slot is one position. */
export function capexOf(c: BufferCurve, allocation: number[], prices: BufferPrices): number {
  return allocation.reduce((sum, n, i) => sum + n * (c.kinds[i] === "conveyor" ? prices.lane_usd_per_m * c.conveyor_pitch_m : prices.rack_usd_per_slot), 0);
}

/** True where no other design costs no more and makes no less, with one of the two strictly better. */
export function efficientFlags(points: { cost: number; output: number }[]): boolean[] {
  return points.map((p) => !points.some((q) => q.cost <= p.cost && q.output >= p.output && (q.cost < p.cost || q.output > p.output)));
}

/** The curve's designs and the configured one, costed at the given prices. The configured design is last. */
export function costedPoints(c: BufferCurve, prices: BufferPrices): CostedPoint[] {
  const all = [...c.points.map((p) => ({ ...p, isCurrent: false })), { ...c.current, isCurrent: true }]
    .map((p) => ({ ...p, cost: capexOf(c, p.allocation, prices) }));
  const flags = efficientFlags(all.map((p) => ({ cost: p.cost, output: p.good_units.mean })));
  return all.map((p, i) => ({ ...p, efficient: flags[i] }));
}

/** Below this share of output, a difference is described as none: "as much as", "flat". A wording choice. */
export const FLAT_SHARE = 0.0025;

/** The design with the fewest slots, and fewer than the configured one, that makes as much: at most FLAT_SHARE of output less. */
export function matchingPoint(c: BufferCurve): CurvePoint | null {
  const floor = -FLAT_SHARE * c.current.good_units.mean;
  return c.points.find((p) => p.slots < c.current.slots && p.vs_current.mean >= floor) ?? null;
}

/** The smallest slot total after which no larger total on the curve adds more than FLAT_SHARE of output. */
export function flatFrom(c: BufferCurve): number | null {
  const pts = c.points;
  for (let i = 0; i < pts.length - 1; i++) {
    const best = Math.max(...pts.slice(i + 1).map((p) => p.good_units.mean));
    if (best - pts[i].good_units.mean < FLAT_SHARE * pts[i].good_units.mean) return pts[i].slots;
  }
  return null;
}

export const usd0 = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;

/** One or two sentences for the curve, built only from the returned numbers and the prices in use. */
export function curveHeadline(c: BufferCurve, prices: BufferPrices): string {
  const m = matchingPoint(c), flat = flatFrom(c), cur = c.current;
  const first = m
    ? `${m.slots} well-placed slots make as much as the configured ${cur.slots}, within ${(FLAT_SHARE * 100).toFixed(2)}% (${m.good_units.mean.toFixed(1)} against ${cur.good_units.mean.toFixed(1)} units/shift), for ${usd0(capexOf(c, m.allocation, prices))} of buffers against ${usd0(capexOf(c, cur.allocation, prices))}.`
    : `No design with fewer slots makes as much as the configured ${cur.slots} (${cur.good_units.mean.toFixed(1)} units/shift, ${usd0(capexOf(c, cur.allocation, prices))} of buffers).`;
  const last = c.points[c.points.length - 1].slots;
  const second = flat === null ? ` Output is still rising at ${last} slots.` : ` Above ${flat} slots, more buffer adds under ${(FLAT_SHARE * 100).toFixed(2)}% of output.`;
  return first + second;
}

/** Below this share of output, the loss from cutting the far slots is described as almost nothing. A wording choice. */
export const FAR_SLOTS_IDLE_SHARE = 0.0025;

/** What the slots away from the bottleneck are worth, from the stripped-buffer test. */
export function strippedSentence(b: BufferComparison): string | null {
  const s = b.stripped;
  if (s.slots_removed === 0) return null;
  const current = b.designs.find((d) => d.name === "current")!.good_units.mean;
  const idle = -s.vs_current.mean < FAR_SLOTS_IDLE_SHARE * current;
  return idle
    ? `The ${s.slots_removed} slots that do not touch ${b.bottleneck_station} add almost nothing: cutting them costs ${ciText(s.vs_current, 2)} units/shift.`
    : `Buffers away from ${b.bottleneck_station} matter on this line: cutting ${s.slots_removed} of their slots costs ${ciText(s.vs_current, 2)} units/shift.`;
}
