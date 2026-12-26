import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import ValueStreamMap, { mapSummary, twoLines } from "../components/ValueStreamMap";
import type { Stream } from "../services/layoutReview";
import type { Factory } from "../types";

afterEach(cleanup);
const station = (id: string, name: string, mean_min: number) => ({id, name, servers: 1, components: [{mean_min}]});
const factory = {
  meta: {name: "Test line"}, calendar: {scheduled_min: 450}, demand_units_per_shift: 100,
  stations: [station("S1", "Kitting", 2), station("S2", "Fastening and manual assembly", 3), station("S3", "Pack", 1)],
  links: [{mode: "conveyor"}, {mode: "handler"}],
} as unknown as Factory;
const simulated: Stream = {
  complete: 5, incomplete: 0, lead_min: 20, breakdown: {processing: 6, stopped: 1, transfer: 2, waiting: 11},
  stations: [{id: "S1", operation_min: 2, handoff_before_min: null, uptime: 1},
    {id: "S2", operation_min: 4, handoff_before_min: 9, uptime: 0.9, inventory_before: 2.5, inventory_max: 4},
    {id: "S3", operation_min: 1, handoff_before_min: 4, uptime: 1, inventory_before: 1, inventory_max: 3}],
};

test("the summary reconciles to lead time and marks the longest gap", () => {
  expect(mapSummary(simulated)).toEqual({operation: 7, processing: 6, between: 13, longest: 1, share: 0.3});
});

test("a simulated map shows inventory, uptime and takt", () => {
  const {container} = render(<ValueStreamMap factory={factory} stream={simulated} title="Current"/>);
  const drawn = container.querySelector("svg")!.textContent!;
  for (const value of ["2.5 parts", "max 4", "90.0%", "takt 4.50 min", "20.0 min", "30%", "Conveyor", "Handler"]) expect(drawn).toContain(value);
});

test("an imported history leaves out what the file cannot show", () => {
  const recorded: Stream = {complete: 1, incomplete: 0, lead_min: 20,
    stations: simulated.stations.map(({id, operation_min, handoff_before_min}) => ({id, operation_min, handoff_before_min}))};
  const {container} = render(<ValueStreamMap factory={factory} stream={recorded} title="Import"/>);
  const drawn = container.querySelector("svg")!.textContent!;
  expect(drawn).not.toContain("parts");
  expect(drawn).toContain("Station time");
  expect(drawn).toContain("n/a");
});

test("long station names wrap onto two lines", () => {
  expect(twoLines("Fastening and manual assembly")).toEqual(["Fastening and", "manual assembly"]);
});
