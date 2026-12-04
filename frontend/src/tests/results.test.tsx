import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gaugeArc, histogramBins, nextSeed, pickShifts, shareMeeting } from "../charts/results";
import type { Diagnosis, RunDoc } from "../types";

const store = {
  diagnosis: { busy: false, error: null, job: null },
  rerun: vi.fn(), setReplayRequest: vi.fn(),
  getShift: vi.fn((rep: number) => Promise.resolve({
    run_id: `run-rep${rep}`, replication: rep, timeseries: { state_timeline: [["S1.1", "busy", 0, 10]] }, factory: { calendar: { scheduled_min: 450 } },
  } as unknown as RunDoc)),
};
vi.mock("../app/state", () => ({ useStore: () => store }));
import ResultsView, { MeetGauge, headline } from "../components/ResultsView";

afterEach(cleanup);
beforeEach(() => { store.rerun.mockClear(); store.setReplayRequest.mockClear(); store.getShift.mockClear(); });

// 10 shifts; demand 100 is met by 6 of them.
const VALUES = [98, 103, 100, 97, 105, 100, 99, 104, 101, 96];

test("histogram bins count every shift once and never mix met and missed shifts", () => {
  const bins = histogramBins(VALUES, 100);
  expect(bins.map((b) => b.lo)).toEqual([96, 97, 98, 99, 100, 101, 102, 103, 104, 105]);
  expect(bins.reduce((a, b) => a + b.count, 0)).toBe(VALUES.length);
  expect(bins.find((b) => b.lo === 100)).toMatchObject({ count: 2, meets: true, reps: [2, 5] });
  expect(bins.find((b) => b.lo === 99)).toMatchObject({ count: 1, meets: false });
  expect(bins.filter((b) => b.meets).reduce((a, b) => a + b.count, 0)).toBe(6);

  // A wide spread is grouped, and a bin edge still falls exactly on the demand.
  const wide = Array.from({ length: 60 }, (_, i) => 40 + i * 2); // 40..158
  const wb = histogramBins(wide, 101);
  expect(wb.length).toBeLessThanOrEqual(25);
  expect(wb.some((b) => b.lo === 101)).toBe(true);
  expect(wb.every((b) => b.meets === b.lo >= 101)).toBe(true);
  expect(wb.reduce((a, b) => a + b.count, 0)).toBe(60);
  expect(wb.filter((b) => b.meets).reduce((a, b) => a + b.count, 0)).toBe(wide.filter((v) => v >= 101).length);
  expect(histogramBins([], 100)).toEqual([]);
});

test("gauge value is the share of shifts at or above demand", () => {
  expect(shareMeeting(VALUES, 100)).toBeCloseTo(0.6);
  expect(shareMeeting([], 100)).toBe(0);
  render(<MeetGauge p={shareMeeting(VALUES, 100)} n={10} />);
  expect(screen.getByTestId("gauge-value").textContent).toBe("60%");
  // Arc end points: empty at the left end, half at the top, full at the right end.
  expect(gaugeArc(0, 100, 100, 80)).toMatch(/20\.00 100\.00$/);
  expect(gaugeArc(0.5, 100, 100, 80)).toMatch(/100\.00 20\.00$/);
  expect(gaugeArc(1, 100, 100, 80)).toMatch(/180\.00 100\.00$/);
  expect(gaugeArc(7, 100, 100, 80)).toBe(gaugeArc(1, 100, 100, 80));
});

test("shift picker returns simulated shifts, ties to the lowest replication", () => {
  const p = pickShifts(VALUES)!;
  expect(p.worst).toEqual({ rep: 9, units: 96 });
  expect(p.best).toEqual({ rep: 4, units: 105 });
  expect(p.median).toEqual({ rep: 2, units: 100 }); // lower middle of 10 sorted values; 100 occurs at reps 2 and 5
  expect(pickShifts([5, 5, 5])).toEqual({ worst: { rep: 0, units: 5 }, median: { rep: 1, units: 5 }, best: { rep: 0, units: 5 } });
  expect(pickShifts([])).toBeNull();
});

test("a new seed always differs from the current one", () => {
  expect(nextSeed(42, () => 0.5)).toBe(500000);
  expect(nextSeed(500000, () => 0.5)).toBe(500001);
  expect(nextSeed(1, () => 0)).toBe(2);
});

const D = {
  seed: 42, replications: 10, good_units: { mean: 100.3, lo: 98.2, hi: 102.4 }, good_units_per_replication: VALUES,
  share_meeting_demand: 0.6, losses: [], sensitivity: [],
  hypothesis: { primary: ["S4"], statements: ["S4 is the primary constraint."], label: "Constraint hypothesis" },
} as unknown as Diagnosis;

test("results view: one headline, the seed, a re-run with a new seed, and a picked shift opened in 3D", async () => {
  expect(headline(D, 100)).toBe("Meets demand of 100 in 6 of 10 simulated shifts; S4 limits output.");
  const go = vi.fn();
  render(<ResultsView d={D} demand={100} baseline={null} go={go} />);
  expect(screen.getByTestId("seed-line").textContent).toBe("Seed 42 (default)");
  expect(screen.queryByText("Seed 42")).toBeNull(); // no reset button on the default seed

  fireEvent.click(screen.getByText(/New seed/));
  expect(store.rerun).toHaveBeenCalledTimes(1);
  const [seed, reps] = store.rerun.mock.calls[0];
  expect(seed).not.toBe(42);
  expect(reps).toBe(10);

  fireEvent.click(screen.getByText("Worst shift · 96"));
  expect(store.getShift).toHaveBeenCalledWith(9);
  await waitFor(() => expect(screen.getByText("Open shift 9 in 3D →")).toBeTruthy());
  fireEvent.click(screen.getByText("Open shift 9 in 3D →"));
  expect(store.setReplayRequest).toHaveBeenCalledWith({ seed: 42, replication: 9 });
  expect(go).toHaveBeenCalledWith("factory");
});

test("results stored without per-shift values still render, without a histogram or picker", () => {
  const old = { ...D, good_units_per_replication: undefined } as Diagnosis;
  render(<ResultsView d={old} demand={100} baseline={null} />);
  expect(screen.getByText(/Per-shift values are not stored/)).toBeTruthy();
  expect(screen.queryByText(/Worst shift/)).toBeNull();
  expect(screen.getByTestId("gauge-value").textContent).toBe("60%");
});
