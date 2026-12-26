"""Generate brownfield layouts from the building and order book, before running any simulation."""
import json
from collections import Counter
from functools import lru_cache
from itertools import permutations, product
from statistics import mean

from app.analysis.stats import mean_ci
from app.models.factory import DATA_DIR
from app.simulation import planning_hall as evaluator

BENCHMARK_EVALUATOR = "1797e1432d82640f5d87e0c0af63e26ec0f859ba2a29c7e536c4f729d61044c2"
METRICS = ("loaded_m", "empty_m", "mean_lead_min", "mean_machine_queue_min", "finished_by_cutoff")


def case():
    return json.loads((DATA_DIR / "planning_hall.json").read_text(encoding="utf-8"))


def from_to(hall, mix):
    counts = Counter()
    for family, quantity in mix.items():
        route = hall["families"][family]["route"]
        for edge in zip(route, route[1:]):
            counts[edge] += quantity
    return counts


def ideal_sequence(machines, flows):
    """Minimum weighted separation for a single row of equally spaced machine centers."""
    def score(seq):
        pos = {m: i for i, m in enumerate(seq)}
        return sum(trips * abs(pos[a] - pos[b]) for (a, b), trips in flows.items())
    return min(permutations(machines), key=score)


def open_strips(hall, occupied, span):
    for side in "NS":
        for i in range(1, hall["columns"] - span + 2):
            strip = [f"{side}{i+j}" for j in range(span)]
            if occupied.isdisjoint(strip):
                yield strip


def direct_moves(machines, home, dest):
    current = home.copy()
    outstanding = [m for m in dest if dest[m] != home[m]]
    order = []
    while outstanding:
        movable = next((m for m in outstanding if dest[m] not in current.values()
                        and any(n != m and v["department"] == machines[m]["department"]
                                for n, v in machines.items())), None)
        if movable is None:
            return None
        current[movable] = dest[movable]
        order.append(movable)
        outstanding.remove(movable)
    return order


def search(hall, flows, budget, span):
    machines = hall["machines"]
    home = {m: spec["home"] for m, spec in machines.items()}
    w, d, aisle = hall["bay_width_m"], hall["bay_depth_m"], hall["aisle_width_m"]
    def x(slot):
        return aisle + (int(slot[1:]) - .5) * w

    @lru_cache(maxsize=None)
    def length(a, b, cross):
        xa, xb = x(a), x(b)
        if a[0] == b[0]:
            return abs(xa - xb)
        via = [aisle / 2]
        if cross is not None:
            via.append(x(f"N{cross}"))
        return min(abs(xa - middle) + abs(xb - middle) for middle in via) + 2*d + aisle

    best, count = {}, 0
    for bays in product(*(m["sites"] for m in machines.values())):
        taken = set(bays)
        if len(taken) != len(bays):
            continue
        dest = dict(zip(machines, bays, strict=True))
        relocation = sum(machines[m]["move_usd"] for m in machines if home[m] != dest[m])
        if relocation > budget:
            continue
        moves = direct_moves(machines, home, dest)
        if moves is None:
            continue
        for cross in [None, *hall["extra_crossing_columns"]]:
            lane = {f"N{cross}", f"S{cross}"} if cross is not None else set()
            cost = relocation + (hall["crossing_cost_usd"] if lane else 0)
            if cost > budget or lane & taken:
                continue
            # For a given machine layout all equivalent strips have the same flow, cost and access.
            reserved = next(open_strips(hall, taken | lane, span), None)
            if reserved is None:
                continue
            count += 1
            travel = sum(n * length(dest[a], dest[b], cross) for (a, b), n in flows.items())
            plan = dict(positions=dest, crossing=cross, reserved=reserved, moves=moves, forecast_loaded_m=travel)
            objectives = {"Two crossings" if lane else "One crossing": (travel, cost), "Lowest cost": (cost, travel)}
            if lane or all(slot.startswith("N") for slot in taken):
                objectives["Access after closure"] = (travel, cost)
            for title, key in objectives.items():
                if title not in best or key < best[title][0]:
                    best[title] = (key, plan)
    choices = []
    for title in ("Two crossings", "One crossing", "Lowest cost", "Access after closure"):
        if title in best:
            plan = best[title][1]
            existing = next((c for c in choices if c["plan"] == plan), None)
            if existing:
                if title != "Access after closure":
                    existing["title"] += " / " + title.lower()
            else:
                choices.append({"title": title, "plan": plan})
    return choices, count


