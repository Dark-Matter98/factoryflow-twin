/** Factory equipment for the 3D view, built from shaped parts with physically based materials.
 * Everything here is drawing only: what moves, and when, comes from the replay state passed in. */
import { RoundedBox, useGLTF } from "@react-three/drei";
import { Component, type ReactNode, Suspense, memo, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { SURFACE_H, TOTE_H, rackDecks, rackScale } from "../replay/placement";
import type { Buffer, Rect } from "../types";
import { LABEL_LAYER } from "./effects";
import { type Lamp, type MachineKind, isManual, lampsFor } from "./kinds";

type V = [number, number, number];
const std = (color: string, roughness = 0.6, metalness = 0, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
const glow = (color: string, intensity = 2.5) => std(color, 0.4, 0, { emissive: new THREE.Color(color), emissiveIntensity: intensity });

function canvasTexture(size: number, draw: (c: CanvasRenderingContext2D, n: number) => void, repeat?: [number, number]) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const ctx = cv.getContext("2d");
  if (ctx) draw(ctx, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  if (repeat) { tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(...repeat); }
  return tex;
}
// Deterministic speckle so the floor looks the same in every recording.
function rng(seed: number) { let a = seed; return () => { a = (a * 1664525 + 1013904223) % 4294967296; return a / 4294967296; }; }

const meshAlpha = canvasTexture(128, (c, n) => {
  c.fillStyle = "#000"; c.fillRect(0, 0, n, n);
  c.strokeStyle = "#fff"; c.lineWidth = 5;
  for (let i = 0; i <= n; i += 16) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, n); c.moveTo(0, i); c.lineTo(n, i); c.stroke(); }
}, [10, 12]);

export const M = {
  white: std("#e6e9ec", 0.42, 0.15), dark: std("#2b3036", 0.5, 0.35), mid: std("#737b84", 0.5, 0.4),
  steel: std("#c3c8ce", 0.28, 0.95), steelDark: std("#565c63", 0.4, 0.85), alu: std("#d4d8dc", 0.35, 0.9),
  blue: std("#1d4f91", 0.4, 0.3), orange: std("#f26a12", 0.38, 0.25), yellow: std("#f4b912", 0.5, 0.1),
  rubber: std("#141618", 0.9, 0), top: std("#3c4249", 0.65, 0.05), wood: std("#b58d5a", 0.8, 0), card: std("#c69c6d", 0.85, 0),
  toteBlue: std("#1971c2", 0.45, 0.05), product: std("#aeb4bb", 0.35, 0.9),
  glass: new THREE.MeshPhysicalMaterial({ color: "#bfe3ff", roughness: 0.05, metalness: 0, transparent: true, opacity: 0.22, depthWrite: false }),
  mesh: std("#c9ced4", 0.5, 0.7, { alphaMap: meshAlpha, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide }),
  screen: glow("#59c2ff", 1.6), screenBusy: glow("#7dffa8", 2.2), lightStrip: glow("#fff4dd", 3), spark: glow("#bfe0ff", 12),
  beacon: glow("#ff9d00", 6), beaconOff: std("#7a4a00", 0.4),
  skin: std("#c9a488", 0.7), overall: std("#27405e", 0.8), vest: std("#d6ee2b", 0.6, 0, { emissive: new THREE.Color("#3a4400"), emissiveIntensity: 0.5 }),
  hat: std("#f6c915", 0.35), binRed: std("#c92a2a", 0.5), binYellow: std("#f08c00", 0.5), binGreen: std("#2b8a3e", 0.5),
  wall: std("#dfe3e6", 0.85, 0), wallBand: std("#4a525a", 0.8), column: std("#8a2f25", 0.55, 0.4), window: glow("#cfe8ff", 1.0),
  line: std("#f5c211", 0.6), lineWhite: std("#e9ecef", 0.6),
};
const LAMP_ON: Record<Lamp, THREE.Material> = { red: glow("#ff2b2b", 6), amber: glow("#ffb300", 6), green: glow("#22e055", 6), blue: glow("#2f8dff", 6) };
const LAMP_OFF: Record<Lamp, THREE.Material> = {
  red: std("#5a1616", 0.3), amber: std("#5c4307", 0.3), green: std("#134a22", 0.3), blue: std("#12305c", 0.3),
};
const LAMP_HEX: Record<Lamp, string> = { red: "#ff3b3b", amber: "#ffb300", green: "#2bff66", blue: "#4a9dff" };

const BOX = new THREE.BoxGeometry(1, 1, 1);
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 24);
const SPH = new THREE.SphereGeometry(0.5, 20, 14);
const DOME = new THREE.SphereGeometry(0.5, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);

function Bx({ s, p, m, r }: { s: V; p: V; m: THREE.Material; r?: V }) {
  return <mesh geometry={BOX} material={m} scale={s} position={p} rotation={r} castShadow receiveShadow />;
}
function Cy({ d, h, p, m, r }: { d: number; h: number; p: V; m: THREE.Material; r?: V }) {
  return <mesh geometry={CYL} material={m} scale={[d, h, d]} position={p} rotation={r} castShadow receiveShadow />;
}
function Rb({ s, p, m, rad = 0.04, r }: { s: V; p: V; m: THREE.Material; rad?: number; r?: V }) {
  return <RoundedBox args={s} radius={Math.min(rad, Math.min(...s) / 2.05)} smoothness={3} position={p} rotation={r} material={m} castShadow receiveShadow />;
}

const haloTex = canvasTexture(64, (c, n) => {
  const g = c.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.35, "rgba(255,255,255,0.35)"); g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g; c.fillRect(0, 0, n, n);
});
const HALO = Object.fromEntries((Object.keys(LAMP_HEX) as Lamp[]).map((k) => [k, new THREE.SpriteMaterial({
  map: haloTex, color: LAMP_HEX[k], blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.85,
})])) as Record<Lamp, THREE.SpriteMaterial>;

/** Signal tower on each machine. Lamp order from the top: red, amber, green, blue. */
export const StackLight = memo(function StackLight({ status, p }: { status: string; p: V }) {
  const lit = lampsFor(status);
  return (
    <group position={p}>
      <Cy d={0.035} h={0.3} p={[0, 0.15, 0]} m={M.steelDark} />
      {(["blue", "green", "amber", "red"] as Lamp[]).map((k, i) => (
        <group key={k} position={[0, 0.35 + i * 0.105, 0]}>
          <mesh geometry={CYL} material={lit.includes(k) ? LAMP_ON[k] : LAMP_OFF[k]} scale={[0.12, 0.1, 0.12]} />
          {lit.includes(k) && <sprite material={HALO[k]} scale={[0.45, 0.45, 1]} />}
        </group>
      ))}
      <Cy d={0.13} h={0.03} p={[0, 0.79, 0]} m={M.dark} />
    </group>
  );
});

const labelCache = new Map<string, THREE.SpriteMaterial>();
function labelMaterial(title: string, text: string, color: string) {
  const key = `${title}|${text}|${color}`;
  let m = labelCache.get(key);
  if (!m) {
    const cv = document.createElement("canvas");
    cv.width = 512; cv.height = 144;
    const c = cv.getContext("2d");
    if (c) {
      c.fillStyle = "rgba(255,255,255,0.94)"; c.beginPath(); c.roundRect(2, 2, 508, 140, 18); c.fill();
      c.fillStyle = color; c.beginPath(); c.roundRect(10, 62, 492, 72, 12); c.fill();
      c.textAlign = "center"; c.textBaseline = "middle";
      c.fillStyle = "#343a40"; c.font = "600 34px system-ui, sans-serif"; c.fillText(title, 256, 34, 480);
      const lum = new THREE.Color(color).getHSL({ h: 0, s: 0, l: 0 }).l;
      c.fillStyle = lum > 0.62 ? "#1d2329" : "#ffffff"; c.font = "700 46px system-ui, sans-serif"; c.fillText(text, 256, 100, 470);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    m = new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, sizeAttenuation: false, transparent: true, toneMapped: false });
    labelCache.set(key, m);
  }
  return m;
}
/** Station label drawn inside the 3D scene (so it is in recorded videos), at a fixed size on screen. */
export const Label3D = memo(function Label3D({ title, text, color, p }: { title: string; text: string; color: string; p: V }) {
  return <sprite ref={(o) => { o?.layers.set(LABEL_LAYER); }} material={labelMaterial(title, text, color)} position={p} scale={[0.118, 0.0332, 1]} renderOrder={20} />;
});

