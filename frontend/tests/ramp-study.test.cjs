const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const loaded = import(pathToFileURL(path.resolve(__dirname,"../public/ramp-review/model.js")));
async function model(){ await loaded; return globalThis.RampStudy; }

test("an integrated shift counts each upstream ID once and respects the cutoff", async () => {
  const m = await model();
  const settings = {...m.defaults, batch:1, yieldPct:100, wip:10, feedLimit:1};
  const rows = Array(3).fill([90,1,1,1,0,1]);
  const feed = {seed:42, replication:0, minutes:30, arrivals:[
    {part_id:"early", minute:5}, {part_id:"late", minute:29}
  ]};
  const result = m.linkedShift(rows,settings,feed,"moveseq");
  for (const mode of [result.baseline, result.trial]) {
    assert.deepEqual(mode.ledger, [
      {partId:"early", arrival:5, status:"shipped", minute:9},
      {partId:"late", arrival:29, status:"in cell", minute:null}
    ]);
    assert.deepEqual([mode.shipped, mode.rejected, mode.remaining], [1,0,1]);
  }
  assert.equal(m.linkedShift(rows,settings,{...feed,arrivals:[]},"keep").baseline.shipped,0);
  const rejects = m.linkedShift(rows,{...settings,yieldPct:0},feed,"keep").trial;
  assert.deepEqual([rejects.shipped,rejects.rejected,rejects.remaining],[0,1,1]);
});

