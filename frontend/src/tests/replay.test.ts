import { describe, expect, it } from "vitest";
import fixture from "./fixtures/replay_fixture.json";
import { Replay, type Row, bufferCounts, serverStatus } from "../replay/engine";

const rows = fixture.events as unknown as Row[];
const rp = new Replay(rows, fixture.meta, 97); // an odd checkpoint spacing exercises partial replays

function flat(s: ReturnType<Replay["stateAt"]>) {
  const parts: Record<string, string> = {};
  for (const [p, loc] of Object.entries(s.parts)) {
    parts[p] = loc.kind === "server" ? `server:${loc.id}` : loc.kind === "buffer" ? `buffer:${loc.id}`
      : loc.kind === "conveyor" ? `conveyor:${loc.lane}` : loc.kind === "arriving" ? `arriving:${loc.id}` : "handler";
  }
  return { servers: s.servers, parts, outages_open: s.outagesOpen, finished_in_shift: s.finishedInShift };
}

describe("trace replay (3D parity, spec v2 21.9 item 16)", () => {
  it("reproduces the backend reference state at every fixed time", () => {
    for (const ref of fixture.states) {
      const { t, ...want } = ref;
      expect(flat(rp.stateAt(t)), `t=${t}`).toEqual(want);
    }
  });

  it("seeks deterministically: a jump equals replay from the start, in any order", () => {
    const times = [140, 3.3, 61, 47.25, 0, 99.9, 47.25];
    for (const t of times) expect(rp.stateAt(t)).toEqual(rp.stateFromScratch(t));
  });

  it("counts the same good units as the simulation", () => {
    expect(rp.stateAt(rp.endTime).finishedInShift).toBe(fixture.good_units);
  });

  it("shows S3 DOWN through the outage, RECOVERED after it, and never processing inside it", () => {
    const [a, b] = fixture.outage_window;
    expect(serverStatus(rp.stateAt(a + 0.5), "S3.1")).toBe("DOWN");
    expect(serverStatus(rp.stateAt(b - 0.01), "S3.1")).toBe("DOWN");
    expect(serverStatus(rp.stateAt(b + 1), "S3.1")).toBe("RECOVERED");
    const inside = rows.filter((r) => r[5] === "S3.1" && r[0] > a && r[0] < b && r[2].startsWith("process_"));
    expect(inside).toHaveLength(0);
  });

  it("never puts more parts in a buffer than its slots allow", () => {
    for (let t = 0; t <= rp.endTime; t += 0.5) {
      const c = bufferCounts(rp.stateAt(t));
      for (const n of Object.values(c)) expect(n).toBeLessThanOrEqual(4);
    }
  });
});