export const Operator = memo(function Operator({ p, rot = 0 }: { p: V; rot?: number }) {
  return (
    <group position={p} rotation={[0, rot, 0]}>
      <Cy d={0.14} h={0.82} p={[-0.1, 0.41, 0]} m={M.overall} /><Cy d={0.14} h={0.82} p={[0.1, 0.41, 0]} m={M.overall} />
      <Rb s={[0.4, 0.58, 0.24]} p={[0, 1.1, 0]} m={M.vest} rad={0.08} />
      <Bx s={[0.405, 0.05, 0.245]} p={[0, 1.02, 0]} m={M.steel} />
      <Cy d={0.1} h={0.52} p={[-0.25, 1.13, 0.13]} m={M.overall} r={[-0.75, 0, 0]} /><Cy d={0.1} h={0.52} p={[0.25, 1.13, 0.13]} m={M.overall} r={[-0.75, 0, 0]} />
      <mesh geometry={SPH} material={M.skin} scale={[0.21, 0.24, 0.22]} position={[0, 1.55, 0]} castShadow />
      <mesh geometry={DOME} material={M.hat} scale={[0.27, 0.2, 0.29]} position={[0, 1.6, 0]} castShadow />
      <Cy d={0.3} h={0.015} p={[0, 1.605, 0.05]} m={M.hat} />
    </group>
  );
});

function Bench({ W, D, kind }: { W: number; D: number; kind: MachineKind }) {
  const zb = -D * 0.27, bins = Math.max(2, Math.floor(W / 0.36));
  const cols = [M.binRed, M.toteBlue, M.binYellow, M.binGreen];
  return (
    <group>
      <Rb s={[W, 0.06, D * 0.56]} p={[0, SURFACE_H - 0.03, 0]} m={M.top} rad={0.02} />
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <Bx key={`${sx}${sz}`} s={[0.06, SURFACE_H - 0.06, 0.06]} p={[sx * (W / 2 - 0.06), (SURFACE_H - 0.06) / 2, sz * (D * 0.28 - 0.06)]} m={M.alu} />))}
      <Bx s={[W - 0.12, 0.03, D * 0.44]} p={[0, 0.22, 0]} m={M.mid} />
      {[-1, 1].map((sx) => <Bx key={sx} s={[0.05, 1.2, 0.05]} p={[sx * (W / 2 - 0.05), SURFACE_H + 0.6, zb]} m={M.alu} />)}
      <Bx s={[W - 0.1, 0.55, 0.02]} p={[0, SURFACE_H + 0.42, zb]} m={M.blue} />
      <Bx s={[W, 0.03, 0.3]} p={[0, SURFACE_H + 0.75, zb + 0.13]} m={M.alu} />
      <Bx s={[W, 0.05, 0.05]} p={[0, SURFACE_H + 1.2, zb]} m={M.alu} />
      <Bx s={[W * 0.8, 0.035, 0.12]} p={[0, SURFACE_H + 1.17, zb + 0.2]} m={M.white} /><Bx s={[W * 0.76, 0.012, 0.09]} p={[0, SURFACE_H + 1.148, zb + 0.2]} m={M.lightStrip} />
      {Array.from({ length: bins }, (_, i) => (
        <Rb key={i} s={[0.26, 0.14, 0.22]} p={[(i + 0.5) / bins * (W - 0.2) - (W - 0.2) / 2, SURFACE_H + 0.835, zb + 0.14]} m={cols[i % 4]} rad={0.02} />
      ))}
      {kind === "pack" && <>
        <Rb s={[0.42, 0.3, 0.32]} p={[-W * 0.32, 0.385, 0]} m={M.card} rad={0.01} /><Rb s={[0.36, 0.26, 0.3]} p={[W * 0.1, 0.365, 0.02]} m={M.card} rad={0.01} />
        <Rb s={[0.34, 0.24, 0.28]} p={[W * 0.36, SURFACE_H + 0.12, -D * 0.08]} m={M.card} rad={0.01} />
        <Cy d={0.12} h={0.05} p={[-W * 0.36, SURFACE_H + 0.025, D * 0.12]} m={M.binYellow} />
      </>}
      {kind === "kit" && <>
        <Rb s={[0.3, 0.16, 0.22]} p={[-W * 0.34, SURFACE_H + 0.08, -D * 0.1]} m={M.binGreen} rad={0.02} /><Rb s={[0.3, 0.16, 0.22]} p={[W * 0.34, SURFACE_H + 0.08, -D * 0.1]} m={M.binRed} rad={0.02} />
        <Rb s={[0.5, 0.3, 0.36]} p={[0, 0.385, 0]} m={M.toteBlue} rad={0.02} />
      </>}
      {kind === "bench" && <>
        <Bx s={[0.04, 0.5, 0.04]} p={[W * 0.36, SURFACE_H + 0.95, zb + 0.3]} m={M.steelDark} /><Cy d={0.06} h={0.22} p={[W * 0.36, SURFACE_H + 0.62, zb + 0.3]} m={M.orange} />
        <Bx s={[0.3, 0.22, 0.03]} p={[-W * 0.34, SURFACE_H + 0.5, zb + 0.03]} m={M.screen} />
      </>}
    </group>
  );
}

function Press({ W, D }: { W: number; D: number }) {
  return (
    <group>
      <Rb s={[W * 0.62, SURFACE_H - 0.07, D * 0.62]} p={[0, (SURFACE_H - 0.07) / 2, 0]} m={M.blue} rad={0.05} />
      <Bx s={[W * 0.5, 0.07, D * 0.5]} p={[0, SURFACE_H - 0.035, 0]} m={M.steel} />
      <Rb s={[W * 0.56, 1.75, D * 0.22]} p={[0, SURFACE_H + 0.8, -D * 0.3]} m={M.blue} rad={0.05} />
      <Rb s={[W * 0.62, 0.55, D * 0.66]} p={[0, 2.42, -D * 0.04]} m={M.blue} rad={0.06} />
      <Bx s={[W * 0.4, 0.1, 0.02]} p={[0, 2.45, D * 0.295]} m={M.yellow} />
      <Rb s={[0.5, 0.9, 0.4]} p={[W * 0.36, 0.45, -D * 0.3]} m={M.mid} rad={0.03} /><Cy d={0.16} h={0.3} p={[W * 0.36, 1.05, -D * 0.3]} m={M.steelDark} />
      {[-1, 1].map((sx) => <Bx key={sx} s={[0.06, 1.35, 0.06]} p={[sx * W * 0.44, 0.675, D * 0.42]} m={M.yellow} />)}
      <Bx s={[0.05, 1.1, 0.05]} p={[-W * 0.44, 0.55, D * 0.2]} m={M.steelDark} /><Rb s={[0.3, 0.36, 0.1]} p={[-W * 0.44, 1.25, D * 0.2]} m={M.dark} rad={0.02} r={[-0.3, 0.5, 0]} />
    </group>
  );
}

