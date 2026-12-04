"""Buffer allocation by simulation search (workstream W2, decision D29).

Question: with the total number of buffer slots fixed, which split between the gaps of a serial
line gives the most good units per shift?

The discrete-event simulation is the objective. Every candidate allocation runs the same seed and
replication indices, so replication r of every candidate shares its random streams (common random
numbers) and candidates are compared by paired differences.

An allocation is a tuple of capacities, one per gap in line order. The buffer of a conveyor gap is
its lane; the buffer of a handler gap is the inbound rack. Outbound staging spots are not decision
variables. A variant changes capacities only: footprints, lane lengths and travel times stay as
configured. `space_needed` reports the floor space a design would need.

The search is greedy slot moves: move one slot from one buffer to another, keep the best move if its
paired interval is above zero, stop otherwise. A search that picks the best of many noisy candidates
reports an optimistic gain, so chosen designs must be re-simulated on seeds the search never used
(`compare_designs`).
"""
from __future__ import annotations

import itertools
import math
from collections.abc import Callable, Iterator, Sequence

import numpy as np

from app.analysis.stats import mean_ci
from app.models.factory import Factory
from app.services.run_service import replicate, run_groups

Allocation = tuple[int, ...]
MAX_SLOTS = 50  # the schema limit on one buffer


def decision_buffers(f: Factory) -> list[str]:
    """Buffer ids the search may resize, one per gap in line order."""
    return [ln.buffer if ln.mode == "conveyor" else ln.in_buffer for ln in f.links]


def current_allocation(f: Factory) -> Allocation:
    return tuple(f.buffer(b).capacity for b in decision_buffers(f))


def with_allocation(f: Factory, alloc: Sequence[int]) -> Factory:
    """A copy of the factory with the decision buffers set to `alloc`. Nothing else changes."""
    ids = decision_buffers(f)
    if len(alloc) != len(ids):
        raise ValueError(f"allocation has {len(alloc)} entries, the line has {len(ids)} gaps")
    cap = dict(zip(ids, alloc, strict=True))
    d = f.model_dump()
    for b in d["buffers"]:
        if b["id"] in cap:
            b["capacity"] = int(cap[b["id"]])
    return Factory.model_validate(d)


def even_split(gaps: int, budget: int, min_slots: int = 1) -> Allocation:
    """Equal slots per gap. Left-over slots go to the middle gaps first, then outward (upstream first on a tie)."""
    _check_budget(gaps, budget, min_slots)
    base, extra = divmod(budget, gaps)
    alloc = [base] * gaps
    centre = (gaps - 1) / 2
    for i in sorted(range(gaps), key=lambda i: (abs(i - centre), i))[:extra]:
        alloc[i] += 1
    return tuple(alloc)


def concentrated_split(gaps: int, budget: int, bottleneck_index: int, min_slots: int = 1) -> Allocation:
    """`min_slots` everywhere, the rest split between the gap before and the gap after the bottleneck
    station (the odd slot upstream). `bottleneck_index` is the station's position, 0-based."""
    _check_budget(gaps, budget, min_slots)
    if not 0 <= bottleneck_index <= gaps:
        raise ValueError(f"bottleneck index {bottleneck_index} is outside the line of {gaps + 1} stations")
    alloc = [min_slots] * gaps
    spare = budget - min_slots * gaps
    before, after = bottleneck_index - 1, bottleneck_index
    if before < 0:
        alloc[after] += spare
    elif after >= gaps:
        alloc[before] += spare
    else:
        alloc[before] += math.ceil(spare / 2)
        alloc[after] += spare // 2
    if max(alloc) > MAX_SLOTS:
        raise ValueError(f"concentrated split needs a buffer of {max(alloc)} slots; the limit is {MAX_SLOTS}")
    return tuple(alloc)


def _check_budget(gaps: int, budget: int, min_slots: int) -> None:
    if gaps < 1:
        raise ValueError("the line has no gaps")
    if budget < gaps * min_slots:
        raise ValueError(f"budget {budget} is below {gaps} gaps x {min_slots} slot(s)")


