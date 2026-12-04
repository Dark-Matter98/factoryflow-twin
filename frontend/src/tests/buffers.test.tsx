import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type BufferComparison, type BufferDesign, bestDesign, bufferHeadline, ciText, strippedSentence } from "../services/buffers";
import type { LineSpec } from "../services/line";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const design = (name: BufferDesign["name"], label: string, allocation: number[], mean: number, vs: [number, number, number] | null): BufferDesign => ({
  name, label, allocation, slots: allocation.reduce((a, c) => a + c, 0), good_units: { mean, lo: mean - 0.5, hi: mean + 0.5 },
  share_meeting_demand: 0.8, vs_current: vs ? { mean: vs[0], lo: vs[1], hi: vs[2] } : null, extra_area_m2: 0,
});
const cmp = (over: Partial<BufferComparison> = {}): BufferComparison => ({
  buffers: ["B12", "B23", "B34"], stations: ["S1", "S2", "S3", "S4"], budget: 9, demand: 100, bottleneck_station: "S3",
  designs: [
    design("current", "As configured", [4, 3, 2], 101.5, null), design("even", "Even split", [3, 3, 3], 102.0, [0.5, 0.3, 0.7]),
    design("concentrated", "Next to the bottleneck", [1, 4, 4], 103.3, [1.8, 1.5, 2.1]), design("search", "Search result", [1, 4, 4], 103.3, [1.8, 1.5, 2.1]),
  ],
  best_simple: "concentrated", search_vs_best_simple: { mean: 0, lo: 0, hi: 0 },
  stripped: { allocation: [1, 3, 2], slots_removed: 3, vs_current: { mean: -0.01, lo: -0.04, hi: 0.01 } },
  search: { seed: 42, replications: 60, shifts_simulated: 5400, moves: { current: 3, even: 2, concentrated: 0 } },
  test: { seed: 43, replications: 100, level: 0.95 }, label: "Simulation result. Not validated against a real plant.", synthetic_inputs: true, ...over,
});

test("the headline names the best split only when its interval is above zero", () => {
  expect(ciText({ mean: 1.84, lo: -0.02, hi: 2.1 })).toBe("+1.8 (−0.0 to +2.1)");
  // The search ended on the same allocation as a simple rule: the simple rule is named.
  expect(bestDesign(cmp())?.name).toBe("concentrated");
  expect(bufferHeadline(cmp())).toBe('"Next to the bottleneck" makes +1.8 (+1.5 to +2.1) units/shift more than the current split, with the same 9 slots.');
  const none = cmp();
  none.designs.forEach((d) => { if (d.vs_current) d.vs_current = { mean: 0.1, lo: -0.1, hi: 0.3 }; });
  expect(bestDesign(none)).toBeNull();
  expect(bufferHeadline(none)).toBe("No tested split of the 9 buffer slots beats the current one; the differences are within noise.");
  // A search result is named only when it beats the best simple split with an interval above zero.
  const own = cmp({ search_vs_best_simple: { mean: 0.3, lo: 0.1, hi: 0.5 } });
  own.designs[3] = design("search", "Search result", [2, 4, 3], 103.6, [2.1, 1.8, 2.4]);
  expect(bestDesign(own)?.name).toBe("search");
  const tied = cmp({ search_vs_best_simple: { mean: 0.02, lo: -0.1, hi: 0.14 } });
  tied.designs[3] = design("search", "Search result", [1, 5, 3], 103.32, [1.82, 1.5, 2.1]);
  expect(bestDesign(tied)?.name).toBe("concentrated");
});

test("the stripped-buffer sentence says whether the far slots are idle", () => {
  expect(strippedSentence(cmp())).toBe("The 3 slots that do not touch S3 add almost nothing: cutting them costs −0.01 (−0.04 to +0.01) units/shift.");
  expect(strippedSentence(cmp({ stripped: { allocation: [1, 3, 2], slots_removed: 3, vs_current: { mean: -0.96, lo: -1.11, hi: -0.81 } } })))
    .toBe("Buffers away from S3 matter on this line: cutting 3 of their slots costs −0.96 (−1.11 to −0.81) units/shift.");
  // A loss that is real but tiny (0.1 of 101.5 units) is still called almost nothing.
  expect(strippedSentence(cmp({ stripped: { allocation: [1, 3, 2], slots_removed: 3, vs_current: { mean: -0.1, lo: -0.18, hi: -0.02 } } })))
    .toContain("add almost nothing");
  expect(strippedSentence(cmp({ stripped: { allocation: [4, 3, 2], slots_removed: 0, vs_current: { mean: 0, lo: 0, hi: 0 } } }))).toBeNull();
});

const SPEC = {
  name: "t", stations: [1, 2, 3, 4].map((i) => ({ name: `St ${i}`, process: "assembly", cycle_mean_min: 3 + i / 10 })),
  gaps: [4, 3, 2].map((buffer) => ({ buffer, transfer: "conveyor" })), demand_units_per_shift: 100,
} as LineSpec;

test("the panel posts the line, shows the charts and marks a changed line as out of date", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(cmp()), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const { default: BufferAllocation } = await import("../components/BufferAllocation");
  const { rerender } = render(<BufferAllocation spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare buffer splits"));
  await waitFor(() => expect(screen.getByTestId("buffer-results")).toBeTruthy());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/line/buffers");
  expect(JSON.parse(init.body as string)).toEqual({ spec: SPEC, seed: 42 });
  expect(screen.getByText(/"Next to the bottleneck" makes \+1.8/)).toBeTruthy();
  expect(screen.getByText(/add almost nothing/)).toBeTruthy();
  for (const n of ["even", "concentrated", "search"]) expect(screen.getByTestId(`gain-${n}`)).toBeTruthy();
  expect(screen.queryByTestId("gain-current")).toBeNull();
  expect(screen.getByTestId("slots-concentrated").textContent).toContain("144");
  rerender(<BufferAllocation spec={{ ...SPEC, demand_units_per_shift: 90 }} />);
  expect(screen.getByText(/The line changed since this comparison/)).toBeTruthy();
});

test("a two-station line cannot be compared, and a server error is shown", async () => {
  const { default: BufferAllocation } = await import("../components/BufferAllocation");
  const two = { ...SPEC, stations: SPEC.stations.slice(0, 2), gaps: SPEC.gaps.slice(0, 1) };
  const { unmount } = render(<BufferAllocation spec={two} />);
  expect((screen.getByText("Compare buffer splits") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Needs at least 3 stations.")).toBeTruthy();
  unmount();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: { message: "every gap needs at least 1 buffer slot for this comparison" } }), { status: 400 })));
  render(<BufferAllocation spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare buffer splits"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Comparison failed"));
});
