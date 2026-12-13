import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {source,menuSource,daily,week,menu,note,part,sizes,shared,json} from './examples.mjs'
import {pack,decode,limit} from './contract.mjs'
import {COMPACT,digest,expandShape} from './compact.mjs'
import {read,verifyProjection} from './validate.mjs'
import {begin,decide,reserve,simulate,stored} from './decision.mjs'
import {longMenu,readings} from './measure.mjs'
import {distinctMenu,repeatedMenu,denseMenu} from './capacity.mjs'

const active={...menuSource,format:COMPACT}
const compact={...source,format:COMPACT}
const stamp=r=>({raw:r.raw,parser:19,format:COMPACT,status:'accepted',candidate:r.candidateRaw,source:r.source,index:r.index})

for(const [count,n] of [[12,300],[24,300],[48,150],[48,300]]) {
  for(const style of ['shared','literal','distinct']) test('F23–25 '+count+' entries at '+n+' '+style,()=>{
    const p=(style==='distinct'?distinctMenu:repeatedMenu)(count/4,n)
    const raw=pack(p,{pool:style!=='literal'})
    assert.deepEqual(expandShape(JSON.parse(raw)),p)
    const d=decide(active,[raw])
    assert.equal(d.veto,undefined)
    const r=d.result
    assert.equal(r.plan.length,count)
    assert.ok(r.raw.length<=limit.raw && r.candidateRaw.length<=limit.candidate)
    assert.equal(JSON.parse(raw).y.length,style==='shared'?1:0)
    for(const [i,offer] of r.plan.entries()) {
      const g=Math.floor(i/4),j=i%4
      const proof=p.mexican[g].rows[j]
      assert.equal(offer.content.length,n)
      assert.equal(offer.content,proof.parts.map(x=>x.raw).join('\n'))
      assert.equal(offer.slot,active.date+'/menu/'+g+'/'+(j+1))
      assert.deepEqual(offer.references.map(x=>[x.printed.path,x.printed.owner,x.printed.cents]),
        [['mexican/'+g+'/rows/'+j+'/parts/0',i+1,1000]])
    }
    assert.ok(verifyProjection(r,r.plan))
    const record=stamp(r)
    assert.deepEqual(stored(JSON.parse(json(record))).display,r.plan)
    assert.equal(stored(record,[1,2]).status,'held')
    const db=begin()
    assert.equal(simulate(db,reserve(db,active),d),true)
    assert.deepEqual(db.menu.rows,r.plan)
    assert.equal(db.menuRevision,1)
    assert.equal(reserve(db,active),null)
  })
}
test('F23–25 high occurrence density, no amount, owner or stored projection lost',()=>{
  for(const [count,subs] of [[6,false],[7,false],[14,false],[14,true]]) {
    const p=denseMenu(count,subs)
    const a=pack(p)
    assert.deepEqual(expandShape(JSON.parse(a)),p)
    const d=decide(active,[a,a],'always')
    const db=begin()
    assert.ok(simulate(db,reserve(db,active),d))
    assert.equal(db.menu.rows.length,48)
    for(const row of db.menu.rows) {
      assert.equal(row.content.length,300)
      assert.equal(row.references.length,count+1)
      assert.ok(row.references.every(r=>r.printed.owner===row.id))
    }
    const record=db.history[active.importId]
    for(const key of ['raw','additional','candidate']) assert.ok(record[key].length<=24000)
    assert.deepEqual(stored(record).display,d.result.plan)
  }
})
test('F23–25 strict compact arrays, first sorted key and no external or price aliases',()=>{
  for(const [,p] of readings().slice(0,5)) {
    const raw=pack(p), wire=JSON.parse(raw)
    assert.deepEqual(expandShape(wire),p)
    assert.equal(Object.keys(wire).sort()[0],Object.keys(p)[0][0])
    assert.throws(()=>decode(raw))
    assert.throws(()=>decode(json(p),COMPACT))
    assert.throws(()=>decode(raw.slice(0,-1),COMPACT))
    assert.throws(()=>decode(raw.replace('{','{"z":null,'),COMPACT))
  }
  const m=JSON.parse(pack(longMenu(3,300)))
  for(const edit of [
    x=>x.w=[],x=>x.publish=true,x=>x.z[2]=false,x=>x.z.pop(),x=>x.y.push('Unused legal text'),
    x=>x.x.push(['2030-01-09','Wednesday']),x=>x.y[0]='Repeated $15.00',x=>x.y[0]='Add beans',
    x=>x.m[0].push('unexpected'),x=>x.m[0][4][0][1]=0,x=>x.m[0][4][0][4][0][3]=1,
    x=>x.m[0][4][0][4][1][3]=7,x=>x.m[0][4][0][4][1][2]=0,
    x=>x.m[0][4][0][4][1][1]='unclear',x=>x.m[0][4][0][4][0][0]='new-role',
    x=>x.m[0][4][0][4][1][3]='Add Queso $2',x=>x.m[1][4][1][0]=1,
    x=>x.m[0][4][0][4][0][0]=0,x=>x.m[0][4][0][4][0][0]=18,
    x=>x.m[0][4][0][4][0][0]='1',x=>x.m[0][4][0][4][0][1]=6,x=>x.m[0][4][0][4][0][1]=0,
    x=>x.m[0][4][0][3]=0,x=>x.m[0][4][0][3]=5,x=>x.m[0][4][0][3]='printed',
    x=>x.m[2][1]='Untrusted Menu',x=>x.m[1][1]='Add-Ons',x=>x.m[0][2]='11-1:30'
  ]) {
    const wire=structuredClone(m)
    edit(wire)
    assert.deepEqual(read(json(wire),active).plan,[],String(edit))
  }
  const raw=json(m)
  assert.equal(read(raw.padEnd(limit.raw),active).plan.length,12)
  assert.equal(read(raw.padEnd(limit.raw+1),active).veto,'Raw limit')
})
test('F23–28 delivery proof, supplied source, candidate and original display cannot be swapped',()=>{
  const raw=pack({...daily('Burger $10'),zNotices:[note('delivery','Delivery Available')]})
  const d=decide(compact,[raw]), r=d.result, record=stamp(r)
  assert.equal(stored(record).display[0].content,'Burger $10')
  assert.equal(stored({...record,raw:pack(daily('Burger $11'))}).status,'held')
  for(const changed of [
    {source:{...compact,image:'e'.repeat(16)}},{source:{...compact,version:'changed'}},
    {candidate:r.candidateRaw.replace('Burger $10','Burger $11')},{candidate:r.candidateRaw.slice(0,-1)},
    {index:1},{parser:18},{format:2},{format:'compact-unknown'},{candidate:null},{status:'unknown'}
  ]) assert.equal(stored({...record,...changed}).status,'held')
  const db=begin()
  assert.ok(simulate(db,reserve(db,compact),d))
  assert.equal(db.delivery.value,'available')
  assert.equal(db.slots[r.plan[0].slot].content,'Burger $10')
})
test('F01–06 shared notices, paired ownership and repeated legends survive compact round trip',()=>{
  for(const p of [week([shared()]),week([note('fee','Delivery fee $2')]),
    week([note('unresolved','Delivery Available $2','unclear')]),
    menu([[part('Nachos'),part('Side of Queso','recipe','boxed'),...sizes.map(p=>({...p,link:'boxed'}))]]),
    menu([[part('Nachos'),part('$9 | $7','legend','legend'),...sizes]])]) {
    const s=p.mexican?menuSource:source
    assert.deepEqual(read(pack(p),{...s,format:COMPACT}).plan,read(json(p),s).plan)
  }
})
test('Fixed private D, S, T and layout trace preserves every decision input, amount, link and sibling',()=>{
  const trace=readFileSync(process.env.FROZEN_ROOT+'/phase01/Trace.jsonl','utf8')
  assert.equal(digest(trace),'af60d21fbb9c4dce7410de339d79e49f2809f2f087e5c943646493ab549914d1')
  let count=0,diagnostics=0
  for(const row of trace.replace(/^\ufeff/,'').trim().split(/\r?\n/).map(JSON.parse)) {
    const raws=Array.isArray(row.raw)?row.raw:[row.raw]
    const first=JSON.parse(raws[0])
    const s={...(first.mexican?menuSource:source),requirePrice:row.key?.startsWith('daily-v2')??false}
    const all=first.daily??first.weekly??first.mexican
    if(all[0].rows.length===1 || first.daily) s.date=all[0].rows[0].date
    if(first.daily?.[0]?.rows[0]?.service==='Event') s.event=true
    const wire=raws.map(raw=>{
      const p=JSON.parse(raw), encoded=pack(p)
      assert.deepEqual(expandShape(JSON.parse(encoded)),p)
      return encoded
    })
    const revised={...s,format:COMPACT}
    const r=row.key?read(wire[0],revised):decide(revised,wire,row.mode).result
    assert.deepEqual(r.plan,row.plan,row.key??row.mode)
    assert.deepEqual(r.issues,row.issues,row.key??row.mode)
    if(row.key) {
      if(row.projectionRejected) {
        const [,desc]=JSON.parse(row.key.slice('mexican '.length))
        const proposed=structuredClone(r.plan)
        proposed[0].content='Burrito $9\n'+desc.replace(' Add ','\nAdd ')
        assert.equal(verifyProjection(r,proposed),false)
      }
      assert.equal(!row.projectionRejected && r.plan.some(p=>p.id===1),row.allowed,row.key)
      diagnostics++
    }
    count++
  }
  assert.equal(count,385)
  assert.equal(diagnostics,210)
})
