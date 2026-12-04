import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { ci, pct, usd } from "../components/common";
import ProcessFlow from "../components/ProcessFlow";
import type { Factory } from "../types";

test("formatters never invent precision or signs", () => {
  expect(usd(-12652.4)).toBe("-$12,652");
  expect(usd(null)).toBe("n/a");
  expect(pct(0.874)).toBe("87%");
  expect(ci({ mean: 3.1, lo: 2.55, hi: 3.65 }, 1, true)).toBe("+3.1 (+2.5 to +3.6)");
  expect(ci({ mean: 0, lo: null, hi: null })).toBe("0.0");
});

const station = (id: string, mean: number) => ({
  id, name: `Station ${id}`, process: "p", servers: 1, components: [{ id: "c", name: "c", mean_min: mean, cv: 0.1 }],
  failures: [], footprint: { x: 0, y: 0, w: 1, d: 1 }, node: "N",
});

test("process flow labels every station, buffer and the constraint", () => {
  const f = {
    stations: [station("S1", 3), station("S2", 4)],
    buffers: [{ id: "B12", kind: "conveyor", capacity: 4, footprint: { x: 0, y: 0, w: 1, d: 1 } }],
    links: [{ id: "L12", from_station: "S1", to_station: "S2", mode: "conveyor", buffer: "B12" }],
  } as unknown as Factory;
  render(<ProcessFlow factory={f} primary={["S2"]} />);
  expect(screen.getByLabelText("station S1")).toBeTruthy();
  expect(screen.getByLabelText("station S2").textContent).toContain("constraint");
  expect(screen.getByText("B12(4)")).toBeTruthy();
});
