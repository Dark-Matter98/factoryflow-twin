"""Independent checks of a simulation trace (spec section 4.3). These are verification (the model
does what its documented logic says), not validation against a real plant.

Each check returns (name, passed, detail). The UI lists the actual checks run on the displayed run.
"""
from __future__ import annotations

from collections import defaultdict

from app.simulation.line import SimResult
from app.simulation.metrics import BUF, ENT, RES, SRV, STN, TO, TYPE, T, compute_kpis


def check_trace(res: SimResult, kpis: dict | None = None) -> list[dict]:
    f = res.factory
    rows = res.trace.rows
    out: list[dict] = []

    def add(name: str, ok: bool, detail: str) -> None:
        out.append({"check": name, "passed": bool(ok), "detail": detail})

    # 1. Time is monotone and sequence numbers strictly increase.
    bad = [i for i in range(1, len(rows)) if rows[i][T] < rows[i - 1][T] or rows[i][1] <= rows[i - 1][1]]
    add("monotone_time", not bad, f"{len(rows)} events; {len(bad)} out of order")

    # 2-4. Track every part's location; every move must start where the part is.
    kind = {b.id: b.kind for b in f.buffers}
    cap = {b.id: b.capacity for b in f.buffers}
    receivers = {}
    for i, ln in enumerate(f.links):
        for bid in filter(None, [ln.buffer, ln.out_buffer, ln.in_buffer]):
            receivers[bid] = 1 if kind[bid] == "staging" else f.stations[i + 1].servers
    loc: dict[str, str] = {}
    contents: dict[str, int] = defaultdict(int)
    inbound: dict[str, int] = defaultdict(int)  # parts in transit to a buffer (slot reserved)
    at_server: dict[str, str | None] = defaultdict(lambda: None)
    in_service: dict[str, bool] = defaultdict(bool)
    n_rel = n_fin = 0
    move_errors: list[str] = []
    cap_errors: list[str] = []
    server_errors: list[str] = []
    conservation_errors: list[str] = []
    visits: dict[str, list[str]] = defaultdict(list)

    def expect(part: str, where: str, i: int) -> None:
        if loc.get(part) != where:
            move_errors.append(f"#{i} {part}: expected at {where}, tracked at {loc.get(part)}")

    for i, r in enumerate(rows):
        et, p = r[TYPE], r[ENT]
        if et == "part_released":
            if p in loc:
                move_errors.append(f"#{i} {p} released twice")
            loc[p] = f"server:{r[SRV]}"
            n_rel += 1
            if at_server[r[SRV]] is not None:
                server_errors.append(f"#{i} {r[SRV]} holds two parts")
            at_server[r[SRV]] = p
        elif et == "buffer_exit":
            expect(p, f"buffer:{r[BUF]}", i)
            contents[r[BUF]] -= 1
            if r[TO] == f.transport.handler.id:
                loc[p] = f"transport:{r[TO]}"
            else:
                loc[p] = f"server:{r[TO]}"
                if at_server[r[TO]] is not None:
                    server_errors.append(f"#{i} {r[TO]} takes {p} while holding {at_server[r[TO]]}")
                at_server[r[TO]] = p
        elif et == "process_start":
            expect(p, f"server:{r[SRV]}", i)
            if in_service[r[SRV]]:
                server_errors.append(f"#{i} {r[SRV]} starts {p} while busy")
            in_service[r[SRV]] = True
            visits[p].append(r[STN])
        elif et == "process_end":
            expect(p, f"server:{r[SRV]}", i)
            in_service[r[SRV]] = False
        elif et == "transfer_start":
            if r[RES].startswith("conveyor:"):
                expect(p, f"server:{r[SRV]}", i)
                at_server[r[SRV]] = None
                loc[p] = f"transport:{r[RES]}"
            else:
                expect(p, f"transport:{r[RES]}", i)  # buffer_exit just moved it onto the cart
            inbound[r[TO]] += 1
        elif et == "transfer_end":
            expect(p, f"transport:{r[RES]}", i)
            inbound[r[TO]] -= 1
            loc[p] = f"arriving:{r[TO]}"
        elif et == "buffer_enter":
            b = r[BUF]
            if kind[b] == "staging":
                src = next((s for s, q in at_server.items() if q == p), None)
                if src is None:
                    move_errors.append(f"#{i} {p} staged but not on a server")
                else:
                    expect(p, f"server:{src}", i)
                    at_server[src] = None
            else:
                expect(p, f"arriving:{b}", i)
            loc[p] = f"buffer:{b}"
            contents[b] += 1
        elif et == "part_finished":
            expect(p, f"server:{r[SRV]}", i)
            at_server[r[SRV]] = None
            loc[p] = "finished"
            n_fin += 1
        # capacity after each event: contents plus parts in transit to the buffer
        if et in ("buffer_enter", "transfer_start"):
            b = r[BUF] if et == "buffer_enter" else r[TO]
            limit = cap[b] if cap[b] > 0 else receivers[b]
            if contents[b] + inbound[b] > limit:
                cap_errors.append(f"#{i} {b}: {contents[b]} + {inbound[b]} in transit > {limit}")
        # conservation at time boundaries (after the last event at each time)
        if i == len(rows) - 1 or rows[i + 1][T] > r[T]:
            in_sys = sum(1 for q in at_server.values() if q is not None)
            in_sys += sum(contents.values()) + sum(1 for v in loc.values() if v.startswith(("transport", "arriving")))
            if n_rel - n_fin != in_sys:
                conservation_errors.append(f"t={r[T]}: released-finished={n_rel - n_fin}, located={in_sys}")

    add("material_conservation", not conservation_errors,
        f"released {n_rel} = finished {n_fin} + in system {n_rel - n_fin} at every time boundary"
        if not conservation_errors else conservation_errors[0])
    add("single_location", not move_errors,
        "every part is in exactly one place and moves from where it is" if not move_errors else move_errors[0])
    add("buffer_capacity", not cap_errors,
        "no buffer exceeds capacity (contents + in transit)" if not cap_errors else cap_errors[0])
    add("server_capacity", not server_errors,
        "no server holds or processes more than one part" if not server_errors else server_errors[0])

    # 5. Routing: every finished part visited every station once, in order.
    order = [s.id for s in f.stations]
    bad_routes = [p for p, v in visits.items() if loc.get(p) == "finished" and v != order]
    add("routing_order", not bad_routes, f"{n_fin} finished parts visited S1..S{len(order)} in order"
        if not bad_routes else f"{bad_routes[0]} visited {visits[bad_routes[0]]}")

    # 6. Failures: failed <= repair start <= repair end on the same server, no negative durations.
    fail_err, open_fail = [], {}
    for r in rows:
        if r[TYPE] == "machine_failed":
            open_fail[r[SRV]] = [r[T], None]
        elif r[TYPE] == "repair_started":
            open_fail[r[SRV]][1] = r[T]
            if r[T] < open_fail[r[SRV]][0]:
                fail_err.append(r[SRV])
        elif r[TYPE] == "repair_completed":
            fs, rs = open_fail.pop(r[SRV])
            if rs is None or r[T] < rs:
                fail_err.append(r[SRV])
    add("failure_timing", not fail_err, "failure, repair start and repair end are ordered" if not fail_err
        else f"bad repair timing on {fail_err[0]}")

    # 6b. Outages (only when the factory has them): each window opens and closes at its configured
    # time, the server shows `failed` throughout, and it starts, ends or releases no part inside it.
    if f.outages:
        add("outage_integrity", *_check_outages(res))

    # 7. KPIs equal event-level accounting and the model's own counters.
    k = kpis or compute_kpis(res)
    ok = k["good_units"] == res.counters["finished_in_window"] and k["released_total"] == res.counters["released"]
    fr = [sum(s["state_fractions"].values()) for s in k["stations"]]
    ok_states = all(abs(x - 1) < 1e-6 for x in fr)
    add("kpi_reconciliation", ok and ok_states,
        f"good units {k['good_units']} = model counter {res.counters['finished_in_window']}; "
        f"state fractions sum to 1 at every station")
    return out


