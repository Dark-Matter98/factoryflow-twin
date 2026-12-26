"""Independent acceptance and operating model for the two-row block-planning study.

Inputs are machine destinations, crossing column, reserved bays and direct moves.
No planner scores, network distances or processing samples are accepted from the search.
"""
import hashlib
import heapq
import random
from collections import Counter, defaultdict
from pathlib import Path
from statistics import mean

import simpy

SEEDS = (19, 37, 61, 83, 107)


def evaluator_hash():
    source = Path(__file__).read_text(encoding="utf-8").replace("\r\n", "\n")
    return hashlib.sha256(source.encode()).hexdigest()


def network(hall, crossing=None, closed=None):
    """Build aisle centerlines from building dimensions and remove one whole crossing on demand."""
    adjacent = defaultdict(list)
    width, aisle = hall["bay_width_m"], hall["aisle_width_m"]
    def connect(a, b, length):
        adjacent[a].append((b, length))
        adjacent[b].append((a, length))
    for side in "NS":
        for i in range(hall["columns"]):
            step = width if i else (width + aisle) / 2
            connect(f"{side}{i}", f"{side}{i+1}", step)
    for col in (0, crossing):
        if col is not None and col != closed:
            connect(f"N{col}", f"S{col}", 2 * hall["bay_depth_m"] + aisle)
    distances = {}
    for origin in adjacent:
        best, pending = {origin: 0.0}, [(0.0, origin)]
        while pending:
            cost, node = heapq.heappop(pending)
            if cost > best[node]:
                continue
            for other, length in adjacent[node]:
                proposed = cost + length
                if other not in best or proposed < best[other]:
                    best[other] = proposed
                    heapq.heappush(pending, (proposed, other))
        distances[origin] = best
    return distances


def verify_plan(hall, plan, budget, span):
    machines = hall["machines"]
    positions = {m: v["home"] for m, v in machines.items()}
    dest, strip, cross = plan["positions"], plan["reserved"], plan["crossing"]
    if set(dest) != set(machines) or any(slot not in machines[m]["sites"] for m, slot in dest.items()):
        raise ValueError("A destination violates the machine's approved bay list.")
    if len(set(dest.values())) != len(dest):
        raise ValueError("Two machines occupy one bay.")
    if cross is not None and cross not in hall["extra_crossing_columns"]:
        raise ValueError("Crossing outside the allowed building corridors.")
    crossing_bays = {f"{side}{cross}" for side in "NS"} if cross is not None else set()
    strips = [[f"{side}{i+j}" for j in range(span)] for side in "NS"
              for i in range(1, hall["columns"] - span + 2)]
    if strip not in strips or set(strip) & (set(dest.values()) | crossing_bays) or crossing_bays & set(dest.values()):
        raise ValueError("The reserved line or a crossing is obstructed.")
    cost = hall["crossing_cost_usd"] if cross is not None else 0
    elapsed, sequence, moved = 0, [], set()
    for m in plan["moves"]:
        if m not in machines or m in moved or dest[m] in positions.values():
            raise ValueError("Move needs an empty destination and a single direct relocation.")
        machine = machines[m]
        peers = [p for p in positions if p != m and machines[p]["department"] == machine["department"]]
        if not peers:
            raise ValueError("Department would lose its last available machine.")
        end = elapsed + machine["outage_min"]
        sequence.append(dict(machine=m, origin=positions[m], destination=dest[m], start_min=elapsed,
                             end_min=end, department=machine["department"], online_peers=peers))
        elapsed, positions[m] = end, dest[m]
        cost += machine["move_usd"]
        moved.add(m)
    if positions != dest or cost > budget:
        raise ValueError("Move sequence or cost fails the brief.")
    closures = {}
    for col in [0] + ([cross] if cross is not None else []):
        paths = network(hall, cross, closed=col)
        closures[str(col)] = all(slot in paths["N0"] for slot in dest.values())
    return {"cost_usd": cost, "area_m2": len(strip) * hall["bay_width_m"] * hall["bay_depth_m"],
            "moves": sequence, "all_machines_reachable_after_closure": closures}


def order_stream(hall, mix, seed):
    rng = random.Random(seed)
    families = [family for family, count in mix.items() for _ in range(count)]
    rng.shuffle(families)
    releases = sorted(rng.uniform(0, hall["release_window_min"]) for _ in families)
    orders = []
    for family, release in zip(families, releases, strict=True):
        route = hall["families"][family]["route"]
        cycles = [hall["machines"][m]["cycle_min"] * rng.uniform(0.85, 1.15) for m in route]
        orders.append((family, release, list(zip(route, cycles, strict=True))))
    return orders


def replay(hall, positions, crossing, orders):
    paths = network(hall, crossing)
    env = simpy.Environment()
    equipment = {m: simpy.Resource(env) for m in positions}
    truck = simpy.Resource(env)
    parked = "N0"
    loaded, empty, finished, waits = Counter(), 0.0, [], []

    def process(family, release, operations):
        nonlocal parked, empty
        yield env.timeout(release)
        previous, queue_min = None, 0.0
        for m, cycle in operations:
            slot = positions[m]
            if previous is not None:
                with truck.request() as mission:
                    yield mission
                    deadhead, carry = paths[parked][previous], paths[previous][slot]
                    yield env.timeout((deadhead + carry) / hall["forklift_m_per_min"] + hall["handling_min_per_trip"])
                    loaded[family] += carry
                    empty += deadhead
                    parked = slot
            arrival = env.now
            with equipment[m].request() as station:
                yield station
                queue_min += env.now - arrival
                yield env.timeout(cycle)
            previous = slot
        waits.append(queue_min)
        finished.append((release, env.now))

    for order in orders:
        env.process(process(*order))
    env.run()
    return {"orders": len(finished), "loaded_m": sum(loaded.values()), "empty_m": empty,
            "loaded_m_by_family": dict(loaded), "mean_lead_min": mean(end-start for start, end in finished),
            "mean_machine_queue_min": mean(waits),
            "finished_by_cutoff": sum(end <= hall["shift_min"] for _, end in finished)}
