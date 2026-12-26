import type { Action, CompareAction, Comparison, Factory, Job, Project } from "../types";
import { getJson } from "./api";

export interface Stream {
  complete: number;
  incomplete: number;
  lead_min: number | null;
  breakdown?: {processing: number; stopped: number; transfer: number; waiting: number};
  stations: { id: string; operation_min: number | null; handoff_before_min: number | null;
    uptime?: number; inventory_before?: number; inventory_max?: number }[];
}
export type RecordedStream = Stream & { duplicates: number; work_orders: number };
export type ReviewRow = CompareAction & { stream: Stream };
export type LayoutReview = Omit<Comparison, "actions"> & { actions: ReviewRow[]; project_hash: string };

function send<T>(path: string, body: unknown) {
  return getJson<T>("/api/layout/" + path, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
  });
}
export const previewLayout = (project: Project, proposal: Action, reference_factory?: Factory) =>
  send<Factory>("preview", {project, proposal, reference_factory});
export const reviewLayout = (project: Project, proposal: Action, seed: number) =>
  send<Job<LayoutReview>>("review", {project, proposal, seed, reps: 30});
export const readStream = (project: Project, seed: number) => send<Stream>("stream", {project, seed});
export const readOperations = (project: Project, csv_text: string) =>
  send<RecordedStream>("operations", {project, csv_text});
