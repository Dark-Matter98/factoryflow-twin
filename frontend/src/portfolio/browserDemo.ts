import demo from "./demo.json";
import type { FloorDetail, FloorResult, ScenarioSettings } from "../services/floorData";

export const windowData = demo.window as FloorDetail;

export function compareDemo(settings: ScenarioSettings): FloorResult {
  if (settings.scenario === "queue") {
    const row = demo.queue.find(item => item.trial.servers === settings.trial_servers);
    if (!row) throw Error("Choose between 1 and 16 machines.");
    return {...row, scenario: "queue"};
  }
  const reduction = settings.reduction_pct;
  const recorded = demo.repair.fault_minutes;
  const recovered = recorded * reduction / 100;
  return {...demo.repair, scenario: "repair", reduction_pct: reduction,
    recovered_minutes: recovered, trial_fault_minutes: recorded - recovered};
}
