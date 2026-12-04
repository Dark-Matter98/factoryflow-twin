// Handler dispatching (W3a): which waiting transfer the one handler takes next.
// Mirrors POST /api/line/dispatch (backend/app/api/line.py, analysis/dispatch_rl.py quick_dispatch).
import { getJson } from "./api";
import { type Ci, ciText } from "./buffers";
import type { LineSpec } from "./line";

export interface DispatchPolicy {
  id: "fcfs" | "nearest" | "learned"; label: string; good_units: Ci; share_meeting_demand: number; vs_fcfs: Ci; vs_nearest: Ci;
  handler_busy_share: number; empty_travel_share: number; parts_in_line: number;
}
export interface Dispatch {
  stations: string[]; demand: number; design: number[]; design_label: string; handler_gaps: number; handler_everywhere: boolean;
  busy_limit: number; spread_limit: number; matters: boolean; policies: DispatchPolicy[];
  training: { iterations: number; shifts_played: number; chosen_iteration: number; kept_the_start: boolean; seconds: number } | null;
  screen: { seed: number; replications: number; handler_busy_share: number; nearest_minus_fcfs: number } | null;
  test: { seed: number; replications: number; level: number }; label: string; synthetic_inputs: boolean;
}

export const compareDispatch = (spec: LineSpec, handlerEverywhere = false, seed = 42) =>
  getJson<Dispatch>("/api/line/dispatch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec, seed, handler_everywhere: handlerEverywhere }) });

const pct0 = (v: number) => `${(v * 100).toFixed(0)}%`;
const policy = (d: Dispatch, id: DispatchPolicy["id"]) => d.policies.find((p) => p.id === id);

/** The headline, built only from the returned numbers. */
export function dispatchHeadline(d: Dispatch): string {
  if (d.handler_gaps < 2) {
    return `Nothing to choose: ${d.handler_gaps === 0 ? "no gap of this line uses the handler" : "only one gap uses the handler"}, so the handler never has two transfers waiting.`;
  }
  const near = policy(d, "nearest")!, fcfs = policy(d, "fcfs")!, learned = policy(d, "learned");
  if (!d.matters) {
    return `Dispatching does not matter on this line: the handler is busy ${pct0(fcfs.handler_busy_share)} of the shift, under ${pct0(d.busy_limit)}, `
      + `and taking the nearest transfer first makes ${ciText(near.vs_fcfs)} units/shift against first come, first served.`;
  }
  const rule = near.vs_fcfs.lo > 0
    ? `Taking the nearest waiting transfer first makes ${ciText(near.vs_fcfs)} units/shift more than first come, first served (${near.good_units.mean.toFixed(1)} against ${fcfs.good_units.mean.toFixed(1)}).`
    : `Nearest first makes ${ciText(near.vs_fcfs)} units/shift against first come, first served: no difference shown.`;
  const head = `The handler is busy ${pct0(fcfs.handler_busy_share)} of the shift, so the order of transfers matters. ${rule}`;
  if (!learned) return head;
  const gain = learned.vs_nearest;
  const tail = gain.lo > 0
    ? `The policy learned for this line adds ${ciText(gain, 2)} on top of nearest.`
    : gain.hi < 0
      ? `The policy learned for this line makes ${ciText(gain, 2)} against nearest: worse than the rule.`
      : `The policy learned for this line makes ${ciText(gain, 2)} against nearest: no gain over the rule.`;
  return `${head} ${tail}`;
}
