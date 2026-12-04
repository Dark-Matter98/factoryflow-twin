// New line estimate (W1): cycle times corrected by reference stations, and a ramp forecast.
// Mirrors POST /api/line/estimate (backend/app/api/line.py).
import { getJson } from "./api";
import type { LineSpec } from "./line";

export interface Interval { lo: number; median: number; hi: number }
export interface StationEstimate {
  index: number; station_id: string; name: string; process: string; machines: number; manual: boolean; standard_min: number;
  cycle_at_reference_min: Interval; learning_rate: Interval; p_slowest_at_reference: number; reference_stations: number;
}
export interface NewLineEstimate {
  units_seen: number; first_unit: number; demand: number; level: number; horizon_shifts: number; reference_unit: number;
  efficiency: number; trust_in_references: number; synthetic_inputs: boolean; label: string; stations: StationEstimate[];
  ramp: {
    reach_shift: { lo: number | null; median: number | null; hi: number | null }; p_not_within_horizon: number;
    capacity_path: { lo: number[]; median: number[]; hi: number[] };
  };
}
export interface ReferenceStation { process: string; ratio: number }
export interface EstimateRequest {
  spec: LineSpec; references?: ReferenceStation[]; pilot?: { first_unit: number; cycles_min: number[][] }; trust_in_references?: number;
}

export const estimateNewLine = (req: EstimateRequest) =>
  getJson<NewLineEstimate>("/api/line/estimate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) });

/**
 * Pilot cycles typed or pasted as text: one line per station, minutes separated by commas, spaces or tabs.
 * Blank text means no pilot cycles. Every station needs the same number of cycles.
 */
export function parsePilot(text: string, stations: number): { rows: number[][] | null; error: string | null } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return { rows: null, error: null };
  if (lines.length !== stations) return { rows: null, error: `Give one line per station: ${stations} lines, got ${lines.length}.` };
  const rows = lines.map((l) => l.split(/[\s,;]+/).filter((x) => x.length > 0).map(Number));
  const bad = rows.findIndex((r) => r.length === 0 || r.some((v) => !Number.isFinite(v) || v <= 0));
  if (bad >= 0) return { rows: null, error: `Line ${bad + 1}: every cycle time must be a number above 0.` };
  if (new Set(rows.map((r) => r.length)).size !== 1) return { rows: null, error: "Every station needs the same number of cycles." };
  return { rows, error: null };
}

const pct = (p: number) => (p < 0.005 ? "under 1%" : p > 0.995 ? "over 99%" : `${Math.round(p * 100)}%`);

/** One sentence for the ramp, built only from the forecast numbers. */
export function rampHeadline(e: NewLineEstimate): string {
  const r = e.ramp.reach_shift, never = e.ramp.p_not_within_horizon, h = e.horizon_shifts;
  if (r.median === null) return `Not expected to reach ${e.demand} units/shift within ${h} shifts (${pct(never)} chance it does not).`;
  const range = r.median === 1 && r.hi === 1 ? "" : ` (90% interval: shift ${r.lo ?? 1} to ${r.hi === null ? `beyond ${h}` : r.hi})`;
  const when = r.median === 1 ? "from the next shift" : `around shift ${r.median}`;
  return `Reaches ${e.demand} units/shift ${when}${range}; ${pct(never)} chance it does not within ${h} shifts.`;
}

/** The station most often slowest once the line is practised, or null when none stands out. */
export function likelyConstraint(e: NewLineEstimate): StationEstimate | null {
  const top = [...e.stations].sort((a, b) => b.p_slowest_at_reference - a.p_slowest_at_reference)[0];
  return top && top.p_slowest_at_reference >= 0.5 ? top : null;
}
