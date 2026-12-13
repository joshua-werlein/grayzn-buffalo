import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {COMPACT,digest,encodeShape} from './compact.mjs'
import {limit,pack,matches,decode} from './contract.mjs'
import {read,verifyProjection} from './validate.mjs'
import {decide,stored} from './decision.mjs'
import {daily,menu,menuSource,part,source,sizes,note,week,shared} from './examples.mjs'
import {decodeWire,encodeWire,packWire,wireSchema} from './wire.mjs'
import {exceptionalMenu,menus,literalMenu} from './wire-capacity.mjs'

const pin={...source,format:COMPACT}
const menuPin={...menuSource,format:COMPACT}
const accepted=(candidate,raw,other)=>({
  parser:19,status:'accepted',format:COMPACT,source:candidate.source,
  index:candidate.index,mode:'always',candidate:candidate.candidateRaw,raw,additional:other
})
const text=JSON.stringify

for(const [name,p] of menus()) test('lossless structured response and two-read restoration '+name,()=>{
  const encoded=encodeWire(p,'mexican')
  assert.ok(matches(encoded,wireSchema))
  const first=text(encoded)
  const second=packWire(structuredClone(p))
  assert.deepEqual(decodeWire(JSON.parse(first),'mexican'),p)
  assert.ok(first.length<=limit.raw && second.length<=limit.raw)
  const d=decide(menuPin,[first,second],'always')
  assert.equal(d.veto,undefined)
  assert.equal(d.calls,2)
  assert.deepEqual(d.result.issues,[])
  const {candidateRaw,plan}=d.result
  assert.ok(candidateRaw.length<=limit.candidate)
  assert.deepEqual(stored(accepted(d.result,second,first)).display,plan)
  assert.ok(verifyProjection(d.result,plan))
  assert.equal(plan.length,p.mexican.length*4)
  const occurrences=new Set()
  for(const [i,item] of plan.entries()) {
    const g=Math.floor(i/4), j=i%4
    const original=p.mexican[g].rows[j]
    assert.equal(item.content.length,name.includes('x150')?150:300)
    assert.equal(item.content,original.parts.map(v=>v.raw).join('\n'))
    assert.equal(item.slot,menuPin.date+'/menu/'+g+'/'+(j+1))
    for(const {printed:f,display} of item.references) {
      const idx=Number(f.path.split('/').at(-1))
      const part=original.parts[idx]
      assert.equal(f.owner,original.id)
      assert.equal(f.path,'mexican/'+g+'/rows/'+j+'/parts/'+idx)
      assert.equal(f.role,part.role)
      assert.equal(part.raw.slice(f.start,f.end),f.token)
      assert.equal(item.content.slice(display.start,display.end),f.token)
      assert.equal(display.cents,f.cents)
      occurrences.add(f.path+':'+f.start)
    }
  }
  assert.equal(occurrences.size,(first.match(/\$/g)??[]).length)
  if(name.endsWith('exceptional')) {
    assert.equal(text(encodeShape(p,'mexican')).length,24005)
    assert.equal(occurrences.size,720)
    assert.equal(encoded.h.length,1)
    assert.equal(encoded.t.length,1)
    assert.ok(encoded.t[0].parts.every(p=>!/\d|\$/.test(p.repeat)))
    assert.deepEqual(encoded.groups[11].rows[3].v.slice(2),Array(14).fill('$1'))
  }
  if(name.endsWith('literal')) assert.ok(encoded.t.every(t=>t.parts.every(p=>!p.repeat)))
})

test('whole-recipe and suffix references are never interchangeable',()=>{
  const recipe='Grilled onions, fresh peppers and cheese.'
  const p=menu(['Chicken $9','Beef $8'].map(s=>[part(s),part(recipe,'recipe','boxed')]))
  const wire=encodeWire(p)
  assert.equal(wire.t[0].parts[1].repeat,recipe)
  assert.deepEqual(wire.groups[0].rows.map(r=>r.v[1]),['',''])
  assert.deepEqual(decodeWire(wire),p)
  wire.groups[0].rows[0].v[1]='extra '
  assert.throws(()=>decodeWire(wire),/recipe suffix/)
  p.mexican[0].rows[0].parts[1].raw=' '+recipe
  const q=encodeWire(p)
  assert.equal(q.t[0].parts[1].repeat,' onions, fresh peppers and cheese.')
  assert.deepEqual(q.groups[0].rows.map(r=>r.v[1]),[' Grilled','Grilled'])
  assert.deepEqual(decodeWire(q),p)
  p.mexican[0].rows[1].parts[1].raw=' '+recipe
  const literal=encodeWire(p)
  assert.equal(literal.t[0].parts[1].repeat,'')
  assert.deepEqual(decodeWire(literal),p)
})

