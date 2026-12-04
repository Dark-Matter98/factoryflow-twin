// Line builder: the spec the user edits, its client-side checks, and the build/templates API.
// Mirrors backend/app/models/linespec.py; the server re-validates everything.
import type { Project } from "../types";
import { getJson } from "./api";

export interface TaskSpec { id?: string; name?: string; mean_min: number; cv?: number }
export interface FailureSpec { id?: string; name?: string; mtbf_min: number; mttr_min: number; response_min?: number; repair_cv?: number }
export interface StationSpec {
  id?: string; name: string; process?: string; cycle_mean_min?: number; cycle_cv?: number; tasks?: TaskSpec[];
  machines?: number; failures?: FailureSpec[];
}
export interface GapSpec { buffer: number; transfer: "conveyor" | "handler"; staging?: number }
export interface LineSpec {
  name: string; description?: string; synthetic?: boolean; shape?: "auto" | "straight" | "u"; turn_after?: number;
  stations: StationSpec[]; gaps: GapSpec[]; demand_units_per_shift: number; shift_minutes?: number;
  planned_break_min?: number; warmup_min?: number; shifts_per_year?: number;
  transport?: Record<string, unknown>; economics?: { contribution_per_unit_usd: number; horizon_years: number; discount_rate: number; [k: string]: unknown };
}
export interface LineTemplate { template_id: string; title: string; provenance: string; spec: LineSpec }
export interface BuildResult {
  project: Project; shape: "straight" | "u"; layout_feasible: boolean; takt_min: number; highest_load_station: string;
  floor_m: [number, number];
  capacity: { station_id: string; effective_cycle_min: number; isolated_capacity_units: number; load_vs_takt: number; servers: number }[];
}

export const MIN_STATIONS = 2;
export const MAX_STATIONS = 10;

export const fetchTemplates = () => getJson<LineTemplate[]>("/api/line/templates");
export const buildLine = (spec: LineSpec) =>
  getJson<BuildResult>("/api/line/build", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(spec) });

/** Mean cycle of a station: one cycle time, or the sum of its task elements. */
export const cycleOf = (s: StationSpec) => (s.tasks ? s.tasks.reduce((a, t) => a + t.mean_min, 0) : s.cycle_mean_min ?? NaN);

/** Problems keyed by cell (`s{i}.{field}`, `g{i}.{field}` or `line.{field}`); empty when the spec looks buildable. */
export function validateSpec(spec: LineSpec): Record<string, string> {
  const e: Record<string, string> = {};
  const n = spec.stations.length;
  if (n < MIN_STATIONS || n > MAX_STATIONS) e["line.stations"] = `A line needs ${MIN_STATIONS} to ${MAX_STATIONS} stations.`;
  if (!spec.name.trim()) e["line.name"] = "Name the line.";
  const okNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!okNum(spec.demand_units_per_shift) || !Number.isInteger(spec.demand_units_per_shift) || spec.demand_units_per_shift < 1)
    e["line.demand"] = "Demand must be a whole number of at least 1.";
  if (spec.shift_minutes !== undefined && (!okNum(spec.shift_minutes) || spec.shift_minutes <= 0 || spec.shift_minutes > 1440))
    e["line.shift"] = "Shift minutes must be between 0 and 1440.";
  if (spec.warmup_min !== undefined && (!okNum(spec.warmup_min) || spec.warmup_min < 0)) e["line.warmup"] = "Warm-up cannot be negative.";
  const margin = spec.economics?.contribution_per_unit_usd;
  if (margin !== undefined && (!okNum(margin) || margin <= 0)) e["line.margin"] = "Contribution per unit must be above 0.";
  spec.stations.forEach((s, i) => {
    if (!s.name.trim()) e[`s${i}.name`] = "Name the station.";
    if (s.tasks) {
      if (s.tasks.some((t) => !okNum(t.mean_min) || t.mean_min <= 0)) e[`s${i}.cycle`] = "Every task time must be above 0.";
    } else if (!okNum(s.cycle_mean_min) || (s.cycle_mean_min as number) <= 0) e[`s${i}.cycle`] = "Cycle time must be above 0 min.";
    const cv = s.cycle_cv ?? 0.15;
    if (!s.tasks && (!okNum(cv) || cv < 0 || cv > 2)) e[`s${i}.cv`] = "CV must be between 0 and 2.";
    const m = s.machines ?? 1;
    if (!Number.isInteger(m) || m < 1 || m > 4) e[`s${i}.machines`] = "Machines: 1 to 4.";
    const f = s.failures?.[0];
    if (f) {
      if (!okNum(f.mtbf_min) || f.mtbf_min <= 0) e[`s${i}.mtbf`] = "MTBF must be above 0 min.";
      if (!okNum(f.mttr_min) || f.mttr_min <= (f.response_min ?? 0)) e[`s${i}.mttr`] = `MTTR must exceed the ${f.response_min ?? 0} min response time.`;
    }
  });
  if (spec.gaps.length !== Math.max(0, n - 1)) e["line.gaps"] = `${n} stations need ${n - 1} gaps.`;
  spec.gaps.forEach((g, i) => {
    if (!Number.isInteger(g.buffer) || g.buffer < 0 || g.buffer > 50) e[`g${i}.buffer`] = "Buffer: 0 to 50 parts.";
  });
  return e;
}

