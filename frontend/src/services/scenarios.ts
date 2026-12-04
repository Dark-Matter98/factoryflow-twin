import type { Job, Project } from "../types";
import { getJson } from "./api";

export interface CIv { mean: number; lo: number | null; hi: number | null; sd?: number | null; n?: number }

export interface ServiceStats {
  demand: number; n_shifts: number; good_units: CIv; shifts_meeting_demand: number; p_meet: number;
  p_meet_ci95: [number, number] | null; expected_shortfall: CIv; p90_shortfall: number | null;
}

export interface Outage { id: string; station: string; start_shift_min: number; end_shift_min: number; servers: number[] | null; label: string }

export interface ScenarioView {
  config: { scenario_id: string; family: "A" | "B" | "C"; title: string; question: string; label: string; notes: string[];
    run_plan: { seed: number; replications: number } };
  project_hash: string; demand: number; outages: Outage[];
  stored_baseline: { seed: number; replications: number; service: ServiceStats; trace_checks_passed_all_reps: boolean } | null;
}

export interface StationRow { station: string; busy: number; blocked: number; starved: number; down: number }

export interface PhysRow {
  id: string; name: string; type: string; status: "feasible" | "infeasible"; reasons?: string[]; changes?: string[];
  capex_usd: number; opex_usd_per_year: number; lead_time_weeks: number; event_cost_usd: number; immediate: boolean;
  assumption: string; service?: ServiceStats; delta_good_units?: CIv; constraint_moves?: string;
  stations?: StationRow[]; wip_avg?: number; flow_time_min?: number; handler_utilization?: number;
  incident?: {
    same_shift_good: CIv; p_meet_same_shift: number; shortfall_at_cutoff: CIv; late_units_recovered: CIv;
    backlog_after_response: CIv; p_backlog_cleared_by_response: number; event_cost_usd: number; net_value_vs_no_action_usd: number;
  };
}

export interface RankRow {
  id: string; name: string; type: string; status: string; reasons?: string[]; capex_usd: number; opex_usd_per_year: number;
  lead_time_weeks: number; p_meet_demand?: number; npv?: { mean: number; p05: number; p95: number; p_negative: number };
  decision_confidence?: number; rank?: number; shortfall?: { expected: number; p90: number; n: number };
}

export interface ModeBlock {
  headline: string; recommended: string | null; rows: RankRow[]; ranking: string[];
  tie?: { first: string; second: string; diff_mean: number; diff_ci95: [number, number]; effectively_tied: boolean; rule: string; reason: string } | null;
  closest_to_target?: { id: string; p_meet_demand: number; expected_shortfall: number; npv_mean: number } | null;
}

export interface GrowthResult {
  scenario_id: string; family: "A" | "B"; title: string; label: string; question: string; project_hash: string;
  service_target: number; service_target_label: string; draws: number; reps: number; phys_reps: number;
  baseline_status: { code: string; text: string };
  physical: { rows: PhysRow[]; uncertainty: string }; combinations_note: string;
  economic_optimum: ModeBlock; service_constrained: ModeBlock;
  demand_switch_table: { demand: number; economic_optimum: string | null; economic_headline: string; service_constrained: string | null; p_meet_baseline: number }[];
  p_meet_definition: string; git_commit?: string;
}

export interface DisruptionResult {
  scenario_id: string; family: "C"; title: string; label: string; question: string; project_hash: string; service_target: number;
  outage: Outage[];
  immediate: { headline: string; rows: PhysRow[]; best_net_value: string; least_cost_backlog_clearance: string | null; rule: string };
  backlog_trajectory: { no_action: { shifts: number; good_per_shift_mean: number[]; backlog_mean: number[]; p_backlog_cleared: number[]; note: string } };
  preventive: { rows: (RankRow & { usable_on_disrupted_shift: boolean; units_saved_per_outage_shift?: number; units_gained_per_normal_shift?: number;
    npv_at_assumed_frequency?: number; break_even_outages_per_year?: number | null; assumption: string })[]; assumed_outages_per_year: number; note: string; rule: string };
  late_delivery_accepted: boolean;
}

export type Management = GrowthResult | DisruptionResult;

const post = <T>(path: string, body: unknown) =>
  getJson<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const listScenarios = () => getJson<ScenarioView[]>("/api/scenarios");
export const fetchManagement = (id: string) => getJson<Management>(`/api/scenarios/${id}/management`);
export const submitManagement = (body: { scenario_id: string; service_target?: number | null; mode?: "quick" | "detailed"; seed?: number }) =>
  post<Job<Management>>("/api/scenarios/management", body);
export const fetchOptionProject = (id: string, group = "candidates") =>
  getJson<{ scenario_id: string; group: string; project_hash: string; project: Project }>(`/api/scenarios/${id}/project?group=${group}`);

export const isDisruption = (m: Management): m is DisruptionResult => m.family === "C";
