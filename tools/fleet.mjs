// Run from the repository root with Node 24+. Never overwrite the source vehicles.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { loadModels, MODEL_NAMES } from '../src/models.js';
const DIR = 'assets/cars/';
import { profilesFor } from './profiles.mjs';
import { World, boxConvex } from '../src/physics.js';
import { Car } from '../src/car.js';

const names = MODEL_NAMES.filter(n=>!process.env.ONLY || process.env.ONLY.split(',').includes(n));
for (const name of names) {
  MODEL_NAMES.splice(0, MODEL_NAMES.length, name);
  await build(name);
}
async function build(name) {
  // Rebuild from the original pair every time, even when a recut already exists.
async function read(original) {
  const path = p => original ? p.replace(name+'-panels', name) : p;
  return (await loadModels('assets/', {
    json: p => JSON.parse(fs.readFileSync(path(p))),
    bin: p => Uint8Array.from(fs.readFileSync(path(p))).buffer
  }))[name];
}
const source = await read(true);
const { halfLen, halfWid, lattice, parts, materials, wheels } = source;
const header = { materials, wheels, rig: { halfLen, halfWid, lattice, parts } };
function save(name, H, chunks) {
  const bufs = []; let off = 0;
  const put = (ta) => { const pad = (4 - (off % 4)) % 4; if (pad) { bufs.push(Buffer.alloc(pad)); off += pad; } const o = off; const b = Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength); bufs.push(b); off += b.length; return o; };
  H.chunks = chunks.map((c) => {
    const verts = c.pos.length / 3, big = verts > 65535;
    return { part: c.part, mat: c.mat, verts, tris: c.idx.length / 3, pos: put(Float32Array.from(c.pos)), uv: put(Float32Array.from(c.uv)), idx: put(big ? Uint32Array.from(c.idx) : Uint16Array.from(c.idx)), idx32: big, nrm: put(Int8Array.from(c.nrm.map((v) => Math.round(Math.max(-1, Math.min(1, v)) * 127)))) };
  });
  fs.writeFileSync(DIR + name + '.bin', Buffer.concat(bufs));
  fs.writeFileSync(DIR + name + '.json', JSON.stringify(H, (_,v)=>Object.is(v,-0)?JSON.rawJSON('-0'):v));
  return off;
}

console.log(name);
// Keep factory meshes for pre-separated lids and chrome bumpers, and avoid
// projecting remote geometry onto a short rig (tailgate, bed, bus hood).
const native = new Set();
if(!source.materials.some(m=>m.name==='cavity')){
  for(const p of ['hood','trunk','bumperF','bumperR']) native.add(p);
}
if(name==='pickup') native.add('trunk');
if(name==='schoolbus') native.add('hood');
const {profiles:allProfiles,width}=profilesFor(source);
const profiles=allProfiles.filter(([p])=>!native.has(p));
let fallback='body';
// Each vertex contains xyz, normal and uv. Use the same intersection on both sides.
function cut(poly, plane) {
  const inside=[], outside=[];
  for (let i=0;i<poly.length;i++) {
    const a=poly[i], b=poly[(i+1)%poly.length];
    const da=plane(a), db=plane(b);
    (da>=0 ? inside : outside).push(a);
    if ((da>=0)!==(db>=0)) {
      const t=da/(da-db), p=a.map((v,j)=>v+t*(b[j]-v));
      inside.push(p); outside.push(p);
    }
  }
  return [inside,outside];
}
const groups = new Map();
function emit(part,mat,poly) {
  const key=part+':'+mat;
  if (!groups.has(key)) groups.set(key,{part,mat,pos:[],nrm:[],uv:[],idx:[],ids:new Map()});
  const c=groups.get(key);
  function index(v) {
    const id=v.map(x=>Math.round(x*1e7)).join();
    if(!c.ids.has(id)){
      c.ids.set(id,c.ids.size);
      c.pos.push(...v.slice(0,3)); c.nrm.push(...v.slice(3,6)); c.uv.push(...v.slice(6));
    }
    return c.ids.get(id);
  }
  for(let i=2;i<poly.length;i++){
    const tri=[poly[0],poly[i-1],poly[i]];
    if(new Set(tri.map(point)).size===3) c.idx.push(...tri.map(index));
  }
}
const point=v=>v.slice(0,3).map(x=>Math.round(x*1e6)).join();
function divide(poly,mat,start=0){
  for(let i=start;i<profiles.length;i++){
    const [part,planes]=profiles[i];
    if(/bottom/i.test(materials[mat].name) && (part==='hood'||part==='trunk')) continue;
    if(fallback==='glass:side' && !part.startsWith('door')) continue;
    if(planes.some(f=>poly.every(v=>f(v)<0))) continue;
    let piece=poly;
    for(const plane of planes){
      const [inner,outer]=cut(piece,plane);
      if(outer.length>=3) divide(outer,mat,i+1);
      piece=inner;
      if(piece.length<3) return;
    }
    emit(part,mat,piece);
    return;
  }
  emit(fallback,mat,poly);
}
const vertex=(c,i)=>[...c.pos.slice(i*3,i*3+3),...c.nrm.slice(i*3,i*3+3),...c.uv.slice(i*2,i*2+2)];

