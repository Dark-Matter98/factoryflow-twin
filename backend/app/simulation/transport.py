"""Shared material handler (one person with a cart) moving parts along the route graph.

A trip: travel empty from the handler's current node to the pickup node, pick up, travel loaded
to the drop node, drop off. Travel time is path length / speed along aisle edges, so the handler
never passes through equipment. Requests are served first come, first served. After a drop the
handler waits where it is.
"""
from __future__ import annotations

import simpy

from app.models.factory import Handler
from app.models.layout import RouteGraph
from app.simulation.events import Trace


class SimHandler:
    def __init__(self, env: simpy.Environment, cfg: Handler, graph: RouteGraph, trace: Trace):
        self.env, self.cfg, self.graph, self.trace = env, cfg, graph, trace
        self.resource = simpy.Resource(env, capacity=1)
        self.node = cfg.home_node
        self.distance_m = 0.0
        self.loaded_distance_m = 0.0
        self.trips = 0
        self._state = "idle"
        trace.emit(env.now, "handler_state", resource=cfg.id, state="idle")

    def _set(self, state: str) -> None:
        if state != self._state:
            self._state = state
            self.trace.emit(self.env.now, "handler_state", resource=self.cfg.id, state=state)

    def _move(self, to_node: str, part: str | None):
        dist, path = self.graph.path(self.node, to_node)
        if dist > 0:
            self.trace.emit(self.env.now, "handler_move_start", entity=part, resource=self.cfg.id,
                            frm=self.node, to=to_node, detail=">".join(path))
            yield self.env.timeout(dist / self.cfg.speed_m_per_min)
            self.trace.emit(self.env.now, "handler_move_end", entity=part, resource=self.cfg.id,
                            frm=self.node, to=to_node)
        self.distance_m += dist
        if part is not None:
            self.loaded_distance_m += dist
        self.node = to_node

    def trip(self, part: str, pick_node: str, drop_node: str, on_picked, on_dropped):
        """Process generator for one transfer; the caller already holds the handler resource."""
        self._set("to_pickup")
        yield from self._move(pick_node, None)
        self._set("picking")
        yield self.env.timeout(self.cfg.pickup_min)
        on_picked()
        self._set("loaded_travel")
        yield from self._move(drop_node, part)
        self._set("dropping")
        yield self.env.timeout(self.cfg.drop_min)
        on_dropped()
        self.trips += 1
        self._set("idle")
