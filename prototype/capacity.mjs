import {pathToFileURL} from 'node:url'
import {COMPACT,wireGuide} from './compact.mjs'
import {pack,limit,TAG} from './contract.mjs'
import {read} from './validate.mjs'
import {longMenu,readings,measure} from './measure.mjs'
import {menuSource,part} from './examples.mjs'

// The original synthetic menu repeats its entire recipe across rows.
// Use a second panel with distinct recipes to expose irreducible text size.
export function distinctMenu(groups,n) {
  const p=longMenu(groups,n)
  const vegetables=['Pepper','Carrot','Onions','Olives','Celery','Tomato','Lentil','Chives']
  const recipes=['tofu','beef','corn','rice','lime','dill']
  for(const g of p.mexican) for(const r of g.rows) {
    const i=r.id-1
    const prefix=vegetables[i%8]+' and '+recipes[Math.floor(i/8)]
    const text=prefix+' with fresh vegetables, kidney beans and rice. Served with shredded cheddar, diced tomatoes, onions and chopped cilantro.'
    const longer=' Served with homemade red salsa, fresh cut chips, a side of warm flour tortillas and a garnish of sliced lime, cabbage, green onions and black olives.'
    r.parts[1].raw=text+(n===300?longer:'')
  }
  return p
}

export function repeatedMenu(groups,n) {
  const p=longMenu(groups,n)
  // The frozen short generator trims a terminal space, so its display is 149.
  // Also test a distinct, intentionally exact 150-character variant here.
  if(n===150) for(const g of p.mexican) for(const row of g.rows) row.parts[1].raw+='.'
  return p
}

// Price-dense stress input. Construct new synthetic text, never alter original evidence.
export function denseMenu(count,sub=false) {
  const p=distinctMenu(12,300)
  for(const g of p.mexican) for(const r of g.rows) {
    const extras=Array.from({length:count},(_,i)=>part((sub?'Sub topping ':'Add topping ')+String.fromCharCode(65+i)+' $1',sub?'substitute':'addon'))
    r.parts[1].raw=r.parts[1].raw.slice(0,285-17*count).trimEnd().padEnd(285-17*count,'s')+'.'
    r.parts.push(...extras)
  }
  return p
}

const size=s=>({characters:s.length,bytes:Buffer.byteLength(s)})
function panel(name,p,s,pool) {
  const raw=pack(p,{pool})
  const source={...s,format:COMPACT}
  const {candidateRaw,veto,issues,plan,key,index,kind,delivery,fee}=read(raw,source)
  if(veto || issues.length) throw Error(name+' '+JSON.stringify([veto,issues]))
  const uncompressed=JSON.stringify({format:TAG,key,index,kind,plan,delivery,fee,issues})
  const bytes=Buffer.byteLength(raw)
  const tokens=[4,3,2].map(ratio=>Math.ceil(bytes/ratio))
  return {name,pool,rows:plan.length,expandedRaw:size(JSON.stringify(p)),expandedCandidate:size(uncompressed),
    raw:size(raw),candidate:size(candidateRaw),tokens,storageFits:raw.length<=limit.raw&&candidateRaw.length<=limit.candidate,
    tokenRiskAtThree:tokens[1]>limit.tokens,tokenRiskAtTwo:tokens[2]>limit.tokens,
    maxDisplay:Math.max(...plan.map(p=>p.content.length))}
}
export function capacity() {
  const panels=readings().slice(0,5).map(([name,p,s])=>panel(name,p,s,true))
  for(const [count,n] of [[12,300],[24,300],[48,150],[48,300]]) {
    const name=count+'x'+n
    const repeated=repeatedMenu(count/4,n)
    panels.push(panel(name,repeated,menuSource,true),panel(name+' literal',repeated,menuSource,false),
      panel(name+' distinct',distinctMenu(count/4,n),menuSource,true))
  }
  panels.push(panel('48x149 original',longMenu(12,150),menuSource,true))
  for(const count of [6,7,14]) panels.push(panel('48x300 +'+count,denseMenu(count),menuSource,true))
  panels.push(panel('48x300 +14 substitutions',denseMenu(14,true),menuSource,true))
  return {limits:limit,wireGuideBytes:Buffer.byteLength(wireGuide),
    archivedCalibration:measure().calibration,
    tokenizer:'Exact Gemma tokenizer unavailable. Estimates from UTF-8 bytes divided by 4, 3, 2. Unverified.',
    panels}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(capacity(),null,2))