def bottleneck_index(kpis: list[dict]) -> int:
    """Position of the station with the largest busy + down share of the shift, averaged over runs."""
    n = len(kpis[0]["stations"])
    load = []
    for i in range(n):
        sf = [k["stations"][i]["state_fractions"] for k in kpis]
        load.append(float(np.mean([s["busy"] + s["failed"] + s["repairing"] for s in sf])))
    return int(np.argmax(load))


def enumerate_allocations(gaps: int, budget: int, min_slots: int = 1) -> Iterator[Allocation]:
    """Every way to split `budget` slots over `gaps` buffers with at least `min_slots` each."""
    _check_budget(gaps, budget, min_slots)
    spare = budget - gaps * min_slots
    for bars in itertools.combinations(range(spare + gaps - 1), gaps - 1):
        prev, parts = -1, []
        for b in (*bars, spare + gaps - 1):
            parts.append(b - prev - 1 + min_slots)
            prev = b
        if max(parts) <= MAX_SLOTS:
            yield tuple(parts)


def neighbours(alloc: Allocation, min_slots: int = 1) -> list[Allocation]:
    """Every allocation one slot move away: one slot leaves buffer i and goes to buffer j."""
    out = []
    for i, j in itertools.permutations(range(len(alloc)), 2):
        if alloc[i] - 1 >= min_slots and alloc[j] + 1 <= MAX_SLOTS:
            nb = list(alloc)
            nb[i] -= 1
            nb[j] += 1
            out.append(tuple(nb))
    return out


class Evaluator:
    """Good units per replication for allocations of one line, on fixed seeds, with a cache.

    The cache means an allocation reached twice costs nothing the second time, and `shifts` counts
    the simulated shifts actually run.
    """

    def __init__(self, f: Factory, seed: int, reps: int, parallel: bool | None = None,
                 build: Callable[[Allocation], Factory] | None = None):
        if reps < 2:
            raise ValueError("at least 2 replications are needed for a paired interval")
        self.f, self.seed, self.reps, self.parallel = f, seed, reps, parallel
        # `build` replaces the capacity-only variant, for example a rebuild of the whole floor plan.
        self.build = build or (lambda a: with_allocation(f, a))
        self.gaps = len(decision_buffers(f))
        self.cache: dict[Allocation, np.ndarray] = {}
        self.shifts = 0

    def evaluate(self, allocs: Sequence[Allocation]) -> list[np.ndarray]:
        # `reps` may be raised between calls; only the missing replication indices are run.
        done = {a: len(self.cache.get(a, ())) for a in dict.fromkeys(allocs)}
        todo = [a for a, n in done.items() if n < self.reps]
        if todo:
            groups = [(self.build(a), self.seed, list(range(done[a], self.reps))) for a in todo]
            for a, rows in zip(todo, run_groups(groups, self.parallel), strict=True):
                new = np.array([row[0] for row in rows], dtype=float)
                self.cache[a] = np.concatenate([self.cache[a], new]) if a in self.cache else new
                self.shifts += len(new)
        return [self.cache[a][: self.reps] for a in allocs]

    def good(self, alloc: Allocation) -> np.ndarray:
        return self.evaluate([alloc])[0]


def paired(base: np.ndarray, alt: np.ndarray, level: float = 0.95) -> dict:
    """Mean and t interval of alt - base, paired by replication."""
    return mean_ci(np.asarray(alt, dtype=float) - np.asarray(base, dtype=float), level)


