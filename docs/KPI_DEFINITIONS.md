# KPI definitions

All KPIs are computed from the event trace by `backend/app/simulation/metrics.py`. The measurement window is the shift after warm-up, (t0, t1] = (120, 570] simulation minutes, so W = 450 min.

| KPI | Definition | Denominator / boundary |
|---|---|---|
| Good units | parts with `part_finished` in (t0, t1] | one shift |
| Good throughput | good units / W, also shown per hour | scheduled production minutes |
| Demand attainment | good units / demand | can exceed 1 |
| Units sold | min(good units, demand) unless `overproduction_sold` | demand caps sales by default |
| Shortfall | max(0, demand − good units) | — |
| Takt time | scheduled minutes / demand | 450 / 100 = 4.5 min |
| Effective system cycle time | W / good units | — |
| Flow time | finish time − release time, for parts finished in the window; mean, p50, p90, max | release = start at S1; finish = end at S6 |
| WIP | time-weighted mean number of released, unfinished parts over the window | everything between release and finish: on servers, in buffers, in transit |
| WIP in transport | time-weighted mean of parts on a conveyor lane or on the handler's cart | — |
| State fractions | time in each state / W, per server: `starved`, `busy`, `blocked`, `transfer_wait`, `failed`, `repairing` | mutually exclusive; they sum to 1. Station value = mean over its servers |
| Utilization | busy time / (W − failed − repairing time) | time the server was available |
| Availability | 1 − (failed + repairing) / W | clock time |
| Observed MTBF | busy minutes / failures in the window | operating time |
| Observed MTTR | (failed + repairing) minutes / failures | includes technician response |
| Buffer occupancy | time-weighted mean and maximum of parts in the buffer | parts present, not reserved slots |
| Handler utilization | 1 − idle time / W | — |
| Handler distance | sum of travel path lengths of moves that start in the window; also per good unit | metres along route edges |
| Probability of meeting demand | share of replications (or of sampled parameter scenarios) with good units ≥ demand | stated with its uncertainty type |
| Little's law gap | abs(WIP − λ · mean flow time) / WIP, λ = good units / W | approximate check only |
