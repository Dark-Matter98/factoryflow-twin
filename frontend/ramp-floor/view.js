import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { group,box,plaque,batch,actuator,tester,kit,person,hall,loc,m,concrete } from "./geometry.js";

const clamp=x=>Math.max(0,Math.min(1,x)),ease=x=>clamp(x)**2*(3-2*clamp(x));
const lerp=(a,b,k)=>a+(b-a)*k;
const mix=(a,b,k)=>a.map((v,i)=>lerp(v,b[i],k));
function latest(array,time,get){
  let low=0,high=array.length;
  while(low<high){const mid=(low+high)>>>1;if(get(array[mid])<=time)low=mid+1;else high=mid;}
  return low-1;
}
const cameraViews={
  cell:{eye:[7.5,8.2,15.8],at:[-.35,.78,-.45]},
  test:{eye:[5.5,4.65,9.5],at:[.75,1.02,-1]},
  kit:{eye:[6.9,6.65,10.8],at:[.95,.65,.65]},
  transfer:{eye:[-4.5,5.6,9.8],at:[-4.4,.78,-.4]},
  line:{eye:[10.9,8.2,16.7],at:[.1,.68,-1.15]}
};
function fixtureFront(s){const [x,z]=loc.test[Math.max(0,s)];return [x,z+1.15];}
const packFront=[loc.pack[0]-.4,loc.pack[1]+1.05];
function routeMotion(row){
  const actions=[];let origin=fixtureFront(0),key="";
  for(const pt of row.trace){
    if(pt.operator==="idle")continue;
    const id=[pt.start,pt.operator,pt.station].join("/");
    if(key===id)continue;key=id;
    const dest=pt.operator==="pack"?packFront:fixtureFront(pt.station);
    actions.push({pt,origin,dest});origin=dest;
  }
  return actions;
}
function walkPose(actions,t,cart){
  const idx=latest(actions,t,a=>a.pt.start);
  if(idx<0)return {pos:fixtureFront(0),step:0,work:0,angle:Math.PI};
  const {pt,origin,dest}=actions[idx],dt=t-pt.start;
  let from=origin,to=dest,frac=1,moving=false;
  if(pt.operator==="load" && dt<pt.walk && pt.walk>.001){
    const pick=[cart[0],cart[1]-.70];
    if(dt<pt.walk*.49){to=pick;frac=dt/(pt.walk*.49);}
    else{from=pick;frac=(dt-pt.walk*.49)/(pt.walk*.51);}
    moving=true;
  }else if(pt.operator!=="load" && dt<Math.min(.22,(pt.end-pt.start)*.27)){
    frac=dt/Math.min(.22,(pt.end-pt.start)*.27);moving=true;
  }
  const pos=mix(from,to,ease(frac)),dx=to[0]-from[0],dz=to[1]-from[1];
  moving=moving&&Math.hypot(dx,dz)>.15;
  return {pos,angle:moving?Math.atan2(dx,dz):Math.PI,
    step:moving?Math.sin(frac*Math.PI*6):0,work:!moving&&t<pt.end?1:0};
}
function pose(actor,{pos,angle,step,work},t){
  actor.g.position.set(pos[0],Math.abs(step)*.025,pos[1]);actor.g.rotation.y=angle;
  actor.legs.forEach((v,i)=>v.rotation.x=step*(i?-.44:.44));
  actor.arms.forEach((v,i)=>v.rotation.x=work?-.72-.16*Math.sin(t*9+i):step*(i?.39:-.39));
}
function pool(scene,template,n){
  const matrices=template.children.map(g=>{
    const o=new T.InstancedMesh(g.geometry,g.material,n);o.frustumCulled=false;
    o.castShadow=true;o.receiveShadow=true;scene.add(o);return o;
  });
  const dummy=new T.Object3D();
  return function draw(points){
    for(const obj of matrices)obj.count=points.length;
    for(let i=0;i<points.length;i++){
      const [x,y,z]=points[i];dummy.position.set(x,y,z);dummy.updateMatrix();
      for(const mesh of matrices)mesh.setMatrixAt(i,dummy.matrix);
    }
    for(const obj of matrices)obj.instanceMatrix.needsUpdate=true;
  };
}
function slot(center,index,queue){
  const cols=4,per=12,layer=Math.floor(index/per),i=index%per;
  return [center[0]-.96+(i%cols)*.57,(queue?.897:.845)+layer*.32,center[1]-.46+Math.floor(i/cols)*.46];
}
function shadowMap(){
  const cv=document.createElement("canvas");cv.width=cv.height=96;
  const ctx=cv.getContext("2d"),g=ctx.createRadialGradient(48,48,3,48,48,47);
  g.addColorStop(0,"rgba(25,40,34,.35)");g.addColorStop(.56,"rgba(25,40,34,.18)");g.addColorStop(1,"rgba(25,40,34,0)");
  ctx.fillStyle=g;ctx.fillRect(0,0,96,96);return new T.CanvasTexture(cv);
}
export function createFloor(canvas){
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false,preserveDrawingBuffer:true,powerPreference:"high-performance"});
  renderer.setPixelRatio(Math.min(1.6,window.devicePixelRatio||1));
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap;
  renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.18;
  const scene=new T.Scene();scene.background=new T.Color("#c9d8d6");scene.fog=new T.FogExp2("#bdd1d1",.018);
  const camera=new T.PerspectiveCamera(36,1,.12,95);
  const controls=new OrbitControls(camera,canvas);controls.minDistance=4.6;controls.maxDistance=31;
  controls.maxPolarAngle=Math.PI*.47;controls.minPolarAngle=.15;controls.enablePan=true;controls.target.set(0,.7,0);
  scene.add(new T.HemisphereLight("#eef7ff","#a3a99a",1.60));
  const sun=new T.DirectionalLight("#fff0d5",3.1);sun.position.set(-7,13,6);sun.castShadow=true;
  Object.assign(sun.shadow.camera,{left:-15,right:15,top:13,bottom:-12,near:.5,far:45});
  sun.shadow.mapSize.set(2048,2048);sun.shadow.bias=-.00025;sun.shadow.normalBias=.018;
  sun.target.position.set(-1,0,-1);scene.add(sun,sun.target);
  concrete();hall(scene);
  const shade=new T.MeshBasicMaterial({map:shadowMap(),transparent:true,depthWrite:false});
  function contact(p,x,z,w,d){
    const o=new T.Mesh(new T.PlaneGeometry(w,d),shade);o.rotation.x=-Math.PI/2;o.position.set(x,.024,z);p.add(o);return o;
  }
  const fixtures=loc.test.map(([x,z],i)=>{
    const root=group(scene,x,0,z);const assembly=tester(root,i+1);contact(root,0,0,3.35,2.25);
    return {root,...assembly};
  });
  const cartRoot=group(scene);kit(cartRoot);contact(cartRoot,0,0,1.9,1.3);
  const actors=[person(scene),person(scene,true)];
  for(const [x,z] of [loc.feed,loc.queue,loc.pack])contact(scene,x,z,3.6,2.4);
  const pad=group(scene,loc.test[1][0],0,loc.test[1][1]);
  for(const x of [-1.17,1.17])for(const z of [-.85,.85]){
    box(pad,x-Math.sign(x)*.2,.024,z,.42,.018,.056,m.amber);
    box(pad,x,.025,z-Math.sign(z)*.16,.056,.019,.35,m.amber);
  }
  const id=plaque(pad,"FT–02  /  SPACE",0,.029,0,1.26,.25,"#77857a","#f7efbf");
  id.rotation.x=-Math.PI/2;batch(pad);
  const template=actuator(), drawParts=pool(scene,template,110);
  const route=group(scene);
  const pathMaterial=new T.MeshBasicMaterial({color:"#fbe678"});
  for(let i=0;i<18;i++)box(route,0,.033,0,.074,.012,.15,pathMaterial);
  let study,baseline,proposed,currentMix=0,targetMix=0,minute=0,span=450,lastClock,playing=true;
  let view="cell",timeline=null,film=false,oldSize="",needsDraw=true,lastInfo;
  const v=new T.Vector3();
  function aim(key,drift=0){
    view=key;const spec=cameraViews[key];const eye=[...spec.eye];
    eye[0]+=drift;camera.position.fromArray(eye);controls.target.fromArray(spec.at);controls.update();needsDraw=true;
  }
  function resize(){
    const w=Math.max(1,Math.round(canvas.clientWidth)),h=Math.max(1,Math.round(canvas.clientHeight));
    if(oldSize===w+"x"+h)return;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.zoom=Math.min(1,camera.aspect/1.60);camera.updateProjectionMatrix();oldSize=w+"x"+h;needsDraw=true;
  }
  function data(a,c,plan,reset){
    study=a;span=c.minutes;
    baseline=a.results[0];proposed=a.results.find(p=>p.id===plan)||baseline;
    for(const p of [baseline,proposed])if(!p.motion)p.motion=routeMotion(p);
    timeline=c;
    if(reset){
      targetMix=currentMix=0;
      const release=proposed.single?baseline.trace.find(pt=>pt.t>0 && pt.lastRelease===pt.t && pt.releasedNow>1):null;
      const walk=proposed.move?baseline.trace.find(pt=>pt.t>10 && pt.operator==="load" && pt.walk>.5):null;
      minute=Math.min(span,release?Math.max(0,release.t-1.2):walk?walk.start:18);
      aim("cell");playing=!matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
    else{targetMix=1;}
    needsDraw=true;draw();
  }
  function draw(){
    if(!study)return;resize();
    const blend=ease(currentMix),p=blend>=.50?proposed:baseline;
    const pt=p.trace[Math.max(0,latest(p.trace,minute,s=>s.t))];
    const hasSecond=proposed.two?blend:0;
    fixtures[1].root.visible=hasSecond>.008;
    fixtures[1].root.position.set(loc.test[1][0],0,loc.test[1][1]-2.7*(1-hasSecond));
    // Introduce the new bench from the back aisle while the paired shift clock is held.
    fixtures[1].root.scale.setScalar(Math.min(1,hasSecond*5));
    const workPoint=fixtureFront(0),zeroWalk=[workPoint[0],workPoint[1]+.70];
    // The cart has a proposed physical location. Its measured time saving is a separate input.
    const cart=mix(loc.kit,zeroWalk,proposed.move?blend*.82:0);
    cartRoot.position.set(cart[0],0,cart[1]);
    for(let i=0;i<2;i++){
      const testing=pt.fixtures[i]==="testing";
      const stopped=pt.fixtures[i]==="stopped";
      fixtures[i].lamp.material=stopped?m.amber:testing?m.green:m.off;fixtures[i].head.position.y=testing||stopped?-.14:.12;
    }
    const points=[];
    const elapsed=minute-pt.lastRelease;
    for(let i=0;i<Math.min(48,pt.q);i++){
      const pos=slot(loc.queue,i,true);
      if(pt.lastRelease>0 && elapsed<.32 && i>=pt.q-pt.releasedNow){
        const j=Math.max(0,i-(pt.q-pt.releasedNow));
        const f=ease(elapsed/.32);const origin=slot(loc.feed,j,false);
        points.push(mix(origin,pos,f));
      }else points.push(pos);
    }
    // Even an immediately claimed unit crosses the transfer bridge in the illustration.
    // Its measured wait remains zero in the discrete-event trace.
    if(pt.lastRelease>0 && elapsed<.32 && pt.q<pt.releasedNow && pt.operator==="load")
      points.push(mix(slot(loc.feed,0,false),slot(loc.queue,0,true),ease(elapsed/.32)));
    for(let i=0;i<Math.min(48,pt.staged);i++)points.push(slot(loc.feed,i,false));
    pt.fixtures.forEach((state,i)=>{if(state!=="free" && (state!=="load"||minute>=pt.start+pt.walk))
      points.push([loc.test[i][0],1.125,loc.test[i][1]+.08]);});
    drawParts(points);
    const motion=walkPose(p.motion,minute,cart);pose(actors[0],motion,minute);
    actors[1].g.visible=Boolean(p.staff);
    if(p.staff){const i=latest(p.packing,minute,x=>x[0]);pose(actors[1],{pos:[loc.pack[0]+.42,packFront[1]],angle:Math.PI,step:0,work:i>=0 && minute<p.packing[i][1]},minute);}
    const routeOn=proposed.move || view==="kit";route.visible=routeOn;
    const a=fixtureFront(0),b=[cart[0],cart[1]-.7];const len=Math.hypot(b[0]-a[0],b[1]-a[1]);
    route.children.forEach((o,i)=>{
      const d=(i+.5)*.34;o.visible=d<len;
      if(o.visible){o.position.set(lerp(a[0],b[0],d/len),.036,lerp(a[1],b[1],d/len));o.rotation.y=Math.atan2(b[0]-a[0],b[1]-a[1]);}
    });
    renderer.render(scene,camera);
    lastInfo={minute,mode:blend>=.5?"trial":"current",plan:p.id,planName:p.name,
      activeTesters:pt.testing,fixtures:pt.fixtures,waiting:pt.q,staged:pt.staged,operator:pt.operator,
      shipped:latest(p.dispatch,minute,t=>t)+1,cart,operatorPos:motion.pos,shownQueue:Math.min(pt.q,48),
      batch:p.single?1:timeline.batch,service:p.meet,hits:p.hits,upfront:p.upfront,perShift:p.perShift,
      paybackShifts:p.paybackShifts,npv:p.value,years:timeline.years,packStaff:Boolean(p.staff),shiftLength:span,
      hasSecond:fixtures[1].root.visible,play:playing,view};
    if(!film)document.dispatchEvent(new CustomEvent("floor-frame",{detail:lastInfo}));needsDraw=false;
  }
  function loop(now){
    const dt=lastClock?Math.min(.10,(now-lastClock)/1000):0;lastClock=now;
    if(!film && canvas.getBoundingClientRect().bottom>0 && !document.hidden){
      if(Math.abs(targetMix-currentMix)>.0001){currentMix+=Math.sign(targetMix-currentMix)*Math.min(Math.abs(targetMix-currentMix),dt/.95);needsDraw=true;}
      else if(playing && study){minute=Math.min(span,minute+dt*.70);if(minute>=span)playing=false;needsDraw=true;}
      if(needsDraw)draw();
    }
    requestAnimationFrame(loop);
  }
  controls.addEventListener("change",()=>{needsDraw=true;});
  new ResizeObserver(()=>{resize();needsDraw=true;}).observe(canvas);
  aim("cell");requestAnimationFrame(loop);
  return {data,aim,seek(t){playing=false;minute=Math.max(0,Math.min(span,t));needsDraw=true;draw();},
    toggle(){if(minute>=span)minute=0;playing=!playing;needsDraw=true;},
    mode(trial,instant=false){
      targetMix=trial?1:0;needsDraw=true;
      if(instant || matchMedia("(prefers-reduced-motion: reduce)").matches){currentMix=targetMix;draw();}
    },
    project(x,y,z){v.set(x,y,z).project(camera);return [(1+v.x)/2,(1-v.y)/2];},
    info(){return lastInfo;},
    filmFrame({t,blend=0,cam="cell",drift=0}){
      film=true;minute=t;targetMix=blend>=.5?1:0;currentMix=blend;aim(cam,drift);draw();return lastInfo;
    }};
}