def greedy_moves(ev: Evaluator, start: Allocation, level: float = 0.95, min_slots: int = 1,
                 max_steps: int = 200, max_reps: int | None = None) -> dict:
    """Best-improvement local search over single slot moves at a fixed budget.

    At each step every neighbour is simulated on the evaluator's replications. The neighbour with
    the largest mean paired gain is taken if the lower end of its paired interval is above zero.
    Near the optimum one slot move is worth little, and a small sample cannot tell it from zero.
    With `max_reps`, a move that is not significant is tested again on twice the replications, up
    to `max_reps`, before the search stops. The larger sample is kept for the later steps.
    Testing a move again at each doubling gives it several chances, so the end point still has to
    be confirmed on other seeds.
    """
    here = tuple(int(x) for x in start)
    if len(here) != ev.gaps or min(here) < min_slots:
        raise ValueError(f"start {here} does not fit a line of {ev.gaps} gaps with at least {min_slots} slot(s) each")
    steps = []
    stopped = "max_steps"
    for _ in range(max_steps):
        nbs = neighbours(here, min_slots)
        if not nbs:
            stopped = "no_moves"
            break
        while True:
            base, *outs = ev.evaluate([here, *nbs])
            diffs = [paired(base, o, level) for o in outs]
            best = int(np.argmax([d["mean"] for d in diffs]))
            d = diffs[best]
            accepted = d["mean"] > 0 and d["lo"] is not None and d["lo"] > 0
            if accepted or max_reps is None or ev.reps >= max_reps:
                break
            ev.reps = min(max_reps, ev.reps * 2)
        steps.append({"from": list(here), "to": list(nbs[best]), "gain": d["mean"], "lo": d["lo"], "hi": d["hi"],
                      "neighbours": len(nbs), "accepted": bool(accepted), "replications": ev.reps})
        if not accepted:
            stopped = "no_significant_move"
            break
        here = nbs[best]
    return {"start": list(start), "end": list(here), "mean_good_units": float(ev.good(here).mean()),
            "steps": steps, "stopped": stopped}


def search(f: Factory, seed: int, reps: int = 30, starts: dict[str, Allocation] | None = None,
           level: float = 0.95, min_slots: int = 1, parallel: bool | None = None,
           evaluator: Evaluator | None = None, max_reps: int | None = None) -> dict:
    """Greedy slot moves from several starts; the end point with the highest mean is the chosen design.

    Default starts: the current allocation, the even split and the bottleneck-concentrated split.
    The reported `in_sample_gain_vs_current` is biased upward by the selection; do not quote it as
    the result. Use `compare_designs` on other seeds.
    """
    ev = evaluator or Evaluator(f, seed, reps, parallel)
    cur = current_allocation(f)
    if starts is None:
        starts = baselines(f, seed, reps, min_slots, parallel)["allocations"]
    runs = {name: greedy_moves(ev, tuple(a), level, min_slots, max_reps=max_reps) for name, a in starts.items()}
    for r in runs.values():  # the sample may have grown during the runs: compare end points on the same one
        r["mean_good_units"] = float(ev.good(tuple(r["end"])).mean())
    best_name = max(runs, key=lambda n: runs[n]["mean_good_units"])
    chosen = tuple(runs[best_name]["end"])
    return {"buffers": decision_buffers(f), "budget": int(sum(cur)), "seed": seed, "replications": ev.reps, "max_replications": max_reps,
            "level": level, "min_slots": min_slots, "starts": {n: list(a) for n, a in starts.items()},
            "runs": runs, "chosen": list(chosen), "chosen_from_start": best_name,
            "distinct_end_points": sorted({tuple(r["end"]) for r in runs.values()}),
            "in_sample_mean": float(ev.good(chosen).mean()),
            "in_sample_gain_vs_current": paired(ev.good(cur), ev.good(chosen), level),
            "shifts_simulated": ev.shifts}


def baselines(f: Factory, seed: int, reps: int = 30, min_slots: int = 1, parallel: bool | None = None) -> dict:
    """The three simple allocations at the line's current budget, and the bottleneck they use."""
    cur = current_allocation(f)
    b = bottleneck_index(replicate(f, seed, reps, parallel))
    return {"bottleneck_station": f.stations[b].id, "bottleneck_index": b,
            "allocations": {"current": cur, "even": even_split(len(cur), sum(cur), min_slots),
                            "concentrated": concentrated_split(len(cur), sum(cur), b, min_slots)}}


