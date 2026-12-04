"""Station placement and conveyor or handler per gap, by complete enumeration (workstream W2, decision D38).

Question: for a line as entered, which floor shape and which transfer mode per gap give the most
good units per shift for the floor area and the money?

A design is a tuple (k, m1, ..., m_{n-1}). k is the number of stations in the top row: n for a
straight line, 1 to n-1 for a U that turns after station k. m_i is 1 if gap i uses the material
handler and 0 for a conveyor. Buffer slots stay as entered. `layout_autogen` builds each floor plan.

A mode change is not slot-neutral in this model: a handler gap of n slots is an inbound rack of n,
plus an outbound staging spot and the part on the cart, where a conveyor gap is a lane of n parts.
All handler gaps share the one handler.

Every design runs the same seed and replication indices (common random numbers). The efficient
designs are chosen on one seed and must be re-simulated on another (`compare_designs`).
"""
from __future__ import annotations

import itertools
from collections.abc import Sequence

import numpy as np

from app.analysis import buffer_search as bs
from app.analysis.stats import mean_ci
from app.models.factory import Factory
from app.models.layout import check_layout
from app.models.linespec import GapSpec, LineSpec, layout_autogen

Design = tuple[int, ...]

# Assumed prices, to be replaced by quotes (D38). Lane and rack: D35. Handler: one person with a cart
# on one shift; BLS median pay for hand laborers and material movers, $38,220 a year (2025), divided
# by the wage share of employer cost in private industry, 70.0% (BLS ECEC, June 2026).
DEFAULT_PRICES = bs.DEFAULT_PRICES | {"handler_usd_per_year": 54600.0}


def n_designs(n_stations: int) -> int:
    return n_stations * 2 ** (n_stations - 1)


def enumerate_designs(n_stations: int, shapes: Sequence[int] | None = None) -> list[Design]:
    """Every shape times every mode pattern. `shapes` limits the top-row counts (n is the straight line)."""
    ks = list(shapes) if shapes is not None else [n_stations, *range(1, n_stations)]
    return [(k, *m) for k in ks for m in itertools.product((0, 1), repeat=n_stations - 1)]


