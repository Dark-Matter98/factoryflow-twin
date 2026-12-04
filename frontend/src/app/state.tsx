import { type Dispatch, type ReactNode, type SetStateAction, createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import * as api from "../services/api";
import type { LineSpec } from "../services/line";
import type { Analysis, Comparison, Diagnosis, Job, Project, RunDoc } from "../types";

export type Mode = "quick" | "detailed";
export const DEFAULT_SEED = 42;

/** The line builder's draft; kept here so it survives switching tabs. */
export interface LineDraft { spec: LineSpec; templateId: string; simulated: { key: string; project: Project } | null }

export interface ReplayRequest { seed: number; replication: number }

interface JobState<T> { job: Job<T> | null; error: string | null; busy: boolean }
const idle = { job: null, error: null, busy: false };

interface Store {
  project: Project | null;
  isDemo: boolean;
  setProject: (p: Project, isDemo?: boolean) => void;
  resetDemo: () => Promise<void>;
  seed: number;
  setSeed: (s: number) => void;
  mode: Mode;
  setMode: (m: Mode) => void;
  serviceThreshold: number | null;
  setServiceThreshold: (v: number | null) => void;
  baseline: RunDoc | null;
  baselineError: string | null;
  diagnosis: JobState<Diagnosis>;
  comparison: JobState<Comparison>;
  analysis: JobState<Analysis>;
  runAll: () => void;
  /** Make `p` the current project and run its replay shift plus the replicated diagnosis. */
  simulate: (p: Project, reps?: number) => void;
  getRun: (scenario: string) => Promise<RunDoc>;
  /** Re-run the replay shift and the replicated diagnosis of the current line with another seed. */
  rerun: (seed: number, reps?: number) => void;
  /** One simulated shift (replication) of the current line at the current seed. */
  getShift: (replication: number) => Promise<RunDoc>;
  /** A shift the user asked to open in the 3D view; the 3D page loads it and clears the request. */
  replayRequest: ReplayRequest | null;
  setReplayRequest: (r: ReplayRequest | null) => void;
  lineDraft: LineDraft | null;
  setLineDraft: Dispatch<SetStateAction<LineDraft | null>>;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside provider");
  return s;
}

function useJobRunner<T>() {
  const [state, setState] = useState<JobState<T>>(idle);
  const token = useRef(0);
  const run = useCallback(async (submit: () => Promise<Job<T>>) => {
    const my = ++token.current;
    setState({ job: null, error: null, busy: true });
    try {
      const first = await submit();
      const done = await api.waitJob(first, (j) => my === token.current && setState({ job: j, error: null, busy: true }));
      if (my === token.current) setState({ job: done, error: null, busy: false });
    } catch (e) {
      if (my === token.current) setState({ job: null, error: (e as Error).message, busy: false });
    }
  }, []);
  const reset = useCallback(() => { token.current++; setState(idle); }, []);
  return [state, run, reset] as const;
}

export function StoreProvider({ children, active = true }: { children: ReactNode; active?:boolean }) {
  const [project, setProjectState] = useState<Project | null>(null);
  const [isDemo, setIsDemo] = useState(true);
  const [seed, setSeed] = useState(DEFAULT_SEED);
  const [mode, setMode] = useState<Mode>("detailed");
  const [serviceThreshold, setServiceThreshold] = useState<number | null>(null);
  const [baseline, setBaseline] = useState<RunDoc | null>(null);
  const [baselineError, setBaselineError] = useState<string | null>(null);
  const [diagnosis, runDiag] = useJobRunner<Diagnosis>();
  const [comparison, runCmp, resetCmp] = useJobRunner<Comparison>();
  const [analysis, runAna, resetAna] = useJobRunner<Analysis>();
  const [lineDraft, setLineDraft] = useState<LineDraft | null>(null);
  const [replayRequest, setReplayRequest] = useState<ReplayRequest | null>(null);

  // The unmodified demo is sent by name, so the server can use the stored results for it.
  const ref = useCallback((): api.ProjectRef => (isDemo ? { project_name: "demo" } : { project: project! }), [isDemo, project]);

  const runAll = useCallback(() => {
    if (!project) return;
    const r = ref();
    setBaselineError(null);
    api.createRun({ ...r, scenario: "baseline", seed }).then(setBaseline, (e: Error) => setBaselineError(e.message));
    const reps = mode === "quick" ? 10 : 30;
    runDiag(() => api.submitDiagnose({ ...r, seed, reps }));
    runCmp(() => api.submitCompare({ ...r, seed, reps }));
    runAna(() => api.submitAnalysis({ ...r, seed, mode, service_threshold: serviceThreshold }));
  }, [project, ref, seed, mode, serviceThreshold, runDiag, runCmp, runAna]);

  const getRun = useCallback((scenario: string) => api.createRun({ ...ref(), scenario, seed }), [ref, seed]);

  const rerun = useCallback((newSeed: number, reps = 30) => {
    if (!project) return;
    const r = ref();
    setSeed(newSeed);
    setBaselineError(null);
    api.createRun({ ...r, scenario: "baseline", seed: newSeed }).then(setBaseline, (e: Error) => setBaselineError(e.message));
    runDiag(() => api.submitDiagnose({ ...r, seed: newSeed, reps }));
  }, [project, ref, runDiag]);

  const getShift = useCallback((replication: number) => api.createRun({ ...ref(), scenario: "baseline", seed, replication }), [ref, seed]);

  const setProject = useCallback((p: Project, demo = false) => {
    setProjectState(p);
    setIsDemo(demo);
  }, []);

  // A built line: the comparison and decision analysis of the previous project no longer apply, and
  // run only when asked (Scenario Lab), so a quick Simulate never waits behind a long analysis.
  const simulate = useCallback((p: Project, reps = 30) => {
    setProject(p, false);
    resetCmp();
    resetAna();
    setBaseline(null);
    setBaselineError(null);
    // A newly built line starts from the reproducible default seed; "New seed" moves it from there.
    setSeed(DEFAULT_SEED);
    api.createRun({ project: p, scenario: "baseline", seed: DEFAULT_SEED }).then(setBaseline, (e: Error) => setBaselineError(e.message));
    runDiag(() => api.submitDiagnose({ project: p, seed: DEFAULT_SEED, reps }));
  }, [setProject, resetCmp, resetAna, runDiag]);
  const resetDemo = useCallback(async () => {
    setProject(await api.fetchProject("demo"), true);
  }, [setProject]);

  useEffect(() => {
    resetDemo().catch((e: Error) => setBaselineError(e.message));
  }, [resetDemo]);

  // Run once when the first project arrives.
  const started = useRef(false);
  useEffect(() => {
    if (active && project && !started.current) {
      started.current = true;
      runAll();
    }
  }, [active, project, runAll]);

  const value: Store = {
    project, isDemo, setProject, resetDemo, seed, setSeed, mode, setMode, serviceThreshold, setServiceThreshold,
    baseline, baselineError, diagnosis, comparison, analysis, runAll, simulate, getRun, lineDraft, setLineDraft,
    rerun, getShift, replayRequest, setReplayRequest,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
