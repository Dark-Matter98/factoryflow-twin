import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { LineSpec } from "../services/line";
import {
  type Placement, type PlacementDesign, costOf, costedDesigns, efficient3, handlerLimit, handlerSentence, placementHeadline, placementPricesChanged,
} from "../services/placement";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const PRICES = { lane_usd_per_m: 3000, rack_usd_per_slot: 1000, handler_usd_per_year: 50000 };
// handler_years_factor 2: a handler costs $100,000 on the cost axis.
const design = (label: string, d: number[], area: number, lane_m: number, positions: number, mean: number, vs: number, base = false): PlacementDesign => ({
  design: d, label, shape: d[0] === 4 ? "straight" : "u", turn_after: d[0] === 4 ? null : d[0], handler_gaps: d.slice(1).reduce((a, n) => a + n, 0),
  area_m2: area, lane_m, positions, uses_handler: positions > 0, cost_usd: 0,
  good_units: { mean, lo: mean - 0.5, hi: mean + 0.5 }, share_meeting_demand: 0.8,
  vs_baseline: base ? { mean: 0, lo: 0, hi: 0 } : { mean: vs, lo: vs - 0.2, hi: vs + 0.2 }, efficient: true, is_baseline: base,
});
const placement = (over: Partial<Placement> = {}): Placement => ({
  stations: ["S1", "S2", "S3", "S4"], demand: 100, prices: PRICES, handler_years_factor: 2, horizon_years: 3, discount_rate: 0.1,
  designs_tried: 32, designs_simulated: 32, all_shapes: true, infeasible: [], infeasible_count: 0,
  screen: {
    seed: 42, replications: 20, shifts_simulated: 640, shape_spread: { patterns: 8, max: 0.2, median: 0.1 },
    by_handler_gaps: [
      { handler_gaps: 0, designs: 4, best: 100.4, worst: 100.2, mean: 100.3 }, { handler_gaps: 1, designs: 12, best: 101.0, worst: 100.1, mean: 100.6 },
      { handler_gaps: 2, designs: 12, best: 100.6, worst: 95.0, mean: 99.0 }, { handler_gaps: 3, designs: 4, best: 88.0, worst: 80.0, mean: 84.0 },
    ],
  },
  baseline: design("U after S2, handler on S2-S3", [2, 0, 1, 0], 150, 4, 3, 101.0, 0, true),
  designs: [
    design("Straight, all conveyor", [4, 0, 0, 0], 160, 5, 0, 100.6, -0.4),
    design("U after S2, all conveyor", [2, 0, 0, 0], 120, 9, 0, 100.5, -0.5),
    design("U after S2, handler on S1-S2, S2-S3", [2, 1, 1, 0], 155, 2, 6, 101.8, 0.8),
    design("U after S2, all handler", [2, 1, 1, 1], 110, 0, 9, 86.0, -15.0),
  ],
  test: { seed: 43, replications: 100, level: 0.95 }, label: "Simulation result. Not validated against a real plant.", synthetic_inputs: true, ...over,
});

test("cost is lanes by length, positions, and the handler once; a price change re-costs and re-flags", () => {
  const p = placement();
  expect(costOf(p, p.designs[0], PRICES)).toBe(5 * 3000);
  expect(costOf(p, p.baseline, PRICES)).toBe(4 * 3000 + 3 * 1000 + 2 * 50000);
  expect(costOf(p, p.baseline, { ...PRICES, handler_usd_per_year: 0 })).toBe(15000);
  expect(efficient3([{ area: 1, cost: 1, output: 5 }, { area: 2, cost: 1, output: 5 }, { area: 2, cost: 2, output: 6 }, { area: 3, cost: 3, output: 6 }])).toEqual([true, false, true, false]);
  const all = costedDesigns(p, PRICES);
  expect(all[0].is_baseline).toBe(true);
  expect(all.map((d) => d.efficient)).toEqual([true, true, true, true, true]);  // each is best on something
  // With a free handler the line as entered ($15,000, 150 m², 101.0) beats the straight conveyor line ($15,000, 160 m², 100.6).
  const free = costedDesigns(p, { ...PRICES, handler_usd_per_year: 0 });
  expect(free.find((d) => d.label === "Straight, all conveyor")!.efficient).toBe(false);
  expect(placementPricesChanged(p, PRICES)).toBe(false);
  expect(placementPricesChanged(p, { ...PRICES, rack_usd_per_slot: 1 })).toBe(true);
});

