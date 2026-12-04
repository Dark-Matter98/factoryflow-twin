import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { LinePreview, StationTable } from "../components/LineBuilder";
import type { ReplayState } from "../replay/engine";
import { partPositions } from "../replay/placement";
import { type LineSpec, addStation, moveStation, removeStation, setCycle, validateSpec } from "../services/line";
import type { Factory } from "../types";

const spec4 = (): LineSpec => ({
  name: "four", demand_units_per_shift: 100,
  stations: [
    { name: "Kit", cycle_mean_min: 3.2, cycle_cv: 0.15, machines: 1 },
    { name: "CNC", cycle_mean_min: 4.1, cycle_cv: 0.1, machines: 1, failures: [{ mtbf_min: 240, mttr_min: 15, response_min: 3 }] },
    { name: "Assemble", cycle_mean_min: 3.8, cycle_cv: 0.25, machines: 2 },
    { name: "Test", cycle_mean_min: 3.6, cycle_cv: 0.1, machines: 1 },
  ],
  gaps: [{ buffer: 3, transfer: "conveyor" }, { buffer: 2, transfer: "handler" }, { buffer: 3, transfer: "conveyor" }],
});

function Harness({ initial, onSpec }: { initial: LineSpec; onSpec: (s: LineSpec) => void }) {
  const [spec, setSpec] = useState(initial);
  return <StationTable spec={spec} errors={validateSpec(spec)} onChange={(s) => { setSpec(s); onSpec(s); }} />;
}

describe("line spec edits and checks", () => {
  it("accepts a valid line and flags each bad cell with a readable message", () => {
    expect(validateSpec(spec4())).toEqual({});
    const bad = spec4();
    bad.stations[0].cycle_mean_min = -1;
    bad.stations[2].machines = 5;
    bad.stations[1].failures = [{ mtbf_min: 240, mttr_min: 2, response_min: 3 }];
    bad.gaps[1].buffer = 51;
    bad.demand_units_per_shift = 0;
    const e = validateSpec(bad);
    expect(Object.keys(e).sort()).toEqual(["g1.buffer", "line.demand", "s0.cycle", "s1.mttr", "s2.machines"]);
    expect(e["s1.mttr"]).toContain("3 min response");
    expect(validateSpec({ ...spec4(), stations: spec4().stations.slice(0, 1), gaps: [] })["line.stations"]).toContain("2 to 10");
  });

  it("keeps one gap per station pair through add, remove and reorder, with positional IDs", () => {
    const s = spec4();
    const added = addStation(s);
    expect(added.stations).toHaveLength(5);
    expect(added.gaps).toHaveLength(4);
    expect(added.stations.map((x) => x.id)).toEqual(["S1", "S2", "S3", "S4", "S5"]);
    const removed = removeStation(s, 1);
    expect(removed.stations.map((x) => x.name)).toEqual(["Kit", "Assemble", "Test"]);
    expect(removed.gaps).toHaveLength(2);
    const moved = moveStation(s, 1, 1); // CNC moves down with the handler gap that leaves it
    expect(moved.stations.map((x) => x.name)).toEqual(["Kit", "Assemble", "CNC", "Test"]);
    expect(moved.gaps[2].transfer).toBe("handler");
    expect(moved.stations.map((x) => x.id)).toEqual(["S1", "S2", "S3", "S4"]);
    expect(moveStation(s, 0, -1)).toBe(s);
  });

  it("scales task elements together when the station cycle changes", () => {
    const st = { name: "S4", tasks: [{ mean_min: 1.0 }, { mean_min: 2.4 }, { mean_min: 0.8 }] };
    const out = setCycle(st, 8.4);
    expect(out.tasks!.map((t) => t.mean_min)).toEqual([2, 4.8, 1.6]);
  });
});

