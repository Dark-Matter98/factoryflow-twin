import { useEffect, useState } from "react";
import { fetchHealth, type Health } from "../services/api";

export default function HealthPage() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchHealth().then(setHealth, (e: Error) => setError(e.message));
  }, []);

  if (error) return <p role="alert">Backend not reachable: {error}</p>;
  if (!health) return <p>Checking backend…</p>;
  return (
    <dl className="health" aria-label="backend health">
      <dt>Status</dt>
      <dd data-testid="health-status">{health.status}</dd>
      <dt>Version</dt>
      <dd>{health.version}</dd>
      <dt>Factory</dt>
      <dd>
        {health.factory} ({health.stations} stations{health.synthetic ? ", synthetic demonstration data" : ""})
      </dd>
    </dl>
  );
}
