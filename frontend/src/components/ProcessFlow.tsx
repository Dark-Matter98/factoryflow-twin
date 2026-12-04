import type { Factory, StationKpi } from "../types";
import { STATE_COLORS, pct } from "./common";

/** Every station with its buffers and link types; each station bar shows its state fractions. */
export default function ProcessFlow({ factory, stations, primary, selected, onSelect }: {
  factory: Factory; stations?: StationKpi[]; primary?: string[]; selected?: string | null; onSelect?: (id: string) => void;
}) {
  const n = factory.stations.length;
  const W = 1000, boxW = Math.min(104, (W - 28 * (n - 1)) / n), gap = (W - n * boxW) / (n - 1);
  const states = ["busy", "blocked", "transfer_wait", "starved", "failed", "repairing"];
  return (
    <svg viewBox={`0 0 ${W} 170`} className="flow" role="img" aria-label={`Process flow ${factory.stations[0]?.id} to ${factory.stations[n - 1]?.id} with buffers`}>
      {factory.stations.map((s, i) => {
        const x = i * (boxW + gap);
        const k = stations?.find((q) => q.station_id === s.id);
        const isPrimary = primary?.includes(s.id);
        let acc = 0;
        return (
          <g key={s.id} transform={`translate(${x},20)`} onClick={() => onSelect?.(s.id)} style={{ cursor: onSelect ? "pointer" : "default" }}
            role="button" aria-label={`station ${s.id}`} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onSelect?.(s.id)}>
            <rect width={boxW} height={86} rx={6} className={`flow-box ${selected === s.id ? "sel" : ""} ${isPrimary ? "primary" : ""}`} />
            <text x={8} y={20} className="flow-id">{s.id}{s.servers > 1 ? ` ×${s.servers}` : ""}</text>
            <text x={8} y={36} className="flow-name">{s.name.length > boxW / 6 ? s.name.slice(0, Math.floor(boxW / 6) - 1) + "…" : s.name}<title>{s.name}</title></text>
            <text x={8} y={52} className="flow-name">{s.components.reduce((a, c) => a + c.mean_min, 0).toFixed(2)} min{s.failures.length ? " · faults" : ""}</text>
            {k && states.map((st) => {
              const w = (k.state_fractions[st] ?? 0) * (boxW - 16);
              const r = <rect key={st} x={8 + acc} y={62} width={w} height={14} fill={STATE_COLORS[st]}><title>{st} {pct(k.state_fractions[st], 1)}</title></rect>;
              acc += w;
              return r;
            })}
            {isPrimary && <text x={boxW / 2} y={104} textAnchor="middle" className="flow-tag">constraint</text>}
          </g>
        );
      })}
      {factory.links.map((ln, i) => {
        const x0 = i * (boxW + gap) + boxW, x1 = (i + 1) * (boxW + gap);
        const bufs = ln.mode === "conveyor" ? [ln.buffer] : [ln.out_buffer, ln.in_buffer];
        const label = bufs.map((b) => `${b}(${factory.buffers.find((q) => q.id === b)?.capacity})`).join(" → ");
        return (
          <g key={ln.id}>
            <line x1={x0 + 2} x2={x1 - 6} y1={63} y2={63} className={`flow-link ${ln.mode}`} markerEnd="url(#arrow)" />
            <text x={(x0 + x1) / 2} y={150} textAnchor="middle" className="flow-buf">{label}</text>
            <text x={(x0 + x1) / 2} y={135} textAnchor="middle" className="flow-mode">{ln.mode === "handler" ? "cart" : "conveyor"}</text>
          </g>
        );
      })}
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" className="flow-arrow" />
        </marker>
      </defs>
    </svg>
  );
}

export function StateLegend() {
  return (
    <ul className="legend" aria-label="station state legend">
      {Object.entries(STATE_COLORS).filter(([k]) => k !== "idle").map(([k, c]) => (
        <li key={k}><span className="swatch" style={{ background: c }} />{k.replace("_", " ")}</li>
      ))}
    </ul>
  );
}