def budget_curve(f: Factory, seed: int, max_total: int, reps: int = 30, max_reps: int | None = None,
                 level: float = 0.95, min_slots: int = 1, parallel: bool | None = None, improve: bool = True,
                 slot_cost: Sequence[float] | None = None) -> list[dict]:
    """A design for every total from `min_slots` per gap up to `max_total`.

    Each design is the previous one plus one slot where the mean gain is largest, then improved by
    greedy moves (`improve=False` skips the moves: faster, and a slot once placed stays). The
    designs are chosen on the search seed; simulate them on another seed before reading output off
    the curve.
    With `slot_cost` (the price of one slot in each gap) the added slot is the one with the largest
    gain per dollar, or the cheapest one when no slot gains anything.
    """
    ev = Evaluator(f, seed, reps, parallel)
    here = (min_slots,) * ev.gaps
    if max_total < sum(here):
        raise ValueError(f"max_total {max_total} is below {ev.gaps} gaps x {min_slots} slot(s)")
    out = [{"slots": int(sum(here)), "allocation": list(here)}]
    for _ in range(sum(here), max_total):
        cands = [here[:i] + (here[i] + 1,) + here[i + 1:] for i in range(ev.gaps) if here[i] < MAX_SLOTS]
        means = [float(o.mean()) for o in ev.evaluate(cands)]
        pick = int(np.argmax(means))
        if slot_cost is not None:
            gaps_open = [i for i in range(ev.gaps) if here[i] < MAX_SLOTS]
            gains = [m - float(ev.good(here).mean()) for m in means]
            cost = [slot_cost[i] for i in gaps_open]
            pick = (int(np.argmax([g / max(c, 1e-9) for g, c in zip(gains, cost, strict=True)])) if max(gains) > 0
                    else int(np.argmin(cost)))
        here = cands[pick]
        if improve:
            here = tuple(greedy_moves(ev, here, level, min_slots, max_reps=max_reps)["end"])
        out.append({"slots": int(sum(here)), "allocation": list(here)})
    return out


def enumerate_all(ev: Evaluator, budget: int, min_slots: int = 1) -> list[tuple[Allocation, float]]:
    """Every allocation at the budget with its mean good units, best first. Only for small lines."""
    allocs = list(enumerate_allocations(ev.gaps, budget, min_slots))
    outs = ev.evaluate(allocs)
    return sorted(((a, float(o.mean())) for a, o in zip(allocs, outs, strict=True)), key=lambda t: (-t[1], t[0]))


def compare_designs(f: Factory, designs: dict[str, Allocation], seed: int, reps: int,
                    references: Sequence[str] = ("current", "even", "concentrated"), level: float = 0.95,
                    parallel: bool | None = None, build: Callable[[Allocation], Factory] | None = None) -> dict:
    """Simulate named designs on one seed and report each against the reference designs, paired.

    Call it with a seed the search did not use. Good units and the share of shifts meeting demand
    are both paired by replication.
    """
    ev = Evaluator(f, seed, reps, parallel, build)
    names = list(designs)
    good = dict(zip(names, ev.evaluate([tuple(designs[n]) for n in names]), strict=True))
    demand = f.demand_units_per_shift
    rows = {}
    for n in names:
        g = good[n]
        met = (g >= demand).astype(float)
        row = {"allocation": list(designs[n]), "good_units": mean_ci(g, level), "share_meeting_demand": float(met.mean()),
               "shifts_meeting_demand": int(met.sum()), "versus": {}}
        for ref in references:
            if ref in good and ref != n:
                row["versus"][ref] = {
                    "good_units": paired(good[ref], g, level),
                    "share_meeting_demand": paired((good[ref] >= demand).astype(float), met, level)}
        rows[n] = row
    return {"seed": seed, "replications": reps, "level": level, "demand_units_per_shift": demand, "designs": rows}


def space_needed(f: Factory, alloc: Sequence[int]) -> dict:
    """Floor space the allocation needs under the layout rules, next to what each buffer has now.

    A conveyor lane needs capacity x pitch of length; a rack needs capacity x slot area.
    """
    tp = f.transport
    rows, extra = [], 0.0
    for bid, cap in zip(decision_buffers(f), alloc, strict=True):
        b = f.buffer(bid)
        fp = b.footprint
        if b.kind == "conveyor":
            length, width = max(fp.w, fp.d), min(fp.w, fp.d)
            need = cap * tp.conveyor_pitch_m * width
            have = length * width
        else:
            need = cap * tp.rack_slot_area_m2
            have = fp.area
        short = max(0.0, need - have)
        extra += short
        rows.append({"buffer": bid, "kind": b.kind, "capacity": int(cap), "area_needed_m2": round(need, 3),
                     "area_now_m2": round(have, 3), "fits": short <= 1e-9})
    return {"buffers": rows, "extra_area_m2": round(extra, 3), "all_fit": extra <= 1e-9}


