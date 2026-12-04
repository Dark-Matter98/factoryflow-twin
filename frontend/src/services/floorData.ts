import { getJson } from "./api";

export type SignalKind = "part_arrival" | "cycle_duration" | "machine_state";
export interface Binding { source: string; asset_id: string }
export type Observation = Binding & { event_id: string; timestamp: string } & (
  {kind: "part_arrival"; part_id: string} | {kind: "cycle_duration"; value: number; unit: "s" | "min"} |
  {kind: "machine_state"; state: "running" | "idle" | "faulted"}
);
export interface FloorWindow {
  window_id: string; source_kind: "plant" | "synthetic"; start: string; end: string; complete: boolean;
}
export type FloorDetail = FloorWindow & {events: Observation[]};
interface QueuePlan { servers: number; completed: number; in_process: number; waiting: number; peak_waiting: number; queue_part_minutes: number }
export type FloorResult =
  | {scenario: "queue"; arrivals: number; cycle_samples: number; cycle_seconds: number; baseline: QueuePlan; trial: QueuePlan}
  | {scenario: "repair"; transitions: number; running_minutes: number; idle_minutes: number; unknown_minutes: number;
     fault_minutes: number; trial_fault_minutes: number; recovered_minutes: number; reduction_pct: number};
export type ScenarioSettings = {scenario: "queue"; arrivals: Binding; cycles: Binding; trial_servers: number} |
  {scenario: "repair"; states: Binding; reduction_pct: number};
const path = "/api/floor/windows";
const send = (body: unknown): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
type Receipt = { window_id: string; inserted: number; duplicates: number };
export const listFloorWindows = () => getJson<FloorWindow[]>(path);
export const getFloorWindow = (id: string) => getJson<FloorDetail>(path + "/" + encodeURIComponent(id));
export const receiveFloorJson = (batch: unknown) => getJson<Receipt>(path, send(batch));
export const receiveFloorCsv = (body: string) => getJson<Receipt>(path + "/csv",
  { method: "POST", headers: { "Content-Type": "text/csv" }, body });
// An omitted window selects the bundled demo, which never writes to plant storage.
const studyPath = (id: string) => id ? path + "/" + encodeURIComponent(id) : "/api/floor/demo";
export const getStudyWindow = (id: string): Promise<FloorDetail> =>
  import.meta.env.MODE === "portfolio" && !id
    ? import("../portfolio/browserDemo").then(demo => demo.windowData)
    : getJson<FloorDetail>(studyPath(id));
export const runFloorScenario = (id: string, settings: ScenarioSettings): Promise<FloorResult> =>
  import.meta.env.MODE === "portfolio" && !id
    ? import("../portfolio/browserDemo").then(demo => demo.compareDemo(settings))
    : getJson<FloorResult>(studyPath(id) + "/scenarios", send(settings));
