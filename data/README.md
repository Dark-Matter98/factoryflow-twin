# Demo data

The six-station electromechanical actuator assembly line and its observation windows are synthetic. Equipment, timing and costs are illustrative.

## `demo_factory.json`

Top level: `schema_version`, `provenance`, `factory` (the line model) and `actions` (the improvement library). Units: minutes, meters, units, USD.

### `factory`

| Field | Meaning | Value | Source |
|---|---|---|---|
| `meta.synthetic` | marks the case as synthetic | true | — |
| `calendar.shift_clock_min` | clock length of one shift | 480 | spec 3.2 default |
| `calendar.planned_break_min` | planned break; the whole line stops | 30 | spec 3.2 default |
| `calendar.scheduled_min` | scheduled production minutes = clock − break | 450 | spec 3.2 default |
| `calendar.warmup_min` | simulated warm-up from an empty line before the measured shift | 120 | modelling choice (D11) |
| `calendar.shifts_per_year` | operating shifts per year | 250 | spec 3.2 default |
| `demand_units_per_shift` | forecast demand, good units per shift | 100 | spec 3.2 default |
| `stations[].components[]` | task elements of the cycle; each lognormal with `mean_min` and `cv` | see below | illustrative assumption |
| `stations[].servers` | parallel identical servers at the station | 1 | — |
| `stations[].failures[]` | operation-dependent failure modes: `mtbf_op_min` (mean busy minutes between failures), `response_min` (technician arrival, fixed), `repair_mean_min` and `repair_cv` (lognormal) | S3, S5 | illustrative assumption |
| `stations[].footprint` | rectangle: centre `x`, `y`; width `w` along x; depth `d` along y (m) | layout | illustrative assumption |
| `stations[].node` | route node in the aisle where the handler serves the station | layout | — |
| `buffers[]` | `conveyor` lane (capacity counts parts in transit and queued), `staging` outbound spot, `rack` inbound rack; `capacity` in parts | see below | illustrative assumption |
| `links[]` | transfer between consecutive stations: `conveyor` or shared `handler` | — | — |
| `transport.conveyor_speed_m_per_min` | roller-conveyor speed | 9.0 (0.15 m/s) | illustrative assumption |
| `transport.conveyor_pitch_m` | lane length one part occupies | 0.35 | illustrative assumption |
| `transport.rack_slot_area_m2` | floor area per rack position | 0.36 | illustrative assumption |
| `transport.handler` | one material handler with a cart: speed 42 m/min (0.7 m/s), pickup 0.4 min, drop 0.4 min (scan and secure), starts at node `N_O4` | — | illustrative assumption |
| `layout` | 24 × 16 m floor, 2.4 m main aisle, keep-out zones, route nodes and edges, 0.5 m clearance | — | design assumption, **not a safety standard** |
| `economics.contribution_per_unit_usd` | contribution margin per good unit sold | 80 | illustrative assumption |
| `economics.horizon_years`, `discount_rate` | NPV horizon and annual discount rate | 3, 0.10 | spec 3.2 default |
| `economics.overproduction_sold` | whether units beyond demand earn contribution | false | spec 7.1 default |

### Station parameters

| Station | Task elements (mean min, CV) | Mean cycle | Failure modes |
|---|---|---|---|
| S1 Parts kitting and feed | kit 3.3 (0.15) | 3.3 | none |
| S2 Mechanical subassembly | subassembly 3.7 (0.20) | 3.7 | none |
| S3 Press-fit assembly | press 3.5 (0.08) | 3.5 | hydraulic fault: MTBF 300 busy min, response 4, repair 14 (CV 0.6) |
| S4 Fastening and manual assembly | load 1.0 (0.20), fasten 2.4 (0.30), check 0.8 (0.25) | 4.2 | none |
| S5 Electrical and functional test | test 3.9 (0.08) | 3.9 | fixture fault: MTBF 150 busy min, response 3, repair 9 (CV 0.5) |
| S6 Final inspection and packing | pack 3.4 (0.20) | 3.4 | none |

Takt is 450 / 100 = 4.5 min. S4 (4.2 min) and S5 (3.9 min plus about 8% downtime per busy minute) were set near capacity, per spec 3.2.

### Buffers

