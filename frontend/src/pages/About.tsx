import { Section } from "../components/common";

export default function About() {
  return (
    <div className="page prose">
      <Section title="How this tool works">
        <p><strong>Discrete-event simulation (DES) is the source of truth.</strong> A Python SimPy model moves every part, with a stable ID, through six stations, finite buffers, conveyors and a shared material handler. It models failures and repairs, and it writes a time-stamped event trace. Every KPI on these pages is computed from that trace. The 3D view replays the same trace and never simulates anything itself.</p>
        <p><strong>Improvement actions are real model changes.</strong> Each action changes cycle-time elements, adds a server, adds failure modes, changes buffer capacity, or changes footprints and route distances. Actions that break a layout rule are rejected with the reason and never ranked.</p>
        <p><strong>Economics.</strong> The NPV uses a contribution margin, and sales are capped at demand. CAPEX is paid once at year 0. Benefits and OPEX start after the lead time. Payback is reported only when it is reached within the horizon.</p>
      </Section>
      <Section title="Three kinds of uncertainty, kept apart">
        <ul>
          <li><strong>Aleatory:</strong> shift-to-shift variation in processing times, failures and repairs, seen across independent replications. Comparisons are paired with common random numbers.</li>
          <li><strong>Epistemic:</strong> limited data about the true parameters. The model holds posteriors for cycle-time elements (Normal-Inverse-Gamma on log times), failure rates (Gamma) and repair times, plus each action's effect range. These are sampled in an outer loop.</li>
          <li><strong>Scenario:</strong> assumptions you control, such as demand, costs, contribution and horizon. They are shown as sensitivities and computed switch points.</li>
        </ul>
        <p>Decision confidence (the chance an action is the best choice) is not the probability of meeting demand. A simulation interval describes model variation. It is not evidence that the model matches a real plant.</p>
      </Section>
      <Section title="Data provenance">
        <p>All inputs are a <strong>synthetic demonstration case</strong>: an illustrative six-station actuator line. The time-study and downtime observations are synthetic too (<code>data/demo_observations.csv</code>). No public or real plant data is used. Every field is documented in <code>data/README.md</code>.</p>
      </Section>
      <Section title="Verification vs validation">
        <p>Automated tests check that the model follows its documented logic: conservation, capacities, hand-calculated cases, transfer timing, reproducibility, and the reconciliation of KPIs with the trace. That is verification. Validation against a real plant is not possible with synthetic inputs, and nothing here claims it.</p>
      </Section>
      <Section title="NVIDIA Isaac Sim status">
        <p>Paused. The development laptop's GPU has 8 GB of VRAM, below the current Isaac Sim minimum for this project. No Isaac Sim result is shown or claimed. The browser 3D factory uses Three.js and needs no special GPU.</p>
      </Section>
      <Section title="Documentation">
        <p>See <code>docs/MODEL_ASSUMPTIONS.md</code>, <code>docs/KPI_DEFINITIONS.md</code> and <code>data/README.md</code> in the repository.</p>
      </Section>
    </div>
  );
}
