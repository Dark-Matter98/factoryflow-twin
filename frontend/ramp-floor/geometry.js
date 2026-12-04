import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const boxGeo=new T.BoxGeometry(1,1,1), cylGeo=new T.CylinderGeometry(1,1,1,14);
const sphereGeo=new T.SphereGeometry(1,16,12);
export const group=(parent,x=0,y=0,z=0)=>{
  const g=new T.Group();g.position.set(x,y,z);parent?.add(g);return g;
};
const mat=(color,metalness=0,roughness=.64)=>new T.MeshStandardMaterial({color,metalness,roughness});
export const m={
  steel:mat("#b2c1c1",.43,.38),frame:mat("#5e7276",.35),dark:mat("#28383e",.27),
  ivory:mat("#e4e7dc",.12),teal:mat("#197673",.23),light:mat("#8dc1ad",.16),
  amber:mat("#ffae34",.15),blue:mat("#326884",.12),floor:mat("#a8b2ab"),wall:mat("#d4ddd5"),
  white:mat("#eef2dd"),rubber:mat("#243033"),wood:mat("#be925f"),carton:mat("#ba8652"),
  navy:mat("#284656"),skin:mat("#a76f51"),vest:mat("#ff9b31"),silver:mat("#dbe588",.16),
  green:new T.MeshBasicMaterial({color:"#80f5b2"}),off:mat("#436154"),red:mat("#ac5042"),
  glass:new T.MeshStandardMaterial({color:"#8ccac6",transparent:true,opacity:.21,roughness:.26,depthWrite:false,side:T.DoubleSide}),
};
function mesh(parent,g,x,y,z,a,b,c,material){
  const o=new T.Mesh(g,material);o.position.set(x,y,z);o.scale.set(a,b,c);
  o.castShadow=!material.transparent;o.receiveShadow=true;parent.add(o);return o;
}
export const box=(p,x,y,z,w,h,d,material)=>mesh(p,boxGeo,x,y,z,w,h,d,material);
export const cyl=(p,x,y,z,r,h,material)=>mesh(p,cylGeo,x,y,z,r,h,r,material);
export const oval=(p,x,y,z,a,b,c,material)=>mesh(p,sphereGeo,x,y,z,a,b,c,material);
export function rod(p,a,b,r,material){
  const v=new T.Vector3(...a),w=new T.Vector3(...b),dir=w.clone().sub(v);
  const o=cyl(p,(a[0]+b[0])/2,(a[1]+b[1])/2,(a[2]+b[2])/2,r,dir.length(),material);
  o.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),dir.normalize());return o;
}
// Collapse rigid subassemblies by material. The moving groups keep their local pivots.
export function batch(root){
  root.updateWorldMatrix(true,true);
  const inv=root.matrixWorld.clone().invert(), buckets=new Map();
  root.traverse(o=>{
    if(!o.isMesh)return;
    const geo=o.geometry.index?o.geometry.toNonIndexed():o.geometry.clone();
    geo.applyMatrix4(new T.Matrix4().multiplyMatrices(inv,o.matrixWorld));
    if(!buckets.has(o.material))buckets.set(o.material,[]);
    buckets.get(o.material).push(geo);
  });
  root.clear();
  for(const [material,geos] of buckets){
    const merged=mergeGeometries(geos);geos.forEach(g=>g.dispose());
    const o=new T.Mesh(merged,material);o.castShadow=!material.transparent;o.receiveShadow=true;root.add(o);
  }
  return root;
}
const signs=new Map();
export function plaque(p,txt,x,y,z,width,height,bg="#244a48",fg="#eef4e8"){
  const key=[txt,width/height,bg,fg].join("|");
  if(!signs.has(key)){
    const cv=document.createElement("canvas");cv.width=768;cv.height=Math.max(64,Math.round(cv.width*height/width));
    const ctx=cv.getContext("2d");ctx.fillStyle=bg;ctx.fillRect(0,0,cv.width,cv.height);
    let fs=cv.height*.64;ctx.font="bold "+fs+"px Segoe UI, sans-serif";
    while(ctx.measureText(txt).width>cv.width*.92){fs*=.94;ctx.font="bold "+fs+"px Segoe UI, sans-serif";}
    ctx.fillStyle=fg;ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(txt,cv.width/2,cv.height*.49);
    const tex=new T.CanvasTexture(cv);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4;
    signs.set(key,new T.MeshBasicMaterial({map:tex,side:T.DoubleSide}));
  }
  const o=new T.Mesh(new T.PlaneGeometry(width,height),signs.get(key));o.position.set(x,y,z);p.add(o);return o;
}
function cabinet(p,x,z,w=2.2){
  box(p,x,.12,z,w-.13,.2,1.13,m.dark);box(p,x,.56,z,w,.78,1.25,m.teal);
  box(p,x,.987,z,w+.1,.095,1.32,m.steel);
  for(const k of [-1,1]){
    box(p,x+k*w/4,.56,z+.635,w*.47,.66,.035,m.ivory);
    box(p,x+k*w/4,.77,z+.67,.24,.034,.04,m.dark);
    for(let i=0;i<4;i++)box(p,x+k*w/4-.16+i*.095,.37,z+.657,.053,.013,.015,m.frame);
  }
}
function table(p,x,z,w,d,h=.94){
  box(p,x,h,z,w,.10,d,m.steel);
  for(const a of [-1,1])for(const b of [-1,1]){
    box(p,x+a*(w/2-.09),h/2,z+b*(d/2-.08),.083,h,.083,m.frame);
    cyl(p,x+a*(w/2-.09),.04,z+b*(d/2-.08),.08,.07,m.rubber);
  }
  box(p,x,.29,z,w-.12,.06,d-.12,m.frame);
}
function carton(p,x,y,z,w=.5,h=.38,d=.42){
  box(p,x,y+h/2,z,w,h,d,m.carton);box(p,x,y+h+.003,z,.065,.009,d+.003,m.wood);
  box(p,x-w*.18,y+h*.62,z+d/2+.002,w*.24,h*.22,.004,m.white);
}
function display(p,x,y,z){
  box(p,x,y,z,.51,.35,.058,m.dark);
  box(p,x,y+.01,z+.035,.445,.275,.016,m.navy);
  for(let i=0;i<4;i++)box(p,x-.11+i*.067,y-.055+i*.019,z+.047,.043,.06+i*.038,.008,m.green);
  box(p,x,y-.235,z,.064,.18,.066,m.frame);
}
export function tester(root,number){
  const body=group(root);
  cabinet(body,0,0,2.05);
  for(const x of [-.92,.92])for(const z of [-.51,.5])box(body,x,1.59,z,.077,1.16,.077,m.steel);
  box(body,0,2.22,0,2.07,.20,1.28,m.ivory);
  box(body,0,1.61,-.5,1.80,1.00,.032,m.glass);
  box(body,-.92,1.62,0,.026,1.02,.96,m.glass);
  box(body,0,1.08,0,1.24,.08,.73,m.dark);
  box(body,0,1.99,-.21,.61,.19,.49,m.teal);
  for(const x of [-.49,.49])rod(body,[x,1.18,-.27],[x,2.12,-.27],.036,m.steel);
  for(const x of [-.65,-.54,-.43]){
    rod(body,[x,1.08,.18],[x-.07,1.25,-.05],.017,m.rubber);
    rod(body,[x-.07,1.25,-.05],[x-.07,1.79,-.45],.017,m.rubber);
  }
  for(const x of [-.46,.46]){box(body,x,1.21,0,.13,.18,.49,m.steel);cyl(body,x,1.36,-.14,.08,.14,m.dark);}
  for(let i=0;i<5;i++)box(body,-.69+i*.11,2.115,.58,.066,.035,.03,m.frame);
  rod(body,[.85,1.06,.48],[1.23,1.06,.60],.045,m.frame);display(body,1.17,1.56,.57);
  cyl(body,-.76,2.49,-.28,.052,.42,m.dark);cyl(body,-.76,2.55,-.28,.091,.11,m.amber);
  const lamp=cyl(root,-.76,2.70,-.28,.092,.15,m.off);
  plaque(body,"FT–0"+number+"   /   FUNCTION TEST",0,2.22,.648,1.65,.154);
  plaque(body,number===1?"TEST   01":"TEST   02",0,.56,.66,.88,.23);
  const head=group(root);cyl(head,0,1.84,-.11,.087,.29,m.steel);box(head,0,1.65,-.10,.60,.11,.35,m.dark);
  for(const x of [-.2,.2])cyl(head,x,1.56,-.10,.034,.11,m.steel);
  batch(head);batch(body);return {lamp,head};
}
export function kit(root){
  for(const x of [-.52,.52])for(const z of [-.32,.32]){
    const wheel=cyl(root,x,.15,z,.105,.08,m.rubber);wheel.rotation.z=Math.PI/2;
    box(root,x,.62,z,.045,.89,.045,m.frame);
  }
  for(const y of [.36,.72,1.04]){
    box(root,0,y,0,1.24,.065,.84,m.amber);
    for(const x of [-.36,0,.36]){
      box(root,x,y+.12,0,.31,.18,.55,m.blue);box(root,x,y+.214,.03,.25,.016,.40,m.dark);
      box(root,x,y+.12,.282,.14,.06,.008,m.white);
    }
  }
  rod(root,[-.58,1.24,.32],[.58,1.24,.32],.035,m.steel);
  plaque(root,"KIT CART",0,.76,.435,.77,.16);batch(root);
}
export function actuator(){
  const root=group(null);box(root,0,.12,0,.43,.20,.32,m.teal);box(root,0,.24,0,.46,.055,.35,m.steel);
  for(let i=0;i<5;i++)box(root,-.15+i*.072,.279,0,.03,.03,.27,m.frame);
  rod(root,[.22,.13,0],[.39,.13,0],.046,m.steel);
  for(const x of [-.18,.18])for(const z of [-.135,.135])cyl(root,x,.28,z,.022,.023,m.dark);
  return batch(root);
}
export function person(parent,second=false){
  const g=group(parent),torso=group(g),legs=[],arms=[];
  oval(torso,0,1.14,0,.196,.31,.14,m.navy);
  oval(torso,0,1.22,.01,.207,.25,.149,second?m.silver:m.vest);
  oval(torso,0,1.11,.014,.207,.049,.147,m.white);
  cyl(torso,0,1.49,0,.075,.095,m.skin);oval(torso,0,1.63,0,.125,.161,.123,m.skin);
  oval(torso,0,1.729,0,.139,.093,.139,m.white);oval(torso,0,1.70,.038,.151,.025,.158,m.white);
  oval(torso,0,1.628,.115,.035,.032,.035,m.skin);
  for(const s of [-1,1]){
    const leg=group(g,s*.102,.91,0);oval(leg,0,-.205,0,.09,.22,.102,m.navy);
    oval(leg,0,-.58,-.01,.076,.205,.079,m.navy);oval(leg,0,-.83,.063,.089,.078,.154,m.rubber);legs.push(leg);
    const arm=group(torso,s*.205,1.36,0);
    rod(arm,[0,0,0],[s*.05,-.24,.035],.065,m.navy);
    rod(arm,[s*.05,-.24,.035],[s*.045,-.40,.16],.045,m.skin);
    oval(arm,s*.045,-.41,.17,.052,.071,.049,m.skin);arms.push(arm);
    batch(leg);batch(arm);
  }
  return {g,legs,arms};
}
export const loc={test:[[0,-1.8],[2.8,-1.8]],pack:[5.85,.4],kit:[2.4,3.25],near:[1.15,.45],
  feed:[-6.6,.00],queue:[-2.95,.00]};
