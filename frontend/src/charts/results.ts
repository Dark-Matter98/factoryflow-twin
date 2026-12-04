/** Pure helpers for the charts-first results view: histogram bins, the gauge arc and the shift picker. */

export interface Bin { lo: number; hi: number; label: string; count: number; meets: boolean; reps: number[] }

/**
 * Bins of good units per shift. Good units are whole numbers, so bins are whole-unit ranges
 * [lo, hi]. The bin edges are aligned to the demand, so no bin mixes shifts that met demand
 * with shifts that missed it.
 */
export function histogramBins(values: number[], demand: number, maxBins = 24): Bin[] {
  if (!values.length) return [];
  const d = Math.ceil(demand);
  const min = Math.floor(Math.min(...values)), max = Math.floor(Math.max(...values));
  const width = Math.max(1, Math.ceil((max - min + 1) / maxBins));
  // First edge at or below the minimum, a whole number of widths away from the demand.
  const start = d - Math.ceil((d - min) / width) * width;
  const bins: Bin[] = [];
  for (let lo = start; lo <= max; lo += width) {
    const hi = lo + width - 1;
    bins.push({ lo, hi, label: width === 1 ? `${lo}` : `${lo}–${hi}`, count: 0, meets: lo >= d, reps: [] });
  }
  values.forEach((v, rep) => {
    const b = bins[Math.floor((Math.floor(v) - start) / width)];
    b.count++;
    b.reps.push(rep);
  });
  return bins;
}

export interface ShiftPick { rep: number; units: number }

/**
 * The best, median and worst shift, as replication indices. Ties go to the lowest replication.
 * The median is the lower middle shift, so it is always a shift that was simulated.
 */
export function pickShifts(values: number[]): { best: ShiftPick; median: ShiftPick; worst: ShiftPick } | null {
  if (!values.length) return null;
  const order = values.map((units, rep) => ({ rep, units })).sort((a, b) => a.units - b.units || a.rep - b.rep);
  const top = order[order.length - 1].units;
  return { worst: order[0], median: order[Math.floor((order.length - 1) / 2)], best: order.find((x) => x.units === top)! };
}

/** Share of shifts at or above demand. */
export const shareMeeting = (values: number[], demand: number) =>
  values.length ? values.filter((v) => v >= demand).length / values.length : 0;

/** SVG path of a half-circle gauge filled to `p` (0 to 1), centre (cx, cy), radius r, drawn left to right. */
export function gaugeArc(p: number, cx: number, cy: number, r: number): string {
  const q = Math.min(1, Math.max(0, p));
  const a = Math.PI * (1 - q);
  const x = cx + r * Math.cos(a), y = cy - r * Math.sin(a);
  return `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`;
}

/** A new seed that differs from the current one; `rand` is injectable for tests. */
export function nextSeed(current: number, rand: () => number = Math.random): number {
  const s = 1 + Math.floor(rand() * 999_999);
  return s === current ? (s % 999_999) + 1 : s;
}