test("one fixture and one person ship only packed pieces at the cutoff", async()=>{
  const m=await model(), parts=Array.from({length:5},()=>({ready:0,x:[1,1,2,1,0,1],good:true}));
  const run=minutes=>m.shift(parts,{...m.defaults,wip:5,minutes},m.plans[0],true);
  assert.equal(run(9.9).shipped,1); assert.equal(run(10).shipped,2);
  assert.equal(run(10).busy,.6); assert.equal(run(10).auto,.4);
  parts[0].good=false; assert.equal(run(10).shipped,1);
});
test("late incomplete tote waits, opening WIP is already available", async()=>{
  const m=await model(), parts=[0,1,2,3].map(ready=>({ready,x:[1,.2,.2,.2,0,.2],good:true}));
  const c={...m.defaults,batch:2,wip:1,minutes:10};
  const b=m.shift(parts,c,m.plans[0]), single=m.shift(parts,c,m.plans.find(p=>p.single));
  assert.equal(b.arrivals,3); assert.equal(b.shipped,3); assert.equal(single.shipped,4);
});
test("two automatic dwells overlap while a single operator serializes both unloads",async()=>{
  const m=await model(), parts=Array.from({length:8},()=>({ready:0,x:[1,1,3,1,0,1],good:true}));
  const c={...m.defaults,wip:8,minutes:10}, p=m.plans.find(p=>p.id==="tester");
  const s=m.shift(parts,c,p,true);
  // Load A at 0 and B at 1. They dwell together at 2. Unload at 4 and 5, then pack at 6 and 7.
  assert.equal(s.snapshots.find(e=>e.t===2).testing,2);
  assert.deepEqual(s.snapshots.filter(e=>e.t>=4 && e.t<=7).map(e=>e.operator),["unload","unload","pack","pack"]);
  assert.equal(s.shipped,2);assert.equal(s.busy,.8);
});
test("durations and timestamp logs preserve touch time while excluding operator waiting",async()=>{
  const m=await model(), rows=Array(3).fill([1,.5,2,.5,.25,1]);
  const header="feed_start,feed_end,walk_start,load_start,test_start,test_end,unload_start,unload_end,pack_start,pack_end";
  const log=[header,...Array(3).fill("0,1,2,2.25,2.75,4.75,6,6.5,7,8")].join("\n");
  assert.deepEqual(m.parseCSV(log),rows);assert.deepEqual(m.parseCSV(m.csv(rows)),rows);
  assert.throws(()=>m.parseCSV(log.replace("2.75,4.75","2.75,1.5")),/ordered/);
  assert.throws(()=>m.parseCSV(m.csv(rows).replace("0.25","")),/invalid/);
});
test("line conditions change the highest-value feasible plan at the same commitment", async()=>{
  const m=await model();
  for(const [key,expected] of [["fixture","testseq"],["labor","both"],["batch","flow"]]){
    const c={...m.defaults,batch:m.presets[key].batch}, a=m.analyze(m.example(key),c);
    assert.equal(a.pick.id,expected);assert.equal(a.results[0].value,0);
    assert.ok(a.results.every(p=>p.busy<=1+1e-12 && p.auto<=1+1e-12 && p.meet<=1));
    assert.equal(a.pick.value,Math.max(...a.results.filter(p=>p.eligible).map(p=>p.value)));
  }
});
test("route sensitivity and service policy separate modeled output from eligibility",async()=>{
  const m=await model(), rows=m.example("labor");
  for(const [walkSeconds,target,hits,qualifies] of [[40,95,148,false],[40,90,148,true],[45,95,157,true]]){
    const c={...m.defaults,batch:3,walkSeconds,target},a=m.analyze(rows,c),p=a.results.find(x=>x.id==="moveseq");
    assert.equal(p.hits,hits);assert.equal(p.eligible,qualifies);assert.equal(p.capex,0);
    assert.equal(p.capitalPerDailyUnit,0);
    assert.equal(a.results[0].capitalPerDailyUnit,null);
    const staff=a.results.find(x=>x.id==="staff");assert.equal(staff.hits,133);assert.equal(staff.perShift,360);
  }
});
test("the same unplanned reset pauses one fixture and delays its completion",async()=>{
  const m=await model(), plan=m.plans[0],parts=[{ready:0,x:[1,1,2,1,0,1],good:true,stops:[.5,1.5]}];
  const c={...m.defaults,wip:1,stopSeconds:30,minutes:6},trial=m.shift(parts,c,plan,true);
  assert.deepEqual(trial.snapshots.filter(s=>s.fixtures[0]==="stopped").map(s=>s.t),[1.5,3]);
  assert.equal(trial.stopMinutes,1);assert.deepEqual(trial.dispatch,[6]);assert.equal(trial.auto,2/6);
  assert.equal(m.shift(parts,{...c,minutes:5.9},plan).shipped,0);
});
test("explicit stops leave the paired arrivals and quality marks intact and avoid double counting",async()=>{
  const m=await model(),rows=m.example("fixture"),c={...m.defaults,stopsPerHour:50,stopSeconds:45};
  const initial=m.inputs(rows,c,101),stressed=m.inputs(rows,{...c,stopMode:"separate"},101);
  assert.ok(initial.every(p=>p.stops.length===0));assert.ok(stressed.some(p=>p.stops.length));
  assert.deepEqual(initial.map(p=>[p.x,p.ready,p.good]),stressed.map(p=>[p.x,p.ready,p.good]));
  assert.ok(m.shift(stressed,c,m.plans[0]).shipped<m.shift(initial,c,m.plans[0]).shipped);
});
test("itemized trial outlay, usable sales and implementation lead govern payback",async()=>{
  const m=await model(), rows=m.example("labor"),c={...m.defaults,batch:3,cartEquipment:500,cartSetup:240,cartMaterials:50,cartInterruption:110,cartWeeks:2};
  const a=m.analyze(rows,c),p=a.results.find(x=>x.id==="moveseq");
  const sold=m.plans.find(x=>x.id==="moveseq");
  let benefit=0;
  for(let i=0;i<a.n;i++){
    const work=m.inputs(rows,c,41003+i*7919);
    benefit+=Math.min(c.demand,m.shift(work,c,sold).shipped)-Math.min(c.demand,m.shift(work,c,m.plans[0]).shipped);
  }
  assert.equal(p.upfront,900);assert.equal(p.capex,500);
  assert.equal(p.paybackShifts,900/(benefit*c.margin/a.n));assert.equal(p.paybackWeeks,2+p.paybackShifts*52/c.shifts);
  assert.equal(p.capitalPerDailyUnit,500/p.gain);
  const short=m.analyze(rows,{...c,demandWeeks:1}).results.find(x=>x.id===p.id);
  assert.equal(short.paybackShifts,null);assert.equal(short.value,-900);
  const twoShifts=m.analyze(rows,{...c,shiftsPerDay:2}).results.find(x=>x.id===p.id);
  assert.equal(twoShifts.capitalPerDailyUnit,p.capitalPerDailyUnit/2);
});
test("high-output plans cannot pass unavailable space, labor, budget or lead time", async()=>{
  const m=await model(), c={...m.defaults,space:0,helper:false,budget:0,weeks:0};
  const a=m.analyze(m.example("fixture"),c);
  assert.equal(a.pick,null);const both=a.results.find(p=>p.id==="both");
  assert.equal(both.reasons.length,4);assert.ok(both.meet>=.95);
});
test("sales capped at demand and changing quotes do not change physical output",async()=>{
  const m=await model(), r=m.example("fixture"),c={...m.defaults,demand:1,shifts:100,years:1,discount:0};
  const a=m.analyze(r,c,20), b=m.analyze(r,{...c,testerCost:c.testerCost+1000},20);
  const t=a.results.find(p=>p.id==="tester"), u=b.results.find(p=>p.id==="tester");
  assert.equal(t.shipped,u.shipped);assert.equal(Math.round(t.value-u.value),1000);
  assert.equal(t.value,-c.testerCost-7000*(1-10/52));assert.equal(a.pick.id,"keep");
});
test("adding equipment cannot break upstream supply or downstream shipping limits",async()=>{
  const m=await model(),rows=m.example("fixture");
  for(const patch of [{feedLimit:96,wip:0},{exitLimit:96}]){
    const a=m.analyze(rows,{...m.defaults,...patch},20);
    assert.equal(a.pick,null); assert.ok(a.results.every(p=>p.hi<=96 && p.meet===0));
  }
});
test("the floor trace preserves the decision runs and accounts for released units at every event",async()=>{
  const m=await model();
  for(const key of Object.keys(m.presets)){
    const c={...m.defaults,batch:m.presets[key].batch,exitLimit:102};
    const inputs=m.inputs(m.example(key),c,41003);
    for(const plan of m.plans){
      const ref=m.shift(inputs,c,plan),r=m.shift(inputs,c,plan,true);
      assert.equal(r.shipped,ref.shipped);assert.equal(r.dispatch.length,r.shipped);
      assert.ok(r.dispatch.every((t,i,a)=>t<=c.minutes && (!i||t>=a[i-1])));
      assert.ok(r.snapshots.every(s=>s.arrived-s.loaded===s.q && s.staged>=0
        && s.testing===s.fixtures.filter(f=>f==="testing").length && s.fixtures.length===(plan.two?2:1)));
    }
  }
});

