import { Environment, Lightformer, OrbitControls } from "@react-three/drei";
import { Canvas, advance, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { flushSync } from "react-dom";
import { useStore } from "../app/state";
import { STATE_COLORS, Section, num, pct } from "../components/common";
import { Replay, type ReplayState, type Row, bufferCounts, serverStatus } from "../replay/engine";
import { handlerPose, partPositions, slot } from "../replay/placement";
import { Building, Conveyor, FloorMarks, HandlerVehicle, Label3D, MachineBody, MachineMotion, Rack, Stand, StackLight, Totes, lightSpot } from "../three/equipment";
import { Effects } from "../three/effects";
import { machineKind } from "../three/kinds";
import { createRun, fetchTraceChunk, getJson } from "../services/api";
import { fetchOptionProject } from "../services/scenarios";
import type { Factory, Project, RunDoc } from "../types";

const CURRENT = "CURRENT"; // the project in the store: a built line or an edited demo
const SCENARIOS = ["A_CURRENT_100", "B_GROWTH_110", "B_GROWTH_120", "C_S5_OUTAGE_100"];
// Handler dispatching study lines (W3a): the option is the rule the handler follows, and the shift shown is a settled one.
const DISPATCH: Record<string, string> = {
  "DISPATCH:demo_all_handler": "Handler study: demo line, one handler on every gap",
  "DISPATCH:template_five_gaps": "Handler study: 8-station line, handler on five gaps",
};
const DISPATCH_RULES = ["nearest", "learned", "fcfs"];
const RULE_NAMES: Record<string, string> = { fcfs: "First come, first served", nearest: "Nearest pickup first", learned: "Learned policy" };
const post = <T,>(path: string, body: unknown) => getJson<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const STATUS_COLORS: Record<string, string> = { DOWN: "#e03131", RECOVERED: "#1971c2" };

export interface Loaded { run: RunDoc; replay: Replay; scenarioId: string; option: string }

export async function loadRun(scenarioId: string, option: string, seed: number, rep: number, current: Project | null): Promise<Loaded> {
  let project: Project | null = null;
  if (scenarioId in DISPATCH) {
    // nothing to fetch: the server builds the study line
  } else if (scenarioId === CURRENT) {
    if (!current) throw new Error("no current line; build one first");
    project = current;
  } else {
    const group = scenarioId.startsWith("C") ? (["R30", "R60", "R90", "K6"].includes(option) ? "immediate" : "preventive") : "candidates";
    project = (await fetchOptionProject(scenarioId, group)).project;
  }
  const run = project
    ? await createRun({ project, scenario: option === "A0" ? "baseline" : option, seed, replication: rep })
    : await post<RunDoc>("/api/line/dispatch/replay", { case: scenarioId.split(":")[1], policy: option, seed, replication: rep });
  const rows: Row[] = [];
  let off: number | null = 0;
  while (off !== null) {
    const c = await fetchTraceChunk(run.run_id, off, 20000);
    rows.push(...(c.events as Row[]));
    off = c.next_offset;
  }
  const cal = run.factory.calendar;
  const replay = new Replay(rows, { warmup: cal.warmup_min, cutoff: cal.warmup_min + cal.scheduled_min, homeNode: run.factory.transport.handler.home_node });
  return { run, replay, scenarioId, option };
}

function CameraRig({ view, f, lines = 1, wide = false }: { view: "orbit" | "top"; f: Factory; lines?: number; wide?: boolean }) {
  const { camera, size, controls, scene } = useThree();
  const aspect = size.width / Math.max(size.height, 1);
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__ff3d = { camera, controls, scene }; // development only: lets a test script place the camera
  useEffect(() => {
    // With a second line shown in front of the first, frame both: back the camera off along its viewing direction
    // until every corner of the line's box (floor plan plus label height) is inside the picture.
    const depth = f.layout.depth_m * lines + GAP * (lines - 1), w = f.layout.width_m;
    const cx = w / 2, cz = depth / 2;
    const el = view === "top" ? Math.PI / 2 - 0.001 : lines > 1 ? 0.5 : 0.46, az = view === "top" ? 0 : -0.36;
    const dir = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? w + 2.6 : -2.8, i & 2 ? 3.4 : 0, i & 4 ? depth + 0.5 : -3));
    const cam = camera as THREE.PerspectiveCamera;
    // The picture is shifted a little to the right so the counters at the top left cover less of the line.
    cam.aspect = aspect; cam.setViewOffset(size.width, size.height, (wide ? 0 : -0.09) * size.width, 0, size.width, size.height); cam.updateProjectionMatrix();
    for (let dist = 6; dist < 300; dist *= 1.04) {
      cam.position.set(cx + dir.x * dist, 0.8 + dir.y * dist, cz + dir.z * dist);
      cam.lookAt(cx, 0.8, cz); cam.updateMatrixWorld();
      if (corners.every((c) => { const p = c.clone().project(cam); return p.x > (wide ? -0.97 : -0.8) && p.x < 0.97 && p.y > -0.97 && p.y < (wide ? 0.8 : 0.97); })) break;
    }
    const oc = controls as unknown as { target: THREE.Vector3; update: () => void } | null;
    if (oc?.target) { oc.target.set(cx, 0.8, cz); oc.update(); }
  }, [view, f, camera, lines, aspect, controls, size.width, size.height, wide]);
  return null;
}

