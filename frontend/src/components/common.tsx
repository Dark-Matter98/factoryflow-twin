import { Component, type ErrorInfo, type ReactNode } from "react";
import type { CI } from "../types";

export const usd = (x: number | null | undefined) =>
  x == null || Number.isNaN(x) ? "n/a" : `${x < 0 ? "-" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`;
export const pct = (x: number | null | undefined, d = 0) => (x == null ? "n/a" : `${(x * 100).toFixed(d)}%`);
export const num = (x: number | null | undefined, d = 1) => (x == null || Number.isNaN(x) ? "n/a" : x.toFixed(d));
export const ci = (c: CI | undefined, d = 1, sign = false) => {
  if (!c) return "n/a";
  const f = (v: number) => (sign && v > 0 ? "+" : "") + v.toFixed(d);
  return c.lo == null || c.hi == null ? f(c.mean) : `${f(c.mean)} (${f(c.lo)} to ${f(c.hi)})`;
};

export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "warn" | "bad" }) {
  return (
    <div className={`kpi ${tone ?? ""}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function SyntheticBadge() {
  return <span className="badge synthetic" title="All inputs are illustrative assumptions; all results are simulated">Synthetic demonstration data</span>;
}

export function JobLine({ name, state }: { name: string; state: { busy: boolean; error: string | null; job: { status: string; progress: string } | null } }) {
  if (state.error) return <p role="alert" className="error">{name} failed: {state.error}</p>;
  if (state.busy) return <p className="muted" aria-live="polite">Running {name}… {state.job?.progress}</p>;
  if (state.job?.progress === "cached") return <p className="muted">{name}: stored result for this exact project and settings.</p>;
  return null;
}

export class ErrorBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message };
  }
  componentDidCatch(e: Error, info: ErrorInfo) {
    console.error(e, info.componentStack);
  }
  render() {
    if (this.state.error) return this.props.fallback ?? <p role="alert" className="error">This view failed: {this.state.error}</p>;
    return this.props.children;
  }
}

export function NumberField({ label, value, onChange, step = 1, min, max, suffix }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="field-input">
        <input type="number" value={Number.isFinite(value) ? value : ""} step={step} min={min} max={max}
          onChange={(e) => { const v = parseFloat(e.target.value); if (!Number.isNaN(v)) onChange(v); }} />
        {suffix && <span className="suffix">{suffix}</span>}
      </span>
    </label>
  );
}

export const STATE_COLORS: Record<string, string> = {
  busy: "#2f9e44", blocked: "#e8590c", transfer_wait: "#f59f00", starved: "#868e96", failed: "#c92a2a", repairing: "#7048e8", idle: "#ced4da",
};