def stripped_allocation(alloc: Sequence[int], bottleneck: int, min_slots: int = 1) -> Allocation:
    """`alloc` with every buffer that does not touch the bottleneck station cut to `min_slots`.

    It uses fewer slots. If it loses no output, the slots away from the bottleneck are idle.
    """
    return tuple(c if i in (bottleneck - 1, bottleneck) else min(c, min_slots) for i, c in enumerate(alloc))


def paired_from(designs: dict, name: str, ref: str) -> dict:
    """The paired difference name - ref out of a `compare_designs` table, whichever side holds it."""
    if name == ref:
        return {"mean": 0.0, "lo": 0.0, "hi": 0.0}
    return designs[name]["versus"][ref]["good_units"]


LABELS = {"current": "As configured", "even": "Even split", "concentrated": "Next to the bottleneck",
          "search": "Search result"}


def quick_compare(f: Factory, seed: int = 42, search_reps: int = 30, max_reps: int = 60, test_reps: int = 100,
                  parallel: bool | None = None) -> dict:
    """The three simple splits and a short search, compared on a seed the search did not use.

    Sized for an interactive request: the search stops at `max_reps` replications, so it can miss
    gains under about 0.2 units per shift. `scripts/run_buffer_search.py` is the full study.
    """
    base = baselines(f, seed, search_reps, parallel=parallel)
    s = search(f, seed, search_reps, starts=base["allocations"], max_reps=max_reps, parallel=parallel)
    designs = {k: tuple(v) for k, v in base["allocations"].items()} | {"search": tuple(s["chosen"])}
    cur = designs["current"]
    stripped = stripped_allocation(cur, base["bottleneck_index"])
    fresh = compare_designs(f, designs | {"stripped": stripped}, seed + 1, test_reps,
                            references=("current", "even", "concentrated"), parallel=parallel)["designs"]
    # The search is only worth naming if it beats the best simple split, so report that difference.
    best_simple = max(("current", "even", "concentrated"), key=lambda n: fresh[n]["good_units"]["mean"])

    def ci(d: dict) -> dict:
        return {"mean": d["mean"], "lo": d["lo"], "hi": d["hi"]}

    rows = [{"name": n, "label": LABELS[n], "allocation": list(a), "slots": int(sum(a)),
             "good_units": ci(fresh[n]["good_units"]), "share_meeting_demand": fresh[n]["share_meeting_demand"],
             "vs_current": ci(fresh[n]["versus"]["current"]["good_units"]) if n != "current" else None,
             "extra_area_m2": space_needed(f, a)["extra_area_m2"]} for n, a in designs.items()]
    return {"buffers": decision_buffers(f), "budget": int(sum(cur)), "demand": f.demand_units_per_shift,
            "bottleneck_station": base["bottleneck_station"], "designs": rows,
            "stripped": {"allocation": list(stripped), "slots_removed": int(sum(cur) - sum(stripped)),
                         "vs_current": ci(fresh["stripped"]["versus"]["current"]["good_units"])},
            "best_simple": best_simple,
            "search_vs_best_simple": ci(paired_from(fresh, "search", best_simple)),
            "search": {"seed": seed, "replications": s["replications"], "shifts_simulated": s["shifts_simulated"],
                       "moves": {n: sum(1 for x in r["steps"] if x["accepted"]) for n, r in s["runs"].items()}},
            "test": {"seed": seed + 1, "replications": test_reps, "level": 0.95},
            "label": "Simulation result for the line as entered. Capacities change, footprints and travel times do "
                     "not. Not validated against a real plant."}


# Assumed prices, to be replaced by quotes. Lane: a list price of $992 per foot for belt-driven
# zero-pressure accumulation conveyor (Gilmore-Kramer 25-LREZ price sheet, read 2026-11-10), which is
# $3,255 per metre; installed cost is higher. Rack: the demo action A4 prices 3 positions at $3,500.
DEFAULT_PRICES = {"lane_usd_per_m": 3255.0, "rack_usd_per_slot": 1167.0}