/** Light for the hall: a soft overhead environment made of light panels (no image file), a low sky fill and one
 * shadow-casting key light sized to the floor. */
function Lights({ w, d }: { w: number; d: number }) {
  const span = Math.max(w, d) / 2 + 8;
  return (
    <>
      <color attach="background" args={["#14171b"]} />
      <fog attach="fog" args={["#14171b", 70, 190]} />
      <hemisphereLight args={["#f3f7ff", "#3a3d42", 0.3]} />
      <directionalLight position={[w / 2 - span * 0.55, span * 1.5, d / 2 + span * 0.7]} intensity={3.4} color="#fff3e0" castShadow
        shadow-mapSize={[4096, 4096]} shadow-bias={-0.0003} shadow-normalBias={0.04} shadow-radius={5}
        shadow-camera-left={-span} shadow-camera-right={span} shadow-camera-top={span} shadow-camera-bottom={-span} shadow-camera-near={1} shadow-camera-far={span * 5}
      >
        <object3D attach="target" position={[span * 0.55, -span * 1.5, -span * 0.7]} />
      </directionalLight>
      <Environment resolution={256} frames={1} environmentIntensity={0.55}>
        <color attach="background" args={["#23272d"]} />
        {[-2, -1, 0, 1, 2].flatMap((i) => [-1, 0, 1].map((k) => (
          <Lightformer key={`${i}${k}`} form="rect" intensity={5} color="#fff8ee" position={[i * 7, 9, k * 7]} rotation={[Math.PI / 2, 0, 0]} scale={[4, 1.2, 1]} />
        )))}
        <Lightformer form="rect" intensity={1.6} color="#cfe6ff" position={[0, 4, -16]} scale={[40, 4, 1]} />
        <Lightformer form="rect" intensity={0.7} color="#ffffff" position={[-18, 4, 0]} rotation={[0, Math.PI / 2, 0]} scale={[30, 6, 1]} />
        <Lightformer form="rect" intensity={0.7} color="#ffffff" position={[18, 4, 0]} rotation={[0, -Math.PI / 2, 0]} scale={[30, 6, 1]} />
      </Environment>
    </>
  );
}

const GAP = 4; // metres of floor between the two lines of an A/B view
const labelColor = (status: string) => STATUS_COLORS[status] ?? STATE_COLORS[status.toLowerCase()] ?? "#adb5bd";

