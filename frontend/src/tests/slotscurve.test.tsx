import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type BufferCurve, type CurvePoint, capexOf, costedPoints, curveHeadline, efficientFlags, flatFrom, matchingPoint,
} from "../services/buffers";
import type { LineSpec } from "../services/line";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const PRICES = { lane_usd_per_m: 3000, rack_usd_per_slot: 1200 };
// Two conveyor gaps (0.5 m pitch: $1,500 a slot) around one rack gap ($1,200 a slot).
const point = (allocation: number[], mean: number, vs: number): CurvePoint => ({
  slots: allocation.reduce((a, n) => a + n, 0), allocation, good_units: { mean, lo: mean - 0.4, hi: mean + 0.4 }, share_meeting_demand: 0.8,
  vs_current: { mean: vs, lo: vs - 0.2, hi: vs + 0.2 }, extra_area_m2: 0, capex_usd: 0, lane_slots: allocation[0] + allocation[2], rack_slots: allocation[1], efficient: true,
});
const curve = (over: Partial<BufferCurve> = {}): BufferCurve => ({
  buffers: ["B12", "B23", "B34"], stations: ["S1", "S2", "S3", "S4"], kinds: ["conveyor", "rack", "conveyor"], slot_price_usd: [1500, 1200, 1500],
  prices: PRICES, conveyor_pitch_m: 0.5, demand: 100,
  points: [
    point([1, 1, 1], 97.0, -3.0), point([1, 2, 1], 99.5, -0.5), point([1, 3, 1], 100.2, 0.2), point([1, 3, 2], 100.9, 0.9),
    point([1, 4, 2], 101.0, 1.0), point([2, 4, 2], 101.0, 1.0), point([2, 4, 3], 101.1, 1.1),
  ],
  current: { ...point([4, 2, 2], 100.0, 0), vs_current: { mean: 0, lo: 0, hi: 0 } },
  search: { seed: 42, replications: 30 }, test: { seed: 43, replications: 100, level: 0.95 }, label: "Simulation result. Not validated against a real plant.",
  synthetic_inputs: true, ...over,
});

test("lane and rack slots are costed separately, and a price change re-costs every design", () => {
  const c = curve();
  expect(capexOf(c, [4, 2, 2], PRICES)).toBe(4 * 1500 + 2 * 1200 + 2 * 1500);
  expect(capexOf(c, [1, 3, 1], PRICES)).toBe(1500 + 3600 + 1500);
  expect(capexOf(c, [1, 3, 1], { lane_usd_per_m: 0, rack_usd_per_slot: 100 })).toBe(300);
  const pts = costedPoints(c, PRICES);
  expect(pts).toHaveLength(8);
  expect(pts[7].isCurrent).toBe(true);
  // The configured design costs $11,400 for 100.0; the 5-slot design makes 100.2 for $6,600, so the configured one is beaten.
  expect(pts[7].efficient).toBe(false);
  expect(pts[2].efficient).toBe(true);
  // (2, 4, 2) makes the same 101.0 as (1, 4, 2) and costs a lane slot more.
  expect(pts[5].efficient).toBe(false);
  expect(pts[4].efficient).toBe(true);
  // With free lanes (2, 4, 3) costs the same as (1, 4, 2) and makes more, so the 7-slot design is now beaten too.
  const free = costedPoints(c, { lane_usd_per_m: 0, rack_usd_per_slot: 1200 });
  expect([free[4].efficient, free[5].efficient, free[6].efficient]).toEqual([false, false, true]);
});

test("efficient designs are those no other design beats on both cost and output", () => {
  expect(efficientFlags([{ cost: 1, output: 90 }, { cost: 2, output: 95 }, { cost: 3, output: 94 }, { cost: 2, output: 93 }])).toEqual([true, true, false, false]);
});