function Cnc({ W, D }: { W: number; D: number }) {
  const zf = D * 0.4, xs = W / 2 - 0.04;
  return (
    <group>
      <Rb s={[W, 0.62, D * 0.8]} p={[0, 0.31, 0]} m={M.dark} rad={0.04} />
      <Bx s={[W * 0.42, SURFACE_H - 0.62, D * 0.42]} p={[0, 0.62 + (SURFACE_H - 0.62) / 2, 0]} m={M.steelDark} />
      <Rb s={[W, 1.5, 0.08]} p={[0, 0.62 + 0.75, -zf + 0.04]} m={M.white} rad={0.03} />
      <Rb s={[W, 0.12, D * 0.8]} p={[0, 2.14, 0]} m={M.white} rad={0.04} />
      {[-1, 1].map((sx) => <group key={sx}>
        <Bx s={[0.08, 0.78, D * 0.8]} p={[sx * xs, 1.3 + 0.39, 0]} m={M.white} />
        <Bx s={[0.08, 0.68, D * 0.22]} p={[sx * xs, 0.96, -D * 0.29]} m={M.white} /><Bx s={[0.08, 0.68, D * 0.22]} p={[sx * xs, 0.96, D * 0.29]} m={M.white} />
      </group>)}
      <Bx s={[W * 0.58, 1.1, 0.03]} p={[-W * 0.17, 0.72 + 0.55, zf]} m={M.glass} />
      <Bx s={[W * 0.6, 0.05, 0.05]} p={[-W * 0.17, 0.7, zf]} m={M.steelDark} /><Bx s={[0.05, 1.15, 0.05]} p={[-W * 0.47, 1.27, zf]} m={M.steelDark} />
      <Rb s={[W * 0.36, 1.46, 0.08]} p={[W * 0.31, 0.62 + 0.73, zf]} m={M.white} rad={0.03} />
      <Bx s={[W * 0.26, 0.24, 0.02]} p={[W * 0.31, 1.55, zf + 0.045]} m={M.screen} /><Bx s={[W * 0.26, 0.16, 0.02]} p={[W * 0.31, 1.27, zf + 0.045]} m={M.dark} />
      <Cy d={0.06} h={0.03} p={[W * 0.41, 1.08, zf + 0.05]} m={LAMP_ON.red} r={[Math.PI / 2, 0, 0]} />
      <Bx s={[W, 0.2, 0.06]} p={[0, 1.98, zf]} m={M.white} /><Bx s={[W + 0.01, 0.07, D * 0.8 + 0.01]} p={[0, 0.66, 0]} m={M.blue} />
      <Bx s={[W * 0.7, 0.02, 0.1]} p={[0, 2.07, 0.1]} m={M.lightStrip} />
      <Rb s={[0.6, 0.5, 0.35]} p={[-W * 0.2, 0.25, -zf - 0.2]} m={M.mid} rad={0.03} />
      <Rb s={[W * 0.5, 1.25, 0.22]} p={[W * 0.2, 1.3, -zf - 0.09]} m={M.mid} rad={0.03} />
      {[0, 1, 2, 3].map((i) => <Bx key={i} s={[W * 0.36, 0.04, 0.02]} p={[W * 0.2, 1.62 + i * 0.08, -zf - 0.205]} m={M.dark} />)}
      <Bx s={[0.02, 1.1, 0.01]} p={[W * 0.2, 1.2, -zf - 0.205]} m={M.dark} />
      <Bx s={[W + 0.012, 0.09, D * 0.8 + 0.012]} p={[0, 1.92, 0]} m={M.blue} />
      <Rb s={[W * 0.3, 0.14, D * 0.3]} p={[-W * 0.2, 2.27, -D * 0.1]} m={M.mid} rad={0.03} />
    </group>
  );
}

function RobotCell({ W, D }: { W: number; D: number }) {
  return (
    <group>
      <Cy d={0.62} h={SURFACE_H - 0.05} p={[0, (SURFACE_H - 0.05) / 2, 0]} m={M.steelDark} /><Cy d={0.8} h={0.05} p={[0, SURFACE_H - 0.025, 0]} m={M.steel} />
      <Cy d={0.5} h={0.04} p={[0, 0.02, 0]} m={M.dark} />
      <Bx s={[W, 1.85, 0.02]} p={[0, 0.975, -D / 2 + 0.06]} m={M.mesh} />
      {[-1, 1].map((sx) => <group key={sx}>
        <Bx s={[0.02, 1.85, D * 0.34]} p={[sx * (W / 2 - 0.03), 0.975, -D * 0.33 + 0.06]} m={M.mesh} />
        <Bx s={[0.06, 1.95, 0.06]} p={[sx * (W / 2 - 0.03), 0.975, -D / 2 + 0.06]} m={M.yellow} /><Bx s={[0.06, 1.95, 0.06]} p={[sx * (W / 2 - 0.03), 0.975, -D * 0.16 + 0.06]} m={M.yellow} />
      </group>)}
      <Bx s={[W, 0.05, 0.05]} p={[0, 1.93, -D / 2 + 0.06]} m={M.yellow} />
      <Rb s={[0.5, 1.15, 0.36]} p={[W * 0.3, 0.575, -D * 0.34]} m={M.white} rad={0.03} /><Bx s={[0.2, 0.14, 0.02]} p={[W * 0.3, 0.95, -D * 0.34 + 0.19]} m={M.screen} />
      <WireGuards W={W} D={D} />
    </group>
  );
}

function TestStand({ W, D }: { W: number; D: number }) {
  const zc = -D * 0.31;
  return (
    <group>
      <Rb s={[W * 0.52, SURFACE_H - 0.05, D * 0.46]} p={[0, (SURFACE_H - 0.05) / 2, 0]} m={M.white} rad={0.04} /><Bx s={[W * 0.54, 0.05, D * 0.48]} p={[0, SURFACE_H - 0.025, 0]} m={M.top} />
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <Bx key={`${sx}${sz}`} s={[0.04, 0.62, 0.04]} p={[sx * W * 0.25, SURFACE_H + 0.31, sz * D * 0.22]} m={M.alu} />))}
      <Bx s={[W * 0.5 + 0.04, 0.04, D * 0.44 + 0.04]} p={[0, SURFACE_H + 0.62, 0]} m={M.alu} />
      <Bx s={[W * 0.5, 0.58, 0.015]} p={[0, SURFACE_H + 0.31, D * 0.22]} m={M.glass} /><Bx s={[W * 0.5, 0.58, 0.015]} p={[0, SURFACE_H + 0.31, -D * 0.22]} m={M.glass} />
      <Rb s={[W * 0.62, 1.95, 0.5]} p={[0, 0.975, zc - 0.12]} m={M.dark} rad={0.04} />
      <Bx s={[W * 0.3, 0.3, 0.02]} p={[-W * 0.12, 1.62, zc + 0.14]} m={M.screen} />
      {[0, 1, 2, 3, 4].map((i) => <Bx key={i} s={[0.05, 0.03, 0.02]} p={[W * 0.1 + i * 0.08, 1.7, zc + 0.14]} m={i % 2 ? LAMP_ON.amber : LAMP_ON.green} />)}
      <Bx s={[W * 0.56, 0.02, 0.02]} p={[0, 1.38, zc + 0.14]} m={M.alu} /><Bx s={[W * 0.56, 0.02, 0.02]} p={[0, 1.0, zc + 0.14]} m={M.alu} />
      <Rb s={[0.5, 0.8, 0.45]} p={[W * 0.4, 0.4, D * 0.05]} m={M.mid} rad={0.03} /><Bx s={[0.4, 0.25, 0.3]} p={[W * 0.4, 0.93, D * 0.05]} m={M.dark} />
    </group>
  );
}

const size = (w: number, d: number) => ({ W: Math.min(Math.max(w * 0.88, 0.8), 2.8), D: Math.min(Math.max(d * 0.88, 0.8), 2.4) });

/** The fixed body of one machine, in its own frame: centred on the server, front (aisle side) towards +z. */
export const MachineBody = memo(function MachineBody({ kind, w, d }: { kind: MachineKind; w: number; d: number }) {
  const { W, D } = size(w, d);
  return (
    <group>
      {kind === "press" ? <Press W={W} D={D} /> : kind === "cnc" ? <Cnc W={W} D={D} /> : kind === "robot" ? <RobotCell W={W} D={D} />
        : kind === "test" ? <TestStand W={W} D={D} /> : <Bench W={W} D={D} kind={kind} />}
      {isManual(kind) && <Operator p={[W * 0.12, 0, Math.min(D * 0.28 + 0.36, d / 2 - 0.05)]} rot={Math.PI} />}
      {(kind === "press" || kind === "cnc") && <FootGuards W={W} D={D} />}
    </group>
  );
});

/** Where the stack light stands on a machine of this kind. */
export function lightSpot(kind: MachineKind, w: number, d: number): V {
  const { W, D } = size(w, d);
  if (kind === "press") return [W * 0.2, 2.69, -D * 0.2];
  if (kind === "cnc") return [W * 0.38, 2.2, D * 0.25];
  if (kind === "robot") return [W * 0.3, 1.15, -D * 0.34];
  if (kind === "test") return [W * 0.2, 1.95, -D * 0.31 - 0.12];
  return [W / 2 - 0.05, SURFACE_H + 1.22, -D * 0.27];
}

