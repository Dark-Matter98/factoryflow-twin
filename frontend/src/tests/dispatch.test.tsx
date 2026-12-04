import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type Dispatch, type DispatchPolicy, dispatchHeadline } from "../services/dispatch";
import type { LineSpec } from "../services/line";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const ci = (mean: number, half = 0.2) => ({ mean, lo: mean - half, hi: mean + half });
const pol = (id: DispatchPolicy["id"], label: string, mean: number, vsF: number, vsN: number, busy: number): DispatchPolicy => ({
  id, label, good_units: ci(mean, 0.5), share_meeting_demand: 0.1, vs_fcfs: id === "fcfs" ? ci(0, 0) : ci(vsF),
  vs_nearest: id === "nearest" ? ci(0, 0) : ci(vsN, 0.1), handler_busy_share: busy, empty_travel_share: 0.09, parts_in_line: 17,
});
const saturated = (over: Partial<Dispatch> = {}): Dispatch => ({
  stations: ["S1", "S2", "S3", "S4"], demand: 100, design: [2, 1, 1, 1], design_label: "U after S2, all handler", handler_gaps: 3,
  handler_everywhere: true, busy_limit: 0.93, spread_limit: 0.5, matters: true,
  policies: [pol("fcfs", "First come, first served", 88.9, 0, -4.2, 0.99), pol("nearest", "Nearest pickup first", 93.1, 4.2, 0, 0.98),
    pol("learned", "Learned for this line", 93.5, 4.6, 0.4, 0.99)],
  training: { iterations: 30, shifts_played: 4320, chosen_iteration: 25, kept_the_start: false, seconds: 21.4 },
  screen: { seed: 42, replications: 30, handler_busy_share: 0.99, nearest_minus_fcfs: 4.0 },
  test: { seed: 44, replications: 100, level: 0.95 }, label: "Not validated against a real plant.", synthetic_inputs: true, ...over,
});
const quiet = (): Dispatch => saturated({
  design: [4, 0, 1, 1], design_label: "Straight, handler on S2-S3, S3-S4", handler_gaps: 2, handler_everywhere: false, matters: false, training: null,
  policies: [pol("fcfs", "First come, first served", 101.5, 0, -0.1, 0.61), pol("nearest", "Nearest pickup first", 101.6, 0.1, 0, 0.6)],
});

test("the headline says when dispatching matters, what nearest gains and what the learned policy adds", () => {
  expect(dispatchHeadline(saturated())).toBe(
    "The handler is busy 99% of the shift, so the order of transfers matters. "
    + "Taking the nearest waiting transfer first makes +4.2 (+4.0 to +4.4) units/shift more than first come, first served (93.1 against 88.9). "
    + "The policy learned for this line adds +0.40 (+0.30 to +0.50) on top of nearest.");
  const none = saturated();
  none.policies[2].vs_nearest = { mean: 0.05, lo: -0.1, hi: 0.2 };
  expect(dispatchHeadline(none)).toContain("makes +0.05 (−0.10 to +0.20) against nearest: no gain over the rule.");
  none.policies[2].vs_nearest = { mean: -0.5, lo: -0.7, hi: -0.3 };
  expect(dispatchHeadline(none)).toContain("worse than the rule.");
});

test("the headline says plainly when dispatching does not matter or there is nothing to choose", () => {
  expect(dispatchHeadline(quiet())).toBe(
    "Dispatching does not matter on this line: the handler is busy 61% of the shift, under 93%, "
    + "and taking the nearest transfer first makes +0.1 (−0.1 to +0.3) units/shift against first come, first served.");
  expect(dispatchHeadline(saturated({ handler_gaps: 0, policies: [], training: null, matters: false }))).toContain("no gap of this line uses the handler");
  expect(dispatchHeadline(saturated({ handler_gaps: 1, policies: [], training: null, matters: false }))).toContain("only one gap uses the handler");
});

const SPEC = {
  name: "t", stations: [1, 2, 3, 4].map((i) => ({ name: `St ${i}`, process: "assembly", cycle_mean_min: 3 + i / 10 })),
  gaps: [4, 2, 2].map((buffer) => ({ buffer, transfer: "conveyor" })), demand_units_per_shift: 100,
} as LineSpec;
const reply = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });

test("the panel posts the line, draws one bar per policy and marks the result stale when the line changes", async () => {
  const fetchMock = vi.fn(async () => reply(saturated()));
  vi.stubGlobal("fetch", fetchMock);
  const { default: HandlerDispatch } = await import("../components/HandlerDispatch");
  const { rerender } = render(<HandlerDispatch spec={SPEC} />);
  fireEvent.click(screen.getByText("Try with the handler on every gap"));
  await waitFor(() => expect(screen.getByTestId("dispatch-results")).toBeTruthy());
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toContain("/api/line/dispatch");
  expect(JSON.parse(init.body as string)).toEqual({ spec: SPEC, seed: 42, handler_everywhere: true });
  for (const id of ["fcfs", "nearest", "learned"]) expect(screen.getByTestId(`dispatch-${id}`)).toBeTruthy();
  expect(screen.getByText(/adds \+0\.40 \(\+0\.30 to \+0\.50\) on top of nearest/)).toBeTruthy();
  expect(screen.getByText(/Design tried: U after S2, all handler \(not the line as entered\)/)).toBeTruthy();
  expect(screen.getByText(/trained by evolution strategies on 4,320 simulated shifts in 21 s; checkpoint 25 of 30/)).toBeTruthy();
  expect(screen.getByTestId("dispatch-table").querySelectorAll("tbody tr").length).toBe(3);
  rerender(<HandlerDispatch spec={{ ...SPEC, demand_units_per_shift: 90 }} />);
  expect(screen.getByText(/The line changed since this comparison/)).toBeTruthy();
});

test("a quiet handler shows two bars and no training; an error is shown; a two-station line cannot be compared", async () => {
  const { default: HandlerDispatch } = await import("../components/HandlerDispatch");
  const fetchMock = vi.fn(async () => reply(quiet()));
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<HandlerDispatch spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare dispatching rules"));
  await waitFor(() => expect(screen.getByText(/Dispatching does not matter on this line/)).toBeTruthy());
  expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).handler_everywhere).toBe(false);
  expect(screen.queryByTestId("dispatch-learned")).toBeNull();
  expect(screen.getByText(/No policy was trained: under 93% busy and with the rules within 0.5 units there is nothing to learn/)).toBeTruthy();
  view.unmount();
  vi.stubGlobal("fetch", vi.fn(async () => reply({ detail: { message: "the line cannot be built", reasons: ["x"] } }, 400)));
  const bad = render(<HandlerDispatch spec={SPEC} />);
  fireEvent.click(screen.getByText("Compare dispatching rules"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Comparison failed"));
  bad.unmount();
  render(<HandlerDispatch spec={{ ...SPEC, stations: SPEC.stations.slice(0, 2), gaps: SPEC.gaps.slice(0, 1) }} />);
  expect((screen.getByText("Compare dispatching rules") as HTMLButtonElement).disabled).toBe(true);
});
