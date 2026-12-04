/** Where each part, server and the handler sit in the 3D scene, derived only from the replay state.
 * Floor-plan (x, y) in metres maps to scene (x, height, z = y). */
import { type ReplayState, progress } from "./engine";
import type { Buffer, Factory } from "../types";

export type V3 = [number, number, number];
export const at = (x: number, y: number, h = 0): V3 => [x, h, y];

/** Heights in metres. Work surfaces, conveyors and staging stands share one level so a tote moves flat between them. */
export const SURFACE_H = 0.92;
export const TOTE_H = 0.17; // the SimReady plastic crate used for every part is 0.60 x 0.40 x 0.17 m
export const PART_H = SURFACE_H + TOTE_H / 2;
export const FORK_REACH = 0.45; // from the stacker's centre to the middle of a tote on its forks
export const FORK_LOW = 0.38; // fork height with the forks right down (the stacker's forks do not go lower)
/** The SimReady pallet rack (2.07 x 4.0 x 3.01 m) has two decks, with tops at 2.41 m and 0.53 m, and is drawn scaled evenly
 * so that its long side covers the buffer's footprint. Totes fill the upper deck first: the stacker's forks cannot reach the lower one. */
export const RACK_ASSET = { deckTops: [2.41, 0.53], long: 4.0 };
export const rackScale = (b: Buffer) => Math.min(0.45, Math.max(0.25, (Math.max(b.footprint.w, b.footprint.d) * 1.15) / RACK_ASSET.long));

export function nodePos(f: Factory, id: string | null): V3 {
  const n = f.layout.nodes.find((q) => q.id === id) ?? f.layout.nodes[0];
  return at(n.x, n.y, 0.6);
}

export function alongPath(f: Factory, path: string[], frac: number): V3 {
  const pts = path.map((p) => nodePos(f, p));
  if (pts.length < 2) return pts[0] ?? at(0, 0, 0.6);
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[2] - pts[i][2]));
  let d = frac * seg.reduce((a, b) => a + b, 0);
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) {
      const u = seg[i] ? Math.min(1, d / seg[i]) : 1;
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u, 0.6, pts[i][2] + (pts[i + 1][2] - pts[i][2]) * u];
    }
    d -= seg[i];
  }
  return pts[pts.length - 1];
}

export function slot(r: { x: number; y: number; w: number; d: number }, k: number, n: number, h: number): V3 {
  const long = r.w >= r.d;
  const u = n > 1 ? (k + 0.5) / n - 0.5 : 0;
  return long ? at(r.x + u * r.w * 0.9, r.y, h) : at(r.x, r.y + u * r.d * 0.9, h);
}

/** Decks a rack uses: one for up to 3 positions, two above that. */
export const rackLevels = (capacity: number) => (capacity <= 3 ? 1 : 2);
/** Heights (m) of the decks a buffer's rack uses, the one the forks reach first. */
export const rackDecks = (b: Buffer) => RACK_ASSET.deckTops.slice(0, rackLevels(Math.max(b.capacity, 1))).map((h) => h * rackScale(b));

/** The k-th storage position of a buffer. Racks fill bay by bay, bottom shelf first. */
export function bufferSlot(b: Buffer, k: number): V3 {
  const n = Math.max(b.capacity, 1);
  if (b.kind !== "rack") return slot(b.footprint, k, n, PART_H);
  const decks = rackDecks(b), levels = decks.length;
  return slot(b.footprint, Math.floor(k / levels), Math.ceil(n / levels), decks[k % levels] + 0.02 + TOTE_H / 2);
}

export interface HandlerPose { pos: V3; heading: number; fork: number }

