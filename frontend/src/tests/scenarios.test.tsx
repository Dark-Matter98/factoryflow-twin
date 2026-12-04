import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import Scenarios from "../pages/Scenarios";
import mgmtA from "./fixtures/management_A.json";

const catalog = [{
  config: { scenario_id: "A_CURRENT_100", family: "A", title: "Current operations (demand 100)", question: "q", label: "SYNTHETIC",
    notes: [], run_plan: { seed: 42, replications: 30 } },
  project_hash: "519f0f399b9dce88", demand: 100, outages: [],
  stored_baseline: { seed: 42, replications: 30, trace_checks_passed_all_reps: true,
    service: { demand: 100, n_shifts: 30, good_units: { mean: 102.7, lo: 101.6, hi: 103.8 }, shifts_meeting_demand: 26, p_meet: 0.867,
      p_meet_ci95: [0.7, 0.95], expected_shortfall: { mean: 0.27, lo: 0, hi: 0.5 }, p90_shortfall: 1.1 } },
}];

afterEach(() => vi.unstubAllGlobals());

test("scenario A is shown as meeting demand on average with shift risk, never as a capacity shortfall (21.9 item 3)", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const body = url.endsWith("/api/scenarios") ? catalog : mgmtA;
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }));
  render(<Scenarios />);
  await waitFor(() => expect(screen.getByTestId("baseline-status")).toBeTruthy());
  const status = screen.getByTestId("baseline-status").textContent ?? "";
  expect(status).toContain("meets demand on average");
  expect(status.toLowerCase()).not.toContain("shortfall");
  expect(screen.getByTestId("mode1").textContent).toMatch(/^effectively tied: A4 and A1/);
  expect(screen.getByTestId("mode2").textContent).toBe("NO TESTED ACTION MEETS THE SERVICE TARGET");
  expect(screen.getByText(/26\/30 shifts meet demand/)).toBeTruthy();
});