export function Scene({ f, s, t, clock, offsetZ = 0, onPick, power = true }: { f: Factory; s: ReplayState; t: number; clock: number; offsetZ?: number; onPick: (st: string) => void; power?: boolean }) {
  const parts = useMemo(() => partPositions(f, s, t), [f, s, t]);
  const pose = handlerPose(f, s, t);
  return (
    <group position={[0, 0, offsetZ]}>
      <FloorMarks aisles={f.layout.aisles} keepOut={f.layout.keep_out} />
      {f.stations.map((st) => {
        const kind = machineKind(st.process, st.name);
        const node = f.layout.nodes.find((n) => n.id === st.node);
        const long = st.footprint.w >= st.footprint.d;
        const w = long ? st.footprint.w / st.servers : st.footprint.w, d = long ? st.footprint.d : st.footprint.d / st.servers;
        // The front of a machine (operator side) faces the aisle node it is served from.
        const rot = node && node.y < st.footprint.y ? Math.PI : 0;
        return Array.from({ length: st.servers }, (_, k) => {
          const sid = `${st.id}.${k + 1}`;
          const status = power ? serverStatus(s, sid) : "OFF"; // OFF: stack lights dark (film opener)
          const p = slot(st.footprint, k, st.servers, 0);
          return (
            <group key={sid} position={p}>
              <group rotation={[0, rot, 0]} onClick={(e) => { e.stopPropagation(); onPick(st.id); }}>
                <MachineBody kind={kind} w={w} d={d} />
                <MachineMotion kind={kind} w={w} d={d} busy={status === "BUSY"} clock={clock} />
                <StackLight status={status} p={lightSpot(kind, w, d)} />
              </group>
              <Label3D title={k === 0 ? `${st.id} ${st.name}`.slice(0, 26) : st.id} text={`${sid} ${status.replace("_", " ")}`} color={labelColor(status)} p={[0, 3.35, 0]} />
            </group>
          );
        });
      })}
      {f.buffers.map((b) => (b.kind === "conveyor" ? <Conveyor key={b.id} r={b.footprint} /> : b.kind === "rack" ? <Rack key={b.id} b={b} /> : <Stand key={b.id} r={b.footprint} />))}
      <HandlerVehicle p={pose.pos} heading={pose.heading} fork={pose.fork} moving={!!s.handlerMove} clock={clock} />
      <Totes parts={parts} />
    </group>
  );
}

function Overlay({ L, s, t }: { L: Loaded; s: ReplayState; t: number }) {
  const f = L.run.factory, cal = f.calendar;
  const shiftMin = t - cal.warmup_min;
  const elapsed = Math.min(Math.max(shiftMin, 0), cal.scheduled_min);
  const forecast = elapsed > 30 ? (s.finishedInShift / elapsed) * cal.scheduled_min : null;
  const counts = bufferCounts(s);
  const servers = f.stations.flatMap((st) => Array.from({ length: st.servers }, (_, k) => `${st.id}.${k + 1}`));
  return (
    <div className="overlay3d">
      {L.option in RULE_NAMES && <div data-testid="rule-name"><b>{RULE_NAMES[L.option]}</b></div>}
      <div className="muted small">{L.scenarioId} / option {L.option} / run {L.run.run_id} / seed {L.run.seed} rep {L.run.replication}</div>
      <div>Sim minute {num(t, 1)} (shift minute {num(shiftMin, 1)}{shiftMin < 0 ? ", warm-up" : shiftMin > cal.scheduled_min ? ", after cutoff" : ""})</div>
      <div data-testid="completed">Completed in shift: <b>{s.finishedInShift}</b> / demand {f.demand_units_per_shift}{s.finishedAfterCutoff ? ` (+${s.finishedAfterCutoff} late, after cutoff)` : ""}</div>
      <div>Projected shift output (forecast, linear): {forecast == null ? "n/a" : num(forecast, 0)}</div>
      <div className="small sr-only" data-testid="server-states">{servers.map((sid) => <span key={sid} className="chip">{sid}: {serverStatus(s, sid)}</span>)}</div>
      <div className="small">{f.buffers.map((b) => <span key={b.id} className="chip">{b.id} {counts[b.id] ?? 0}/{b.capacity}</span>)} handler: {s.handlerState}</div>
    </div>
  );
}