def decision(choices, priority, baseline):
    if not choices:
        return {"option": None, "reason": "No layout meets the budget, floor reservation and direct-move rules."}

    def survives(choice):
        return all(choice["checks"]["all_machines_reachable_after_closure"].values())

    def rank(choice):
        cost, travel = choice["checks"]["cost_usd"], choice["means"]["loaded_m"]
        if priority == "cost":
            return cost, travel
        return (not survives(choice) if priority == "access" else False), travel, cost

    selected = min(choices, key=rank)
    others = [c for c in choices if c is not selected]
    reason = {
        "cost": "This option has the lowest installation and relocation cost in the eligible set.",
        "travel": "This option has the shortest loaded route for the order book in the eligible set.",
        "access": ("Every machine remains reachable when each crossing is closed in turn."
                   if survives(selected) else "No eligible option maintains access to every machine under each crossing closure. "
                   "This is the shortest loaded route available.")
    }[priority]
    if others:
        alternative = min(others, key=lambda c: (c["means"]["loaded_m"], c["checks"]["cost_usd"]))
        loaded = selected["means"]["loaded_m"] - alternative["means"]["loaded_m"]
        total = loaded + selected["means"]["empty_m"] - alternative["means"]["empty_m"]
        def difference(value):
            return f"{abs(value):,.0f} m " + ("farther" if value > 0 else "less")
        reason += f" Compared with {alternative['title'].lower()}, the forklift travels "
        reason += (difference(loaded) + " loaded" if loaded else "the same loaded distance")
        reason += " and " + (difference(total) + " overall." if total else "the same distance overall.")
    now = selected["means"]["finished_by_cutoff"]
    reason += f" Mean completions by shift end are {now:.1f}, compared with {baseline['finished_by_cutoff']:.1f} today."
    return {"option": choices.index(selected)+1, "reason": reason}


def study(budget, span, mix, hall=None, priority="access"):
    hall = case() if hall is None else hall
    machines = hall["machines"]
    if set(mix) != set(hall["families"]) or not any(mix.values()):
        raise ValueError("Enter demand for each family in the hall and at least one order.")
    if span > hall["columns"]:
        raise ValueError("The requested line is longer than a row in the hall.")
    # JSON object member order is immaterial. Present the same starting list to the frozen RNG.
    mix = dict(sorted(mix.items()))
    home = {m: spec["home"] for m, spec in machines.items()}
    flows = from_to(hall, mix)
    choices, count = search(hall, flows, budget, span)
    capacity = []
    for m, spec in machines.items():
        units = sum(qty * hall["families"][fam]["route"].count(m) for fam, qty in mix.items())
        capacity.append(dict(machine=m, visits=units, cycle_min=spec["cycle_min"],
                             required_min=units * spec["cycle_min"], available_min=hall["shift_min"]))

    streams = [evaluator.order_stream(hall, mix, seed) for seed in evaluator.SEEDS]
    def simulate_layout(positions, crossing):
        return [evaluator.replay(hall, positions, crossing, orders) for orders in streams]
    def averages(runs):
        return {key: mean(r[key] for r in runs) for key in METRICS}
    base = simulate_layout(home, None)
    for choice in choices:
        plan = choice["plan"]
        checks = evaluator.verify_plan(hall, plan, budget, span)
        runs = simulate_layout(plan["positions"], plan["crossing"])
        delta = {k: mean_ci([r[k]-b[k] for r, b in zip(runs, base, strict=True)]) for k in METRICS}
        family_delta = {fam: mean(r["loaded_m_by_family"].get(fam, 0) - b["loaded_m_by_family"].get(fam, 0)
                                  for r, b in zip(runs, base, strict=True)) for fam in mix}
        risks = []
        if not all(checks["all_machines_reachable_after_closure"].values()):
            risks.append("Closing the west crossing isolates the opposite row from the forklift home.")
        for fam, change in family_delta.items():
            if change > 0:
                risks.append(f"{fam} orders add {change:g} m of loaded travel per order cohort.")
        for item in capacity:
            if item["required_min"] > item["available_min"]:
                risks.append(f"{item['machine']} needs {item['required_min']} machine-minutes per shift.")
        if checks["moves"]:
            risks.append("Confirm order qualifications and staging during each outage. The move check counts online machines by department.")
        risks.append("Walk the proposed line and crossings to check utilities, egress, turning radii and rigging access.")
        choice.update(checks=checks, runs=runs, means=averages(runs), paired_delta=delta,
                      family_delta_m=family_delta, risks=risks)
    baseline_span = max((n for n in range(1, hall["columns"]+1) if
                         next(open_strips(hall, set(home.values()), n), None)), default=0)
    return dict(hall=hall, budget_usd=budget, span=span, mix=mix, eligible_layouts=count,
                priority=priority, decision=decision(choices, priority, averages(base)),
                flow=[dict(origin=a, destination=b, loads=n) for (a,b), n in flows.items()],
                ideal_sequence=ideal_sequence(machines, flows), capacity=capacity, seeds=evaluator.SEEDS,
                evaluator_sha256=evaluator.evaluator_hash(), benchmark_sha256=BENCHMARK_EVALUATOR,
                baseline=dict(positions=home, max_adjacent_bays=baseline_span, runs=base, means=averages(base)),
                choices=choices)
