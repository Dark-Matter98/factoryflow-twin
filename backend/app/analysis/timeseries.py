"""Chart series from one run's trace: output accumulation, releases, WIP, buffer occupancy, and the
station state timeline. Times are shift minutes (simulation minutes minus warm-up)."""
from __future__ import annotations

from app.simulation.line import SimResult
from app.simulation.metrics import BUF, SRV, STATE, TYPE, T


def timeseries(res: SimResult, step: float = 5.0) -> dict:
    t0, t1 = res.window
    f = res.factory
    grid = [t0 + i * step for i in range(int((t1 - t0) / step) + 1)]
    released = finished = wip = 0
    rel0 = fin0 = None
    levels = {b.id: 0 for b in f.buffers}
    rows, gi = res.trace.rows, 0
    out = {"t": [], "cum_good": [], "cum_released": [], "wip": [], "buffers": {b.id: [] for b in f.buffers}}

    def sample(t: float) -> None:
        out["t"].append(round(t - t0, 3))
        out["cum_good"].append(finished - fin0)
        out["cum_released"].append(released - rel0)
        out["wip"].append(wip)
        for b, v in levels.items():
            out["buffers"][b].append(v)

    for r in rows:
        while gi < len(grid) and r[T] > grid[gi]:
            if rel0 is None:
                rel0, fin0 = released, finished
            sample(grid[gi])
            gi += 1
        et = r[TYPE]
        if et == "part_released":
            released += 1
            wip += 1
        elif et == "part_finished":
            finished += 1
            wip -= 1
        elif et == "buffer_enter":
            levels[r[BUF]] += 1
        elif et == "buffer_exit":
            levels[r[BUF]] -= 1
    while gi < len(grid):
        if rel0 is None:
            rel0, fin0 = released, finished
        sample(grid[gi])
        gi += 1

    # State timeline: [server, state, start, end] in shift minutes, clipped to the window.
    timeline, last = [], {}
    for r in rows:
        if r[TYPE] == "station_state":
            s = r[SRV]
            if s in last:
                st, ts = last[s]
                lo, hi = max(ts, t0), min(r[T], t1)
                if hi > lo:
                    timeline.append([s, st, round(lo - t0, 3), round(hi - t0, 3)])
            last[s] = (r[STATE], r[T])
    for s, (st, ts) in last.items():
        lo = max(ts, t0)
        if t1 > lo:
            timeline.append([s, st, round(lo - t0, 3), round(t1 - t0, 3)])
    out["state_timeline"] = timeline
    out["demand_line"] = [round(f.demand_units_per_shift * (t - t0) / (t1 - t0), 3) for t in grid]
    return out
