"""The management option library (spec v2 section 21.3): options added for the A/B/C scenarios.

The archived demo project keeps its six actions (A0 to A5) and its hash. The added options live in
`data/management_options.json`: overtime and break relief, a maintenance programme, a repair-
readiness kit, the bounded two-action combinations for B, and which options each scenario family
considers. For C, immediate responses (no CAPEX, no lead time) are kept apart from preventive
investments, because nothing delivered weeks later can rescue the interrupted shift.
"""
from __future__ import annotations

import json

from pydantic import BaseModel, ConfigDict, Field

from app.models.factory import DATA_DIR
from app.models.scenario import Action, Combination, Project, Single
from app.models.scenarios import file_sha256, load_scenario, resolve

OPTIONS_PATH = DATA_DIR / "management_options.json"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Assumptions(_Strict):
    service_target: float = Field(ge=0, le=1)
    service_target_label: str
    planned_overtime_max_min_per_shift: float = Field(ge=0)
    reactive_overtime_max_min_per_shift: float = Field(ge=0)
    overtime_crew: str
    late_delivery_accepted: bool
    late_delivery_note: str
    c_outage_events_per_year: float = Field(ge=0)
    c_outage_events_note: str
    materiality_usd: float = Field(ge=0)
    materiality_note: str


class ComboSpec(_Strict):
    id: str
    members: list[str] = Field(min_length=2, max_length=3)
    name: str
    rationale: str


class Family(_Strict):
    candidates: list[str] = []
    combinations: list[str] = []
    combinations_rule: str = ""
    immediate: list[str] = []
    preventive: list[str] = []
    immediate_rule: str = ""


class OptionLibrary(_Strict):
    schema_version: str
    label: str
    assumptions: Assumptions
    actions: list[Single]
    combinations: list[ComboSpec]
    families: dict[str, Family]


def load_options() -> OptionLibrary:
    return OptionLibrary.model_validate(json.loads(OPTIONS_PATH.read_text(encoding="utf-8")))


def options_sha256() -> str:
    return file_sha256(OPTIONS_PATH)


def is_immediate(a: Action) -> bool:
    """Usable on the disrupted shift itself: no capital and no implementation lead time."""
    if isinstance(a, Combination):
        return all(is_immediate(m) for m in a.members)
    return a.capex_usd == 0 and a.lead_time_weeks == 0


def catalog(base: Project, lib: OptionLibrary | None = None) -> dict[str, Action]:
    """Every option by ID: the base project's actions, the library's, and the built combinations."""
    lib = lib or load_options()
    cat: dict[str, Action] = {a.id: a for a in base.actions}
    for a in lib.actions:
        if a.id in cat:
            raise ValueError(f"option {a.id} duplicates a project action")
        cat[a.id] = a
    for c in lib.combinations:
        missing = [m for m in c.members if m not in cat]
        if missing:
            raise ValueError(f"combination {c.id}: unknown members {missing}")
        cat[c.id] = Combination(id=c.id, type="combination", name=c.name, assumption=c.rationale,
                                rationale=c.rationale, members=[cat[m] for m in c.members],
                                capex_usd=0, opex_usd_per_year=0, lead_time_weeks=0,
                                space_impact="; ".join(cat[m].space_impact for m in c.members if cat[m].space_impact))
    return cat


def option_project(scenario_id: str, group: str = "candidates", with_combinations: bool = True,
                   lib: OptionLibrary | None = None) -> Project:
    """The scenario's project with the options its family considers in `group` (candidates,
    immediate or preventive). The scenario's factory is unchanged."""
    lib = lib or load_options()
    cfg = load_scenario(scenario_id)
    p = resolve(cfg)
    fam = lib.families[cfg.family]
    ids = list(getattr(fam, group))
    if group == "candidates" and with_combinations:
        ids += fam.combinations
    if not ids:
        raise ValueError(f"family {cfg.family} has no {group} options")
    cat = catalog(p, lib)
    acts = [cat[i] for i in ids]
    if group == "immediate":
        bad = [a.id for a in acts if a.type != "do_nothing" and not is_immediate(a)]
        if bad:
            raise ValueError(f"{bad} need CAPEX or lead time and cannot be immediate responses")
    return Project(schema_version=p.schema_version, provenance=p.provenance, factory=p.factory, actions=acts)