/** The parts of a machine that move while it is busy. `clock` is in seconds of playback, so the motion looks the same at any replay speed. */
export function MachineMotion({ kind, w, d, busy, clock }: { kind: MachineKind; w: number; d: number; busy: boolean; clock: number }) {
  const { W, D } = size(w, d);
  if (kind === "press") {
    const down = busy ? 0.5 - 0.5 * Math.cos(clock * 3.9) : 0;
    const y = 1.95 - down * 0.72;
    return <group><Cy d={0.26} h={2.2 - y} p={[0, (2.2 + y) / 2, 0]} m={M.steel} /><Rb s={[W * 0.36, 0.1, D * 0.36]} p={[0, y - 0.05, 0]} m={M.steelDark} rad={0.02} /></group>;
  }
  if (kind === "cnc") {
    const x = busy ? Math.sin(clock * 2.3) * 0.12 : 0, z = busy ? Math.cos(clock * 1.7) * 0.08 : 0, y = busy ? 1.5 + Math.sin(clock * 3.1) * 0.05 : 1.75;
    return <group position={[x, 0, z]}><Rb s={[0.3, 2.08 - y, 0.3]} p={[0, (2.08 + y) / 2, 0]} m={M.mid} rad={0.03} /><Cy d={0.11} h={0.22} p={[0, y - 0.11, 0]} m={M.steel} /></group>;
  }
  if (kind === "test") return busy ? <Bx s={[W * 0.3, 0.3, 0.021]} p={[-W * 0.12, 1.62, -D * 0.31 + 0.14]} m={M.screenBusy} /> : null;
  if (kind === "robot") {
    const a1 = busy ? Math.sin(clock * 1.3) * 0.28 : 0.5;
    const a2 = busy ? 0.12 + Math.sin(clock * 2.1) * 0.1 : -0.45, a3 = busy ? 1.42 + Math.sin(clock * 1.7 + 1) * 0.12 : 2.0;
    const a4 = busy ? Math.PI - a2 - a3 : 0.5;
    const flash = busy && Math.sin(clock * 47) + Math.sin(clock * 31) > 0.2;
    return (
      <group position={[0, 0, -D * 0.3]}>
        <Cy d={0.46} h={0.12} p={[0, 0.06, 0]} m={M.dark} /><Cy d={0.36} h={0.5} p={[0, 0.37, 0]} m={M.orange} />
        <group position={[0, 0.66, 0]} rotation={[0, a1, 0]}>
          <Cy d={0.3} h={0.34} p={[0, 0, 0]} m={M.orange} r={[0, 0, Math.PI / 2]} />
          <group rotation={[a2, 0, 0]}>
            <Rb s={[0.17, 0.66, 0.19]} p={[0, 0.33, 0]} m={M.orange} rad={0.05} />
            <group position={[0, 0.66, 0]} rotation={[a3, 0, 0]}>
              <Cy d={0.22} h={0.26} p={[0, 0, 0]} m={M.dark} r={[0, 0, Math.PI / 2]} />
              <Rb s={[0.13, 0.58, 0.14]} p={[0, 0.3, 0]} m={M.orange} rad={0.04} />
              <group position={[0, 0.6, 0]} rotation={[a4, 0, 0]}>
                <Cy d={0.14} h={0.14} p={[0, 0, 0]} m={M.dark} r={[0, 0, Math.PI / 2]} />
                <Cy d={0.07} h={0.2} p={[0, 0.12, 0]} m={M.steel} /><Cy d={0.03} h={0.1} p={[0, 0.26, 0]} m={M.steelDark} />
                {flash && <><mesh geometry={SPH} material={M.spark} scale={0.07} position={[0, 0.32, 0]} /><sprite material={HALO.blue} position={[0, 0.32, 0]} scale={[0.9, 0.9, 1]} /></>}
              </group>
            </group>
          </group>
        </group>
      </group>
    );
  }
  return null;
}

const ROLLER = new THREE.CylinderGeometry(0.03, 0.03, 1, 12).rotateX(Math.PI / 2);

/** Roller conveyor along the long side of the footprint, top of the rollers at the shared work height. */
export const Conveyor = memo(function Conveyor({ r }: { r: Rect }) {
  const long = r.w >= r.d, L = long ? r.w : r.d, Wd = Math.max(0.45, long ? r.d : r.w), n = Math.max(2, Math.floor(L / 0.09));
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    for (let i = 0; i < n; i++) { m.makeScale(1, 1, Wd - 0.1).setPosition((i + 0.5) / n * L - L / 2, SURFACE_H - 0.03, 0); ref.current?.setMatrixAt(i, m); }
    if (ref.current) ref.current.instanceMatrix.needsUpdate = true;
  }, [n, L, Wd]);
  const legs = Math.max(2, Math.round(L / 1.1) + 1);
  return (
    <group position={[r.x, 0, r.y]} rotation={[0, long ? 0 : -Math.PI / 2, 0]}>
      <instancedMesh ref={ref} args={[ROLLER, M.steel, n]} castShadow receiveShadow />
      {[-1, 1].map((sz) => <group key={sz}>
        <Bx s={[L, 0.12, 0.04]} p={[0, SURFACE_H - 0.045, sz * (Wd / 2 - 0.02)]} m={M.alu} />
        <Bx s={[L, 0.03, 0.02]} p={[0, SURFACE_H + 0.07, sz * (Wd / 2 - 0.02)]} m={M.yellow} />
        {Array.from({ length: legs }, (_, i) => {
          const x = legs > 1 ? (i / (legs - 1) - 0.5) * (L - 0.16) : 0;
          return <group key={i}><Bx s={[0.05, SURFACE_H - 0.1, 0.05]} p={[x, (SURFACE_H - 0.1) / 2, sz * (Wd / 2 - 0.04)]} m={M.steelDark} /><Bx s={[0.12, 0.02, 0.1]} p={[x, 0.01, sz * (Wd / 2 - 0.04)]} m={M.steelDark} /></group>;
        })}
      </group>)}
      {Array.from({ length: legs }, (_, i) => <Bx key={i} s={[0.04, 0.04, Wd - 0.1]} p={[legs > 1 ? (i / (legs - 1) - 0.5) * (L - 0.16) : 0, 0.3, 0]} m={M.steelDark} />)}
      <Rb s={[0.26, 0.2, 0.18]} p={[L / 2 - 0.25, SURFACE_H - 0.24, Wd / 2 + 0.06]} m={M.blue} rad={0.03} />
    </group>
  );
});

/** Pallet-rack style shelving. Only the shelf levels that hold buffer positions get decking. */
const RackProc = memo(function RackProc({ b }: { b: Buffer }) {
  const r = b.footprint, long = r.w >= r.d, L = (long ? r.w : r.d) + 0.1, Wd = Math.max(0.5, long ? r.d : r.w), decks = rackDecks(b);
  const H = decks[0] + 0.75;
  return (
    <group position={[r.x, 0, r.y]} rotation={[0, long ? 0 : -Math.PI / 2, 0]}>
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <group key={`${sx}${sz}`}>
        <Bx s={[0.07, H, 0.07]} p={[sx * (L / 2), H / 2, sz * (Wd / 2 - 0.035)]} m={M.blue} /><Bx s={[0.14, 0.015, 0.14]} p={[sx * (L / 2), 0.008, sz * (Wd / 2 - 0.035)]} m={M.steelDark} />
      </group>))}
      {[-1, 1].map((sx) => [0.5, 1.2, 1.9].filter((y) => y < H - 0.1).map((y, i) => (
        <Bx key={`${sx}${i}`} s={[0.03, 0.03, Math.hypot(Wd - 0.1, 0.6)]} p={[sx * (L / 2), y, 0]} r={[(i % 2 ? 1 : -1) * Math.atan2(0.6, Wd - 0.1), 0, 0]} m={M.blue} />
      )))}
      {decks.map((y) => <group key={y}>
        {[-1, 1].map((sz) => <Bx key={sz} s={[L, 0.1, 0.05]} p={[0, y - 0.05, sz * (Wd / 2 - 0.035)]} m={M.orange} />)}
        <Bx s={[L - 0.08, 0.02, Wd - 0.1]} p={[0, y + 0.01, 0]} m={M.alu} />
      </group>)}
      {[-1, 1].map((sz) => <Bx key={sz} s={[L, 0.08, 0.05]} p={[0, H - 0.1, sz * (Wd / 2 - 0.035)]} m={M.orange} />)}
    </group>
  );
});

/** Pick-up / drop-off stand for a staging buffer, with floor corner marks. */
export const Stand = memo(function Stand({ r }: { r: Rect }) {
  const w = Math.max(0.5, r.w), d = Math.max(0.5, r.d);
  return (
    <group position={[r.x, 0, r.y]}>
      <Rb s={[w, 0.05, d]} p={[0, SURFACE_H - 0.025, 0]} m={M.steel} rad={0.015} />
      <Bx s={[w - 0.04, 0.08, d - 0.04]} p={[0, SURFACE_H - 0.09, 0]} m={M.yellow} />
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <Bx key={`${sx}${sz}`} s={[0.05, SURFACE_H - 0.13, 0.05]} p={[sx * (w / 2 - 0.05), (SURFACE_H - 0.13) / 2, sz * (d / 2 - 0.05)]} m={M.steelDark} />))}
      <Bx s={[w - 0.1, 0.03, d - 0.1]} p={[0, 0.2, 0]} m={M.steelDark} />
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <group key={`m${sx}${sz}`}>
        <Bx s={[0.3, 0.004, 0.06]} p={[sx * (w / 2 + 0.03), 0.004, sz * (d / 2 + 0.15)]} m={M.line} /><Bx s={[0.06, 0.004, 0.3]} p={[sx * (w / 2 + 0.15), 0.004, sz * (d / 2 + 0.03)]} m={M.line} />
      </group>))}
    </group>
  );
});

