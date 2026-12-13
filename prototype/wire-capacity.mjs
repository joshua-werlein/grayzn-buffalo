// Offline only. Synthetic fixtures contain no poster images or private records.
import {pathToFileURL} from 'node:url'
import {packResponse,wireGuide,providerSchema} from './wire.mjs'
import {COMPACT,encodeShape} from './compact.mjs'
import {decide} from './decision.mjs'
import {limit} from './contract.mjs'
import {distinctMenu,repeatedMenu,denseMenu} from './capacity.mjs'
import {dates,part,poster,row,section,menuSource} from './examples.mjs'

// Reproduce the 24,005-character Appetizers case from the independent audit.
// Exact lengths come from composing whole ingredient names, never from clipping.
export function exceptionalMenu(n=14) {
  const choices=['bacon','salsa','guacamole','queso','onions','tomato','black beans','peppers',
    'jalapenos','cheese','avocado','lime','cilantro','corn']
  const modifiers=choices.slice(0,n).map(w=>part('Sub '+w+' $1','substitute'))
  const ingredients=['lime','lemon','corn','beans','cilantro','cucumber','ginger','pepper','onions',
    'cheese','pinto beans','peppers','cooked rice','chives','tomatoes','sauce','cabbage','radish','avocado']
  const fit=new Map([[0,'']])
  for(let i=1;i<=300;i++) for(const w of ingredients) {
    const piece=', '+w
    if(fit.has(i-piece.length)) fit.set(i,fit.get(i-piece.length)+piece)
  }
  const groups=Array.from({length:12},(_,g)=>section(Array.from({length:4},(_,j)=>{
    const stem=String.fromCharCode(65+g,65+j)
    const title=part('Basket '+stem+' $10')
    const prefix='House blend '+stem+', seasoned rice'
    const used=[title,...modifiers].reduce((size,p)=>size+p.raw.length+1,0)+prefix.length+1
    if(!fit.has(300-used)) throw Error('Invalid ingredient length')
    const recipe=part(prefix+fit.get(300-used)+'.','recipe','boxed')
    return row(g*4+j+1,[title,recipe,...structuredClone(modifiers)],'',dates[1])
  }),'Appetizers','5-10pm','heading',g+1))
  return poster('mexican',groups,'Mexican Night')
}

// The earlier distinct fixtures still share almost their entire suffix. Rotate
// complete words so each separate recipe ends differently while retaining all
// characters and keeping the same 300-character display budget.
export function literalMenu() {
  const p=distinctMenu(12,300)
  for(const g of p.mexican) for(const row of g.rows) {
    const words=row.parts[1].raw.split(' ')
    const split=row.id%words.length
    row.parts[1].raw=[...words.slice(split),...words.slice(0,split)].join(' ')
  }
  return p
}

export function menus() {
  const panels=[]
  for(const [count,n] of [[12,300],[24,300],[48,150],[48,300]]) {
    for(const [name,fn] of [['repeated',repeatedMenu],['distinct',distinctMenu]]) {
      panels.push([count+'x'+n+' '+name,fn(count/4,n)])
    }
  }
  panels.push(['48x300 literal',literalMenu()])
  for(const n of [6,7,14]) panels.push(['48x300 +'+n,denseMenu(n)])
  panels.push(['48x300 +14 substitutions',denseMenu(14,true)],['48x300 exceptional',exceptionalMenu()])
  return panels
}

export function measureWire() {
  const panels=menus().map(([name,p])=>{
    const original=JSON.stringify(encodeShape(p,'mexican'))
    const raw=packResponse(p)
    const source={...menuSource,format:COMPACT}
    const decision=decide(source,[raw,raw],'always')
    const {result,veto}=decision
    if(veto || result.issues.length) throw Error(name+' '+JSON.stringify([veto,result.issues]))
    const candidate=result.candidateRaw
    const occurrences=result.plan.reduce((n,item)=>n+item.references.length,0)
    return {name,rows:result.plan.length,occurrences,previousRaw:original.length,
      raw:raw.length,rawBytes:Buffer.byteLength(raw),candidate:candidate.length,candidateBytes:Buffer.byteLength(candidate),
      separateReads:decision.calls,combinedIfInlined:raw.length*2+candidate.length}
  })
  return {limits:limit,schemaBytes:Buffer.byteLength(JSON.stringify(providerSchema)),guideBytes:Buffer.byteLength(wireGuide),panels}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(process.argv.includes('--token-input')) {
    const texts=Object.fromEntries(menus().flatMap(([name,p])=>[
      [name,packResponse(p)],[name+' old',JSON.stringify(encodeShape(p,'mexican'))]
    ]))
    console.log(JSON.stringify({...texts,guide:wireGuide,schema:JSON.stringify(providerSchema)}))
  } else console.log(JSON.stringify(measureWire(),null,2))
}