def baseline_design(spec: LineSpec) -> Design:
    """The line as entered: its resolved shape and its transfer modes."""
    n = len(spec.stations)
    k = n if spec.resolved_shape() == "straight" else (spec.turn_after or -(-n // 2))
    return (k, *(int(g.transfer == "handler") for g in spec.gaps))


def design_spec(spec: LineSpec, design: Design) -> LineSpec:
    """The spec with the design's shape and modes. Slots, and the staging of gaps already on the handler, are kept."""
    n = len(spec.stations)
    k, modes = design[0], design[1:]
    if len(modes) != n - 1 or not 1 <= k <= n:
        raise ValueError(f"design {design} does not fit a line of {n} stations")
    gaps = [GapSpec(buffer=g.buffer, transfer="handler" if m else "conveyor",
                    staging=g.staging if g.transfer == "handler" else 1) for g, m in zip(spec.gaps, modes, strict=True)]
    return spec.model_copy(update={"shape": "straight" if k == n else "u", "turn_after": None if k == n else k, "gaps": gaps})


def build(spec: LineSpec, design: Design) -> Factory:
    """The factory of a design. Raises ValueError with the reasons when it cannot be built or breaks a layout rule."""
    try:
        f = layout_autogen(design_spec(spec, design))
    except ValueError as e:  # pydantic's ValidationError is a ValueError
        raise ValueError(f"cannot be built: {str(e).splitlines()[0]}") from e
    issues = check_layout(f)
    if issues:
        raise ValueError("; ".join(f"{i.code}: {i.message}" for i in issues))
    return f


def describe(spec: LineSpec, design: Design) -> str:
    """Plain words for a design, for example 'U after S3, handler on S4-S5'."""
    ids, n = spec.station_ids(), len(spec.stations)
    shape = "Straight" if design[0] == n else f"U after {ids[design[0] - 1]}"
    on = [f"{ids[i]}-{ids[i + 1]}" for i, m in enumerate(design[1:]) if m]
    modes = "all conveyor" if not on else "all handler" if len(on) == n - 1 else f"handler on {', '.join(on)}"
    return f"{shape}, {modes}"


def handler_present_value(usd_per_year: float, horizon_years: int, discount_rate: float) -> float:
    """A yearly cost paid at each year end over the horizon, as one amount today."""
    return float(sum(usd_per_year / (1 + discount_rate) ** t for t in range(1, horizon_years + 1)))


def design_cost(f: Factory, prices: dict | None = None) -> dict:
    """Transfer and buffer cost of a built design: lanes by built length, rack and staging positions,
    and the handler once (present value over the line's horizon) when any gap uses it."""
    p = DEFAULT_PRICES | (prices or {})
    lane_m = sum(max(b.footprint.w, b.footprint.d) for b in f.buffers if b.kind == "conveyor")
    positions = sum(b.capacity for b in f.buffers if b.kind != "conveyor")
    uses_handler = any(ln.mode == "handler" for ln in f.links)
    handler = (handler_present_value(p["handler_usd_per_year"], f.economics.horizon_years, f.economics.discount_rate)
               if uses_handler else 0.0)
    lane, rack = lane_m * p["lane_usd_per_m"], positions * p["rack_usd_per_slot"]
    return {"lane_m": round(float(lane_m), 3), "positions": int(positions), "uses_handler": uses_handler,
            "lane_usd": float(lane), "rack_usd": float(rack), "handler_usd": float(handler),
            "cost_usd": float(lane + rack + handler)}


def pareto_min_max(points: Sequence[tuple[float, ...]]) -> list[bool]:
    """True for each point no other point beats. The last coordinate is to be large, the others small."""
    a = np.asarray(points, dtype=float)
    a[:, -1] *= -1  # everything is now to be small
    out = []
    for row in a:
        no_worse = (a <= row).all(axis=1)
        out.append(not bool((no_worse & (a < row).any(axis=1)).any()))
    return out


def _flags(rows: list[dict]) -> None:
    """Mark each row: efficient on output against area and cost together, and against each alone."""
    out = [r["good_units"]["mean"] for r in rows]
    area, cost = [r["area_m2"] for r in rows], [r["cost_usd"] for r in rows]
    for r, e3, ea, ec in zip(rows, pareto_min_max(list(zip(area, cost, out, strict=True))),
                             bs.pareto_flags(list(zip(area, out, strict=True))),
                             bs.pareto_flags(list(zip(cost, out, strict=True))), strict=True):
        r |= {"efficient": e3, "efficient_area": ea, "efficient_cost": ec}


def _static(spec: LineSpec, design: Design, f: Factory, prices: dict | None) -> dict:
    n = len(spec.stations)
    return {"design": list(design), "label": describe(spec, design), "shape": "straight" if design[0] == n else "u",
            "turn_after": None if design[0] == n else design[0], "handler_gaps": int(sum(design[1:])),
            "width_m": f.layout.width_m, "depth_m": f.layout.depth_m,
            "area_m2": round(f.layout.width_m * f.layout.depth_m, 2)} | design_cost(f, prices)


def recost(rows: list[dict], factories: dict[Design, Factory], prices: dict | None) -> None:
    """Re-price rows in place and recompute their efficient flags. Nothing is simulated."""
    for r in rows:
        r |= design_cost(factories[tuple(r["design"])], prices)
    _flags(rows)


def screen(spec: LineSpec, seed: int, reps: int = 30, prices: dict | None = None, shapes: Sequence[int] | None = None,
           parallel: bool | None = None) -> dict:
    """Simulate every buildable design on one seed. Returns the rows, the dropped designs and the built factories."""
    base = baseline_design(spec)
    designs = enumerate_designs(len(spec.stations), shapes)
    if base not in designs:
        designs.append(base)
    factories: dict[Design, Factory] = {}
    infeasible = []
    for d in designs:
        try:
            factories[d] = build(spec, d)
        except ValueError as e:
            infeasible.append({"design": list(d), "label": describe(spec, d), "reason": str(e)})
    if base not in factories:
        raise ValueError(f"the line as entered cannot be built: {infeasible[-1]['reason']}")
    ok = list(factories)
    ev = bs.Evaluator(factories[base], seed, reps, parallel, build=lambda d: factories[d])
    demand = spec.demand_units_per_shift
    rows = []
    for d, g in zip(ok, ev.evaluate(ok), strict=True):
        ci = mean_ci(g, 0.95)
        rows.append(_static(spec, d, factories[d], prices) | {
            "good_units": {k: ci[k] for k in ("mean", "lo", "hi")}, "share_meeting_demand": float((g >= demand).mean()),
            "is_baseline": d == base})
    _flags(rows)
    return {"rows": rows, "infeasible": infeasible, "factories": factories, "baseline": base,
            "designs_tried": len(designs), "shifts_simulated": ev.shifts}


def confirm(spec: LineSpec, sc: dict, seed: int, reps: int, prices: dict | None = None, parallel: bool | None = None,
            extra: Sequence[Design] = ()) -> list[dict]:
    """The screen's efficient designs, the baseline and `extra`, on another seed, paired against the baseline."""
    base, factories = sc["baseline"], sc["factories"]
    chosen = list(dict.fromkeys([base, *(tuple(r["design"]) for r in sc["rows"] if r["efficient"]), *extra]))
    names = {("baseline" if d == base else f"d{i}"): d for i, d in enumerate(chosen)}
    fresh = bs.compare_designs(factories[base], names, seed, reps, references=("baseline",), parallel=parallel,
                               build=lambda d: factories[d])["designs"]
    screened = {tuple(r["design"]): r for r in sc["rows"]}
    rows = []
    for name, d in names.items():
        g, vs = fresh[name], bs.paired_from(fresh, name, "baseline")
        share = (fresh[name]["versus"]["baseline"]["share_meeting_demand"] if name != "baseline"
                 else {"mean": 0.0, "lo": 0.0, "hi": 0.0})
        rows.append(_static(spec, d, factories[d], prices) | {
            "good_units": {k: g["good_units"][k] for k in ("mean", "lo", "hi")},
            "share_meeting_demand": g["share_meeting_demand"],
            "vs_baseline": {k: vs[k] for k in ("mean", "lo", "hi")},
            "share_vs_baseline": {k: share[k] for k in ("mean", "lo", "hi")},
            "screen_good_units": screened[d]["good_units"]["mean"], "screen_efficient": screened[d]["efficient"],
            "is_baseline": d == base})
    _flags(rows)
    return rows


def by_handler_gaps(rows: list[dict]) -> list[dict]:
    """Best and worst mean output among the designs that use the handler on 0, 1, 2, ... gaps."""
    out = []
    for h in sorted({r["handler_gaps"] for r in rows}):
        g = [r["good_units"]["mean"] for r in rows if r["handler_gaps"] == h]
        out.append({"handler_gaps": h, "designs": len(g), "best": max(g), "worst": min(g), "mean": float(np.mean(g))})
    return out


def shape_spread(rows: list[dict], max_handler_gaps: int | None = None) -> dict:
    """How much the shape alone moves mean output: for each mode pattern, best shape minus worst shape."""
    groups: dict[tuple, list[float]] = {}
    for r in rows:
        if max_handler_gaps is None or r["handler_gaps"] <= max_handler_gaps:
            groups.setdefault(tuple(r["design"][1:]), []).append(r["good_units"]["mean"])
    spreads = [max(v) - min(v) for v in groups.values() if len(v) > 1]
    return {"patterns": len(spreads), "max": float(max(spreads, default=0.0)), "median": float(np.median(spreads)) if spreads else 0.0}


MAX_DESIGNS = 1100  # an interactive request simulates at most this many designs


def quick_shapes(spec: LineSpec, max_designs: int = MAX_DESIGNS) -> list[int] | None:
    """None when every shape fits the limit; otherwise the shape as entered, then the straight line and
    the even U as far as they fit."""
    n = len(spec.stations)
    if n_designs(n) <= max_designs:
        return None
    order = list(dict.fromkeys([baseline_design(spec)[0], n, -(-n // 2)]))
    return order[: max(1, max_designs // 2 ** (n - 1))]


def quick_placement(spec: LineSpec, seed: int = 42, reps: int | None = None, test_reps: int = 100, prices: dict | None = None,
                    parallel: bool | None = None, max_designs: int = MAX_DESIGNS) -> dict:
    """Every shape and mode pattern on one seed, then the efficient designs and the line as entered on seed + 1.

    Sized for an interactive request: 20 shifts per design, or 10 when there are more than 400 designs.
    `scripts/run_placement.py` is the full study.
    """
    shapes = quick_shapes(spec, max_designs)
    if reps is None:
        reps = 20 if (len(shapes) if shapes else len(spec.stations)) * 2 ** (len(spec.stations) - 1) <= 400 else 10
    sc = screen(spec, seed, reps, prices, shapes, parallel)
    rows = confirm(spec, sc, seed + 1, test_reps, prices, parallel)
    p = DEFAULT_PRICES | (prices or {})
    econ = spec.economics
    return {"stations": spec.station_ids(), "demand": spec.demand_units_per_shift, "prices": p,
            "handler_years_factor": handler_present_value(1.0, econ.horizon_years, econ.discount_rate),
            "horizon_years": econ.horizon_years, "discount_rate": econ.discount_rate,
            "designs_tried": sc["designs_tried"], "designs_simulated": len(sc["rows"]),
            "all_shapes": shapes is None, "infeasible": sc["infeasible"][:20], "infeasible_count": len(sc["infeasible"]),
            "screen": {"seed": seed, "replications": reps, "shifts_simulated": sc["shifts_simulated"],
                       "by_handler_gaps": by_handler_gaps(sc["rows"]), "shape_spread": shape_spread(sc["rows"])},
            "baseline": next(r for r in rows if r["is_baseline"]),
            "designs": [r for r in rows if not r["is_baseline"]],
            "test": {"seed": seed + 1, "replications": test_reps, "level": 0.95},
            "label": "Simulation result for the line as entered. Buffer slots stay as entered; a handler gap also holds a "
                     "staging spot and the part on the cart. Prices are assumptions, not quotes. Stations, installation "
                     "and floor space are not costed. Not validated against a real plant."}