function rack(p,x,z){
  for(const dx of [-1.7,1.7])for(const dz of [-.65,.65])box(p,x+dx,1.72,z+dz,.11,3.44,.11,m.blue);
  for(const y of [.28,1.45,2.65]){
    box(p,x,y,z,3.55,.09,1.42,m.wood);
    for(const dz of [-.69,.69])box(p,x,y-.06,z+dz,3.56,.14,.068,m.amber);
    for(let i=0;i<4;i++)carton(p,x-1.14+i*.75,y+.05,z,.67,.45+(i%2)*.15,.93);
  }
}
export function hall(scene){
  const p=group(scene);
  box(p,0,-.105,0,66,.20,50,m.floor);
  for(let x=-28;x<29;x+=4)box(p,x,.003,0,.017,.006,46,m.frame);
  for(let z=-20;z<21;z+=4)box(p,0,.003,z,65,.006,.017,m.frame);
  for(const z of [4.7,6.9,-4.7])box(p,0,.014,z,43,.014,.072,m.amber);
  for(let x=-19;x<20;x+=2.3)box(p,x,.016,5.9,.85,.015,.06,m.ivory);
  for(let x=-32;x<33;x+=4){
    box(p,x,3.7,-10,3.97,7.4,.18,m.wall);box(p,x,4.45,-9.88,3.72,1.88,.06,m.light);
    for(const dx of [-1.76,-.6,.6,1.76])box(p,x+dx,4.46,-9.82,.055,1.9,.07,m.steel);
    box(p,x,4.47,-9.80,3.75,.05,.07,m.steel);
    box(p,x-1.95,3.72,-9.6,.18,7.45,.22,m.frame);box(p,x-1.95,.58,-9.58,.23,1.15,.28,m.amber);
    box(p,x,7.08,-7.4,.12,.18,4.7,m.frame);
  }
  for(const y of [2.7,2.93])rod(p,[-30,y,-9.54],[30,y,-9.54],.055,y>2.8?m.steel:m.blue);
  for(const x of [-13,-9,-5,5,9,13])rack(p,x,-7.9);
  // The shipping bay and service cabinets give the workcell a fixed landmark during comparisons.
  box(p,.1,1.94,-9.35,4.55,3.88,.14,m.frame);
  for(let i=0;i<19;i++)box(p,.1,.19+i*.187,-9.24,4.22,.164,.13,m.steel);
  for(const x of [-2.21,2.42]){box(p,x,1.98,-9.17,.15,3.96,.22,m.dark);cyl(p,x,.53,-8.78,.095,1.06,m.amber);}
  plaque(p,"GOODS OUT  /  04",.1,4.03,-9.11,2.14,.30);
  box(p,-3.0,1.22,-8.81,1.1,2.32,.55,m.ivory);box(p,-3,1.78,-8.50,.62,.28,.055,m.dark);
  for(let i=0;i<7;i++)box(p,-3,.50+i*.057,-8.515,.64,.019,.032,m.frame);
  for(const x of [-8,-2,4,10]){
    rod(p,[x,6.95,-4.96],[x,5.85,-4.96],.017,m.rubber);
    box(p,x,5.78,-4.96,2.37,.10,.30,m.frame);box(p,x,5.71,-4.96,2.28,.026,.25,m.white);
  }
  for(const x of [-12,-9]){cabinet(p,x,-3.8);box(p,x,1.59,-3.99,1.62,1.12,.95,m.ivory);}
  plaque(p,"ASSEMBLY     /     BAY 04",1,6.26,-9.83,6.2,.63);
  table(p,-7.1,-2.8,2.85,1.2);
  for(const x of [-8.25,-5.95])box(p,x,1.64,-3.20,.07,1.45,.07,m.steel);
  box(p,-7.1,2.39,-3.1,2.50,.13,.39,m.ivory);plaque(p,"S4   •   ASSEMBLY",-7.1,2.39,-2.89,2.1,.16);
  for(const x of [-7.7,-6.48]){box(p,x,1.03,-2.8,.6,.11,.5,m.dark);cyl(p,x,1.22,-2.8,.16,.3,m.steel);}
  table(p,loc.feed[0],loc.feed[1],2.8,1.35,.78);plaque(p,"TRANSFER",loc.feed[0],.73,.69,1.05,.19);
  // Roller bridge from the upstream transfer stand into the FIFO rack.
  for(const z of [-.42,.42])box(p,-4.87,.765,z,.85,.12,.055,m.frame);
  for(let i=0;i<8;i++)rod(p,[-5.22+i*.10,.81,-.39],[-5.22+i*.10,.81,.39],.044,m.steel);
  table(p,loc.queue[0],0,2.65,1.45,.83);plaque(p,"TEST QUEUE",loc.queue[0],.78,.74,1.24,.19);
  const [x,z]=loc.pack;table(p,x,z,2.3,1.25);
  carton(p,x+.58,1,z,.75,.37,.56);box(p,x-.58,1.05,z,.5,.11,.44,m.dark);display(p,x-.77,1.47,z-.35);
  plaque(p,"S6   /   PACK",x,.88,z+.64,1.3,.19);
  for(let i=0;i<4;i++)carton(p,x+1.98,.08+Math.floor(i/2)*.44,z+(i%2)*.64,.74,.44,.60);
  for(const z of [-3.75,4.15])box(p,-.5,.015,z,16,.014,.035,m.white);
  for(const x of [-8.55,7.6])for(const z of [-3.75,4.15])cyl(p,x,.37,z,.069,.74,m.amber);
  batch(p);
}
export function concrete(){
  const cv=document.createElement("canvas");cv.width=cv.height=256;
  const ctx=cv.getContext("2d"),img=ctx.createImageData(256,256);
  let seed=17;
  for(let i=0;i<img.data.length;i+=4){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const tone=206+(seed%39);
    img.data[i]=tone;img.data[i+1]=tone;img.data[i+2]=tone;img.data[i+3]=255;
  }
  ctx.putImageData(img,0,0);
  const tex=new T.CanvasTexture(cv);tex.colorSpace=T.SRGBColorSpace;
  tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.repeat.set(20,16);tex.anisotropy=8;
  m.floor.map=tex;m.floor.needsUpdate=true;
}