test("the headline names the smallest matching design and where the curve goes flat", () => {
  const c = curve();
  expect(matchingPoint(c)?.slots).toBe(5);  // 4 slots are 0.5 units short, more than 0.25% of 100
  expect(flatFrom(c)).toBe(6);  // 100.9 at 6 slots; nothing later adds 0.25% (0.25 units)
  expect(curveHeadline(c, PRICES)).toBe(
    "5 well-placed slots make as much as the configured 8, within 0.25% (100.2 against 100.0 units/shift), for $6,600 of buffers against $11,400. Above 6 slots, more buffer adds under 0.25% of output.");
  // A design 0.2 units (0.2%) short still counts as making as much; the numbers are shown either way.
  const close = curve();
  close.points[1] = point([1, 2, 1], 99.8, -0.2);
  expect(matchingPoint(close)?.slots).toBe(4);
  // No smaller design matches: say so. A curve that keeps rising has no flat point.
  const rising = curve({ points: [point([1, 1, 1], 90, -10), point([1, 2, 1], 93, -7), point([1, 3, 1], 96, -4), point([1, 3, 2], 99, -1)] });
  expect(matchingPoint(rising)).toBeNull();
  expect(flatFrom(rising)).toBeNull();
  expect(curveHeadline(rising, PRICES)).toBe(
    "No design with fewer slots makes as much as the configured 8 (100.0 units/shift, $11,400 of buffers). Output is still rising at 6 slots.");
  // A design with as many slots as the configured one is not "fewer slots", even if it makes more.
  const same = curve({ points: [point([1, 1, 1], 97, -3), point([2, 4, 2], 101, 1)] });
  expect(matchingPoint(same)).toBeNull();
});

const SPEC = {
  name: "t", stations: [1, 2, 3, 4].map((i) => ({ name: `St ${i}`, process: "assembly", cycle_mean_min: 3 + i / 10 })),
  gaps: [4, 2, 2].map((buffer) => ({ buffer, transfer: "conveyor" })), demand_units_per_shift: 100,
} as LineSpec;

test("the curve panel posts the line, draws the chart and re-costs on a price change without a new request", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(curve()), { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const { default: SlotsCurve } = await import("../components/SlotsCurve");
  const { rerender } = render(<SlotsCurve spec={SPEC} />);
  fireEvent.click(screen.getByText("Draw slots curve"));
  await waitFor(() => expect(screen.getByTestId("curve-results")).toBeTruthy());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/line/buffers/curve");
  expect(JSON.parse(init.body as string)).toEqual({ spec: SPEC, seed: 42 });
  expect(screen.getByText(/5 well-placed slots make as much as the configured 8/)).toBeTruthy();
  for (const n of [3, 4, 5, 6, 7, 8, 9]) expect(screen.getByTestId(`curve-${n}`)).toBeTruthy();
  expect(screen.getByTestId("curve-current").getAttribute("data-efficient")).toBe("false");
  expect(screen.getByTestId("curve-8").getAttribute("data-efficient")).toBe("false");
  expect(screen.queryByTestId("curve-reprice")).toBeNull();
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("total buffer slots");
  fireEvent.click(screen.getByText("By CAPEX"));
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("buffer CAPEX");
  fireEvent.change(screen.getByLabelText("Conveyor lane"), { target: { value: "0" } });
  expect(screen.getByText(/for \$3,600 of buffers against \$2,400/)).toBeTruthy();
  expect(screen.getByTestId("curve-7").getAttribute("data-efficient")).toBe("false");  // was efficient at the first prices
  expect(fetchMock).toHaveBeenCalledTimes(1);
  // The designs were chosen at the first prices: the panel says so, and drawing again sends the new prices.
  expect(screen.getByTestId("curve-reprice").textContent).toContain("chosen at $3,000 per m of lane and $1,200 per rack position");
  fireEvent.click(screen.getByText("Draw slots curve"));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ spec: SPEC, seed: 42, lane_usd_per_m: 0, rack_usd_per_slot: 1200 });
  rerender(<SlotsCurve spec={{ ...SPEC, demand_units_per_shift: 90 }} />);
  expect(screen.getByText(/The line changed since this curve/)).toBeTruthy();
});

test("a server error is shown, and a two-station line cannot draw a curve", async () => {
  const { default: SlotsCurve } = await import("../components/SlotsCurve");
  const two = { ...SPEC, stations: SPEC.stations.slice(0, 2), gaps: SPEC.gaps.slice(0, 1) };
  const { unmount } = render(<SlotsCurve spec={two} />);
  expect((screen.getByText("Draw slots curve") as HTMLButtonElement).disabled).toBe(true);
  unmount();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: { message: "every gap needs at least 1 buffer slot for this curve" } }), { status: 400 })));
  render(<SlotsCurve spec={SPEC} />);
  fireEvent.click(screen.getByText("Draw slots curve"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Curve failed"));
});
