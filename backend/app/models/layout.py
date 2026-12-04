"""Floor-plan geometry: route graph distances and layout feasibility checks (spec section 10.1).

The handler travels only along route edges, and every edge must lie inside an aisle, so travel
never cuts through machinery. Clearances are design assumptions, not legal compliance.
"""
from __future__ import annotations

import heapq
import math
from dataclasses import dataclass

from app.models.factory import Factory, Rect


@dataclass(frozen=True)
class Issue:
    code: str
    message: str


def _gap(a: Rect, b: Rect) -> float:
    """Edge-to-edge distance between two rectangles; negative when they overlap."""
    ax0, ay0, ax1, ay1 = a.bounds
    bx0, by0, bx1, by1 = b.bounds
    dx = max(bx0 - ax1, ax0 - bx1)
    dy = max(by0 - ay1, ay0 - by1)
    if dx < 0 and dy < 0:
        return max(dx, dy)  # overlap depth (negative)
    return math.hypot(max(dx, 0.0), max(dy, 0.0))


def _inside(r: Rect, x0: float, y0: float, x1: float, y1: float, tol: float = 1e-9) -> bool:
    bx0, by0, bx1, by1 = r.bounds
    return bx0 >= x0 - tol and by0 >= y0 - tol and bx1 <= x1 + tol and by1 <= y1 + tol


def _point_in(r: Rect, x: float, y: float, tol: float = 1e-9) -> bool:
    x0, y0, x1, y1 = r.bounds
    return x0 - tol <= x <= x1 + tol and y0 - tol <= y <= y1 + tol


class RouteGraph:
    def __init__(self, f: Factory):
        self.pos = {n.id: (n.x, n.y) for n in f.layout.nodes}
        self.adj: dict[str, list[tuple[str, float]]] = {n: [] for n in self.pos}
        for a, b in f.layout.edges:
            d = math.dist(self.pos[a], self.pos[b])
            self.adj[a].append((b, d))
            self.adj[b].append((a, d))
        self._cache: dict[tuple[str, str], tuple[float, list[str]]] = {}

    def path(self, a: str, b: str) -> tuple[float, list[str]]:
        """Shortest path length (m) and node sequence from a to b (Dijkstra)."""
        if (a, b) in self._cache:
            return self._cache[(a, b)]
        dist, prev, pq = {a: 0.0}, {}, [(0.0, a)]
        while pq:
            d, u = heapq.heappop(pq)
            if u == b:
                break
            if d > dist[u]:
                continue
            for v, w in self.adj[u]:
                nd = d + w
                if nd < dist.get(v, math.inf):
                    dist[v], prev[v] = nd, u
                    heapq.heappush(pq, (nd, v))
        if b not in dist:
            raise ValueError(f"no route from {a} to {b}")
        seq = [b]
        while seq[-1] != a:
            seq.append(prev[seq[-1]])
        out = (dist[b], seq[::-1])
        self._cache[(a, b)] = out
        return out


def check_layout(f: Factory) -> list[Issue]:
    """All physical rule violations of a factory layout; an empty list means feasible."""
    lay = f.layout
    issues: list[Issue] = []
    W, D, c = lay.width_m, lay.depth_m, lay.clearance_m

    # Equipment items: stations and buffers. A buffer is attached to the stations of its link,
    # so it may sit closer than the clearance to them (but never overlap).
    items: list[tuple[str, Rect]] = [(s.id, s.footprint) for s in f.stations]
    items += [(b.id, b.footprint) for b in f.buffers]
    attached: set[frozenset[str]] = set()
    for ln in f.links:
        for bid in filter(None, [ln.buffer, ln.out_buffer, ln.in_buffer]):
            attached.add(frozenset((bid, ln.from_station)))
            attached.add(frozenset((bid, ln.to_station)))

    for name, r in items:
        if not _inside(r, 0, 0, W, D):
            issues.append(Issue("out_of_bounds", f"{name} lies outside the {W} x {D} m floor"))
        for a in lay.aisles:
            if _gap(r, a) < -1e-9:
                issues.append(Issue("aisle_blocked", f"{name} intrudes into an aisle"))
        for k in lay.keep_out:
            if _gap(r, k.rect) < -1e-9:
                issues.append(Issue("keep_out", f"{name} overlaps keep-out zone {k.id} ({k.name})"))
    for i, (n1, r1) in enumerate(items):
        for n2, r2 in items[i + 1:]:
            g = _gap(r1, r2)
            if g < -1e-9:
                issues.append(Issue("overlap", f"{n1} overlaps {n2}"))
            elif frozenset((n1, n2)) not in attached and g < c - 1e-9:
                issues.append(Issue("clearance", f"{n1} and {n2} are {g:.2f} m apart; clearance is {c} m"))

    # Buffer footprint must hold its capacity.
    tp = f.transport
    for b in f.buffers:
        if b.kind == "conveyor":
            length = max(b.footprint.w, b.footprint.d)
            if b.capacity * tp.conveyor_pitch_m > length + 1e-9:
                issues.append(Issue("buffer_space", f"{b.id}: {b.capacity} parts need "
                                    f"{b.capacity * tp.conveyor_pitch_m:.2f} m of lane, it has {length:.2f} m"))
        elif b.footprint.area + 1e-9 < b.capacity * tp.rack_slot_area_m2:
            issues.append(Issue("buffer_space", f"{b.id}: {b.capacity} positions need "
                                f"{b.capacity * tp.rack_slot_area_m2:.2f} m2, footprint is {b.footprint.area:.2f} m2"))

    # Route edges must run inside an aisle; every handler stop must be reachable.
    pos = {n.id: (n.x, n.y) for n in lay.nodes}
    for a, b in lay.edges:
        (xa, ya), (xb, yb) = pos[a], pos[b]
        if not any(_point_in(r, xa, ya) and _point_in(r, xb, yb) for r in lay.aisles):
            issues.append(Issue("route_outside_aisle", f"route {a}-{b} leaves the aisles"))
    g = RouteGraph(f)
    stops = [f.transport.handler.home_node] + [s.node for s in f.stations]
    stops += [b.node for b in f.buffers if b.node]
    for n in stops[1:]:
        try:
            g.path(stops[0], n)
        except ValueError:
            issues.append(Issue("route_disconnected", f"node {n} cannot be reached by the handler"))
    # Conveyors must join the stations they link (touching or within clearance).
    for ln in f.links:
        if ln.mode == "conveyor":
            r = f.buffer(ln.buffer).footprint
            for sid in (ln.from_station, ln.to_station):
                if _gap(r, f.station(sid).footprint) > c + 1e-9:
                    issues.append(Issue("conveyor_gap", f"conveyor {ln.buffer} does not reach {sid}"))
    return issues
