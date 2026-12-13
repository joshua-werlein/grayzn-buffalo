// Format 1 remains readable after the compact dictionary rollout.
import {decodeWire} from './wire.mjs'
export {digest} from './sha256.mjs'
import {digest} from './sha256.mjs'
export const COMPACT='section-proof/compact-1'
export const tags={d:'daily',m:'mexican',w:'weekly'}
export const shapeKey=kind=>Object.keys(tags).find(k=>tags[k]===kind)
const roles=Object.freeze(['base','included','recipe','quantity','pair','option','size','unit','addon',
  'substitute','general','legend','eligibility','retail','discount','closure','unresolved'])
const findings=Object.freeze(['printed','absent','unreadable','disputed'])
const links=Object.freeze(['row','wrap','boxed','legend','unclear'])
function label(values,index) {
  requireValue(Number.isInteger(index) && index>=1 && index<=values.length,'Unknown role or link')
  return values[index-1]
}
const requireValue=(ok,message='Invalid compact structure')=>{ if(!ok) throw Error(message) }
const array=(v,min,max)=>{requireValue(Array.isArray(v)&&v.length>=min&&v.length<=max); return v}
const tuple=(v,n)=>array(v,n,n)
const poolable=s=>typeof s==='string' && s.length>12 && s.length<=480 &&
  !/[$¢€£¥%+\d]|\b(?:add|substitute|surcharge|upgrade)\b/iu.test(s)

export const wireGuide=[
  'Transcribe every printed claim once. Use the assigned shape key d for daily, w for weekly, m for Mexican.',
  'Its value is a list of [column,printed group,service window,layout,rows].',
  'Rows are [id,date index,printed service,finding,parts]. Each part is [role,visual link,parent,verbatim text].',
  'Finding codes in order starting at 1 are '+findings.join(', ')+'.',
  'Role and visual link are positive integers. Role codes in order starting at 1 are '+roles.join(', ')+'.',
  'Link codes in order starting at 1 are '+links.join(', ')+'.',
  'A parent of 0 is a root, 1 references the first part. Keep every price occurrence separate, never move an amount.',
  'zN contains [role,verbatim notice,cue,parent,covered row IDs]. x holds [ISO date,weekday] pairs.',
  'y is optional reuse within this response only. Use identical money-free boxed recipe text in y and repeat its index in each corresponding part.',
  'Every reference to x or y starts at 1. Use no references for money, labels, offers or add-ons.',
  'z holds [poster heading,printed date range,complete]. Report missing coverage as false, never silently omit a row.'
].join(' ')

// Hand-authored originals can be encoded only after validating the full expanded shape.
export function encodeShape(data,kind,{pool=true}={}) {
  const dates=[],recipes=[],counts=new Map()
  for(const g of data[kind]) for(const r of g.rows) for(const p of r.parts)
    if(pool && p.role==='recipe' && p.link==='boxed' && poolable(p.raw))
      counts.set(p.raw,(counts.get(p.raw)??0)+1)
  const part=p=>{
    let value=p.raw
    if(p.role==='recipe' && p.link==='boxed' && counts.get(value)>1) {
      if(!recipes.includes(value)) recipes.push(value)
      value=recipes.indexOf(value)+1
    }
    return [roles.indexOf(p.role)+1,links.indexOf(p.link)+1,p.parent,value]
  }
  const item=r=>{
    const index=dates.findIndex(([date,day])=>r.date===date && r.day===day)
    return [r.id,index<0?dates.push([r.date,r.day]):index+1,r.service,findings.indexOf(r.finding)+1,r.parts.map(part)]
  }
  const groups=data[kind].map(g=>[g.column,g.label,g.window,g.layout,g.rows.map(item)])
  const n=data.zNotices.map(v=>[v.role,v.raw,v.cue,v.parent,v.covers])
  return {[shapeKey(kind)]:groups,zN:n,x:dates,y:recipes,z:[data.zHeading,data.zRange,data.zComplete]}
}

export function expandShape(wire) {
  if(Object.hasOwn(wire??{},'t')) return decodeWire(wire)
  const k=Object.keys(tags).find(t=>Object.hasOwn(wire??{},t))
  requireValue(k && Object.keys(wire).length===5 && ['zN','x','y','z'].every(t=>Object.hasOwn(wire,t)))
  const [zHeading,zRange,zComplete]=tuple(wire.z,3)
  const dates=array(wire.x,1,99).map(v=>tuple(v,2))
  const recipes=array(wire.y,0,99)
  requireValue(new Set(dates.map(JSON.stringify)).size===dates.length && new Set(recipes).size===recipes.length)
  requireValue(recipes.every(poolable),'Unsafe recipe reference')
  const usedDates=new Set(),uses=recipes.map(()=>0)
  const part=v=>{
    const [a,b,parent,t]=tuple(v,4)
    const role=label(roles,a),link=label(links,b)
    let raw=t
    if(typeof t==='number') {
      requireValue(Number.isInteger(t)&&t>=1&&t<=recipes.length&&role==='recipe'&&link==='boxed'&&parent===1,'Invalid recipe owner')
      raw=recipes[t-1]
      uses[t-1]++
    }
    return {role,link,parent,raw}
  }
  const item=v=>{
    const [id,i,service,code,parts]=tuple(v,5)
    const finding=label(findings,code)
    requireValue(Number.isInteger(i)&&i>=1&&i<=dates.length,'Invalid date owner')
    usedDates.add(i)
    const [date,day]=dates[i-1]
    return {id,date,day,service,finding,parts:array(parts,1,16).map(part)}
  }
  const section=v=>{
    const [column,label,window,layout,rows]=tuple(v,5)
    return {column,label,window,layout,rows:array(rows,1,12).map(item)}
  }
  const groups=array(wire[k],1,12).map(section)
  const zNotices=array(wire.zN,0,12).map(v=>{
    const [role,raw,cue,parent,covers]=tuple(v,5)
    return {role,raw,cue,parent,covers}
  })
  requireValue(usedDates.size===dates.length && uses.every(n=>n>=2),'Orphan reference')
  return {[tags[k]]:groups,zHeading,zRange,zComplete,zNotices}
}

// A candidate stores original customer-visible text once, including unpriced rows.
// Rebuild detailed proof by pinned reader and raw hash. Never derive publication history
// by applying a later formatter to old raw evidence.
export function compactCandidate(candidate,raw,source) {
  const {plan,...header}=candidate
  requireValue(header.format===COMPACT)
  const rows=plan.map(p=>[p.id,p.slot,p.content])
  const binding=digest(JSON.stringify([source.importId,source.post,source.version,source.image,source.time,source.expectedKind,
    source.captionHash,source.date,source.dates,source.range,source.event,source.deliveryOpen,source.deliveryEligible,
    source.requirePrice,source.house,source.eligible,source.pending,source.cancelled,source.excluded]))
  return JSON.stringify({...header,binding,rawHash:digest(raw),proofHash:digest(JSON.stringify(plan)),rows})
}