def slot_prices(f: Factory, prices: dict | None = None) -> list[float]:
    """Price of one slot in each decision buffer: lane length per part for a conveyor, one position for a rack."""
    p = DEFAULT_PRICES | (prices or {})
    return [p["lane_usd_per_m"] * f.transport.conveyor_pitch_m if f.buffer(b).kind == "conveyor" else p["rack_usd_per_slot"]
            for b in decision_buffers(f)]


def buffer_capex(f: Factory, alloc: Sequence[int], prices: dict | None = None) -> dict:
    """What the buffers of an allocation cost to buy, with lane and rack slots priced separately."""
    kinds = [f.buffer(b).kind for b in decision_buffers(f)]
    unit = slot_prices(f, prices)
    return {"capex_usd": float(sum(c * u for c, u in zip(alloc, unit, strict=True))),
            "lane_slots": int(sum(c for c, k in zip(alloc, kinds, strict=True) if k == "conveyor")),
            "rack_slots": int(sum(c for c, k in zip(alloc, kinds, strict=True) if k != "conveyor"))}


def pareto_flags(points: Sequence[tuple[float, float]]) -> list[bool]:
    """True for each (cost, output) point that no other point beats: none costs no more and gives no
    less, with at least one of the two strictly better."""
    return [not any(c2 <= c and o2 >= o and (c2 < c or o2 > o) for c2, o2 in points) for c, o in points]


def quick_curve(f: Factory, seed: int = 42, reps: int = 30, test_reps: int = 100, extra_slots: int | None = None,
                prices: dict | None = None, parallel: bool | None = None) -> dict:
    """Output against the total number of buffer slots and against buffer CAPEX, for an interactive request.

    One design per total, from 1 slot per gap to the current total plus `extra_slots` (default: one
    more per gap). Each design is the previous one plus the slot with the largest gain per dollar on
    the search seed; placed slots are not moved again, so a design can be a little short of the best
    for its total. Every design and the configured one are then simulated on seed + 1.
    """
    cur = current_allocation(f)
    gaps = len(cur)
    top = min(sum(cur) + (gaps if extra_slots is None else extra_slots), gaps * MAX_SLOTS)
    curve = budget_curve(f, seed, max(top, gaps), reps, parallel=parallel, improve=False, slot_cost=slot_prices(f, prices))
    designs = {f"n{p['slots']}": tuple(p["allocation"]) for p in curve} | {"current": cur}
    fresh = compare_designs(f, designs, seed + 1, test_reps, references=("current",), parallel=parallel)["designs"]

    def row(name: str) -> dict:
        a, d = designs[name], fresh[name]
        vs = paired_from(fresh, name, "current")
        return {"slots": int(sum(a)), "allocation": list(a), "good_units": {k: d["good_units"][k] for k in ("mean", "lo", "hi")},
                "share_meeting_demand": d["share_meeting_demand"], "vs_current": {k: vs[k] for k in ("mean", "lo", "hi")},
                "extra_area_m2": space_needed(f, a)["extra_area_m2"]} | buffer_capex(f, a, prices)

    points = [row(n) for n in designs if n != "current"]
    current = row("current")
    flags = pareto_flags([(p["capex_usd"], p["good_units"]["mean"]) for p in [*points, current]])
    for p, flag in zip([*points, current], flags, strict=True):
        p["efficient"] = flag
    return {"buffers": decision_buffers(f), "kinds": [f.buffer(b).kind for b in decision_buffers(f)],
            "slot_price_usd": slot_prices(f, prices), "prices": DEFAULT_PRICES | (prices or {}),
            "conveyor_pitch_m": f.transport.conveyor_pitch_m,
            "demand": f.demand_units_per_shift, "points": points, "current": current,
            "search": {"seed": seed, "replications": reps}, "test": {"seed": seed + 1, "replications": test_reps, "level": 0.95},
            "label": "Simulation result for the line as entered. Each design adds to the previous one the slot with the "
                     "largest gain per dollar; placed slots are not moved again. Prices are assumptions, not quotes. "
                     "Not validated against a real plant."}