const TOTE_GEO = (() => {
  // An open-topped crate: four walls and a floor, merged by hand so one instanced mesh draws every tote.
  const parts: [V, V][] = [[[0.34, 0.02, 0.24], [0, -TOTE_H / 2 + 0.01, 0]], [[0.34, TOTE_H, 0.018], [0, 0, 0.111]], [[0.34, TOTE_H, 0.018], [0, 0, -0.111]],
    [[0.018, TOTE_H, 0.24], [0.161, 0, 0]], [[0.018, TOTE_H, 0.24], [-0.161, 0, 0]], [[0.36, 0.025, 0.26], [0, TOTE_H / 2 - 0.0125, 0]]];
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  for (const [s, p] of parts) {
    const g = new THREE.BoxGeometry(...s).translate(...p), base = pos.length / 3;
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
    idx.push(...Array.from(g.index!.array, (i) => i + base));
  }
  // The rim is a frame, not a lid: drop its top and bottom faces so the load shows.
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setIndex(idx.slice(0, idx.length - 24).concat(idx.slice(idx.length - 12)));
  return out;
})();
const LOAD_GEO = new THREE.BoxGeometry(0.26, 0.1, 0.17).translate(0, -0.02, 0);

/** Every part in the system as a blue tote with a metal workpiece in it. One instanced draw call for the totes and one for the loads. */
function TotesProc({ parts }: { parts: { id: string; pos: V; rot?: number }[] }) {
  const tote = useRef<THREE.InstancedMesh>(null), load = useRef<THREE.InstancedMesh>(null);
  const cap = 600;
  useLayoutEffect(() => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    const n = Math.min(parts.length, cap);
    for (let i = 0; i < n; i++) {
      m.compose(v.set(...parts[i].pos), q.setFromAxisAngle(up, parts[i].rot ?? 0), one);
      tote.current?.setMatrixAt(i, m); load.current?.setMatrixAt(i, m);
    }
    for (const r of [tote.current, load.current]) if (r) { r.count = n; r.instanceMatrix.needsUpdate = true; }
  });
  return (
    <group>
      <instancedMesh ref={tote} args={[TOTE_GEO, M.toteBlue, cap]} castShadow receiveShadow frustumCulled={false} />
      <instancedMesh ref={load} args={[LOAD_GEO, M.product, cap]} castShadow frustumCulled={false} />
    </group>
  );
}

const VehicleBody = memo(function VehicleBody() {
  return (
    <group>
      <Rb s={[0.98, 0.5, 1.5]} p={[0, 0.47, -0.2]} m={M.orange} rad={0.1} />
      <Rb s={[1.0, 0.62, 0.5]} p={[0, 0.55, -0.82]} m={M.dark} rad={0.12} />
      <Rb s={[0.6, 0.12, 0.5]} p={[0, 0.78, -0.3]} m={M.rubber} rad={0.04} /><Rb s={[0.6, 0.5, 0.12]} p={[0, 1.02, -0.52]} m={M.rubber} rad={0.04} />
      {[-1, 1].flatMap((sx) => [-0.62, 0.38].map((z) => <Cy key={`${sx}${z}`} d={z > 0 ? 0.5 : 0.42} h={0.2} p={[sx * 0.46, z > 0 ? 0.25 : 0.21, z]} m={M.rubber} r={[0, 0, Math.PI / 2]} />))}
      {[-1, 1].flatMap((sx) => [-0.78, 0.3].map((z) => <Bx key={`g${sx}${z}`} s={[0.05, 1.42, 0.05]} p={[sx * 0.43, 1.42, z]} m={M.dark} r={[z > 0 ? 0.12 : -0.04, 0, 0]} />))}
      <Rb s={[0.96, 0.05, 1.22]} p={[0, 2.14, -0.26]} m={M.dark} rad={0.02} />
      {[-0.6, -0.4, -0.2, 0, 0.2].map((z) => <Bx key={z} s={[0.86, 0.02, 0.03]} p={[0, 2.1, z - 0.1]} m={M.steelDark} />)}
      <Cy d={0.04} h={0.36} p={[0, 0.98, 0.12]} m={M.dark} r={[-0.5, 0, 0]} /><Cy d={0.3} h={0.03} p={[0, 1.14, 0.05]} m={M.rubber} r={[1.07, 0, 0]} />
      {[-1, 1].map((sx) => <Bx key={sx} s={[0.08, 2.1, 0.1]} p={[sx * 0.3, 1.13, 0.62]} m={M.steelDark} />)}
      <Bx s={[0.68, 0.08, 0.08]} p={[0, 2.14, 0.62]} m={M.steelDark} /><Bx s={[0.68, 0.08, 0.08]} p={[0, 0.2, 0.62]} m={M.steelDark} />
      <Cy d={0.1} h={1.3} p={[0, 0.85, 0.6]} m={M.steel} />
      <Operator p={[0, -0.02, -0.32]} />
    </group>
  );
});

type HandlerProps = { p: V; heading: number; fork: number; moving: boolean; clock: number };

/** Fallback handler (shown while the model loads or if it cannot): a counterbalance lift truck built from boxes. `p` and `heading` come from handlerPose; the beacon flashes while it drives. */
function HandlerVehicleProc({ p, heading, fork, moving, clock }: HandlerProps) {
  const on = moving && Math.floor(clock * 4) % 2 === 0;
  return (
    <group position={p} rotation={[0, heading, 0]}>
      <VehicleBody />
      <group position={[0, fork, 0]}>
        <Bx s={[0.78, 0.4, 0.05]} p={[0, 0.2, 0.7]} m={M.dark} /><Bx s={[0.78, 0.04, 0.04]} p={[0, 0.55, 0.7]} m={M.dark} />
        {[-1, 1].map((sx) => <group key={sx}><Bx s={[0.1, 0.035, 0.95]} p={[sx * 0.2, 0.0, 1.19]} m={M.steel} /><Bx s={[0.1, 0.36, 0.04]} p={[sx * 0.2, 0.17, 0.74]} m={M.steel} /></group>)}
      </group>
      <Cy d={0.12} h={0.1} p={[0.3, 2.22, -0.6]} m={on ? M.beacon : M.beaconOff} />
      {on && <sprite material={HALO.amber} position={[0.3, 2.24, -0.6]} scale={[1.1, 1.1, 1]} />}
    </group>
  );
}

/** Fallback pallet load (shown while the models load): static dressing for storage and shipping areas, not part of the simulation. */
export const PalletLoad = memo(function PalletLoad({ p, layers = 2, rot = 0 }: { p: V; layers?: number; rot?: number }) {
  return (
    <group position={p} rotation={[0, rot, 0]}>
      {[-0.5, -0.25, 0, 0.25, 0.5].map((x) => <Bx key={x} s={[0.14, 0.022, 0.8]} p={[x, 0.133, 0]} m={M.wood} />)}
      {[-0.35, 0, 0.35].map((z) => <Bx key={z} s={[1.2, 0.09, 0.1]} p={[0, 0.075, z]} m={M.wood} />)}
      {[-0.35, 0, 0.35].map((z) => <Bx key={`b${z}`} s={[1.2, 0.022, 0.1]} p={[0, 0.011, z]} m={M.wood} />)}
      {Array.from({ length: layers }, (_, k) => [-0.3, 0.3].flatMap((x) => [-0.2, 0.2].map((z) => (
        <Rb key={`${k}${x}${z}`} s={[0.57, 0.38, 0.38]} p={[x + (k % 2 ? 0.01 : -0.01), 0.145 + 0.19 + k * 0.385, z]} m={M.card} rad={0.012} />
      ))))}
    </group>
  );
});