test('unusual tokens, extended Unicode and equal prices keep their own owners',()=>{
  const p=menu([
    [part('Café 🌶️ $.75'),part('Add jalapeño 50¢','addon'),part('Sub queso $1.25','substitute')],
    [part('Crème brûlée $ 7.25'),part('Add jalapeño 50c','addon'),part('Sub queso 125 cents','substitute')]
  ])
  const raw=packWire(p)
  assert.ok(Buffer.byteLength(raw,'utf8')>raw.length)
  assert.deepEqual(decodeWire(JSON.parse(raw)),p)
  const a=read(raw,menuPin)
  assert.deepEqual(a.issues,[])
  assert.deepEqual(a.plan.map(o=>o.references.map(f=>f.printed.cents)),[[75,50,125],[725,50,125]])
  assert.deepEqual(a.plan.map(o=>o.references.map(f=>f.printed.owner)),[[1,1,1],[2,2,2]])
  assert.deepEqual(a.plan,read(text(p),menuSource).plan)
})

test('dictionary scopes preserve dated notices, fee linkage, shared prices, labels and availability',()=>{
  const cases=[
    [week([shared(),note('fee','Delivery fee $2')]),pin],
    [daily('Burger $10'),pin],
    [{...daily('Burger $10'),zNotices:[note('delivery','Delivery Available 11-1:30'),note('fee','$2','enclosed',[],1)]},pin],
    [menu([[part('Nachos'),part('$9 | $7','legend','legend'),...sizes]]),menuPin]
  ]
  for(const [p,s] of cases) {
    const a=packWire(p)
    assert.deepEqual(decodeWire(JSON.parse(a)),p)
    const reading=read(a,s)
    const original=read(pack(p),s)
    assert.ok(reading.plan.length>0)
    for(const field of ['plan','ledger','delivery','fee','issues']) assert.deepEqual(reading[field],original[field])
    assert.equal(decide(s,[a,a],'always').veto,undefined)
  }
  const unpriced=daily('Burger',[],'Lunch')
  unpriced.daily[0].rows[0].finding='absent'
  assert.equal(read(packWire(unpriced),pin).plan[0].content,'Burger')
})

test('a price printed in each service label stays separate from every other occurrence',()=>{
  const p=daily('Burger',['Chicken'],'Lunch')
  for(const row of p.daily[0].rows) row.service='Lunch $8'
  const encoded=encodeWire(p)
  assert.equal(encoded.t.length,2)
  assert.deepEqual(decodeWire(encoded),p)
  assert.equal(read(text(encoded),pin).plan.length,2)
  encoded.t.pop()
  encoded.groups[0].rows[1].t=1
  assert.throws(()=>decodeWire(encoded),/Pooled monetary/)
})

test('the historical compact reader and current wire reader cannot assume an untagged legacy shape',()=>{
  const p=daily('Burger $10')
  assert.deepEqual(decode(pack(p),COMPACT),decode(packWire(p),COMPACT))
  assert.throws(()=>decode(packWire(p)))
  assert.throws(()=>decodeWire(encodeShape(p,'daily')))
  assert.throws(()=>decodeWire(encodeWire(p),'weekly'))
  assert.throws(()=>decodeWire(encodeWire(p),'unknown'))
})