const keep=[];
for(const c of source.chunks){
  const m=materials[c.mat].name;
  if(native.has(c.part)){keep.push(c);continue;}
  if(m==='cavity' && source.chunks.some(d=>native.has(d.part)&&d.idx.length===c.idx.length&&d.pos.length===c.pos.length)){
    keep.push(c);continue;
  }
  if(m==='doorInner'||m==='cavity') continue;
  if(c.part.startsWith('wheel') || ['glass:front','glass:rear'].includes(c.part)){
    keep.push(c);continue;
  }
  fallback=c.part==='glass:side'||(c.part.startsWith('door')&&/glass/i.test(m)&&materials[c.mat].transparent)?'glass:side':'body';
  // Leave interior surfaces and undercarriage on the chassis.
  const fixed=/interior|engine|chassis|stwheel/i.test(m);
  for(let i=0;i<c.idx.length;i+=3){
    const tri=Array.from(c.idx.slice(i,i+3),j=>vertex(c,j));
    if(fixed) emit('body',c.mat,tri);
    else divide(tri,c.mat);
  }
}
function dark(name) {
  const i=materials.findIndex(m=>m.name===name);
  if(i>=0)return i;
  return materials.push({name,color:'#22252b',rough:.9,metal:.1,transparent:false,opacity:1,paint:false,map:null})-1;
}
const cavity=dark('cavity'),trim=dark('doorInner');
for(const [part] of profiles){
  const edges=new Map();
  const axis=part.startsWith('door')?0:part.startsWith('bumper')?2:1;
  const sign=['doorL','bumperF','hood','trunk'].includes(part)?-1:1;
  const inset=(v,d)=>v.map((x,i)=>i===axis?x+sign*d:x);
  for(const c of [...groups.values()].filter(c=>c.part===part && !/interior|bottom|optic|light|glass|decal|plate/i.test(materials[c.mat].name))){
    for(let i=0;i<c.idx.length;i+=3){
      const tri=c.idx.slice(i,i+3).map(j=>vertex(c,j));
      // Keep the mirror out of the recessed body liner.
      // a bumper's backing stops short of the wheel arches (the bumper wraps round that far)
      const arch=(z)=>{const w=wheels.filter(w=>Math.sign(w.z)===Math.sign(z));return w.length?Math.max(...w.map(w=>Math.abs(w.z)+w.r)):0;};
      const backing=axis===0 ? cut(tri,([x])=>width*1.05-Math.abs(x))[0] : axis===2 ? cut(tri,(v)=>Math.abs(v[2])-arch(v[2])-.17)[0] : tri;
      // set well back behind bumpers and lids, so a dented panel doesn't poke through it
      const deep=axis===0?.055:axis===2?.15:.13, narrow=axis===0?1:.88; // (and drawn in, so its sides stay inside the body)
      emit('body',cavity,backing.map(v=>inset(v,deep).map((x,k)=>k===0?x*narrow:x)));
      if(axis===0) emit(part,trim,tri.map(v=>inset(v,.022).map((x,k)=>k>=3&&k<6?-x:x)).reverse());
      tri.forEach((a,j)=>{
        const b=tri[(j+1)%3], key=[point(a),point(b)].sort().join('|');
        if(edges.has(key)) edges.delete(key); else edges.set(key,[a,b]);
      });
    }
  }
  for(const [a,b] of edges.values()){
    const u=b.map((x,i)=>x-a[i]), j=(axis+1)%3,k=(axis+2)%3;
    const len=Math.hypot(u[j],u[k]);
    if(len<1e-7) continue;
    const n=[0,0,0]; n[j]=-sign*u[k]/len; n[k]=sign*u[j]/len;
    emit(part,trim,[b,a,inset(a,.022),inset(b,.022)].map(v=>[...v.slice(0,3),...n,0,0]));
  }
}
const chunks=[...keep,...groups.values()].filter(c=>c.idx.length);
save(name+'-panels',header,chunks.map(c=>({...c,nrm:Array.from(c.nrm)})));
const result=await read(false);
for(const key of ['lattices','parts','wheels','halfLen','halfWid']) assert.deepEqual(result[key],source[key],key);
for(const c of result.chunks){
  assert(c.idx.every(i=>i<c.pos.length/3));
  assert([...c.pos,...c.uv,...c.nrm].every(Number.isFinite));
}
console.log('Original rig matches, including both detail levels.');
for(const model of [source,result]) console.log(model.chunks.reduce((n,c)=>n+c.idx.length/3,0),'triangles');

// Run identical impacts in separate worlds, including any detached bodies.

for(const part of Object.keys(parts)){
  const n=chunks.filter(c=>c.part===part&&c.mat!==trim).reduce((n,c)=>n+c.idx.length/3,0);
  if(n<15)console.log('CHECK',name,part,n);
  assert(n>0);
}
if(process.argv.includes('--geometry-only'))return;
for (const detail of ['std','fine']) {
  const runs=[source,result].map(model=>{
    const world=new World();
    world.addConvex(boxConvex(0,2,8,8,2,.5));
    const car=new Car(world,{model,detail,speed:22,yaw:.16});
    return ()=>{
      car.updateSteering(1/60);
      world.step(1/60); car.flushDetached(); car.updateFrame();
      return [car.integrity(), ...world.bodies.map(b=>[
        b.nodes.map(n=>[n.x,n.y,n.z]), b.beams.map(e=>[e.broken,e.rest])
      ])];
    };
  });
  let state;
  for(let frame=0;frame<120;frame++){
    state=runs[0]();
    assert.deepEqual(state,runs[1](),detail+' frame '+frame);
  }
  console.log(detail,'impact integrity',state[0]);
  assert(state[0]<1);
}
}