const cabinetRow = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Floor markings and dressing of one line: the aisle with yellow edge lines, and the keep-out areas of the plan. */
export const FloorMarks = memo(function FloorMarks({ aisles, keepOut }: { aisles: Rect[]; keepOut: { id: string; name: string; rect: Rect }[] }) {
  return (
    <group>
      {aisles.map((a, i) => (
        <group key={i} position={[a.x, 0, a.y]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.003, 0]} receiveShadow material={AISLE}><planeGeometry args={[a.w, a.d]} /></mesh>
          {[-1, 1].map((s) => <mesh key={s} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, s * (a.d / 2)]} material={M.line} receiveShadow><planeGeometry args={[a.w, 0.1]} /></mesh>)}
          {[-1, 1].map((s) => <mesh key={`e${s}`} rotation={[-Math.PI / 2, 0, 0]} position={[s * (a.w / 2), 0.006, 0]} material={M.line} receiveShadow><planeGeometry args={[0.1, a.d + 0.1]} /></mesh>)}
          {Array.from({ length: Math.floor(a.w / 3) }, (_, k) => (
            <mesh key={`c${k}`} rotation={[-Math.PI / 2, 0, 0]} position={[(k + 0.5) * 3 - Math.floor(a.w / 3) * 1.5, 0.006, 0]} material={M.lineWhite} receiveShadow><planeGeometry args={[1.2, 0.08]} /></mesh>
          ))}
        </group>
      ))}
      {keepOut.map((k) => {
        const r = k.rect, store = /ship|goods|stor|warehouse|dock|receiv/i.test(k.name);
        const nx = Math.max(1, Math.floor((r.w - 0.6) / 1.5)), nz = Math.max(1, Math.floor((r.d - 0.6) / 1.2));
        return (
          <group key={k.id} position={[r.x, 0, r.y]}>
            {[-1, 1].map((s) => <mesh key={s} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, s * (r.d / 2)]} material={HAZARD} receiveShadow><planeGeometry args={[r.w + 0.15, 0.15]} /></mesh>)}
            {[-1, 1].map((s) => <mesh key={`e${s}`} rotation={[-Math.PI / 2, 0, Math.PI / 2]} position={[s * (r.w / 2), 0.006, 0]} material={HAZARD} receiveShadow><planeGeometry args={[r.d + 0.15, 0.15]} /></mesh>)}
            {store ? <Storage r={r} fallback={<group position={[-r.x, 0, -r.y]}>{Array.from({ length: nx * nz }, (_, i) => {
              const ix = i % nx, iz = Math.floor(i / nx);
              return <PalletLoad key={i} p={[r.x + (ix + 0.5) / nx * (r.w - 0.6) - (r.w - 0.6) / 2, 0, r.y + (iz + 0.5) / nz * (r.d - 0.6) - (r.d - 0.6) / 2]} layers={1 + ((ix * 7 + iz * 3) % 3)} rot={(ix + iz) % 2 ? Math.PI / 2 : 0} />;
            })}</group>} /> : <>
              {cabinetRow(Math.max(1, Math.floor((r.w - 0.8) / 0.85))).map((i, _, all) => (
                <group key={i} position={[(i + 0.5) / all.length * (r.w - 0.8) - (r.w - 0.8) / 2, 0, -r.d / 2 + 0.55]}>
                  <Rb s={[0.8, 2.0, 0.5]} p={[0, 1.0, 0]} m={M.mid} rad={0.03} /><Bx s={[0.02, 1.8, 0.01]} p={[0, 1.0, 0.255]} m={M.dark} />
                  <Bx s={[0.12, 0.08, 0.02]} p={[0.2, 1.6, 0.255]} m={i % 2 ? LAMP_ON.green : M.screen} />
                </group>
              ))}
              <Cy d={0.9} h={1.5} p={[r.w / 2 - 0.9, 0.95, r.d / 2 - 0.9]} m={M.blue} r={[0, 0, 0]} /><Rb s={[1.1, 0.4, 1.0]} p={[r.w / 2 - 0.9, 0.2, r.d / 2 - 0.9]} m={M.dark} rad={0.04} />
              {[-1, 1].map((s) => <Bx key={s} s={[r.w, 2.1, 0.02]} p={[0, 1.05, s * (r.d / 2)]} m={M.mesh} />)}
              <Bx s={[0.02, 2.1, r.d]} p={[-r.w / 2, 1.05, 0]} m={M.mesh} />
              {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <Bx key={`${sx}${sz}`} s={[0.07, 2.2, 0.07]} p={[sx * (r.w / 2), 1.1, sz * (r.d / 2)]} m={M.yellow} />))}
            </>}
          </group>
        );
      })}
    </group>
  );
});