const smooth = (x: number) => { const u = Math.min(1, Math.max(0, x)); return u * u * (3 - 2 * u); };
const turn = (a: number, b: number, u: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * u;

/** How the vehicle stands at a node: pulled up to the buffer that node serves, facing it, forks at its height.
 * A loaded handler goes to a drop-off buffer, an empty one to a pick-up buffer, when the node serves both. */
function dock(f: Factory, node: string | null, loaded: boolean): { dx: number; dz: number; heading: number | null; fork: number } {
  const n = f.layout.nodes.find((q) => q.id === node);
  const here = f.buffers.filter((b) => b.node === node);
  if (!n || !here.length) return { dx: 0, dz: 0, heading: null, fork: FORK_LOW };
  const wanted = here.find((b) => f.links.some((l) => (loaded ? l.in_buffer : l.out_buffer) === b.id)) ?? here[0];
  const vx = wanted.footprint.x - n.x, vz = wanted.footprint.y - n.y, dist = Math.hypot(vx, vz);
  if (dist < 1e-6) return { dx: 0, dz: 0, heading: null, fork: SURFACE_H };
  const go = Math.max(0, dist - FORK_REACH - 0.1);
  return { dx: (vx / dist) * go, dz: (vz / dist) * go, heading: Math.atan2(vx, vz), fork: wanted.kind === "rack" ? rackDecks(wanted)[0] - 0.01 : SURFACE_H };
}

/** Position, heading (radians about the vertical, 0 = facing +z) and fork height of the handler vehicle at time t.
 * The trace gives the route and the start and end time of each move; the first and last 15% of a move are used to
 * pull away from and up to the buffers, so the vehicle turns and docks without any time the trace does not have. */
export function handlerPose(f: Factory, s: ReplayState, t: number): HandlerPose {
  const carrying = Object.values(s.parts).some((p) => p.kind === "handler");
  const m = s.handlerMove;
  if (!m || m.path.length < 2) {
    const node = m?.path[0] ?? s.handlerNode;
    const p = nodePos(f, node), d = dock(f, node, carrying);
    return { pos: [p[0] + d.dx, 0, p[2] + d.dz], heading: d.heading ?? Math.PI / 2, fork: d.fork };
  }
  const p = progress(t, m.t0, m.t1);
  const a = alongPath(f, m.path, Math.max(0, p - 0.02)), b = alongPath(f, m.path, Math.min(1, p + 0.02));
  const travel = Math.hypot(b[0] - a[0], b[2] - a[2]) > 1e-9 ? Math.atan2(b[0] - a[0], b[2] - a[2]) : Math.PI / 2;
  const d0 = dock(f, m.path[0], !m.loaded), d1 = dock(f, m.path[m.path.length - 1], m.loaded);
  const w0 = 1 - smooth(p / 0.15), w1 = 1 - smooth((1 - p) / 0.15);
  const c = alongPath(f, m.path, p);
  let heading = travel;
  if (d0.heading !== null) heading = turn(heading, d0.heading, w0);
  if (d1.heading !== null) heading = turn(heading, d1.heading, w1);
  return {
    pos: [c[0] + d0.dx * w0 + d1.dx * w1, 0, c[2] + d0.dz * w0 + d1.dz * w1],
    heading,
    fork: FORK_LOW + (d0.fork - FORK_LOW) * w0 + (d1.fork - FORK_LOW) * w1,
  };
}

export function partPositions(f: Factory, s: ReplayState, t: number): { id: string; pos: V3; rot?: number }[] {
  const serverPos = (sid: string): V3 => {
    const [st, k] = sid.split(".");
    const station = f.stations.find((q) => q.id === st);
    if (!station) return at(0, 0, PART_H);
    return slot(station.footprint, parseInt(k, 10) - 1, station.servers, PART_H);
  };
  const inBuf: Record<string, number> = {};
  const h = handlerPose(f, s, t);
  const out: { id: string; pos: V3; rot?: number }[] = [];
  for (const [id, loc] of Object.entries(s.parts).sort()) {
    if (loc.kind === "server") out.push({ id, pos: serverPos(loc.id) });
    else if (loc.kind === "handler") {
      out.push({ id, rot: h.heading, // the crate's long side lies across the forks
        pos: [h.pos[0] + Math.sin(h.heading) * FORK_REACH, h.fork + 0.03 + TOTE_H / 2, h.pos[2] + Math.cos(h.heading) * FORK_REACH] });
    } else if (loc.kind === "conveyor") {
      const b = f.buffers.find((q) => q.id === loc.lane)!;
      const long = b.footprint.w >= b.footprint.d;
      // Parts run from the upstream station's end of the lane (a U line's return row and turn run backwards).
      const ln = f.links.find((q) => q.buffer === b.id);
      const from = ln ? f.stations.find((q) => q.id === ln.from_station)?.footprint : undefined;
      const back = from ? (long ? from.x > b.footprint.x : from.y > b.footprint.y) : false;
      const p = progress(t, loc.t0, loc.t1);
      const u = back ? 1 - p : p;
      out.push({ id, rot: long ? 0 : Math.PI / 2, pos: long ? at(b.footprint.x - b.footprint.w / 2 + u * b.footprint.w, b.footprint.y, PART_H)
        : at(b.footprint.x, b.footprint.y - b.footprint.d / 2 + u * b.footprint.d, PART_H) });
    } else {
      const b = f.buffers.find((q) => q.id === loc.id);
      if (!b) continue;
      const k = inBuf[b.id] ?? 0;
      inBuf[b.id] = k + 1;
      out.push({ id, pos: bufferSlot(b, k), rot: (b.footprint.w >= b.footprint.d) === (b.kind !== "rack") ? 0 : Math.PI / 2 }); // racks: crates sit with their short side along the rack
    }
  }
  return out;
}
