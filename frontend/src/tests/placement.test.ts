import { describe, expect, it } from "vitest";
import fixture from "./fixtures/replay_fixture.json";
import { Replay, type Row } from "../replay/engine";
import { partPositions } from "../replay/placement";
import { layoutAction } from "../pages/LayoutEditor";
import type { Factory } from "../types";

const f = fixture.factory as unknown as Factory;
const rp = new Replay(fixture.events as unknown as Row[], fixture.meta);
const inside = (p: number[], r: { x: number; y: number; w: number; d: number }) =>
  Math.abs(p[0] - r.x) <= r.w / 2 + 1e-9 && Math.abs(p[2] - r.y) <= r.d / 2 + 1e-9;

describe("3D placement comes only from the replayed trace (21.9 item 16)", () => {
  it("draws exactly the parts the trace has in the system, each inside its station or buffer", () => {
    for (let t = 0; t <= rp.endTime; t += 2.5) {
      const s = rp.stateAt(t);
      const pos = partPositions(f, s, t);
      expect(pos.map((p) => p.id).sort()).toEqual(Object.keys(s.parts).sort());
      for (const p of pos) {
        const loc = s.parts[p.id];
        if (loc.kind === "server") inside(p.pos, f.stations.find((st) => st.id === loc.id.split(".")[0])!.footprint) || expect.fail(`${p.id} off ${loc.id}`);
        if (loc.kind === "buffer") inside(p.pos, f.buffers.find((b) => b.id === loc.id)!.footprint) || expect.fail(`${p.id} off ${loc.id}`);
        if (loc.kind === "conveyor") inside(p.pos, f.buffers.find((b) => b.id === loc.lane)!.footprint) || expect.fail(`${p.id} off lane ${loc.lane}`);
      }
      const keys = pos.filter((p) => s.parts[p.id].kind === "buffer").map((p) => p.pos.map((v) => v.toFixed(3)).join(","));
      expect(new Set(keys).size).toBe(keys.length); // parts in a buffer never share a slot
    }
  });

  it("is a pure function of time: the same t gives the same positions", () => {
    const a = partPositions(f, rp.stateAt(47.25), 47.25);
    rp.stateAt(140);
    expect(partPositions(f, rp.stateAt(47.25), 47.25)).toEqual(a);
  });
});

describe("layout editor", () => {
  it("turns an edit into a layout action that lists only what moved", () => {
    const g = structuredClone(f);
    g.stations[2].footprint.x += 0.5;
    g.layout.nodes.find((n) => n.id === g.stations[2].node)!.x += 0.5;
    const a = layoutAction(f, g, 1000) as unknown as {
      type: string; station_moves: Record<string, unknown>; buffer_footprints: Record<string, unknown>; node_moves: Record<string, unknown>;
    };
    expect(a.type).toBe("layout");
    expect(Object.keys(a.station_moves)).toEqual([f.stations[2].id]);
    expect(Object.keys(a.buffer_footprints)).toEqual([]);
    expect(Object.keys(a.node_moves)).toEqual([f.stations[2].node]);
  });
});
