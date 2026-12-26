import { useEffect, useRef, useState } from "react";
import { Section, num, usd } from "../components/common";
import { getJson } from "../services/api";
import { downloadText } from "../services/download";

type Hall = {name:string; basis:string; columns:number; bay_width_m:number; bay_depth_m:number; aisle_width_m:number;
  shift_min:number; machines:Record<string,{home:string;department:string}>;
  families:Record<string,{orders:number;route:string[]}>};
type Means = {loaded_m:number;empty_m:number;mean_lead_min:number;mean_machine_queue_min:number;finished_by_cutoff:number};
type Choice = {title:string; plan:{positions:Record<string,string>;reserved:string[];crossing:number|null};
  means:Means; paired_delta:{mean_lead_min:{lo:number;hi:number}};
  checks:{cost_usd:number;area_m2:number;all_machines_reachable_after_closure:Record<string,boolean>;
    moves:{machine:string;origin:string;destination:string;start_min:number;end_min:number;online_peers:string[]}[]};risks:string[]};
type Result = {hall:Hall;eligible_layouts:number;choices:Choice[];span:number;mix:Record<string,number>;
  decision:{option:number|null;reason:string};
  baseline:{positions:Record<string,string>;max_adjacent_bays:number;means:Means};seeds:number[];
  flow:{origin:string;destination:string;loads:number}[];ideal_sequence:string[];
  capacity:{machine:string;visits:number;required_min:number;available_min:number}[]};
type Brief = {budget_usd:number;span:number;mix:Record<string,number>;hall:Hall|null;priority:string};

function Floor({hall, positions, reserved = [], crossing = null, label}: {
  hall:Hall;positions:Record<string,string>;reserved?:string[];crossing?:number|null;label:string;
}) {
  const {columns,bay_width_m:w,bay_depth_m:d,aisle_width_m:a} = hall;
  const width = columns*w+a, height=2*(d+a);
  const occupied = Object.fromEntries(Object.entries(positions).map(([m,bay])=>[bay,m]));
  return <figure style={{margin:0}}><figcaption><strong>{label}</strong> · {width} × {height} m</figcaption>
    <svg className="plan" role="img" aria-label={label} viewBox={`0 0 ${width} ${height}`}>
      <rect width={width} height={height} fill="#bdd5e0"/>
      {["N","S"].map((side,row)=>Array.from({length:columns},(_,i)=>{
        const bay=side+(i+1), x=a+i*w, y=a+row*d;
        const isLine=reserved.includes(bay), isCross=crossing===i+1;
        return <g key={bay}><rect x={x} y={y} width={w} height={d}
          stroke="#63796e" strokeWidth=".07" fill={isLine?"#c5e99f":occupied[bay]?"#e7ddc8":"#f6f7ef"}/>
          {isCross && <rect x={x+(w-a)/2} y={y} width={a} height={d} fill="#bdd5e0"/>}
          <text x={x+.3} y={y+1.05} fontSize=".72" fill="#415748">{bay}</text>
          <text x={x+w/2} y={y+d/2+.4} textAnchor="middle" fontSize="1.05" fill="#17392b">
            {occupied[bay] ?? (isLine?"New line":isCross?"Aisle":"Free")}</text>
        </g>;
      }))}
    </svg></figure>;
}

