import type { Analysis, Comparison, Diagnosis, Job, Project, RunDoc } from "../types";

export interface Health {
  status: string;
  version: string;
  model_version?: string;
  factory: string;
  synthetic: boolean;
  stations: number;
}

export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      const d = body.detail;
      detail = typeof d === "string" ? d : d?.message ? `${d.message}: ${(d.reasons ?? []).join("; ")}` : JSON.stringify(d);
    } catch {
      /* body was not JSON */
    }
    throw new Error(`${res.status}: ${detail}`);
  }
  const type = res.headers.get("content-type") ?? "";
  return (type.includes("json") ? await res.json() : await res.text()) as T;
}

const post = <T>(path: string, body: unknown) =>
  getJson<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export interface ProjectRef { project?: Project; project_name?: string }

export const fetchHealth = () => getJson<Health>("/api/health");
export interface Handoffs {
  factory: string;
  seed: number;
  replication: number;
  minutes: number;
  arrivals: { part_id: string; minute: number }[];
}
export const fetchBay04Handoffs = (project: Project, seed: number, replication: number) =>
  post<Handoffs>("/api/bay04/handoffs", { project, seed, replication });

export interface RecordedShift {
  shift_id: string;
  source: string;
  source_kind: "plant" | "synthetic";
  start: string;
  end: string;
  complete: boolean;
}
export interface ShiftEvent {
  part_id: string;
  event_type: "s4_complete" | "bay04_ship";
  timestamp: string;
}
export const listRecordedShifts = () => getJson<RecordedShift[]>("/api/bay04/shifts");
export const fetchRecordedShift = (id: string) =>
  getJson<RecordedShift & { events: ShiftEvent[] }>("/api/bay04/shifts/" + encodeURIComponent(id));
export const importShiftBatch = (batch: unknown) =>
  post<{shift_id: string; inserted: number; duplicates: number; complete: boolean}>("/api/bay04/shifts", batch);
export const fetchProject = (name = "demo") => getJson<Project>(`/api/projects/${encodeURIComponent(name)}`);
export const listProjects = () => getJson<string[]>("/api/projects");
export const saveProject = (name: string, p: Project) =>
  getJson<{ saved: string }>(`/api/projects/${encodeURIComponent(name)}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p),
  });
export const validateProject = (ref: ProjectRef) => post<ValidateResult>("/api/validate", ref);
export const createRun = (ref: ProjectRef & { scenario?: string; seed?: number; replication?: number }) =>
  post<RunDoc>("/api/runs", ref);
export const fetchTraceChunk = (runId: string, offset: number, limit = 5000) =>
  getJson<{ fields: string[]; events: unknown[][]; total: number; next_offset: number | null }>(
    `/api/runs/${encodeURIComponent(runId)}/trace?offset=${offset}&limit=${limit}`);
export const submitDiagnose = (ref: ProjectRef & { seed?: number; reps?: number }) => post<Job<Diagnosis>>("/api/diagnose", ref);
export const submitCompare = (ref: ProjectRef & { seed?: number; reps?: number }) => post<Job<Comparison>>("/api/compare", ref);
export const submitAnalysis = (ref: ProjectRef & { mode?: string; seed?: number; service_threshold?: number | null }) =>
  post<Job<Analysis>>("/api/analysis", ref);
export const fetchJob = <T>(id: string) => getJson<Job<T>>(`/api/jobs/${encodeURIComponent(id)}`);
export const fetchReport = (body: ProjectRef & { run_id: string; diagnosis_job?: string; comparison_job?: string; analysis_job?: string }) =>
  post<string>("/api/reports/markdown", body);

export interface ValidateResult {
  layout_feasible: boolean;
  layout_issues: { code: string; message: string }[];
  actions: { id: string; name: string; type: string; feasible: boolean; reasons: string[]; changes: string[]; equipment_area_change_m2: number }[];
  routes: Record<string, { from: string; to: string; length_m: number; nodes: string[]; loaded_travel_min: number }>;
  capacity: { station_id: string; effective_cycle_min: number; isolated_capacity_units: number; load_vs_takt: number }[];
  takt_min: number;
}

/** Poll a job until it is done or failed. */
export async function waitJob<T>(job: Job<T>, onUpdate?: (j: Job<T>) => void, intervalMs = 800): Promise<Job<T>> {
  let j = job;
  while (j.status === "queued" || j.status === "running") {
    onUpdate?.(j);
    await new Promise((r) => setTimeout(r, intervalMs));
    j = await fetchJob<T>(j.job_id);
  }
  onUpdate?.(j);
  if (j.status === "error") throw new Error(j.error ?? "job failed");
  return j;
}
