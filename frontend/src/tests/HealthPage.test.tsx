import { render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import HealthPage from "../pages/HealthPage";

afterEach(() => vi.restoreAllMocks());

test("renders the backend health response", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({ status: "ok", version: "0.1.0", factory: "Demo", synthetic: true, stations: 6 }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
  render(<HealthPage />);
  await screen.findByTestId("health-status");
  expect(screen.getByTestId("health-status").textContent).toBe("ok");
});
