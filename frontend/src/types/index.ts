// Types mirror the backend JSON (backend/app/models, analysis). Only fields the UI reads are typed.

export interface Rect { x: number; y: number; w: number; d: number }
export interface Component { id: string; name: string; mean_min: number; cv: number }
export interface FailureMode {
  id: string; name: string; mtbf_op_min: number; response_min: number; repair_mean_min: number; repair_cv: number;
}
export interface Station {
  id: string; name: string; process: string; servers: number; components: Component[];
  failures: FailureMode[]; footprint: Rect; node: string;
}
export interface Buffer { id: string; kind: "conveyor" | "staging" | "rack"; capacity: number; footprint: Rect; node?: string | null }
export interface Link {
  id: string; from_station: string; to_station: string; mode: "conveyor" | "handler";
  buffer?: string | null; out_buffer?: string | null; in_buffer?: string | null;
}
export interface Factory {
  meta: { name: string; synthetic: boolean; description: string; version: string };
  calendar: { shift_clock_min: number; planned_break_min: number; scheduled_min: number; warmup_min: number; shifts_per_year: number };
  demand_units_per_shift: number;
  stations: Station[]; buffers: Buffer[]; links: Link[];
  transport: {
    conveyor_speed_m_per_min: number; conveyor_pitch_m: number; rack_slot_area_m2: number;
    handler: { id: string; name: string; speed_m_per_min: number; pickup_min: number; drop_min: number; home_node: string };
  };
  layout: {
    width_m: number; depth_m: number; clearance_m: number; aisles: Rect[];
    keep_out: { id: string; name: string; rect: Rect }[];
    nodes: { id: string; x: number; y: number }[]; edges: [string, string][];
  };
  economics: {
    contribution_per_unit_usd: number; horizon_years: number; discount_rate: number; overproduction_sold: boolean;
    service_penalty_usd_per_unit_short: number; capital_budget_usd: number | null;
  };
}
export interface Action {
  id: string; type: string; name: string; assumption: string; capex_usd: number; opex_usd_per_year: number;
  lead_time_weeks: number; space_impact?: string;
  [extra: string]: unknown;
}
export interface Project { schema_version: string; provenance: string; factory: Factory; actions: Action[] }

export interface CI { mean: number; lo: number | null; hi: number | null; sd?: number | null; n?: number }

export interface StationKpi {
  station_id: string; name: string; servers: number; mean_cycle_min: number; parts_started: number;
  state_fractions: Record<string, number>; utilization: number; availability: number; failures: number;
}
export interface Kpis {
  run_id: string; good_units: number; demand_units: number; demand_attainment: number; shortfall_units: number;
  throughput_per_hour: number; takt_min: number; effective_cycle_min: number;
  flow_time_min: { mean: number; p50: number; p90: number; max: number };
  wip: { avg: number; max: number; avg_in_transport: number };
  littles_law: { wip_avg: number; lambda_x_flow: number; rel_gap: number };
  stations: StationKpi[];
  buffers: { buffer_id: string; kind: string; capacity: number; avg_occupancy: number; max_occupancy: number }[];
  handler: { utilization: number; distance_m: number; distance_per_unit_m: number; state_fractions: Record<string, number> };
}
export interface Check { check: string; passed: boolean; detail: string }
export interface TimeSeries {
  t: number[]; cum_good: number[]; cum_released: number[]; wip: number[]; demand_line: number[];
  buffers: Record<string, number[]>; state_timeline: [string, string, number, number][];
}
export interface RunDoc {
  run_id: string; scenario: string; scenario_name: string; seed: number; replication: number; synthetic: boolean;
  window_min: [number, number]; factory: Factory; kpis: Kpis; checks: Check[]; timeseries: TimeSeries;
  trace_events: number; handler_paths: Record<string, { length_m: number; nodes: string[] }>;
}

export interface Job<T = unknown> {
  job_id: string; status: "queued" | "running" | "done" | "error"; progress: string; label?: string;
  result: T | null; error?: string | null;
}