| Buffer | Kind | Capacity | Between |
|---|---|---|---|
| B12, B23 | conveyor | 4 | S1→S2, S2→S3 |
| B34 | conveyor | 3 | S3→S4 |
| O4 | staging | 1 | S4 outbound, emptied by the handler |
| B45 | rack | 2 | S5 inbound (constrained) |
| O5 | staging | 1 | S5 outbound |
| B56 | rack | 2 | S6 inbound (constrained) |

### `actions`

Each action records its assumption, CAPEX (paid at year 0), recurring OPEX per year, lead time and space impact. Costs are **illustrative and editable, not market prices**.

| ID | Action | CAPEX | OPEX/yr | Model change |
|---|---|---|---|---|
| A0 | No investment | 0 | 0 | none |
| A1 | Standard work and fixture rework at S4 | 9,000 | 1,500 | S4 element means −8%, CVs −15% (ceiling 15%) |
| A2 | Robot-assisted screw driving at S4 | 145,000 | 11,000 | fasten element mean −40%, CV 0.10; adds robot fault mode (MTBF 480, response 5, repair 18); S4 footprint 6.2 → 9.4 m² |
| A3 | Second electrical tester at S5 | 98,000 | 7,000 | second S5 server with its own fixture faults; S5 cell 8.3 → 13.0 m² |
| A4 | Larger S5 inbound rack | 3,500 | 0 | B45 capacity 2 → 5; footprint 0.96 → 1.96 m² |
| A5 | Relocate the S5 test cell next to S6 | 28,000 | 0 | S5, B45, O5 and their route nodes move west; route edges re-drawn |

## `demo_observations.csv`

Synthetic time-study and downtime observations, generated from the configured parameters with seed 2026, and labelled synthetic in every row. Columns: `record_type` (`cycle_time`, `failure_exposure`, `failure_event`), `station_id`, `element_id`, `failure_mode_id`, `value`, `unit`, `source`.

- Time studies: 15 cycles at S1, S2 and S6; 12 at S3 and S5; 10 of each S4 task element (minutes).
- Downtime logs: S3 press faults over 2,400 busy minutes and S5 tester faults over 1,200 busy minutes (`failure_exposure`). Each logged failure has one repair duration in minutes (`failure_event`; 7 at S3, 7 at S5).

These feed the posteriors in `backend/app/analysis/uncertainty.py`. Priors are centred on the configured values: NIG with κ0 = 2 and a0 = 3 for log times; Gamma with shape 2 and mean 1/MTBF for failure rates.

The action effect ranges (`effect_range_pct`) are engineering-judgement ranges, sampled uniformly, and were fixed before the first economic comparison: A1 4 to 12%, A2 25 to 50%. The capital budget (`capital_budget_usd`) is off by default (null). The service penalty is 0 by default.

## `planning_hall.json`

A synthetic two-row machining hall for the brownfield planning study: building dimensions in meters, eight machines with approved bays, cycle times, move costs (USD) and move outages (minutes), and three product families with their routes and orders per shift. Costs and times are illustrative. The input contract is `backend/app/models/planning_hall.py`.

## `line_templates/`

Line-builder templates (redesign step R1, D18), each a SYNTHETIC line spec in the format of `backend/app/models/linespec.py`: per station a name, process, cycle mean and CV (or task elements), machines and optional failures (MTBF in busy minutes, MTTR = response + repair); per gap a buffer size and transfer type; plus demand and shift minutes.

- `four_station.json`: a 4-station pump housing line (straight layout), demand 100.
- `eight_station.json`: an 8-station control cabinet line (U layout, 2 welding robots at S3), demand 95.
- The demo template is not a file. `GET /api/line/templates` derives it from `demo_factory.json`, so it always carries the demo's exact stations and parameters.

Floor plans are generated by `layout_autogen`. They are a design assumption, not a survey of a real floor. Values typed into the line builder are labelled synthetic until floor data is imported (redesign step R4).

## Provenance summary

| Kind | Fields |
|---|---|
| Spec default | shift calendar, demand, horizon, discount rate, shifts per year, floor size |
| Illustrative engineering assumption | process times, failure parameters, buffer sizes, transport speeds and times, layout, contribution margin, action effects and costs |
| Public measured data | none used |
| Real plant observation | none |
