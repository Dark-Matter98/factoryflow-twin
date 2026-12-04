"""Finite-capacity buffers with slot reservation.

A buffer of capacity K has K slots. An upstream sender reserves a slot before the part leaves its
origin, so a conveyor lane's capacity counts parts in transit on it plus parts queued at its end.
The slot is freed when the downstream station takes the part.

Capacity 0 means direct hand-off: a slot exists only while a downstream server is waiting to
receive, so the sender stays blocked until the receiver is ready.
"""
from __future__ import annotations

import simpy

from app.simulation.events import Trace


class SimBuffer:
    def __init__(self, env: simpy.Environment, bid: str, kind: str, capacity: int, n_receivers: int,
                 trace: Trace):
        self.env, self.id, self.kind, self.capacity, self.trace = env, bid, kind, capacity, trace
        if capacity > 0:
            self.slots = simpy.Container(env, capacity=capacity, init=capacity)
        else:
            self.slots = simpy.Container(env, capacity=max(1, n_receivers), init=0)
        self.store = simpy.Store(env)

    def reserve(self):
        return self.slots.get(1)

    def is_full(self) -> bool:
        return self.slots.level < 1

    def enter(self, part: str) -> None:
        self.trace.emit(self.env.now, "buffer_enter", entity=part, buffer=self.id, to=self.id)
        self.store.put(part)

    def receiver_ready(self) -> None:
        """Called by a downstream server just before it waits for a part."""
        if self.capacity == 0:
            self.slots.put(1)

    def exit(self, part: str, to: str) -> None:
        self.trace.emit(self.env.now, "buffer_exit", entity=part, buffer=self.id, frm=self.id, to=to)
        if self.capacity > 0:
            self.slots.put(1)