test("the headline names the cheapest and smallest designs within 1% of the output as entered, and the most output only when its interval is above zero", () => {
  const p = placement();
  expect(placementHeadline(p, PRICES)).toBe(
    'Cheapest within 1% of the output as entered: "Straight, all conveyor" makes −0.4 (−0.6 to −0.2) units/shift, for $15,000 of transfer equipment against $115,000. '
    + 'Smallest floor within 1% of the output as entered: "U after S2, all conveyor", 120 m² against 150 m² (−0.5 (−0.7 to −0.3) units/shift, $27,000). '
    + 'Most output: "U after S2, handler on S1-S2, S2-S3", +0.8 (+0.6 to +1.0) units/shift for $112,000 on 155 m².');
  // The all-handler design has the smallest floor of all but loses 15 units: it is never named.
  expect(placementHeadline(p, PRICES)).not.toContain("all handler");
  // A gain whose interval reaches zero is not a gain.
  const flat = placement({ designs: placement().designs.map((d) => (d.vs_baseline.mean > 0 ? { ...d, vs_baseline: { mean: 0.1, lo: -0.1, hi: 0.3 } } : d)) });
  expect(placementHeadline(flat, PRICES)).toContain("No design makes more than the line as entered (101.0 units/shift).");
  // Nothing cheaper or smaller within 1%: only the output sentence is left.
  const alone = placement({ designs: [placement().designs[3]] });
  expect(placementHeadline(alone, PRICES)).toBe("No design makes more than the line as entered (101.0 units/shift).");
  expect(placementHeadline(placement({ designs: [] }), PRICES)).toContain("the line as entered makes 101.0 units/shift");
});

test("the handler sentence gives the last count that keeps up and the output of the next one", () => {
  const p = placement();
  expect(handlerLimit(p).gaps).toBe(2);
  expect(handlerSentence(p)).toBe("The one handler keeps up with 2 gaps: the best design with 3 handler gaps makes 88.0 units/shift against 101.0 for the best of all.");
  const rows = p.screen.by_handler_gaps;
  expect(handlerSentence(placement({ screen: { ...p.screen, by_handler_gaps: rows.slice(0, 3) } }))).toContain("keeps up with every gap of this line");
  expect(handlerSentence(placement({ screen: { ...p.screen, by_handler_gaps: rows.slice(0, 1) } }))).toBeNull();
});

const SPEC = {
  name: "t", stations: [1, 2, 3, 4].map((i) => ({ name: `St ${i}`, process: "assembly", cycle_mean_min: 3 + i / 10 })),
  gaps: [4, 2, 2].map((buffer) => ({ buffer, transfer: "conveyor" })), demand_units_per_shift: 100,
} as LineSpec;

test("the panel posts the line, draws one mark per design and re-costs on a price change without a new request", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(placement()), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const { default: LayoutTransfer } = await import("../components/LayoutTransfer");
  const { rerender } = render(<LayoutTransfer spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare shapes and transfers"));
  await waitFor(() => expect(screen.getByTestId("placement-results")).toBeTruthy());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/line/placement");
  expect(JSON.parse(init.body as string)).toEqual({ spec: SPEC, seed: 42 });
  expect(screen.getByText(/Cheapest within 1% of the output as entered: "Straight, all conveyor"/)).toBeTruthy();
  expect(screen.getByText(/The one handler keeps up with 2 gaps/)).toBeTruthy();
  expect(screen.getByTestId("place-baseline")).toBeTruthy();
  for (const id of ["4-0-0-0", "2-0-0-0", "2-1-1-0", "2-1-1-1"]) expect(screen.getByTestId(`place-${id}`)).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("floor area");
  fireEvent.click(screen.getByText("By cost"));
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("transfer cost");
  expect(screen.queryByTestId("placement-reprice")).toBeNull();
  expect(screen.getByTestId("place-4-0-0-0").getAttribute("data-efficient")).toBe("true");
  fireEvent.change(screen.getByLabelText("Handler"), { target: { value: "0" } });
  expect(screen.getByTestId("place-4-0-0-0").getAttribute("data-efficient")).toBe("false");
  expect(screen.getByText(/against \$15,000\./)).toBeTruthy();  // the line as entered, re-costed
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("placement-reprice").textContent).toContain("$50,000 a year for the handler");
  fireEvent.click(screen.getByText("Compare shapes and transfers"));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body as string))
    .toEqual({ spec: SPEC, seed: 42, lane_usd_per_m: 3000, rack_usd_per_slot: 1000, handler_usd_per_year: 0 });
  rerender(<LayoutTransfer spec={{ ...SPEC, demand_units_per_shift: 90 }} />);
  expect(screen.getByText(/The line changed since this comparison/)).toBeTruthy();
});

test("a server error is shown, dropped designs are reported, and a two-station line cannot be compared", async () => {
  const { default: LayoutTransfer } = await import("../components/LayoutTransfer");
  const two = { ...SPEC, stations: SPEC.stations.slice(0, 2), gaps: SPEC.gaps.slice(0, 1) };
  const { unmount } = render(<LayoutTransfer spec={two} />);
  expect((screen.getByText("Compare shapes and transfers") as HTMLButtonElement).disabled).toBe(true);
  unmount();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: { message: "the line cannot be built", reasons: ["x"] } }), { status: 400, headers: { "Content-Type": "application/json" } })));
  const view = render(<LayoutTransfer spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare shapes and transfers"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Comparison failed"));
  view.unmount();
  const dropped = placement({ infeasible_count: 3, infeasible: [{ label: "U after S1, all handler", reason: "OVERLAP: rack over station" }] });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(dropped), { status: 200, headers: { "Content-Type": "application/json" } })));
  render(<LayoutTransfer spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare shapes and transfers"));
  await waitFor(() => expect(screen.getByText(/3 designs could not be built and were left out, for example U after S1, all handler: OVERLAP: rack over station/)).toBeTruthy());
});