export default function Factory3D() {
  const store = useStore();
  const [scenarioId, setScenarioId] = useState(store.isDemo ? "C_S5_OUTAGE_100" : CURRENT);
  const [option, setOption] = useState("A0");
  const [optionB, setOptionB] = useState("");
  const [seed, setSeed] = useState(42);
  const [rep, setRep] = useState(0);
  const [A, setA] = useState<Loaded | null>(null);
  const [B, setB] = useState<Loaded | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(10);
  const [view, setView] = useState<"orbit" | "top">("orbit");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [options, setOptions] = useState<string[]>(["A0"]);
  const token = useRef(0);
  const viewer = useRef<HTMLDivElement>(null);
  const [rec, setRec] = useState<string | null>(null);
  const [spin, setSpin] = useState(false);
  const [recording, setRecording] = useState(false);

  // Records the measured shift frame by frame: each frame sets the replay time, waits for the 3D view to draw,
  // adds the counters and sends the picture to the server, which joins the frames into a video. Stepping by
  // frame (not by the clock) gives the same video whether or not the window is in view.
  const record = async () => {
    if (!A) return;
    const W = 1920, H = 1080;
    const out = document.createElement("canvas");
    out.width = W; out.height = H;
    const ctx = out.getContext("2d")!;
    const cal = A.run.factory.calendar, fps = 30, dt = speed / fps;
    const frames = Math.ceil(cal.scheduled_min / dt) + 1;
    const name = `factory3d-${A.scenarioId.replace(/[^A-Za-z0-9]+/g, "_")}-${A.option}${B ? `-vs-${B.option}` : ""}-seed${A.run.seed}-rep${A.run.replication}`;
    setPlaying(false);
    // While recording, the view is drawn at exactly 1920 x 1080 and only when a frame is asked for.
    flushSync(() => { setRecording(true); setRec("recording: preparing the 1920 x 1080 view"); });
    try {
      let gl = viewer.current?.querySelector("canvas") ?? null;
      for (let k = 0; k < 100 && !(gl && gl.width === W && gl.height === H); k++) {
        await new Promise((r) => setTimeout(r, 50));
        gl = viewer.current?.querySelector("canvas") ?? null;
      }
      if (!gl) throw new Error("the 3D view is not ready");
      for (let i = 0; i < frames; i++) {
        const now = Math.min(cal.warmup_min + cal.scheduled_min, cal.warmup_min + i * dt);
        flushSync(() => { setT(now); if (i % 30 === 0) setRec(`recording frame ${i + 1} of ${frames}`); });
        advance(performance.now());  // draw the 3D view now, without waiting for the next animation frame
        ctx.fillStyle = "#14171b"; ctx.fillRect(0, 0, W, H);
        ctx.drawImage(gl, 0, 0, W, H);
        const boxes = [...(viewer.current?.querySelectorAll(".overlay3d") ?? [])] as HTMLElement[];
        ctx.textBaseline = "top";
        boxes.forEach((box, k) => {
          const rule = box.querySelector("[data-testid=rule-name]")?.textContent ?? `${A.scenarioId} ${k === 0 ? A.option : B?.option ?? ""}`;
          const count = box.querySelector("[data-testid=completed]")?.textContent ?? "";
          const y = 20 + k * 92;
          ctx.fillStyle = "rgba(255,255,255,0.9)"; ctx.beginPath(); ctx.roundRect(20, y, 760, 80, 10); ctx.fill();
          ctx.fillStyle = "#1d2329"; ctx.font = "bold 29px sans-serif";
          ctx.fillText(`${boxes.length > 1 ? (k === 0 ? "Far line: " : "Near line: ") : ""}${rule}`, 36, y + 9);
          ctx.font = "26px sans-serif"; ctx.fillText(count, 36, y + 44);
        });
        ctx.fillStyle = "rgba(255,255,255,0.9)"; ctx.beginPath(); ctx.roundRect(W - 440, 20, 420, 44, 10); ctx.fill();
        ctx.fillStyle = "#1d2329"; ctx.font = "26px sans-serif";
        ctx.fillText(`Shift minute ${(now - cal.warmup_min).toFixed(0)} of ${cal.scheduled_min.toFixed(0)}`, W - 424, 29);
        ctx.fillStyle = "rgba(20,23,27,0.7)"; ctx.beginPath(); ctx.roundRect(20, H - 56, 1060, 38, 8); ctx.fill();
        ctx.fillStyle = "#e9ecef"; ctx.font = "20px sans-serif";
        ctx.fillText("Replay of a stored SimPy run (synthetic line). Stack lights: green busy, amber starved, blue blocked, red failed.", 32, H - 47);
        // Encoded on the spot (toDataURL), not through toBlob: a browser delays toBlob's callback when its window is not in front.
        const b64 = atob(out.toDataURL("image/jpeg", 0.92).split(",")[1]);
        const bytes = new Uint8Array(b64.length);
        for (let k = 0; k < b64.length; k++) bytes[k] = b64.charCodeAt(k);
        const blob = new Blob([bytes], { type: "image/jpeg" });
        // A frame that fails to upload (a dropped local connection) is sent again, up to five times.
        for (let attempt = 1; ; attempt++) {
          const up = await fetch(`/api/media/frame?name=${encodeURIComponent(name)}&index=${i}`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob }).catch(() => null);
          if (up?.ok) break;
          if (attempt === 5) throw new Error(`frame ${i} was not saved (${up?.status ?? "no connection"})`);
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      const r = await fetch(`/api/media/video?name=${encodeURIComponent(name)}&fps=${fps}`, { method: "POST" });
      const j = await r.json();
      setRec(r.ok ? `saved ${j.path} (${frames} frames, ${(frames / fps).toFixed(0)} s, ${W} x ${H})` : `not saved: ${JSON.stringify(j.detail)}`);
    } catch (e) { setRec(`not saved: ${(e as Error).message}`); } finally { setRecording(false); }
  };

  useEffect(() => {
    if (scenarioId in DISPATCH) { setOptions(DISPATCH_RULES); return; }
    if (scenarioId === CURRENT) {
      setOptions(store.project ? store.project.actions.map((a) => a.id) : ["A0"]);
      return;
    }
    const groups = scenarioId.startsWith("C") ? ["immediate", "preventive"] : ["candidates"];
    Promise.all(groups.map((g) => fetchOptionProject(scenarioId, g)))
      .then((ps) => setOptions([...new Set(ps.flatMap((p) => p.project.actions.map((a) => a.id)))]))
      .catch((e) => setErr((e as Error).message));
  }, [scenarioId, store.project]);

  const run = async () => {
    const my = ++token.current; // a newer request cancels the older one
    setBusy(true); setErr(null); setPlaying(false);
    try {
      const a = await loadRun(scenarioId, option, seed, rep, store.project);
      const b = optionB ? await loadRun(scenarioId, optionB, seed, rep, store.project) : null;
      if (my !== token.current) return;
      setA(a); setB(b); setT(a.run.factory.calendar.warmup_min);
    } catch (e) { if (my === token.current) setErr((e as Error).message); } finally { if (my === token.current) setBusy(false); }
  };

  // A shift picked in the results view: load that replication of the current line, then clear the request.
  const request = store.replayRequest;
  useEffect(() => {
    if (!request || !store.project) return;
    const my = ++token.current;
    setScenarioId(CURRENT); setOption("A0"); setOptionB(""); setSeed(request.seed); setRep(request.replication);
    setBusy(true); setErr(null); setPlaying(false);
    loadRun(CURRENT, "A0", request.seed, request.replication, store.project)
      .then((a) => { if (my === token.current) { setA(a); setB(null); setT(a.run.factory.calendar.warmup_min); } },
        (e: Error) => { if (my === token.current) setErr(e.message); })
      .finally(() => { if (my === token.current) setBusy(false); });
    store.setReplayRequest(null);
  }, [request]);

  useEffect(() => {
    if (!playing || !A) return;
    let raf = 0, last = performance.now();
    const end = Math.max(A.replay.endTime, B?.replay.endTime ?? 0);
    const step = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      setT((x) => { const nx = Math.min(end, x + dt * speed); if (nx >= end) setPlaying(false); return nx; });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, A, B]);

  const sA = useMemo(() => A?.replay.stateAt(t) ?? null, [A, t]);
  const sB = useMemo(() => B?.replay.stateAt(t) ?? null, [B, t]);
  const f = A?.run.factory;
  const depthAll = f ? f.layout.depth_m * (B ? 2 : 1) + (B ? GAP : 0) : 0;
  const kStation = A && picked ? A.run.kpis.stations.find((x) => x.station_id === picked) : null;

  return (
    <div className="page">
      <Section title="Digital Factory (3D): replay of the stored SimPy trace" aside={<span className="muted small">the browser only replays source events; it computes no production</span>}>
        <div className="controls">
          <label className="field"><span>Scenario</span><select value={scenarioId} onChange={(e) => { const d = e.target.value in DISPATCH; setScenarioId(e.target.value); setOption(d ? "nearest" : "A0"); setOptionB(d ? "learned" : ""); }}>
            <option value={CURRENT}>Current line ({store.project?.factory.stations.length ?? 0} stations)</option>
            {SCENARIOS.map((s) => <option key={s}>{s}</option>)}
            {Object.entries(DISPATCH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="field"><span>Option (A side)</span><select value={option} onChange={(e) => setOption(e.target.value)}>{options.map((o) => <option key={o}>{o}</option>)}</select></label>
          <label className="field"><span>Compare with (B side)</span><select value={optionB} onChange={(e) => setOptionB(e.target.value)}>
            <option value="">none</option>{options.map((o) => <option key={o}>{o}</option>)}</select></label>
          <label className="field"><span>Seed</span><input type="number" value={seed} onChange={(e) => setSeed(parseInt(e.target.value, 10) || 0)} /></label>
          <label className="field"><span>Replication</span><input type="number" value={rep} min={0} onChange={(e) => setRep(parseInt(e.target.value, 10) || 0)} /></label>
          <button onClick={run} disabled={busy}>{busy ? "Simulating…" : "Run"}</button>
        </div>
        {err && <p role="alert" className="error">{err}</p>}
        {A && (
          <div className="controls">
            <button onClick={() => setPlaying((p) => !p)}>{playing ? "Pause" : "Play"}</button>
            <button onClick={() => { setPlaying(false); setT(0); }}>Restart</button>
            <label className="field"><span>Speed (sim min/s)</span><select value={speed} onChange={(e) => setSpeed(parseFloat(e.target.value))}>{[1, 5, 10, 30, 60].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
            <label className="field grow"><span>Time {num(t, 1)} min</span>
              <input type="range" aria-label="replay time" min={0} max={Math.max(A.replay.endTime, B?.replay.endTime ?? 0)} step={0.1} value={t}
                onChange={(e) => { setPlaying(false); setT(parseFloat(e.target.value)); }} /></label>
            <button onClick={() => setView(view === "orbit" ? "top" : "orbit")}>{view === "orbit" ? "Top-down plan" : "Orbit view"}</button>
            {view === "orbit" && <button onClick={() => setSpin((x) => !x)} aria-pressed={spin}>{spin ? "Stop orbit" : "Slow orbit"}</button>}
            <button onClick={record} disabled={!!rec && rec.startsWith("recording")} title="Records the measured shift from its start at the chosen speed, with the counters and station labels, as a 1920 x 1080 MP4 under user_data/recordings">
              Record video</button>
            {rec && <span className="muted small" data-testid="recording-status">{rec}</span>}
          </div>
        )}
      </Section>
      {A && f && sA && (
        <div className={`viewer3d${recording ? " recording" : ""}`} ref={viewer}>
          <Canvas shadows dpr={recording ? 1 : [1, 1.5]} frameloop={recording ? "never" : "always"} camera={{ fov: 40, near: 0.5, far: 400, position: [0, 18, 20] }}
            style={recording ? { width: 1920, height: 1080 } : { height: 680 }} gl={{ preserveDrawingBuffer: true, antialias: true }}>
            <Lights w={f.layout.width_m} d={depthAll} />
            <CameraRig view={view} f={f} lines={B ? 2 : 1} wide={recording} />
            <Building w={f.layout.width_m} d={depthAll} />
            <Scene f={f} s={sA} t={t} clock={t / speed} onPick={setPicked} />
            {B && sB && <Scene f={B.run.factory} s={sB} t={t} clock={t / speed} offsetZ={f.layout.depth_m + GAP} onPick={setPicked} />}
            <Effects />
            <OrbitControls makeDefault target={[f.layout.width_m / 2, 0.8, depthAll / 2]} enableRotate={view === "orbit"} maxPolarAngle={Math.PI / 2 - 0.06}
              minDistance={4} maxDistance={140} autoRotate={spin && view === "orbit"} autoRotateSpeed={recording ? -0.35 : -0.5} />
          </Canvas>
          <div className="overlays">
            <Overlay L={A} s={sA} t={t} />
            {B && sB && <Overlay L={B} s={sB} t={t} />}
          </div>
        </div>
      )}
      {kStation && (
        <Section title={`Station ${kStation.station_id}: ${kStation.name}`}>
          <p>State fractions in this run's shift window: {Object.entries(kStation.state_fractions).map(([k, v]) => `${k} ${pct(v as number)}`).join(", ")}.
            Utilization {pct(kStation.utilization)}; {kStation.failures} failures; servers {kStation.servers}; mean cycle {num(kStation.mean_cycle_min, 2)} min.</p>
          <p className="muted small">For the economic impact of changing this station, see the option table in Scenarios A/B/C.</p>
        </Section>
      )}
      <p className="muted small">Stack light on each machine: green busy, amber starved, blue blocked or waiting for the handler, red failed or in repair. The label shows the exact state.
        Machines, operators, the lift truck and the pallets are drawings chosen from each station's process type; only the totes, the states and the handler's trips come from the trace.</p>
      <p className="muted small">Isaac Sim: not started (no compatible GPU; decision D1). This view needs no NVIDIA GPU, and no plant throughput here comes from Isaac Sim.</p>
    </div>
  );
}
