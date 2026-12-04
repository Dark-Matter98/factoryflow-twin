"""Entity-level SimPy model of the serial line: the only source of simulated events.

Semantics (documented in docs/MODEL_ASSUMPTIONS.md):
- The first station never starves: raw material is always available, and a part is released when
  the first station starts it.
- Blocking after service: a finished part stays on its server until it can move on, so the server
  cannot start the next part.
- Conveyor link: the sender reserves a lane slot, the part travels lane length / conveyor speed,
  then waits at the lane end until the next station takes it.
- Handler link: the sender unloads into its outbound staging spot (if full, the sender is blocked,
  or waits for transfer when the handler is the reason). The staged part waits for a free slot in
  the downstream rack, then for the shared handler, who carries it along the route graph.
- Failures are operation-dependent (exponential in busy minutes). A failed server waits for the
  technician, is repaired, then resumes the interrupted part where it stopped (preempt-resume).
- Outages are fixed-time windows (stress tests). While a window is open the server shows `failed`
  and does no processing: a part in service is held and resumes its remaining time afterwards, and
  a part loaded during the window waits in the fixture until it closes.
- The 30-minute planned break stops the whole line, so it is left out of the simulation clock.
  Each run simulates a warm-up period from an empty line, then one shift of scheduled minutes; KPIs
  use only the shift window (steady-state shift of a line that carries WIP between shifts).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import simpy

from app.models.factory import Factory, FailureMode, Station
from app.models.layout import RouteGraph
from app.simulation.buffers import SimBuffer
from app.simulation.events import Trace
from app.simulation.rng import Kind, Stream, keyed_rng, lognormal_from_z
from app.simulation.dispatch import Request, resolve_any
from app.simulation.transport import SimHandler


@dataclass
class SimResult:
    run_id: str
    factory: Factory
    seed: int
    replication: int
    trace: Trace
    window: tuple[float, float]
    counters: dict


class _Mode:
    def __init__(self, fm: FailureMode, ttf: Stream, repair: Stream):
        self.fm, self.ttf_stream, self.repair_stream = fm, ttf, repair
        self.ttf = ttf.next() * fm.mtbf_op_min


@dataclass
class _Window:
    """One outage window on one server, in simulation minutes. `done` fires when it closes."""

    id: str
    start: float
    end: float
    done: simpy.Event


class _Server:
    def __init__(self, model: LineModel, si: int, st: Station, k: int):
        self.model, self.si, self.st, self.k = model, si, st, k
        self.id = f"{st.id}.{k + 1}"
        self.state: str | None = None  # the state shown in the trace
        self.base_state: str | None = None  # the state it would have without an open outage
        self.outage_open = False
        self.part: str | None = None  # the part on this server, if any
        self.t_start = 0.0  # when the part in service was started (read by dispatching policies; not in the trace)
        self.windows: list[_Window] = []
        seed, rep = model.seed, model.rep
        self.modes = [
            _Mode(fm, Stream(keyed_rng(seed, Kind.TTF, rep, si, k, mi), "exp"),
                  Stream(keyed_rng(seed, Kind.REPAIR, rep, si, k, mi), "normal"))
            for mi, fm in enumerate(st.failures)
        ]

    def set_state(self, s: str) -> None:
        self.base_state = s
        self._show("failed" if self.outage_open else s)

    def _show(self, s: str) -> None:
        if s != self.state:
            self.state = s
            self.model.trace.emit(self.model.env.now, "station_state", station=self.st.id,
                                  server=self.id, state=s)

    def _pending_window(self) -> _Window | None:
        """The earliest outage window on this server that has not closed yet."""
        return next((w for w in self.windows if not w.done.triggered), None)

    def _open_window(self) -> _Window | None:
        w = self._pending_window()
        return w if w is not None and w.start <= self.model.env.now + 1e-9 else None

    def work(self, part: str):
        m = self.model
        dur = sum(lognormal_from_z(z.next(), c.mean_min, c.cv)
                  for z, c in zip(m.proc_streams[self.si], self.st.components, strict=True))
        remaining = dur
        while remaining > 1e-12:
            w = self._pending_window()
            if w is not None and w.start <= m.env.now + 1e-9:
                yield w.done  # service is held through the outage, then resumes where it stopped
                continue
            to_out = w.start - m.env.now if w is not None else math.inf
            nxt = min(self.modes, key=lambda md: md.ttf) if self.modes else None
            if (nxt is None or nxt.ttf >= remaining) and remaining <= to_out:
                yield m.env.timeout(remaining)
                for md in self.modes:
                    md.ttf -= remaining
                break
            if nxt is None or to_out < nxt.ttf:  # the outage opens first: run up to it
                yield m.env.timeout(to_out)
                for md in self.modes:
                    md.ttf -= to_out
                remaining -= to_out
                continue
            step = nxt.ttf
            yield m.env.timeout(step)
            for md in self.modes:
                md.ttf -= step
            remaining -= step
            fm = nxt.fm
            m.trace.emit(m.env.now, "machine_failed", entity=part, station=self.st.id, server=self.id,
                         detail=fm.id)
            self.set_state("failed")
            yield m.env.timeout(fm.response_min)
            m.trace.emit(m.env.now, "repair_started", entity=part, station=self.st.id, server=self.id,
                         detail=fm.id)
            self.set_state("repairing")
            yield m.env.timeout(lognormal_from_z(nxt.repair_stream.next(), fm.repair_mean_min, fm.repair_cv))
            m.trace.emit(m.env.now, "repair_completed", entity=part, station=self.st.id, server=self.id,
                         detail=fm.id)
            self.set_state("busy")
            nxt.ttf = nxt.ttf_stream.next() * fm.mtbf_op_min
        m.busy_min[self.id] = m.busy_min.get(self.id, 0.0) + dur

    def run(self):
        m, st, tr = self.model, self.st, self.model.trace
        first, last = self.si == 0, self.si == len(m.f.stations) - 1
        in_buf = None if first else m.in_buffer[self.si]
        link = None if last else m.f.links[self.si]
        while True:
            if first:
                w = self._open_window()
                if w is not None:  # no release while the first station is down
                    yield w.done
                part = m.new_part()
                tr.emit(m.env.now, "part_released", entity=part, station=st.id, server=self.id, to=self.id)
            else:
                if not in_buf.store.items:
                    self.set_state("starved")
                in_buf.receiver_ready()
                part = yield in_buf.store.get()
                in_buf.exit(part, to=self.id)
            self.part = part
            w = self._open_window()
            if w is not None:  # loaded during an outage: the part waits in the fixture
                self.set_state("busy")
                yield w.done
            self.set_state("busy")
            self.t_start = m.env.now
            tr.emit(m.env.now, "process_start", entity=part, station=st.id, server=self.id)
            yield from self.work(part)
            tr.emit(m.env.now, "process_end", entity=part, station=st.id, server=self.id)
            if last:
                tr.emit(m.env.now, "part_finished", entity=part, station=st.id, server=self.id,
                        frm=self.id, to="finished")
                self.part = None
                m.finished += 1
                if m.t0 < m.env.now <= m.t1:
                    m.finished_in_window += 1
                elif m.env.now > m.t1:
                    m.finished_after_cutoff += 1
                continue
            if link.mode == "conveyor":
                lane = m.buffers[link.buffer]
                if lane.is_full():
                    self.set_state("blocked")
                yield lane.reserve()
                tr.emit(m.env.now, "transfer_start", entity=part, station=st.id, server=self.id,
                        frm=self.id, to=lane.id, resource=f"conveyor:{lane.id}")
                self.part = None
                m.env.process(m.convey(part, lane))
            else:
                stg = m.buffers[link.out_buffer]
                if stg.is_full():
                    waiting = m.link_waiters[link.id]
                    waiting.append(self)
                    self.set_state(m.link_status[link.id])
                    yield stg.reserve()
                    waiting.remove(self)
                else:
                    yield stg.reserve()
                stg.enter(part)
                self.part = None


class LineModel:
    def __init__(self, f: Factory, seed: int = 42, replication: int = 0, run_id: str | None = None, dispatch=None):
        self.f, self.seed, self.rep = f, seed, replication
        # None keeps the handler's first-come-first-served resource; a policy picks among waiting transfers.
        self.dispatch_policy = resolve_any(dispatch)
        self.pending: list[Request] = []
        self.handler_busy = False
        self.decisions = 0  # times the policy had more than one transfer to choose from
        self.run_id = run_id or f"run-seed{seed}-rep{replication}"
        self.env = simpy.Environment()
        self.trace = Trace(self.run_id)
        self.t0 = f.calendar.warmup_min
        self.t1 = f.calendar.warmup_min + f.calendar.scheduled_min  # the shipping cutoff
        self.t_end = self.t1 + f.calendar.overtime_after_cutoff_min
        self.n_released = self.finished = self.finished_in_window = self.finished_after_cutoff = 0
        self.busy_min: dict[str, float] = {}
        self.proc_streams = [
            [Stream(keyed_rng(seed, Kind.PROCESS, replication, si, ci), "normal")
             for ci in range(len(st.components))]
            for si, st in enumerate(f.stations)
        ]
        self.buffers: dict[str, SimBuffer] = {}
        self.in_buffer: dict[int, SimBuffer] = {}
        for i, ln in enumerate(f.links):
            receivers = f.stations[i + 1].servers
            for bid in filter(None, [ln.buffer, ln.out_buffer, ln.in_buffer]):
                b = f.buffer(bid)
                n_recv = 1 if b.kind == "staging" else receivers
                self.buffers[bid] = SimBuffer(self.env, bid, b.kind, b.capacity, n_recv, self.trace)
            self.in_buffer[i + 1] = self.buffers[ln.buffer or ln.in_buffer]
        self.graph = RouteGraph(f)
        self.handler = SimHandler(self.env, f.transport.handler, self.graph, self.trace)
        self.link_status = {ln.id: "blocked" for ln in f.links if ln.mode == "handler"}
        self.link_waiters: dict[str, list[_Server]] = {k: [] for k in self.link_status}
        self.servers = [_Server(self, si, st, k) for si, st in enumerate(f.stations) for k in range(st.servers)]
        for o in f.outages:
            st = f.station(o.station)
            for k in o.servers or range(1, st.servers + 1):
                srv = next(s for s in self.servers if s.id == f"{st.id}.{k}")
                win = _Window(o.id, self.t0 + o.start_shift_min, self.t0 + o.end_shift_min, self.env.event())
                srv.windows.append(win)
                self.env.process(self._outage(srv, win))
        for s in self.servers:
            s.windows.sort(key=lambda w: w.start)
            self.env.process(s.run())
        for ln in f.links:
            if ln.mode == "handler":
                self.env.process(self.dispatch(ln))

    def _outage(self, srv: _Server, w: _Window):
        yield self.env.timeout(w.start - self.env.now)
        srv.outage_open = True
        self.trace.emit(self.env.now, "outage_start", entity=srv.part, station=srv.st.id, server=srv.id,
                        detail=w.id)
        srv._show("failed")
        yield self.env.timeout(w.end - self.env.now)
        srv.outage_open = False
        self.trace.emit(self.env.now, "outage_end", entity=srv.part, station=srv.st.id, server=srv.id,
                        detail=w.id)
        srv._show(srv.base_state)
        w.done.succeed()

    def new_part(self) -> str:
        self.n_released += 1
        return f"part-{self.n_released:05d}"

    def convey(self, part: str, lane: SimBuffer):
        b = self.f.buffer(lane.id)
        yield self.env.timeout(max(b.footprint.w, b.footprint.d) / self.f.transport.conveyor_speed_m_per_min)
        self.trace.emit(self.env.now, "transfer_end", entity=part, frm=None, to=lane.id,
                        resource=f"conveyor:{lane.id}")
        lane.enter(part)

    def _set_link(self, link_id: str, status: str) -> None:
        self.link_status[link_id] = status
        for s in self.link_waiters[link_id]:
            s.set_state(status)

    def dispatch(self, ln):
        stg, rack = self.buffers[ln.out_buffer], self.buffers[ln.in_buffer]
        stg_node, rack_node = self.f.buffer(stg.id).node, self.f.buffer(rack.id).node
        hid = self.f.transport.handler.id
        while True:
            part = yield stg.store.get()
            self._set_link(ln.id, "blocked")  # the staged part waits for a downstream slot
            yield rack.reserve()
            self._set_link(ln.id, "transfer_wait")  # ... then for the handler
            self.trace.emit(self.env.now, "transfer_requested", entity=part, frm=stg.id, to=rack.id, resource=hid)

            def picked(part=part):
                stg.exit(part, to=hid)
                self.trace.emit(self.env.now, "transfer_start", entity=part, frm=stg.id, to=rack.id,
                                resource=hid)
                self._set_link(ln.id, "blocked")

            def dropped(part=part):
                self.trace.emit(self.env.now, "transfer_end", entity=part, frm=stg.id, to=rack.id,
                                resource=hid)
                rack.enter(part)

            if self.dispatch_policy is None:
                with self.handler.resource.request() as req:
                    yield req
                    yield from self.handler.trip(part, stg_node, rack_node, picked, dropped)
            else:
                r = Request(self.f.links.index(ln), ln.id, self.env.now, stg_node, rack_node, stg, rack, self.env.event())
                self.pending.append(r)
                self._next_transfer()
                yield r.granted
                yield from self.handler.trip(part, stg_node, rack_node, picked, dropped)
                self.handler_busy = False
                self._next_transfer()

    def _next_transfer(self) -> None:
        """If the handler is free and a transfer waits, let the policy pick one."""
        if self.handler_busy or not self.pending:
            return
        if len(self.pending) > 1:
            self.decisions += 1
        i = self.dispatch_policy(self, self.pending)
        self.handler_busy = True
        self.pending.pop(i).granted.succeed()

    def run(self) -> SimResult:
        self.env.run(until=self.t_end)
        counters = {
            "released": self.n_released,
            "finished": self.finished,
            "finished_in_window": self.finished_in_window,
            "handler_distance_m": self.handler.distance_m,
            "handler_trips": self.handler.trips,
        }
        if self.dispatch_policy is not None:
            counters["dispatch_decisions"] = self.decisions
        if self.t_end > self.t1:
            counters["finished_after_cutoff"] = self.finished_after_cutoff
        return SimResult(self.run_id, self.f, self.seed, self.rep, self.trace, (self.t0, self.t1), counters)


def simulate(f: Factory, seed: int = 42, replication: int = 0, run_id: str | None = None, dispatch=None) -> SimResult:
    """`dispatch`: None (first come, first served), a rule name, ("mlp", weights) or a callable; see `dispatch.py`."""
    return LineModel(f, seed, replication, run_id, dispatch).run()