test('unknown references, partial coverage, malformed frames and invented publication claims hold',()=>{
  const original=encodeWire(exceptionalMenu())
  for(const change of [
    w=>w.publish=true,w=>w.k='daily',w=>w.partial=false,w=>w.complete=false,w=>w.complete='true',w=>w.groups.pop(),
    w=>w.groups[0].h=2,w=>w.h.push({...w.h[0],label:'Other'}),w=>w.h.push(w.h[0]),
    w=>w.t.push(w.t[0]),w=>w.t.push({...w.t[0],day:'Friday'}),w=>w.groups[0].rows[0].t=2,
    w=>w.groups[0].rows[0].t=0,w=>w.groups[0].rows[0].id=2,w=>w.groups[0].rows.pop(),
    w=>w.groups[0].rows[0].v.pop(),w=>w.groups[0].rows[0].v.push('$10'),
    w=>w.groups[0].rows[0].v[1]='',w=>w.groups[0].rows[0].v[1]='   ',
    w=>w.groups[0].rows[0].v[2]='',w=>w.groups[0].rows[0].v[2]=1,
    w=>w.groups[0].rows[0].v[2]='$1 $1',w=>w.groups[0].rows[0].v[0]='\ud800 $10',
    w=>w.t[0].parts[1].repeat='$8',w=>w.t[0].parts[1].repeat=' Served with lime 50¢',
    w=>w.t[0].parts[2].repeat='Sub sauce $1 ',w=>w.t[0].parts[1].parent=2,
    w=>w.t[0].parts[2].link='unclear',w=>w.t[0].parts[2].role='base',
    w=>w.t[0].parts[0].repeat='Basket ',w=>w.t[0].parts[0].parent=1,
    w=>w.h[0].window='Lunch $10',w=>w.h[0].label='Friday',w=>w.t[0].service='Lunch',
    w=>w.notices.push(note('shared','$10','heading',[99])),w=>w.notices.push(note('fee','$1','enclosed',[],2))
  ]) {
    const bad=structuredClone(original)
    change(bad)
    assert.deepEqual(read(text(bad),menuPin).plan,[],String(change))
  }
  const raw=text(original)
  for(const bad of [raw.slice(1),raw.slice(0,-1),raw.replace('{','{"t":[],'),raw.replace('{','{"\\u0074":[],'),raw.padEnd(limit.raw+1)]) {
    assert.deepEqual(read(bad,menuPin).plan,[])
  }
})

test('two bounded immutable response fields can exceed a single audit envelope',()=>{
  const first=packWire(literalMenu()).padEnd(limit.raw)
  const second=' '+first.slice(0,-1)
  const {result,veto}=decide(menuPin,[first,second],'always')
  assert.equal(veto,undefined)
  assert.ok(first.length+second.length+result.candidateRaw.length>limit.audit)
  const record=accepted(result,second,first)
  assert.deepEqual(stored(record).display,result.plan)
  for(const change of [{additional:first.trim()},{additional:undefined},{raw:first,additional:second},
    {candidate:result.candidateRaw.replace('$10','$19')}]) {
    assert.equal(stored({...record,...change}).status,'held')
  }
})
test('a changed substitution or owner change rejects the whole menu on verification',()=>{
  const original=encodeWire(exceptionalMenu())
  const first=text(original)
  for(const change of [
    w=>w.groups[0].rows[0].v[2]='$2',
    w=>w.t[0].parts[2].repeat='Sub chips ',
    w=>w.t[0].parts.reverse(),
    w=>w.groups[0].rows.reverse(),
    w=>w.groups.pop()
  ]) {
    const altered=structuredClone(original)
    change(altered)
    const d=decide(menuPin,[first,text(altered)],'always')
    assert.ok(d.veto)
    assert.deepEqual(d.result.plan,[])
  }
})

test('all 385 frozen diagnostic and visual-layout decisions retain plans and issues',()=>{
  const trace=readFileSync(process.env.FROZEN_ROOT+'/phase01/Trace.jsonl','utf8')
  assert.equal(digest(trace),'af60d21fbb9c4dce7410de339d79e49f2809f2f087e5c943646493ab549914d1')
  const input=trace.trim().split(/\r?\n/).map(JSON.parse)
  assert.equal(input.length,385)
  for(const [i,row] of input.entries()) {
    const raws=[row.raw].flat().map(s=>JSON.parse(s))
    const first=raws[0], all=first.daily??first.weekly??first.mexican
    const s={...(first.mexican?menuPin:pin),requirePrice:row.key?.startsWith('daily-v2')??false}
    if(all[0].rows.length===1 || first.daily) s.date=all[0].rows[0].date
    if(first.daily?.[0]?.rows[0]?.service==='Event') s.event=true
    const encoded=raws.map(p=>{
      const wire=encodeWire(p)
      assert.deepEqual(decodeWire(wire),p,'wire case '+i)
      return text(wire)
    })
    const r=row.key?read(encoded[0],s):decide(s,encoded,row.mode).result
    assert.deepEqual(r.plan,row.plan,'plan '+i)
    assert.deepEqual(r.issues,row.issues,'issues '+i)
  }
})