function Results({result, index, select}: {result:Result;index:number;select:(i:number)=>void}) {
  const {hall, baseline, choices} = result;
  const chosen = choices[index];
  const metricsRow = (label:string, means:Means, cost:number, area:number, closure:string) =>
    <tr key={label}><th scope="row">{label}</th><td>{usd(cost)}</td><td>{area}</td><td>{num(means.loaded_m,0)}</td>
      <td>{num(means.empty_m,0)}</td><td>{num(means.mean_lead_min)}</td><td>{num(means.finished_by_cutoff)}</td><td>{closure}</td></tr>;
  return <>
    <Section title="Layout choices">
      {result.decision.option!==null && <p><strong>First choice · {choices[result.decision.option-1].title}</strong><br/>{result.decision.reason}</p>}
      <p>The current hall has at most {baseline.max_adjacent_bays} adjacent free {baseline.max_adjacent_bays===1?"bay":"bays"} in one row.
        The search found {result.eligible_layouts} eligible combinations of machine positions and crossings.</p>
      {!chosen && <p role="status"><strong>No layout meets this brief.</strong> The search allows one direct move per machine into an approved vacant bay. Review the budget or required space.</p>}
      <div className="table-wrap"><table><thead><tr><th>Layout</th><th>Move and aisle cost</th><th>Reserved m²</th>
        <th>Loaded m</th><th>Empty m</th><th>Lead min</th><th>Finished by {hall.shift_min} min</th><th>Any one crossing closed</th></tr></thead><tbody>
        {metricsRow("Current",baseline.means,0,0,"West closure splits hall")}
        {choices.map(c=>metricsRow(c.title,c.means,c.checks.cost_usd,c.checks.area_m2,
          Object.values(c.checks.all_machines_reachable_after_closure).every(Boolean)?"All machines reachable":"West closure splits hall"))}
      </tbody></table></div>
      <p className="muted small">Means over {result.seeds.length} paired order streams. Loaded and empty distance cover every order through completion, including work after cutoff. Lead time runs from release to final operation.</p>
      {chosen && <><label className="field">Inspect layout<select value={index} onChange={e=>select(Number(e.target.value))}>
        {choices.map((c,i)=><option key={c.title} value={i}>{c.title}</option>)}</select></label>
        <div className="floor-methods"><Floor hall={hall} positions={baseline.positions} label="Current hall"/>
          <Floor hall={hall} {...chosen.plan} label="Proposed hall"/></div>
        <p>Reserve {chosen.plan.reserved.join(" and ")} for the new line. The light blue lanes show forklift access.
          The paired 95% interval for the change in mean lead time is {num(chosen.paired_delta.mean_lead_min.lo)} to {num(chosen.paired_delta.mean_lead_min.hi)} min.
          Time in machine queues averages {num(chosen.means.mean_machine_queue_min)} min per order.</p></>}
    </Section>
    {chosen && <div className="grid2"><Section title="Relocation sequence">
      <p>One crew moves one machine at a time. Each destination must be empty before the move.</p>
      <div className="table-wrap"><table><thead><tr><th>Minute</th><th>Move</th><th>Bays</th><th>Department coverage</th></tr></thead><tbody>
        {chosen.checks.moves.map(m=><tr key={m.machine}><td>{m.start_min}–{m.end_min}</td><td>{m.machine}</td>
          <td>{m.origin} → {m.destination}</td><td>{m.online_peers.join(", ")} online</td></tr>)}</tbody></table></div>
      {!chosen.checks.moves.length && <p>The machines stay in their current bays.</p>}
      {chosen.plan.crossing!==null && <p>Mark the second crossing in column {chosen.plan.crossing} after the machine moves. Allow separate time for striping and reopening.</p>}
    </Section><Section title="Items for floor review"><ul>{chosen.risks.map(r=><li key={r}>{r}</li>)}</ul></Section></div>}
    <details className="card"><summary>Capacity, material flow and ideal layout</summary>
      <p>The ideal single-row sequence minimizes loaded bay-to-bay steps on an unconstrained straight line. Each machine occupies one equal-width bay.</p>
      <p><strong>{result.ideal_sequence.join(" → ")}</strong></p>
      <div className="grid2"><div className="table-wrap"><table><caption>Machine capacity per shift</caption><thead><tr>
        <th>Machine</th><th>Visits</th><th>Required min</th><th>Installed min</th></tr></thead><tbody>
        {result.capacity.map(r=><tr key={r.machine}><td>{r.machine}</td><td>{r.visits}</td><td>{r.required_min}</td><td>{r.available_min}</td></tr>)}</tbody>
      </table></div><div className="table-wrap"><table><caption>Loaded transfers per order cohort</caption><thead><tr>
        <th>From</th><th>To</th><th>Loads</th></tr></thead><tbody>{result.flow.map(r=><tr key={r.origin+r.destination}>
          <td>{r.origin}</td><td>{r.destination}</td><td>{r.loads}</td></tr>)}</tbody></table></div></div>
    </details></>;
}

