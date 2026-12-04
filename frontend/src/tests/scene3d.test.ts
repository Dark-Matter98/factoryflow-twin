import { describe, expect, it } from "vitest";
import fixture from "./fixtures/replay_fixture.json";
import { Replay, type Row } from "../replay/engine";
import { FORK_REACH, bufferSlot, handlerPose, partPositions, rackLevels } from "../replay/placement";
import { isManual, lampsFor, machineKind } from "../three/kinds";
import type { Buffer, Factory } from "../types";

const f = fixture.factory as unknown as Factory;
const rp = new Replay(fixture.events as unknown as Row[], fixture.meta);

describe("3D equipment is chosen from the station's process, and the stack light from its state", () => {
  it("maps the demo line and the templates to the right machines", () => {
    expect(machineKind("kitting")).toBe("kit");
    expect(machineKind("subassembly")).toBe("bench");
    expect(machineKind("press")).toBe("press");
    expect(machineKind("fastening")).toBe("bench");
    expect(machineKind("test")).toBe("test");
    expect(machineKind("pack")).toBe("pack");
    expect(machineKind("machining")).toBe("cnc");
    expect(machineKind("welding")).toBe("robot");
    expect(machineKind("other", "Robot welding")).toBe("robot"); // falls back to the name
    expect(isManual("bench")).toBe(true);
    expect(isManual("robot")).toBe(false);
  });

  it("lights green for busy, amber for starved, blue for blocked, red for failed, nothing when idle", () => {
    expect(lampsFor("BUSY")).toEqual(["green"]);
    expect(lampsFor("STARVED")).toEqual(["amber"]);
    expect(lampsFor("BLOCKED")).toEqual(["blue"]);
    expect(lampsFor("TRANSFER_WAIT")).toEqual(["blue"]);
    for (const s of ["FAILED", "REPAIRING", "DOWN"]) expect(lampsFor(s)).toEqual(["red"]);
    expect(lampsFor("IDLE")).toEqual([]);
  });
});

describe("handler vehicle pose comes from the trace's moves", () => {
  const moves = (fixture.events as unknown as Row[]).filter((r) => r[2] === "handler_move_start");

  it("has moves to check", () => expect(moves.length).toBeGreaterThan(0));

  it("drives along the aisle facing its direction of travel in the middle of a move", () => {
    let checked = 0;
    for (const r of moves) {
      const s0 = rp.stateAt(r[0]);
      const m = s0.handlerMove;
      if (!m || m.path.length < 2 || m.t1 - m.t0 < 1e-6) continue;
      const mid = (m.t0 + m.t1) / 2, pose = handlerPose(f, rp.stateAt(mid), mid);
      const a = f.layout.nodes.find((n) => n.id === m.path[0])!, b = f.layout.nodes.find((n) => n.id === m.path[m.path.length - 1])!;
      expect(pose.pos[2]).toBeCloseTo(a.y, 6); // every node of this line is on one aisle
      expect(pose.pos[0]).toBeGreaterThanOrEqual(Math.min(a.x, b.x) - 1e-9);
      expect(pose.pos[0]).toBeLessThanOrEqual(Math.max(a.x, b.x) + 1e-9);
      expect(Math.sin(pose.heading)).toBeCloseTo(Math.sign(b.x - a.x), 6);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("never jumps: a small step in time is a small step in position", () => {
    const dt = 0.01, vmax = f.transport.handler.speed_m_per_min;
    for (let t = 0; t + dt <= rp.endTime; t += dt) {
      const p = handlerPose(f, rp.stateAt(t), t).pos, q = handlerPose(f, rp.stateAt(t + dt), t + dt).pos;
      // Up to the travel speed plus the pull-in to a buffer, which shares the last 15% of a move.
      expect(Math.hypot(q[0] - p[0], q[2] - p[2])).toBeLessThan(vmax * dt * 8 + 0.05);
    }
  });

  it("carries its part on the forks, in front of the vehicle", () => {
    let seen = 0;
    for (let t = 0; t <= rp.endTime; t += 0.25) {
      const s = rp.stateAt(t), pose = handlerPose(f, s, t);
      for (const p of partPositions(f, s, t)) {
        if (s.parts[p.id].kind !== "handler") continue;
        expect(Math.hypot(p.pos[0] - pose.pos[0], p.pos[2] - pose.pos[2])).toBeCloseTo(FORK_REACH, 6);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("rack positions", () => {
  it("gives every position of a rack its own place inside the footprint, on up to three shelves", () => {
    for (const capacity of [1, 2, 5, 6, 9, 20]) {
      const b: Buffer = { id: "R", kind: "rack", capacity, footprint: { x: 10, y: 5, w: 0.8, d: 1.2 } };
      const pts = Array.from({ length: capacity }, (_, k) => bufferSlot(b, k));
      expect(new Set(pts.map((p) => p.map((v) => v.toFixed(3)).join(","))).size).toBe(capacity);
      expect(new Set(pts.map((p) => p[1].toFixed(3))).size).toBe(Math.min(rackLevels(capacity), capacity));
      for (const p of pts) { expect(Math.abs(p[0] - 10)).toBeLessThanOrEqual(0.4); expect(Math.abs(p[2] - 5)).toBeLessThanOrEqual(0.6); }
    }
  });
});