describe("station table", () => {
  it("adds, removes and reorders rows, and marks an invalid cell live", () => {
    let last = spec4();
    render(<Harness initial={spec4()} onSpec={(s) => { last = s; }} />);
    expect(screen.getByTestId("station-table").querySelectorAll("tbody tr")).toHaveLength(4);
    fireEvent.click(screen.getByLabelText("remove station 2"));
    expect(last.stations.map((x) => x.name)).toEqual(["Kit", "Assemble", "Test"]);
    fireEvent.click(screen.getByLabelText("move station 3 up"));
    expect(last.stations.map((x) => x.name)).toEqual(["Kit", "Test", "Assemble"]);
    const cycle = screen.getByLabelText("station 1 cycle") as HTMLInputElement;
    fireEvent.change(cycle, { target: { value: "-2" } });
    expect(cycle.getAttribute("aria-invalid")).toBe("true");
    expect(cycle.title).toContain("above 0");
    fireEvent.change(cycle, { target: { value: "2.9" } });
    expect(cycle.getAttribute("aria-invalid")).toBe("false");
    expect(last.stations[0].cycle_mean_min).toBe(2.9);
    fireEvent.change(screen.getByLabelText("station 2 mtbf"), { target: { value: "" } });
    expect(last.stations[1].failures ?? []).toEqual([]);
  });
});

describe("3D placement on a U line", () => {
  it("moves a part on a return-row conveyor away from its upstream station", () => {
    const g = {
      stations: [
        { id: "S1", servers: 1, footprint: { x: 8, y: 2, w: 2.4, d: 2.2 } },
        { id: "S2", servers: 1, footprint: { x: 3, y: 2, w: 2.4, d: 2.2 } },
      ],
      buffers: [{ id: "B12", kind: "conveyor", capacity: 4, footprint: { x: 5.5, y: 2, w: 2.6, d: 0.6 } }],
      links: [{ id: "L12", from_station: "S1", to_station: "S2", mode: "conveyor", buffer: "B12" }],
      layout: { nodes: [{ id: "N", x: 0, y: 0 }] },
    } as unknown as Factory;
    const state = { parts: { P1: { kind: "conveyor", lane: "B12", t0: 0, t1: 10 } }, handlerMove: null, handlerNode: "N" } as unknown as ReplayState;
    const x = (t: number) => partPositions(g, state, t)[0].pos[0];
    expect(x(0)).toBeCloseTo(6.8); // starts at the S1 (east) end
    expect(x(10)).toBeCloseTo(4.2); // ends at the S2 (west) end
  });
});

describe("line preview", () => {
  const f = {
    stations: [
      { id: "S1", name: "Kit", servers: 1, components: [{ mean_min: 3 }], failures: [], footprint: { x: 2.2, y: 4.9, w: 2.4, d: 2.2 } },
      { id: "S2", name: "CNC", servers: 2, components: [{ mean_min: 4 }], failures: [{}], footprint: { x: 6.6, y: 4.9, w: 4.8, d: 2.2 } },
    ],
    buffers: [{ id: "B12", kind: "conveyor", capacity: 3, footprint: { x: 3.8, y: 4.9, w: 0.8, d: 0.6 } }],
    links: [{ id: "L12", from_station: "S1", to_station: "S2", mode: "conveyor", buffer: "B12" }],
    layout: { width_m: 10, depth_m: 7, clearance_m: 0.5, aisles: [{ x: 5, y: 2.2, w: 8, d: 2.4 }], keep_out: [],
      nodes: [{ id: "N_S1", x: 2.2, y: 2.2 }, { id: "N_S2", x: 6.6, y: 2.2 }], edges: [["N_S1", "N_S2"]] },
  } as unknown as Factory;

  it("draws every station and buffer of the generated plan and marks the highest-load station", () => {
    render(<LinePreview factory={f} highlight="S2" />);
    const svg = screen.getByTestId("line-preview");
    expect(svg.getAttribute("viewBox")).toBe("0 0 10 7");
    expect([...svg.querySelectorAll("[data-station]")].map((g) => g.getAttribute("data-station"))).toEqual(["S1", "S2"]);
    expect(svg.querySelector("[data-buffer='B12']")).toBeTruthy();
    expect(svg.querySelector("[data-station='S2'] rect")!.getAttribute("class")).toContain("hot");
    expect(svg.querySelector("[data-station='S2'] text")!.textContent).toBe("S2×2");
    expect(svg.querySelectorAll("line")).toHaveLength(1);
  });
});
