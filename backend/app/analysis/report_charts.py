"""Self-contained report figure drawn from the paired comparison returned by the studio."""
from __future__ import annotations

from base64 import b64encode
from html import escape
import math
import textwrap


ALT = "Average good units per shift and share of simulated shifts meeting demand, by option"


def comparison_svg(comparison: dict) -> str | None:
    actions = [a for a in comparison["actions"] if a["feasible"] and a.get("kpis")]
    if not actions:
        return None
    demand = comparison["demand_units"]
    means = [a["kpis"]["good_units"]["mean"] for a in actions]
    max_units = max(1, demand, *means)
    magnitude = 10 ** math.floor(math.log10(max_units))
    step = magnitude / 5
    limit = math.ceil(max_units / step) * step
    rows = []
    y = 126
    for action, mean in zip(actions, means, strict=True):
        name = textwrap.wrap(f"{action['id']}   {action['name']}", 42) or [action["id"]]
        height = max(43, len(name) * 19 + 12)
        rows.append((y, height, name, mean, action["kpis"]["share_meeting_demand"]))
        y += height
    width, height = 1220, y + 27
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">',
           f'<title>{ALT}</title>', '<rect width="100%" height="100%" fill="#ffffff"/>',
           '<g font-family="Arial, sans-serif" fill="#19372e">']

    def label(x, baseline, value, size=18, bold=False):
        weight = "bold" if bold else "normal"
        svg.append(f'<text x="{x}" y="{baseline}" font-size="{size}" font-weight="{weight}">{escape(str(value))}</text>')

    label(24, 38, "What ships across the simulated shifts?", 29, True)
    label(24, 69, f'{comparison["replications"]} paired shifts per option   ·   Demand {demand:g} good units per shift', 19)
    label(24, 109, "Improvement option", 19, True)
    label(450, 109, "Average good units per shift", 19, True)
    label(855, 109, "Shifts meeting demand", 19, True)
    for top, row_height, names, mean, probability in rows:
        mid = top + row_height // 2
        svg.append(f'<path d="M24 {top}H1196" stroke="#d7e1db"/>')
        for j, name in enumerate(names):
            label(24, mid + 6 + 19 * j - 9 * (len(names)-1), name, 18)
        for x, span, fraction, value, color in [
            (450, 272, mean / limit, f"{mean:.1f}", "#32715c"),
            (855, 245, probability, f"{100 * probability:.1f}".removesuffix(".0") + "%", "#547da0"),
        ]:
            svg.append(f'<rect x="{x}" y="{mid-6}" width="{span}" height="12" fill="#edf1ee"/>')
            svg.append(f'<rect x="{x}" y="{mid-6}" width="{span*fraction:.2f}" height="12" fill="{color}"/>')
            label(x + span + 12, mid + 7, value, 19, True)
    tx = 450 + 272*demand/limit
    svg.append(f'<path d="M{tx:.2f} 121V{y}" stroke="#755033" stroke-width="2" stroke-dasharray="4 4"/>')
    label(24, y + 18, "Bars start at zero. Dashed line marks shift demand.", 16)
    return "".join(svg) + "</g></svg>"


def comparison_markdown(comparison: dict) -> str:
    chart = comparison_svg(comparison)
    if not chart:
        return ""
    data = b64encode(chart.encode("utf-8")).decode("ascii")
    return f"![{ALT}](data:image/svg+xml;base64,{data})"