const floorTex = canvasTexture(1024, (c, n) => {
  c.fillStyle = "#63686e"; c.fillRect(0, 0, n, n);
  const r = rng(7);
  for (let i = 0; i < 9000; i++) {
    const g = 80 + Math.floor(r() * 50);
    c.fillStyle = `rgba(${g},${g + 3},${g + 8},${0.05 + r() * 0.12})`;
    const s = 1 + r() * 5; c.fillRect(r() * n, r() * n, s, s);
  }
  for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(40,42,46,${0.03 + r() * 0.05})`; c.beginPath(); c.ellipse(r() * n, r() * n, 20 + r() * 90, 8 + r() * 30, r() * 3, 0, 7); c.fill(); }
  c.strokeStyle = "rgba(30,32,36,0.55)"; c.lineWidth = 3; c.strokeRect(0, 0, n, n);
});
const FLOOR = std("#ffffff", 0.36, 0.05, { map: floorTex, envMapIntensity: 0.9 });
const AISLE = std("#7d838a", 0.3, 0.05, { envMapIntensity: 0.9 });
const HAZARD = std("#ffffff", 0.6, 0, { map: canvasTexture(64, (c, n) => {
  c.fillStyle = "#f5c211"; c.fillRect(0, 0, n, n); c.fillStyle = "#16181b";
  c.beginPath(); c.moveTo(0, n); c.lineTo(n / 2, 0); c.lineTo(n, 0); c.lineTo(n / 2, n); c.fill();
}, [24, 1]) });
const wallTex = canvasTexture(256, (c, n) => {
  c.fillStyle = "#e3e6e9"; c.fillRect(0, 0, n, n); c.fillStyle = "rgba(0,0,0,0.10)";
  for (let x = 0; x < n; x += 32) c.fillRect(x, 0, 2, n);
});

/** Floor slab, three walls with a window band, and steel columns. The side towards the camera is left open. */
export const Building = memo(function Building({ w, d }: { w: number; d: number }) {
  const m = 3.5, H = 7.5, x0 = -m, x1 = w + m, z0 = -m, z1 = d + m, W = x1 - x0, Dp = z1 - z0;
  const floor = useMemo(() => { const t = FLOOR.clone(); t.map = floorTex.clone(); t.map.wrapS = t.map.wrapT = THREE.RepeatWrapping; t.map.repeat.set((W + 120) / 6, (Dp + 120) / 6); return t; }, [W, Dp]);
  const wall = useMemo(() => (len: number) => { const t = M.wall.clone(); t.map = wallTex.clone(); t.map.wrapS = t.map.wrapT = THREE.RepeatWrapping; t.map.repeat.set(len / 2, 1); return t; }, []);
  const back = useMemo(() => wall(W), [wall, W]), side = useMemo(() => wall(Dp), [wall, Dp]);
  const colsX = Math.max(2, Math.round(W / 6) + 1), colsZ = Math.max(2, Math.round(Dp / 6) + 1);
  return (
    <group>
      <PlantDressing x0={x0} x1={x1} z0={z0} d={d} colsX={colsX} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[(x0 + x1) / 2, 0, (z0 + z1) / 2]} receiveShadow material={floor}><planeGeometry args={[W + 120, Dp + 120]} /></mesh>
      <mesh position={[(x0 + x1) / 2, H / 2, z0]} material={back} receiveShadow><planeGeometry args={[W, H]} /></mesh>
      <mesh position={[x0, H / 2, (z0 + z1) / 2]} rotation={[0, Math.PI / 2, 0]} material={side} receiveShadow><planeGeometry args={[Dp, H]} /></mesh>
      <mesh position={[x1, H / 2, (z0 + z1) / 2]} rotation={[0, -Math.PI / 2, 0]} material={side} receiveShadow><planeGeometry args={[Dp, H]} /></mesh>
      <Bx s={[W, 1.1, 0.06]} p={[(x0 + x1) / 2, 0.55, z0 + 0.03]} m={M.wallBand} /><Bx s={[0.06, 1.1, Dp]} p={[x0 + 0.03, 0.55, (z0 + z1) / 2]} m={M.wallBand} /><Bx s={[0.06, 1.1, Dp]} p={[x1 - 0.03, 0.55, (z0 + z1) / 2]} m={M.wallBand} />
      {Array.from({ length: colsX }, (_, i) => {
        const x = x0 + (i / (colsX - 1)) * W;
        return <group key={i}>
          <Bx s={[0.32, H, 0.32]} p={[x, H / 2, z0 + 0.2]} m={M.column} />
          {i < colsX - 1 && <mesh position={[x + W / (colsX - 1) / 2, 4.9, z0 + 0.02]} material={M.window}><planeGeometry args={[W / (colsX - 1) - 1.2, 2.2]} /></mesh>}
        </group>;
      })}
      {Array.from({ length: colsZ }, (_, i) => {
        const z = z0 + (i / (colsZ - 1)) * Dp;
        return <group key={i}><Bx s={[0.32, H, 0.32]} p={[x0 + 0.2, H / 2, z]} m={M.column} /><Bx s={[0.32, H, 0.32]} p={[x1 - 0.2, H / 2, z]} m={M.column} /></group>;
      })}
      <Bx s={[W, 0.4, 0.3]} p={[(x0 + x1) / 2, H - 0.2, z0 + 0.2]} m={M.column} /><Bx s={[0.3, 0.4, Dp]} p={[x0 + 0.2, H - 0.2, (z0 + z1) / 2]} m={M.column} /><Bx s={[0.3, 0.4, Dp]} p={[x1 - 0.2, H - 0.2, (z0 + z1) / 2]} m={M.column} />
    </group>
  );
});


// ---------------------------------------------------------------------------------------------------------------------
// NVIDIA SimReady models (CC-BY-4.0), converted to GLB with Blender: see public/models/README.md. They are loaded when the
// 3D tab opens; until then, and if a file cannot be loaded, the shapes built above are drawn instead.

const MODEL_URL = {
  stacker: `${import.meta.env.BASE_URL}models/forklift.glb`, pallet: `${import.meta.env.BASE_URL}models/pallet.glb`, rack: `${import.meta.env.BASE_URL}models/rack.glb`,
  boxA: `${import.meta.env.BASE_URL}models/cardbox_a.glb`, boxB: `${import.meta.env.BASE_URL}models/cardbox_b.glb`,
  crate: `${import.meta.env.BASE_URL}models/crate.glb`, guard: `${import.meta.env.BASE_URL}models/guard.glb`, wireguard: `${import.meta.env.BASE_URL}models/wireguard.glb`,
  guardrail: `${import.meta.env.BASE_URL}models/guardrail.glb`, steeldrum: `${import.meta.env.BASE_URL}models/steeldrum.glb`, plasticdrum: `${import.meta.env.BASE_URL}models/plasticdrum.glb`,
  extinguisher: `${import.meta.env.BASE_URL}models/extinguisher.glb`, ibc: `${import.meta.env.BASE_URL}models/ibc.glb`, handtruck: `${import.meta.env.BASE_URL}models/handtruck.glb`,
  steeltable: `${import.meta.env.BASE_URL}models/steeltable.glb`, shelving: `${import.meta.env.BASE_URL}models/shelving.glb`, palletjack: `${import.meta.env.BASE_URL}models/palletjack.glb`,
};
for (const u of Object.values(MODEL_URL)) useGLTF.preload(u);

class ModelBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  render() { return this.state.bad ? this.props.fallback : this.props.children; }
}
function Asset({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  return <ModelBoundary fallback={fallback}><Suspense fallback={fallback}>{children}</Suspense></ModelBoundary>;
}

function castShadows(root: THREE.Object3D) {
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
}

const STACKER_FORK_TOP = 0.406; // height (m) of the top of the stacker's forks in the model with the forks right down

function StackerModel({ p, heading, fork, moving, clock }: HandlerProps) {
  const { scene } = useGLTF(MODEL_URL.stacker);
  const root = useMemo(() => scene.clone(true), [scene]);
  const forkNode = useMemo(() => root.getObjectByName("stacker_fork") ?? null, [root]);
  useLayoutEffect(() => castShadows(root), [root]);
  useLayoutEffect(() => { if (forkNode) forkNode.position.y = Math.max(0, fork + 0.03 - STACKER_FORK_TOP); }, [forkNode, fork]);
  const on = moving && Math.floor(clock * 4) % 2 === 0;
  return (
    <group position={p} rotation={[0, heading, 0]}>
      <primitive object={root} />
      <Operator p={[0, 0, -1.32]} />
      <Cy d={0.12} h={0.1} p={[0, 2.02, -0.3]} m={on ? M.beacon : M.beaconOff} />
      {on && <sprite material={HALO.amber} position={[0, 2.06, -0.3]} scale={[1.1, 1.1, 1]} />}
    </group>
  );
}

/** The material handler: a SimReady electric pallet stacker driven by a walking operator. */
export function HandlerVehicle(props: HandlerProps) {
  return <Asset fallback={<HandlerVehicleProc {...props} />}><StackerModel {...props} /></Asset>;
}

function RackModel({ b }: { b: Buffer }) {
  const { scene } = useGLTF(MODEL_URL.rack);
  const root = useMemo(() => scene.clone(true), [scene]);
  useLayoutEffect(() => castShadows(root), [root]);
  const r = b.footprint, s = rackScale(b);
  // the model's long side runs along z: turn it to lie along x for a footprint that is wider than deep
  return <group position={[r.x, 0, r.y]} rotation={[0, r.w >= r.d ? Math.PI / 2 : 0, 0]} scale={s}><primitive object={root} /></group>;
}

/** Pallet rack for a rack buffer. */
export function Rack({ b }: { b: Buffer }) {
  return <Asset fallback={<RackProc b={b} />}><RackModel b={b} /></Asset>;
}

function firstMesh(root: THREE.Object3D) {
  let m: THREE.Mesh | null = null;
  root.traverse((o) => { if (!m && (o as THREE.Mesh).isMesh) m = o as THREE.Mesh; });
  return m as THREE.Mesh | null;
}

/** Pallets of cartons filling a storage area (the shipping area of the demo plan): one instanced draw per model. Dressing only. */
function StorageYard({ r }: { r: Rect }) {
  const pal = useGLTF(MODEL_URL.pallet).scene, ba = useGLTF(MODEL_URL.boxA).scene, bb = useGLTF(MODEL_URL.boxB).scene;
  const meshes = useMemo(() => [firstMesh(pal), firstMesh(ba), firstMesh(bb)], [pal, ba, bb]);
  const refs = [useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null), useRef<THREE.InstancedMesh>(null)];
  const plan = useMemo(() => {
    const nx = Math.max(1, Math.floor((r.w - 0.6) / 1.5)), nz = Math.max(1, Math.floor((r.d - 0.6) / 1.25));
    const out: { pallet: THREE.Matrix4; a: THREE.Matrix4[]; b: THREE.Matrix4[] }[] = [];
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const base = new THREE.Matrix4().compose(
          new THREE.Vector3((ix + 0.5) / nx * (r.w - 0.6) - (r.w - 0.6) / 2, 0, (iz + 0.5) / nz * (r.d - 0.6) - (r.d - 0.6) / 2),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (ix + iz) % 2 ? Math.PI / 2 : 0), new THREE.Vector3(1, 1, 1));
        const layers = (ix * 7 + iz * 3) % 3 === 0 ? 0 : 1 + ((ix * 5 + iz * 2) % 3), a: THREE.Matrix4[] = [], b: THREE.Matrix4[] = [];
        for (let k = 0; k < layers; k++) {
          // a carton of each kind side by side along the pallet's length, alternating end for end between layers
          const sw = k % 2 ? -1 : 1, y = 0.209 + k * 0.51;
          a.push(base.clone().multiply(new THREE.Matrix4().makeTranslation(-0.25 * sw, y, 0)));
          b.push(base.clone().multiply(new THREE.Matrix4().makeTranslation(0.35 * sw, y, 0)));
        }
        out.push({ pallet: base, a, b });
      }
    }
    return out;
  }, [r.w, r.d]);
  useLayoutEffect(() => {
    const lists = [plan.map((p) => p.pallet), plan.flatMap((p) => p.a), plan.flatMap((p) => p.b)];
    lists.forEach((l, i) => {
      const im = refs[i].current;
      if (!im) return;
      l.forEach((m, j) => im.setMatrixAt(j, m));
      im.count = l.length; im.instanceMatrix.needsUpdate = true;
    });
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const cap = [plan.length, plan.reduce((n, p) => n + p.a.length, 0), plan.reduce((n, p) => n + p.b.length, 0)];
  return (
    <group position={[r.x, 0, r.y]}>
      {meshes.map((m, i) => m && cap[i] > 0 && (
        <instancedMesh key={i} ref={refs[i]} args={[m.geometry, m.material as THREE.Material, cap[i]]} castShadow receiveShadow frustumCulled={false} />
      ))}
    </group>
  );
}

export function Storage({ r, fallback }: { r: Rect; fallback: ReactNode }) {
  return <Asset fallback={fallback}><StorageYard r={r} /></Asset>;
}


// ---------------------------------------------------------------------------------------------------------------------
// More SimReady props (D53): real plastic crates for the parts, and the plant dressing around the line. Drawn instanced, one
// draw call per mesh of a model, however many copies stand in the hall. None of this carries state from the simulation.

type Item = { p: V; rot?: number };
const UP = new THREE.Vector3(0, 1, 0);

function InstancedPart({ geo, mat, base, mats }: { geo: THREE.BufferGeometry; mat: THREE.Material; base: THREE.Matrix4; mats: THREE.Matrix4[] }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const im = ref.current;
    if (!im) return;
    const m = new THREE.Matrix4();
    mats.forEach((q, i) => im.setMatrixAt(i, m.multiplyMatrices(q, base)));
    im.count = mats.length; im.instanceMatrix.needsUpdate = true;
  }, [mats, base]);
  return <instancedMesh ref={ref} args={[geo, mat, Math.max(mats.length, 1)]} castShadow receiveShadow frustumCulled={false} />;
}

function InstancesInner({ url, items }: { url: string; items: Item[] }) {
  const { scene } = useGLTF(url);
  const parts = useMemo(() => {
    scene.updateMatrixWorld(true);
    const out: { geo: THREE.BufferGeometry; mat: THREE.Material; base: THREE.Matrix4 }[] = [];
    scene.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) out.push({ geo: m.geometry, mat: m.material as THREE.Material, base: m.matrixWorld.clone() }); });
    return out;
  }, [scene]);
  const mats = useMemo(() => items.map((it) => new THREE.Matrix4().compose(new THREE.Vector3(...it.p), new THREE.Quaternion().setFromAxisAngle(UP, it.rot ?? 0), new THREE.Vector3(1, 1, 1))), [items]);
  return <>{parts.map((q, i) => <InstancedPart key={i} {...q} mats={mats} />)}</>;
}
/** Copies of one model at the given places (position of the model's floor centre, turn about the vertical). Nothing is drawn if it cannot be loaded. */
function Instances({ url, items }: { url: string; items: Item[] }) {
  if (!items.length) return null;
  return <Asset fallback={null}><InstancesInner url={url} items={items} /></Asset>;
}

function CrateTotes({ parts }: { parts: { id: string; pos: V; rot?: number }[] }) {
  const { scene } = useGLTF(MODEL_URL.crate);
  const mesh = useMemo(() => firstMesh(scene), [scene]);
  const geo = useMemo(() => mesh?.geometry.clone().translate(0, -TOTE_H / 2, 0) ?? null, [mesh]);
  const crate = useRef<THREE.InstancedMesh>(null), load = useRef<THREE.InstancedMesh>(null);
  const cap = 600;
  useLayoutEffect(() => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    const n = Math.min(parts.length, cap);
    for (let i = 0; i < n; i++) {
      m.compose(v.set(...parts[i].pos), q.setFromAxisAngle(UP, parts[i].rot ?? 0), one);
      crate.current?.setMatrixAt(i, m); load.current?.setMatrixAt(i, m);
    }
    for (const r of [crate.current, load.current]) if (r) { r.count = n; r.instanceMatrix.needsUpdate = true; }
  });
  if (!geo || !mesh) return null;
  return (
    <group>
      <instancedMesh ref={crate} args={[geo, mesh.material as THREE.Material, cap]} castShadow receiveShadow frustumCulled={false} />
      <instancedMesh ref={load} args={[CRATE_LOAD, M.product, cap]} castShadow frustumCulled={false} />
    </group>
  );
}
const CRATE_LOAD = new THREE.BoxGeometry(0.42, 0.09, 0.26).translate(0, -0.03, 0);

/** Every part in the system, as a SimReady plastic crate carrying a metal workpiece. */
export function Totes({ parts }: { parts: { id: string; pos: V; rot?: number }[] }) {
  return <Asset fallback={<TotesProc parts={parts} />}><CrateTotes parts={parts} /></Asset>;
}

/** Yellow floor guards in front of a press or machining centre. */
function FootGuards({ W, D }: { W: number; D: number }) {
  const items = useMemo<Item[]>(() => [-1, 1].map((s) => ({ p: [s * W * 0.3, 0, D / 2 + 0.16] as V })), [W, D]);
  return <Instances url={MODEL_URL.guard} items={items} />;
}

/** Wire-mesh guard panels across the front of the robot cell. */
function WireGuards({ W, D }: { W: number; D: number }) {
  const items = useMemo<Item[]>(() => (W > 2.2 ? [-0.7, 0.7] : [0]).map((x) => ({ p: [x, 0, D / 2 + 0.08] as V })), [W, D]);
  return <Instances url={MODEL_URL.wireguard} items={items} />;
}

/** The hall around the line: shelving on the back wall, drums and tanks on the left, a pallet jack and hand truck on the right,
 * guard rails along the walkway, extinguishers on the columns. All in the margin around the floor plan. */
export const PlantDressing = memo(function PlantDressing({ x0, x1, z0, d, colsX }: { x0: number; x1: number; z0: number; d: number; colsX: number }) {
  const L = useMemo(() => {
    const shelving: Item[] = [], steel: Item[] = [], plastic: Item[] = [], ibc: Item[] = [], rails: Item[] = [], ext: Item[] = [], tables: Item[] = [], jack: Item[] = [], truck: Item[] = [];
    // shelving: five bays at each end of the back wall, in front of the columns
    for (let i = 0; i < 5; i++) { shelving.push({ p: [x0 + 2.1 + i * 0.93, 0, z0 + 0.72] }); shelving.push({ p: [x1 - 2.1 - i * 0.93, 0, z0 + 0.72] }); }
    // crates on the shelves: decks 0.09, 0.65, 1.26 and 1.87 m high, stacks of one to three, some decks left empty
    const crates: Item[] = [];
    shelving.forEach((sh, bay) => [0.09, 0.65, 1.26, 1.87].forEach((y, deck) => {
      const k = (bay * 3 + deck * 5 + (bay % 3)) % 4;
      for (let i = 0; i < k; i++) crates.push({ p: [sh.p[0], y + i * 0.17, sh.p[2]] });
    }));
    // drums: steel and blue plastic, clustered against the left wall
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) steel.push({ p: [x0 + 1.0 + j * 0.78, 0, 1.2 + i * 0.78] });
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) plastic.push({ p: [x0 + 1.0 + j * 0.5, 0, 5.6 + i * 0.5] });
    ibc.push({ p: [x0 + 1.4, 0, 9.0], rot: 0 }, { p: [x0 + 1.4, 0, 10.5], rot: Math.PI / 2 });
    // guard rails along the walkway three metres from the left wall
    const n = Math.max(2, Math.round((d + 2) / 2.79));
    for (let i = 0; i < n; i++) rails.push({ p: [x0 + 2.6, 0, -1 + (i + 0.5) * 2.79], rot: Math.PI / 2 });
    for (let i = 0; i < colsX; i++) if (i > 0 && i < colsX - 1) ext.push({ p: [x0 + (i / (colsX - 1)) * (x1 - x0), 1.15, z0 + 0.46] });
    tables.push({ p: [x1 - 1.4, 0, 2.4], rot: Math.PI / 2 }, { p: [x1 - 1.4, 0, 4.6], rot: Math.PI / 2 });
    jack.push({ p: [x1 - 2.2, 0, d * 0.55], rot: -0.35 });
    truck.push({ p: [x1 - 1.3, 0, d * 0.55 + 1.7], rot: 0.5 });
    return { shelving, crates, steel, plastic, ibc, rails, ext, tables, jack, truck };
  }, [x0, x1, z0, d, colsX]);
  return (
    <group>
      <Instances url={MODEL_URL.shelving} items={L.shelving} />
      <Instances url={MODEL_URL.crate} items={L.crates} />
      <Instances url={MODEL_URL.steeldrum} items={L.steel} />
      <Instances url={MODEL_URL.plasticdrum} items={L.plastic} />
      <Instances url={MODEL_URL.ibc} items={L.ibc} />
      <Instances url={MODEL_URL.guardrail} items={L.rails} />
      <Instances url={MODEL_URL.extinguisher} items={L.ext} />
      <Instances url={MODEL_URL.steeltable} items={L.tables} />
      <Instances url={MODEL_URL.palletjack} items={L.jack} />
      <Instances url={MODEL_URL.handtruck} items={L.truck} />
    </group>
  );
});

export { TOTE_H };
