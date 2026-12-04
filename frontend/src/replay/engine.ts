/**
 * Trace replay: rebuilds the line state at any simulation time from the authoritative SimPy event
 * trace. The browser never decides production; every part position, station state and outage comes
 * from source events. Seeking is deterministic: the state at time t is the result of applying every
 * event with time <= t, whether reached by playing forward or by jumping (checkpoints are exact
 * copies of the replayed state).
 */

export const FIELDS = [
  "time_min", "sequence", "event_type", "entity_id", "station_id", "server_id", "buffer_id",
  "from_location", "to_location", "state_after", "resource_id", "detail",
] as const;

export type Row = [number, number, string, string | null, string | null, string | null, string | null,
  string | null, string | null, string | null, string | null, string | null];

export type PartLoc =
  | { kind: "server"; id: string }
  | { kind: "buffer"; id: string }
  | { kind: "conveyor"; lane: string; t0: number; t1: number }
  | { kind: "handler" }
  | { kind: "arriving"; id: string };

export interface HandlerMove { path: string[]; t0: number; t1: number; loaded: boolean }

export interface ReplayState {
  index: number; // number of events applied
  time: number;
  servers: Record<string, string>;
  parts: Record<string, PartLoc>;
  handlerState: string;
  handlerMove: HandlerMove | null;
  handlerNode: string | null;
  outagesOpen: Record<string, string>; // server -> outage id
  recoveredAt: Record<string, number>; // server -> time its last outage ended
  released: number;
  finished: number;
  finishedInShift: number;
  finishedAfterCutoff: number;
}

export interface ReplayMeta { warmup: number; cutoff: number; homeNode: string | null }

function empty(meta: ReplayMeta): ReplayState {
  return {
    index: 0, time: 0, servers: {}, parts: {}, handlerState: "idle", handlerMove: null,
    handlerNode: meta.homeNode, outagesOpen: {}, recoveredAt: {}, released: 0, finished: 0,
    finishedInShift: 0, finishedAfterCutoff: 0,
  };
}

function clone(s: ReplayState): ReplayState {
  return {
    ...s,
    servers: { ...s.servers },
    parts: Object.fromEntries(Object.entries(s.parts).map(([k, v]) => [k, { ...v }])),
    handlerMove: s.handlerMove ? { ...s.handlerMove, path: [...s.handlerMove.path] } : null,
    outagesOpen: { ...s.outagesOpen },
    recoveredAt: { ...s.recoveredAt },
  };
}

export class Replay {
  readonly rows: Row[];
  readonly meta: ReplayMeta;
  readonly endTime: number;
  private checkpoints: ReplayState[] = [];
  private transferEnd = new Map<number, number>(); // index of transfer_start -> time of its end
  private moveEnd = new Map<number, number>(); // index of handler_move_start -> time of its end
  private readonly every: number;

  constructor(rows: Row[], meta: ReplayMeta, checkpointEvery = 500) {
    this.rows = rows;
    this.meta = meta;
    this.every = checkpointEvery;
    this.endTime = rows.length ? rows[rows.length - 1][0] : 0;
    const openT = new Map<string, number>();
    let openMove: number | null = null;
    rows.forEach((r, i) => {
      const [, , et, ent, , , , , , , res] = r;
      if (et === "transfer_start" && res?.startsWith("conveyor:")) openT.set(`${ent}|${res}`, i);
      if (et === "transfer_end" && res?.startsWith("conveyor:")) {
        const k = `${ent}|${res}`;
        const j = openT.get(k);
        if (j !== undefined) { this.transferEnd.set(j, r[0]); openT.delete(k); }
      }
      if (et === "handler_move_start") openMove = i;
      if (et === "handler_move_end" && openMove !== null) { this.moveEnd.set(openMove, r[0]); openMove = null; }
    });
    let s = empty(meta);
    this.checkpoints.push(clone(s));
    for (let i = 0; i < rows.length; i++) {
      s = this.apply(s, i);
      if ((i + 1) % this.every === 0) this.checkpoints.push(clone(s));
    }
  }

