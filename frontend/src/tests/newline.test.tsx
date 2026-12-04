import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { LineSpec } from "../services/line";
import { type NewLineEstimate as Estimate, likelyConstraint, parsePilot, rampHeadline } from "../services/newline";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const station = (i: number, standard: number, median: number, pSlow: number) => ({
  index: i, station_id: `S${i + 1}`, name: `Station ${i + 1}`, process: i ? "machining" : "assembly", machines: 1, manual: i === 0,
  standard_min: standard, cycle_at_reference_min: { lo: median * 0.9, median, hi: median * 1.1 },
  learning_rate: { lo: 0.8, median: 0.87, hi: 0.95 }, p_slowest_at_reference: pSlow, reference_stations: i ? 3 : 0,
});
const est = (over: Partial<Estimate["ramp"]> = {}): Estimate => ({
  units_seen: 0, first_unit: 1, demand: 100, level: 0.9, horizon_shifts: 250, reference_unit: 1000, efficiency: 0.95,
  trust_in_references: 0.8, synthetic_inputs: true, label: "Model forecast. Not validated against a real plant.",
  stations: [station(0, 3.0, 3.1, 0.2), station(1, 4.0, 4.6, 0.8)],
  ramp: { reach_shift: { lo: 7, median: 12, hi: 31 }, p_not_within_horizon: 0.04, capacity_path: { lo: [20, 60], median: [30, 80], hi: [45, 100] }, ...over },
});

test("pilot text is parsed per station and bad input is explained", () => {
  expect(parsePilot("", 2)).toEqual({ rows: null, error: null });
  expect(parsePilot("12.1, 10.4 9.8\n8;7.5\t7", 2)).toEqual({ rows: [[12.1, 10.4, 9.8], [8, 7.5, 7]], error: null });
  expect(parsePilot("12, 10", 2).error).toBe("Give one line per station: 2 lines, got 1.");
  expect(parsePilot("12, 10\n9, x", 2).error).toBe("Line 2: every cycle time must be a number above 0.");
  expect(parsePilot("12, 10\n9, -1", 2).error).toBe("Line 2: every cycle time must be a number above 0.");
  expect(parsePilot("12, 10\n9", 2).error).toBe("Every station needs the same number of cycles.");
});

test("the ramp headline says when, how sure, and the chance of never", () => {
  expect(rampHeadline(est())).toBe("Reaches 100 units/shift around shift 12 (90% interval: shift 7 to 31); 4% chance it does not within 250 shifts.");
  expect(rampHeadline(est({ reach_shift: { lo: 9, median: 40, hi: null }, p_not_within_horizon: 0.22 })))
    .toBe("Reaches 100 units/shift around shift 40 (90% interval: shift 9 to beyond 250); 22% chance it does not within 250 shifts.");
  expect(rampHeadline(est({ reach_shift: { lo: 30, median: null, hi: null }, p_not_within_horizon: 0.71 })))
    .toBe("Not expected to reach 100 units/shift within 250 shifts (71% chance it does not).");
  expect(rampHeadline(est({ reach_shift: { lo: 1, median: 1, hi: 1 }, p_not_within_horizon: 0 })))
    .toBe("Reaches 100 units/shift from the next shift; under 1% chance it does not within 250 shifts.");
});

test("the likely constraint needs a majority of draws", () => {
  expect(likelyConstraint(est())?.station_id).toBe("S2");
  const even = est();
  even.stations[0].p_slowest_at_reference = 0.5 - 1e-9;
  even.stations[1].p_slowest_at_reference = 0.45;
  expect(likelyConstraint(even)).toBeNull();
});

const SPEC = {
  name: "t", stations: [{ name: "A", process: "assembly", cycle_mean_min: 3 }, { name: "B", process: "machining", cycle_mean_min: 4 }],
  gaps: [{ buffer: 2, transfer: "conveyor" }], demand_units_per_shift: 100,
} as LineSpec;

test("the panel sends references, trust and pilot cycles, and shows the forecast", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(est()), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const { default: NewLineEstimate } = await import("../components/NewLineEstimate");
  render(<NewLineEstimate spec={SPEC} />);

  fireEvent.click(screen.getByText("+ Reference station"));
  fireEvent.change(screen.getByLabelText("reference 1 process"), { target: { value: "machining" } });
  fireEvent.change(screen.getByLabelText("reference 1 ratio"), { target: { value: "1.25" } });
  fireEvent.change(screen.getByLabelText("pilot cycles"), { target: { value: "12, 10" } });
  expect(screen.getByRole("alert").textContent).toContain("one line per station");
  expect((screen.getByText("Estimate new line") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("pilot cycles"), { target: { value: "12, 10\n9, 8" } });
  fireEvent.change(screen.getByLabelText("first unit"), { target: { value: "5" } });
  fireEvent.click(screen.getByText("Estimate new line"));

  await waitFor(() => expect(screen.getByTestId("newline-results")).toBeTruthy());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/line/estimate");
  expect(JSON.parse(init.body as string)).toEqual({
    spec: SPEC, references: [{ process: "machining", ratio: 1.25 }], trust_in_references: 0.8, pilot: { first_unit: 5, cycles_min: [[12, 10], [9, 8]] },
  });
  expect(screen.getByText(/Reaches 100 units\/shift around shift 12/)).toBeTruthy();
  expect(screen.getByTestId("interval-S2")).toBeTruthy();
  expect(screen.getByText(/Likely constraint once practised/).textContent).toContain("S2");
  // Editing an input marks the shown estimate as out of date.
  fireEvent.change(screen.getByLabelText("first unit"), { target: { value: "6" } });
  expect(screen.getByText(/Inputs changed since this estimate/)).toBeTruthy();
});

test("a failed estimate shows the server's message", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "pilot cycles need one row per station" }), { status: 422 })));
  const { default: NewLineEstimate } = await import("../components/NewLineEstimate");
  render(<NewLineEstimate spec={SPEC} />);
  fireEvent.click(screen.getByText("Estimate new line"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("pilot cycles need one row per station"));
});
