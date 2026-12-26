import { useRef } from "react";
import type { Factory } from "../types";
import type { Stream } from "../services/layoutReview";
import { downloadText } from "../services/download";
import { num, pct } from "./common";

const PITCH = 200, BOX = 118, LEFT = 40, INK = "#1d2f27", SOFT = "#5c6e64";

/** Split a station name over at most two lines of a process box. */
export function twoLines(name: string, width = 19): string[] {
  const lines = [""];
  for (const word of name.split(" ")) {
    const last = lines[lines.length - 1];
    if (last && (last + " " + word).length > width) lines.push(word);
    else lines[lines.length - 1] = last ? last + " " + word : word;
  }
  return lines.length <= 2 ? lines : [lines[0], lines.slice(1).join(" ").slice(0, width - 1) + "…"];
}

/** Everything the drawing states as a number, so it can be checked against the stream. */
export function mapSummary(stream: Stream) {
  const operation = stream.stations.reduce((sum, s) => sum + (s.operation_min ?? 0), 0);
  const processing = stream.breakdown?.processing ?? operation;
  let longest = -1;
  stream.stations.forEach((s, i) => {
    if (i && (longest < 0 || (s.handoff_before_min ?? 0) > (stream.stations[longest].handoff_before_min ?? 0))) longest = i;
  });
  return {operation, processing, between: (stream.lead_min ?? 0) - operation, longest,
    share: stream.lead_min ? processing / stream.lead_min : null};
}