export interface LossRow {
  station_id: string; name: string; busy: CI; blocked: CI; transfer_wait: CI; starved: CI; failed: CI;
  repairing: CI; down: CI; utilization: CI; availability: CI;
}
export interface Probe { probe: string; target: string; label: string; delta_good_units: CI; significant: boolean }
export interface Diagnosis {
  seed: number; replications: number; good_units: CI;
  /** Good units of each simulated shift, in replication order. Absent in results stored before it existed. */
  good_units_per_replication?: number[];
  share_meeting_demand: number; flow_time_mean: CI; wip_avg: CI;
  handler_utilization: CI; takt_min: number; effective_cycle_min: number;
  capacity: { station_id: string; effective_cycle_min: number; isolated_capacity_units: number; load_vs_takt: number }[];
  losses: LossRow[]; arrows: { between: { from: string; to: string; points: string }[]; candidates: { station_id: string }[] };
  sensitivity: Probe[]; hypothesis: { primary: string[]; statements: string[]; label: string };
}
export interface CompareAction {
  id: string; name: string; type: string; assumption: string; feasible: boolean; reasons: string[]; changes: string[];
  capex_usd: number; opex_usd_per_year: number; lead_time_weeks: number; space_impact: string; equipment_area_change_m2: number;
  kpis?: { good_units: CI; share_meeting_demand: number; flow_time_mean: CI; wip_avg: CI; handler_utilization: CI; handler_distance_per_unit_m: CI };
  delta?: { good_units: CI; flow_time_mean: CI; wip_avg: CI; handler_utilization: CI; handler_distance_per_unit_m: CI };
  station_states?: { station_id: string; busy: number; blocked: number; starved: number; down: number; utilization: number }[];
  constraint?: { primary: string[] }; migration?: string;
}
export interface Comparison { seed: number; replications: number; uncertainty_type: string; actions: CompareAction[] }

export interface RankRow {
  id: string; name: string; type: string; status: string; reasons?: string[]; rank?: number; capex_usd: number;
  opex_usd_per_year: number; lead_time_weeks: number;
  good_units?: { mean: number; p05: number; p95: number }; p_meet_demand?: number;
  npv?: { mean: number; p05: number; p95: number; p_negative: number }; decision_confidence?: number;
}
export interface Analysis {
  mode: string; mode_label: string; seed: number; draws: number; reps: number; runtime_s: number;
  uncertainty_types: Record<string, string>;
  posterior: {
    elements: { station_id: string; element_id: string; name: string; configured_mean_min: number; n_obs: number;
      obs_mean_min: number | null; posterior_mean_min: number; ci90: [number, number]; ppc_p_value: { mean: number; sd: number } | null }[];
    failure_modes: { station_id: string; mode_id: string; name: string; configured_mtbf_op_min: number; n_failures: number;
      observed_busy_min: number; mtbf_posterior_median: number; mtbf_ci90: [number, number]; repair_posterior_mean: number }[];
  };
  ranking: { demand: number; recommended: string | null; ranking: string[]; rows: RankRow[];
    top_two: { first: string; second: string; diff: CI; p_first_better: number; fragile: boolean } | null;
    decision_confidence_definition: string; no_action_meets_requirement: boolean };
  demand_sweep: { rows: { demand: number; recommended: string | null; npv: Record<string, number> }[];
    switches: { from: string; to: string; between: [number, number] }[] };
  effect_sweeps: { action: string; rows: { effect_pct: number; npv_action: number; npv_best_alternative: number; best_alternative: string }[];
    threshold_effect_pct: number | null }[];
  availability_sweeps: { variable: string; rows: { mtbf_multiplier: number; recommended: string | null }[] }[];
  tornado: { action: string; npv_at_base: number; drivers: { driver: string; low_label: string; high_label: string; npv_low: number; npv_high: number }[] } | null;
  two_factor: { demands: number[]; effect_scales: number[]; actions_scaled: string[]; grid: { effect_scale: number; recommended_by_demand: (string | null)[] }[] } | null;
  measurement_priority: { evpi_usd: number; method: string; reliability?: string;
    rows: { parameter: string; evppi_usd: number; suggestion?: { what: string; current: string; suggested: string; cost_assumption_usd: number | null } }[] };
  recommendation: { headline: string; paragraphs: string[]; switches: string[]; fragile: boolean; tied?: boolean; recommended: string | null };
  provenance: string;
}
