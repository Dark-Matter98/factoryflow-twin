/** Which piece of equipment the 3D view draws for a station, and which stack-light lamps are lit.
 * The factory schema has no equipment field, so the choice is read from the station's `process` text
 * (then its name). It changes only the drawing; nothing here feeds the simulation. */

export type MachineKind = "bench" | "kit" | "pack" | "press" | "cnc" | "robot" | "test";

const RULES: [RegExp, MachineKind][] = [
  [/weld|robot|paint|dispens|palletis|palletiz|solder/, "robot"],
  [/press|stamp|bend|form|mould|mold/, "press"],
  [/machin|cnc|cut|mill|turn|grind|drill|finish|laser|deburr/, "cnc"],
  [/test|inspect|leak|measur|quality/, "test"],
  [/pack|ship/, "pack"],
  [/kit|load|feed/, "kit"],
];

export function machineKind(process: string, name = ""): MachineKind {
  for (const text of [process.toLowerCase(), name.toLowerCase()]) {
    for (const [re, kind] of RULES) if (re.test(text)) return kind;
  }
  return "bench";
}

/** Stations drawn with an operator figure (manual work). Robot cells, presses, machining and test stands are drawn unattended. */
export const isManual = (k: MachineKind) => k === "bench" || k === "kit" || k === "pack";

export type Lamp = "red" | "amber" | "green" | "blue";

/** Stack light: green busy, amber starved, blue blocked or waiting for the handler, red failed / in repair / outage.
 * A server that just came back from an outage shows blue and green together. Idle shows nothing. */
export function lampsFor(status: string): Lamp[] {
  switch (status.toUpperCase()) {
    case "BUSY": return ["green"];
    case "STARVED": return ["amber"];
    case "BLOCKED": case "TRANSFER_WAIT": return ["blue"];
    case "FAILED": case "REPAIRING": case "DOWN": return ["red"];
    case "RECOVERED": return ["blue", "green"];
    default: return [];
  }
}