export default function ValueStreamMap({factory, stream, title}: {factory: Factory; stream: Stream; title: string}) {
  const svg = useRef<SVGSVGElement>(null);
  if (stream.lead_min == null) return <p className="muted">The map needs at least one part that finished the full route.</p>;
  const {operation, processing, between, longest, share} = mapSummary(stream);
  const stations = factory.stations, n = stations.length;
  const x = (i: number) => LEFT + i * PITCH;
  const summaryX = x(n - 1) + BOX + 34;
  const width = Math.max(summaryX + 176, 900), customerX = width - 190;
  const takt = factory.calendar.scheduled_min / factory.demand_units_per_shift;
  const simulated = stream.stations.some(s => s.uptime != null);
  const text = (tx: number, ty: number, value: string, size = 12, extra: React.SVGProps<SVGTextElement> = {}) =>
    <text x={tx} y={ty} fontSize={size} fill={INK} textAnchor="middle" {...extra}>{value}</text>;
  const factoryIcon = (fx: number, label: string, sub: string) => <g>
    <path d={`M${fx} 76v-46l25 16v-16l25 16v-16l25 16v-16l25 16v-16l25 16v30z`} fill="#fff" stroke={INK} strokeWidth="1.6"/>
    {text(fx + 62, 67, label, 12, {fontWeight: 650})}{text(fx + 62, 94, sub, 11, {fill: SOFT})}</g>;
  let ladder = "";
  stations.forEach((_, i) => {
    if (i) ladder += `H${x(i)}V432`;
    else ladder = `M${x(0)} 432`;
    ladder += `H${x(i) + BOX}`;
    if (i < n - 1) ladder += "V400";
  });

  function save() {
    if (!svg.current) return;
    const copy = svg.current.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    copy.setAttribute("width", String(width));
    copy.setAttribute("height", "470");
    copy.removeAttribute("style");
    downloadText("factoryflow-value-stream-map.svg", copy.outerHTML, "image/svg+xml");
  }

  return <figure className="vsm"><figcaption><strong>{title}</strong>
    <button onClick={save}>Download map (SVG)</button></figcaption>
    <div className="table-wrap" tabIndex={0} role="group" aria-label="Scrollable value stream map">
      <svg ref={svg} viewBox={`0 0 ${width} 470`} role="img" fontFamily="Inter, Arial, sans-serif"
        style={{width: "100%", minWidth: width * 0.78, display: "block"}}
        aria-label={`${title}. Lead time ${num(stream.lead_min)} minutes, process time ${num(processing)} minutes.`}>
        <defs><marker id="vsm-tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M0 0 8 4 0 8z" fill={INK}/></marker></defs>
        <rect width={width} height="470" fill="#fff"/>
        {factoryIcon(LEFT, "Supply", simulated ? "Always available" : "Not in this file")}
        {factoryIcon(customerX, "Customer", `${factory.demand_units_per_shift} units/shift · takt ${num(takt, 2)} min`)}
        <g><rect x={width / 2 - 108} y="24" width="216" height="52" fill="#fff" stroke={INK} strokeWidth="1.6"/>
          {text(width / 2, 45, "Production control", 12, {fontWeight: 650})}
          {text(width / 2, 63, simulated ? "No order schedule in this model" : "Not in this file", 11, {fill: SOFT})}</g>
        <g fill="none" stroke={INK} strokeWidth="1.4">
          <path d={`M${customerX - 8} 50H${width / 2 + 116}`} strokeDasharray="5 4" markerEnd="url(#vsm-tip)"/>
          <path d={`M${LEFT + 26} 102V158`} strokeWidth="4" stroke="#8fa197"/><path d={`M${LEFT + 26} 150V164`} markerEnd="url(#vsm-tip)"/>
          <path d={`M${x(n - 1) + BOX} 196H${customerX + 62}V106`} strokeWidth="1.6" markerEnd="url(#vsm-tip)"/></g>
        {text((customerX + width / 2) / 2 + 52, 42, "Demand", 11, {fill: SOFT})}
        {text(x(n - 1) + BOX + 40, 188, "Finished units", 11, {fill: SOFT})}

        {stations.map((s, i) => {
          const data = stream.stations[i], left = x(i), middle = left + BOX / 2, gap = left - (PITCH - BOX) / 2;
          const link = factory.links[i - 1];
          const rows = [["C/T", `${num(s.components.reduce((t, c) => t + c.mean_min, 0), 2)} min`], ["Machines", String(s.servers)],
            ["Uptime", data.uptime == null ? "n/a" : pct(data.uptime, 1)], ["C/O", "Not modeled"]];
          return <g key={s.id}>
            <rect x={left} y="166" width={BOX} height="66" fill="#eaf3ec" stroke={INK} strokeWidth="1.6"/>
            {text(middle, 183, s.id, 13, {fontWeight: 700})}
            {twoLines(s.name).map((line, row) => <g key={row}>{text(middle, 201 + row * 14, line, 11)}</g>)}
            {rows.map(([label, value], row) => <g key={label}>
              <rect x={left} y={232 + row * 22} width={BOX} height="22" fill="#fff" stroke={INK} strokeWidth=".9"/>
              {text(left + 6, 247 + row * 22, label, 11, {textAnchor: "start", fill: SOFT})}
              {text(left + BOX - 6, 247 + row * 22, value, 11, {textAnchor: "end"})}</g>)}
            {i > 0 && <g>
              <path d={`M${gap} 172l17 29h-34z`} fill="#fff6d6" stroke={INK} strokeWidth="1.4"/>
              {text(gap, 196, "I", 13, {fontWeight: 700})}
              <path d={`M${left - PITCH + BOX + 4} 214H${left - 4}`} stroke={INK} strokeWidth="1.6" markerEnd="url(#vsm-tip)"/>
              {text(gap, 231, link.mode === "conveyor" ? "Conveyor" : "Handler", 10.5)}
              {data.inventory_before != null && text(gap, 250, `${num(data.inventory_before)} parts`, 11.5, {fontWeight: 650})}
              {data.inventory_before != null && text(gap, 265, `max ${data.inventory_max}`, 10.5, {fill: SOFT})}
              {text(gap, 392, num(data.handoff_before_min), 12.5, {fontWeight: i === longest ? 700 : 400})}
            </g>}
            {i === longest && <g>
              <path transform={`translate(${gap} 134) scale(1.3) translate(${-gap} -134)`} d={`M${gap} 108l8 9 12-5 0 11 14 1-7 9 12 6-13 4 3 10-14-3-5 10-10-7-10 7-5-10-14 3 3-10-13-4 12-6-7-9 14-1 0-11 12 5z`}
                fill="#ffd9c7" stroke="#b4481e" strokeWidth="1.3"/>
              {text(gap, 131, "Longest", 9.5, {fontWeight: 700, fill: "#7c2d0d"})}{text(gap, 142, "wait", 9.5, {fontWeight: 700, fill: "#7c2d0d"})}</g>}
            {text(middle, 449, num(data.operation_min), 12.5)}
          </g>;
        })}

        <path d={ladder} fill="none" stroke={INK} strokeWidth="1.8"/>
        {text(LEFT, 372, "Minutes per part", 11, {textAnchor: "start", fill: SOFT})}
        <g><rect x={summaryX} y="372" width="162" height="84" fill="#eaf3ec" stroke={INK} strokeWidth="1.4"/>
          {[["Lead time", `${num(stream.lead_min)} min`], [simulated ? "Process time" : "Station time", `${num(processing)} min`],
            [simulated ? "Process share" : "Station share", pct(share)]].map(([label, value], row) => <g key={label}>
              {text(summaryX + 9, 394 + row * 24, label, 12, {textAnchor: "start"})}
              {text(summaryX + 153, 394 + row * 24, value, 12.5, {textAnchor: "end", fontWeight: 700})}</g>)}</g>
      </svg></div>
    <p className="muted small">C/T is the planned cycle per part. The upper steps of the timeline are minutes between stations and the lower steps are minutes at a station
      ({num(between)} and {num(operation)} min in total). {simulated && <>The triangles show average parts waiting or moving between stations, with the space limit below. </>}
      Kitting, inspection and test count as process time. Decide which steps add value with the people who run them.</p>
  </figure>;
}