export default function HallPlanning() {
  const [hall,setHall] = useState<Hall|null>(null);
  const [budget,setBudget] = useState("65000"), [span,setSpan] = useState("2");
  const [mix,setMix] = useState<Record<string,string>>({});
  const [result,setResult] = useState<Result|null>(null), [index,select] = useState(0);
  const [busy,setBusy] = useState(""), [error,setError] = useState("");
  const file=useRef<HTMLInputElement>(null);
  const [priority,setPriority]=useState("access");
  useEffect(()=>{
    let active=true;
    getJson<Hall>("/api/planning/hall").then(h=>{
      if (active) {setHall(h);setMix(Object.fromEntries(Object.entries(h.families).map(([k,f])=>[k,String(f.orders)])));}
    }).catch(e=>active && setError(String(e)));
    return ()=>{active=false;};
  },[]);
  const brief:Brief = {budget_usd:Number(budget),span:Number(span),mix:Object.fromEntries(Object.entries(mix).map(([k,v])=>[k,Number(v)])),hall,priority};
  const post = {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(brief)};
  function clear() {setResult(null);setError("");select(0);}
  async function run(e:React.FormEvent) {
    e.preventDefault(); clear(); setBusy("Searching layouts and replaying the order book…");
    try {
      const found=await getJson<Result>("/api/planning/study",post);
      select((found.decision.option ?? 1)-1); setResult(found);
    }
    catch (e) {setError(String(e));} finally {setBusy("");}
  }
  async function importHall(input:File) {
    setBusy("Checking the hall and routings…"); setError("");
    try {
      const h=await getJson<Hall>("/api/planning/hall",{method:"POST",headers:{"Content-Type":"application/json"},body:await input.text()});
      clear(); setHall(h); setSpan(String(Math.min(Number(span),h.columns)));
      setMix(Object.fromEntries(Object.entries(h.families).map(([k,f])=>[k,String(f.orders)])));
    } catch(e) {setError("Hall import failed. "+String(e));} finally {setBusy("");}
  }
  async function download() {
    setBusy("Preparing drawings and tables…");setError("");
    try {
      const res=await fetch("/api/planning/files",post);
      if(!res.ok) throw Error("Planning file export failed ("+res.status+").");
      const url=URL.createObjectURL(await res.blob());
      const a=document.createElement("a"); a.href=url; a.download="factoryflow-hall-planning.zip"; a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(e) {setError(String(e));} finally {setBusy("");}
  }
  return <div className="page floor-data"><header className="studio-page-title"><h1>Make room for a new line</h1>
    <p>Choose a floor reservation, relocation budget and product mix. Compare the cost of keeping both sides of the hall accessible.</p></header>
    {hall && <Section title="Planning brief"><form onSubmit={run}><fieldset disabled={!!busy} className="controls">
      <label className="field">Relocation and aisle budget (USD)<input type="number" min="0" max="1000000" required value={budget}
        onChange={e=>{clear();setBudget(e.target.value);}}/></label>
      <label className="field">New line footprint<select value={span} onChange={e=>{clear();setSpan(e.target.value);}}>
        {Array.from({length:hall.columns},(_,i)=><option key={i} value={i+1}>{(i+1)*hall.bay_width_m} × {hall.bay_depth_m} m ({(i+1)*hall.bay_width_m*hall.bay_depth_m} m²)</option>)}</select></label>
      {Object.entries(mix).map(([family,n])=><label key={family} className="field">{family} orders<input required type="number" min="0" max="200" value={n}
        onChange={e=>{clear();setMix({...mix,[family]:e.target.value});}}/></label>)}
      <label className="field">First choice<select value={priority} onChange={e=>{clear();setPriority(e.target.value);}}>
        <option value="access">Maintain access after a crossing closes</option><option value="travel">Shortest loaded travel</option>
        <option value="cost">Lowest move and aisle cost</option></select></label>
      <button type="submit">Find layouts</button></fieldset></form>
      <p><strong>{hall.name}</strong> · {hall.basis}. {Object.keys(hall.machines).length} machines in {hall.columns*2} operating bays.</p>
      <details><summary>Hall inputs and machine routings</summary>
        <p>Use the hall JSON to supply a two-row block plan, approved machine bays, move costs, outages and product routes.
          Each product follows its listed machines with one forklift for interoperation moves.</p>
        <div className="controls"><button disabled={!!busy} onClick={()=>downloadText("planning-hall.json",JSON.stringify(hall,null,2),"application/json")}>Download hall inputs</button>
          <button disabled={!!busy} onClick={()=>file.current?.click()}>Import hall inputs</button>
          <input hidden type="file" accept=".json,application/json" ref={file} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void importHall(f);}}/></div>
        {Object.entries(hall.families).map(([k,f])=><p key={k}><strong>{k}</strong> · {f.route.join(" → ")}</p>)}</details>
      {result && <button disabled={!!busy} onClick={download}>Download CAD and planning tables</button>}</Section>}
    {!hall && !error && <p role="status">Loading hall geometry…</p>}
    {busy && <p role="status">{busy}</p>}{error && <p role="alert" className="error">{error}</p>}
    {result && <Results result={result} index={index} select={select}/>}</div>;
}
