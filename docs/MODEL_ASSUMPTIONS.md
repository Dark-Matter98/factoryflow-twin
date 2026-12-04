# Model assumptions

The SimPy discrete-event model in `backend/app/simulation/` is the only source of simulated events and KPIs. The browser replays its trace. Every input is a synthetic assumption (see `data/README.md`).

## Flow logic

- **Serial line S1 → S6.** Every part visits every station once, in order. There is no scrap or rework (100% first-pass yield), so every finished unit is a good unit.
- **Release.** Raw material is always available at S1, which never starves. A part is released (gets its ID) when S1 starts it.
- **Blocking after service.** A finished part stays on its server until it can move on, so the server cannot start the next part. The server's state is then `blocked`. When the part waits only for the material handler, the state is `transfer_wait`.
- **Conveyor links** (S1→S2, S2→S3, S3→S4). The sender reserves a slot in the lane before releasing the part. The part travels lane length / conveyor speed, then waits at the lane end. Lane capacity counts parts in transit plus parts queued.
- **Handler links** (S4→S5, S5→S6). The sender unloads the finished part into its outbound staging spot, which is instant. If the spot is full, the sender waits. The staged part first waits for a free slot in the downstream rack, then for the shared handler. The handler travels empty from wherever it is to the staging node, picks up (fixed time), travels loaded to the rack node and drops off (fixed time). Requests are served first come, first served. Travel follows the shortest path on the aisle route graph at constant speed, with no congestion between people or carts.
- **Zero-capacity buffer.** This means direct hand-off: the sender is blocked until a downstream server is waiting for the part.
- **Parallel servers.** A station with two servers has two independent processors. Both pull from the same input buffer, first come, first served, and each has its own failure process.

## Processing times

- Each station's cycle is a sum of task elements. Each element is lognormal with its configured mean and CV, so it is always positive.
- Draws use common random numbers. The k-th part started at a station uses the k-th standard normal of that station's keyed stream for each element, under every scenario. Replications use independent streams.

## Failures and repairs

- Failures are operation-dependent. Time to failure is exponential in **busy minutes**, so a starved or blocked station does not age. `mtbf_op_min` is the mean busy time between failures.
- After a failure, the server waits `response_min` (a fixed time) for the technician; its state is `failed`. It is then repaired for a lognormal time; its state is `repairing`. Technicians are not a shared resource, so a repair never waits for another repair.
- The interrupted part stays in the fixture. Its remaining processing time resumes after the repair (preempt-resume), and the part is not scrapped.
- Several failure modes on one server compete: the earliest fault fires first.
- Reported availability is clock-time based: 1 − (failed + repairing time) / window.

## Timed outages (stress tests)

- A factory may list fixed-time outage windows (`outages` in the factory schema). Scenario C_S5_OUTAGE_100 has one: the existing tester S5.1 is down from shift minute 180 to 240 (simulation minutes 300 to 360) in every simulated shift. It is a **hypothetical stress test**, not a recorded failure.
- While a window is open the server shows `failed`. It does no processing. A part in service is held in the fixture, and its remaining time resumes when the window closes (preempt-resume, as for failures). A part loaded during the window waits in the fixture. A finished part on the server may still be unloaded. The first station releases nothing while it is down.
- A regular failure whose repair overlaps the window still completes. The server resumes only after both end.
- The trace has `outage_start` and `outage_end` for each affected server (`detail` = outage ID; `entity_id` = the part on the server, if any). The check `outage_integrity` confirms that the window opens and closes at its configured times, that the server is shown as failed throughout, and that no part starts, ends or is released on it inside the window.
- An outage names its servers. C names S5.1 only, so a second tester added by A3 keeps running (D15).

## Shift calendar and measurement

- One shift is 480 clock minutes with a 30-minute planned break, so 450 scheduled production minutes. The break stops the whole line with WIP frozen in place, so it is left out of the simulation clock.
- Decision context: a steady-state shift of a line that carries WIP from one shift to the next. Each run simulates 120 minutes of warm-up from an empty line (D11), then the 450-minute shift. KPIs use only the shift window (120, 570]. The trace includes the warm-up, so the replay can rebuild the state at the start of the shift.
- Little's law is used only as an approximate check. The window is finite and mean flow time is about 16% of it, so parts straddling the window edges make L and λW differ by a few percent.

## What the model leaves out

- Scrap and rework, changeovers, operator absence, material shortages, quality escapes, and congestion between people and carts.
- Demand variation within a shift.
- Shared repair technicians, and failures while a station is idle.

Clearances and aisle widths are design assumptions for a plausible layout, **not certified workplace-safety standards**.

## Verification vs validation

The automated checks in `backend/app/simulation/verification.py` and `backend/tests/` verify that the model does what this document says: conservation, capacities, timing and hand-calculated cases. **Nothing here validates the model against a real plant.** The inputs are synthetic.