const renumber = (stations: StationSpec[]) => stations.map((s, i) => ({ ...s, id: `S${i + 1}` }));

/** Stations carry the transfer that leaves them; structural edits keep that pairing and renumber IDs. */
function rebuild(rows: { s: StationSpec; g: GapSpec | null }[], spec: LineSpec): LineSpec {
  const gaps = rows.slice(0, -1).map((r) => r.g ?? { buffer: 3, transfer: "conveyor" as const });
  const turn = spec.turn_after && spec.turn_after >= rows.length ? undefined : spec.turn_after;
  return { ...spec, stations: renumber(rows.map((r) => r.s)), gaps, turn_after: turn };
}
const rowsOf = (spec: LineSpec): { s: StationSpec; g: GapSpec | null }[] => spec.stations.map((s, i) => ({ s, g: spec.gaps[i] ?? null }));

export function addStation(spec: LineSpec): LineSpec {
  const rows = rowsOf(spec);
  const k = rows.length + 1;
  rows.push({ s: { name: `Station ${k}`, process: "assembly", cycle_mean_min: 3.5, cycle_cv: 0.15, machines: 1, failures: [] }, g: null });
  if (rows.length > 1 && !rows[rows.length - 2].g) rows[rows.length - 2].g = { buffer: 3, transfer: "conveyor" };
  return rebuild(rows, spec);
}

export function removeStation(spec: LineSpec, i: number): LineSpec {
  const rows = rowsOf(spec);
  rows.splice(i, 1);
  return rebuild(rows, spec);
}

export function moveStation(spec: LineSpec, i: number, dir: -1 | 1): LineSpec {
  const j = i + dir;
  if (j < 0 || j >= spec.stations.length) return spec;
  const rows = rowsOf(spec);
  [rows[i], rows[j]] = [rows[j], rows[i]];
  return rebuild(rows, spec);
}

/** Set a station's mean cycle; a station with task elements keeps them and scales them in proportion. */
export function setCycle(s: StationSpec, mean: number): StationSpec {
  if (!s.tasks) return { ...s, cycle_mean_min: mean };
  const k = mean / cycleOf(s);
  return { ...s, tasks: s.tasks.map((t) => ({ ...t, mean_min: Number.isFinite(k) && k > 0 ? +(t.mean_min * k).toFixed(4) : mean / s.tasks!.length })) };
}

/** Set or clear the first failure mode (MTBF and MTTR in minutes); a blank MTBF removes it. */
export function setFailure(s: StationSpec, mtbf: number | null, mttr?: number): StationSpec {
  const rest = (s.failures ?? []).slice(1);
  if (mtbf == null) return { ...s, failures: rest };
  const cur = s.failures?.[0] ?? { name: "Equipment fault", mtbf_min: mtbf, mttr_min: 10, response_min: 2 };
  return { ...s, failures: [{ ...cur, mtbf_min: mtbf, mttr_min: mttr ?? cur.mttr_min }, ...rest] };
}