def _check_outages(res: SimResult) -> tuple[bool, str]:
    f, rows = res.factory, res.trace.rows
    t0 = f.calendar.warmup_min
    errors: list[str] = []
    n_win = n_held = 0
    for o in f.outages:
        st = f.station(o.station)
        for k in o.servers or range(1, st.servers + 1):
            srv, a, b = f"{st.id}.{k}", t0 + o.start_shift_min, t0 + o.end_shift_min
            n_win += 1
            ev = [r for r in rows if r[SRV] == srv]
            starts = [r for r in ev if r[TYPE] == "outage_start" and r[11] == o.id]
            ends = [r for r in ev if r[TYPE] == "outage_end" and r[11] == o.id]
            if len(starts) != 1 or len(ends) != 1 or abs(starts[0][T] - a) > 1e-6 or abs(ends[0][T] - b) > 1e-6:
                errors.append(f"{srv} {o.id}: window events missing or not at {a}-{b}")
                continue
            if starts[0][ENT] is not None:
                n_held += 1
            i0, i1 = starts[0][1], ends[0][1]
            for r in ev:
                if a < r[T] < b and r[TYPE] in ("process_start", "process_end", "part_released"):
                    errors.append(f"{srv}: {r[TYPE]} of {r[ENT]} at t={r[T]} inside outage {o.id}")
                if i0 < r[1] < i1 and r[TYPE] == "station_state" and r[9] != "failed":
                    errors.append(f"{srv}: state {r[9]} at t={r[T]} inside outage {o.id}")
            shown = [r[9] for r in ev if r[TYPE] == "station_state" and r[1] < i1]
            if not shown or shown[-1] != "failed":
                errors.append(f"{srv}: not shown as failed during outage {o.id}")
    if errors:
        return False, errors[0]
    return True, (f"{n_win} outage window(s) at their configured times; no part started, ended or released "
                  f"inside; {n_held} opened with a part on the server, held until the window closed")