  /** Apply event i to state s (mutates and returns s). */
  private apply(s: ReplayState, i: number): ReplayState {
    const r = this.rows[i];
    const [t, , et, ent, , srv, buf, , to, state, res, detail] = r;
    s.index = i + 1;
    s.time = t;
    switch (et) {
      case "part_released":
        if (ent && srv) s.parts[ent] = { kind: "server", id: srv };
        s.released++;
        break;
      case "buffer_exit":
        if (ent) s.parts[ent] = to && to.includes(".") ? { kind: "server", id: to } : { kind: "handler" };
        break;
      case "buffer_enter":
        if (ent && buf) s.parts[ent] = { kind: "buffer", id: buf };
        break;
      case "transfer_start":
        if (ent && res?.startsWith("conveyor:")) {
          s.parts[ent] = { kind: "conveyor", lane: res.slice(9), t0: t, t1: this.transferEnd.get(i) ?? t };
        }
        break;
      case "transfer_end":
        if (ent && to) s.parts[ent] = { kind: "arriving", id: to };
        break;
      case "part_finished":
        if (ent) delete s.parts[ent];
        s.finished++;
        if (t > this.meta.warmup && t <= this.meta.cutoff) s.finishedInShift++;
        else if (t > this.meta.cutoff) s.finishedAfterCutoff++;
        break;
      case "station_state":
        if (srv && state) s.servers[srv] = state;
        break;
      case "handler_state":
        if (state) s.handlerState = state;
        break;
      case "handler_move_start": {
        const path = (detail ?? "").split(">").filter(Boolean);
        s.handlerMove = { path, t0: t, t1: this.moveEnd.get(i) ?? t, loaded: ent !== null };
        break;
      }
      case "handler_move_end":
        if (s.handlerMove) s.handlerNode = s.handlerMove.path[s.handlerMove.path.length - 1] ?? s.handlerNode;
        s.handlerMove = null;
        break;
      case "outage_start":
        if (srv) s.outagesOpen[srv] = detail ?? "outage";
        break;
      case "outage_end":
        if (srv) { delete s.outagesOpen[srv]; s.recoveredAt[srv] = t; }
        break;
    }
    return s;
  }

  /** Number of events with time <= t. */
  private countUpTo(t: number): number {
    let lo = 0, hi = this.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.rows[mid][0] <= t) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /** The exact state after every event with time <= t. */
  stateAt(t: number): ReplayState {
    const n = this.countUpTo(t);
    const k = Math.min(Math.floor(n / this.every), this.checkpoints.length - 1);
    let s = clone(this.checkpoints[k]);
    for (let i = k * this.every; i < n; i++) s = this.apply(s, i);
    s.time = t;
    return s;
  }

  /** Reference implementation: replay from the first event (used by tests to prove seek parity). */
  stateFromScratch(t: number): ReplayState {
    let s = empty(this.meta);
    for (let i = 0; i < this.rows.length && this.rows[i][0] <= t; i++) s = this.apply(s, i);
    s.time = t;
    return s;
  }
}

/** Display status of a server: DOWN while an outage is open, RECOVERED for a short while after. */
export function serverStatus(s: ReplayState, server: string, recoveredHoldMin = 15): string {
  if (s.outagesOpen[server]) return "DOWN";
  const rec = s.recoveredAt[server];
  if (rec !== undefined && s.time - rec <= recoveredHoldMin) return "RECOVERED";
  return (s.servers[server] ?? "idle").toUpperCase();
}

export function bufferCounts(s: ReplayState): Record<string, number> {
  const out: Record<string, number> = {};
  for (const loc of Object.values(s.parts)) {
    if (loc.kind === "buffer") out[loc.id] = (out[loc.id] ?? 0) + 1;
  }
  return out;
}

/** Fraction of a timed move done at time t (0 to 1). */
export function progress(t: number, t0: number, t1: number): number {
  if (t1 <= t0) return 1;
  return Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
}
