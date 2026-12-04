import type { Handoffs } from "./api";

export interface PartOutcome {
  partId: string;
  arrival: number;
  status: "shipped" | "rejected" | "in cell";
  minute: number | null;
}

interface CellResult {
  plan: string;
  constraints: string[];
  shipped: number;
  rejected: number;
  remaining: number;
  ledger: PartOutcome[];
}

export interface CellComparison {
  pilot: string;
  baseline: CellResult;
  trial: CellResult;
}

export function compareHandoffs(frame: HTMLIFrameElement | null, feed: Handoffs): CellComparison {
  const cell = frame?.contentWindow as (Window & {
    compareFactoryFlowHandoffs?: (feed: Handoffs) => CellComparison;
  }) | null;
  if (!cell?.compareFactoryFlowHandoffs) throw Error("Bay 04 is still loading. Try again when its study opens.");
  return cell.compareFactoryFlowHandoffs(feed);
}

export function disposition(row: PartOutcome) {
  return row.minute === null ? "In cell at cutoff" : `${row.status} at ${row.minute.toFixed(2)} min`;
}