test("each of the 12 missed cart trials replays its recorded baseline and trial at cutoff", async () => {
  const m = await model();
  const rows = m.example("labor");
  const config = { ...m.defaults, batch: 3 };
  const study = m.analyze(rows, config);
  const trial = study.results.find(plan => plan.id === "moveseq");
  const missedShifts = trial.counts.flatMap((good, i) => good < config.demand ? [i + 1] : []);
  assert.deepEqual(missedShifts, [5, 7, 39, 45, 84, 101, 105, 106, 118, 137, 158, 160]);

  for (const number of missedShifts) {
    const index = number - 1;
    const pair = m.replay(rows, config, study, trial.id, index);
    assert.equal(pair.index, index);
    assert.equal(pair.results[0].dispatch.length, study.results[0].counts[index]);
    assert.equal(pair.results[1].dispatch.length, trial.counts[index]);
  }

  const [baseline, cart] = m.replay(rows, config, study, trial.id, 4).results;
  assert.deepEqual([baseline.dispatch.length, cart.dispatch.length], [74, 109]);
  for (const [row, queue, fixture] of [[baseline, 7, "free"], [cart, 3, "testing"]]) {
    const event = row.trace.findLast(point => point.t <= 47);
    assert.deepEqual([event.q, event.fixtures[0], event.operator], [queue, fixture, "pack"]);
  }
});

test("replay uses the requested seed and the same supply, work and quality marks for all nine plans", async () => {
  const m = await model();
  const rows = m.example("batch");
  const config = { ...m.defaults, minutes: 75, wip: 0, batch: 6,
    stopMode: "separate", stopsPerHour: 45, stopSeconds: 30, yieldPct: 78, exitLimit: 15 };
  const seed = 90317;
  const study = m.analyze(rows, config, 5, seed);
  for (let index = 0; index < study.n; index++) {
    const parts = m.inputs(rows, config, seed + 7919 * index);
    for (const plan of m.plans) {
      const pair = m.replay(rows, config, study, plan.id, index);
      assert.deepEqual(pair.results.map(row => row.id), plan.id === "keep" ? ["keep"] : ["keep", plan.id]);
      for (const row of pair.results) {
        const expected = m.shift(parts, config, m.plans.find(candidate => candidate.id === row.id), true);
        assert.deepEqual(row.trace, expected.snapshots);
        assert.deepEqual(row.dispatch, expected.dispatch);
        assert.deepEqual(row.packing, expected.packing);
        assert.equal(row.dispatch.length, row.counts[index]);
      }
    }
  }
  for (const index of [-1, 0.5, 5, NaN, "2"])
    assert.throws(() => m.replay(rows, config, study, "keep", index), /shift/);
  assert.throws(() => m.replay(rows, config, study, "unknown-plan", 0), /plan/);
});

test("replay applies the same defaults as the original forecast", async () => {
  const m = await model();
  const rows = m.example("labor");
  const config = { batch: 3 };
  const study = m.analyze(rows, config, 5);
  const { results } = m.replay(rows, config, study, "moveseq", 4);
  assert.deepEqual(results.map(row => row.dispatch.length), [74, 109]);
});
