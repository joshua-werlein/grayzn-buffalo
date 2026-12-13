import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {source,menuSource,daily,sides,week,menu,part,row,section,poster,shared,fixture,json,historicalMenu,dates,lunches} from './examples.mjs'
import {read,verifyProjection} from './validate.mjs'
import {decide,begin,reserve,simulate} from './decision.mjs'

function pinned(name,sha) {
  const s=readFileSync(name)
  assert.equal(createHash('sha256').update(s).digest('hex'),sha)
  return s.toString('utf8')
}
const root=process.env.FROZEN_ROOT, archive=process.env.ARCHIVE_ROOT
const cases=pinned(root+'/Case-register.md','3e33aa52b5856a4ee6700d7d87308cf837129340c95af321cf2a2013a32e3e92')
const baseline=JSON.parse(pinned(archive+'/evidence/out-baseline.json','cb9ff8077cf9d08caf74656089a4ad1e4c4a0238588855fc58d8eac6847902bc'))
const original=pinned(archive+'/price-ownership/verification/dec12-saturday.json','2cefa7a48e84700d2d1d23c67db1825ef0d16620fcf272daff946eac3fe044f6')
const d=[...cases.matchAll(/^\| (D\d+) \| .(.*?). \| ([^|]+) \|/gm)]
assert.equal(d.length,209)
assert.deepEqual(d.map(m=>m[2]),Object.keys(baseline))
const allDay=['Crispy Grayzn Chicken Sandwich with Side Salad, Chili or Coleslaw $10.25','Grilled Ham and Cheese with Cup of Chili or Coleslaw $7.25']
const cents=r=>r.references.map(x=>x.printed.cents)
const published=(r,id=1)=>r.plan.find(x=>x.id===id)
function inspect(raw,s=source) {
  const r=read(json(raw),s)
  assert.ifError(r.veto)
  assert.ok(verifyProjection(r,r.plan))
  return r
}
function diagnostic(key,expected) {
  const k=key.split(' ')[0], x=key.includes(' "')||key.includes(' [')?JSON.parse(key.slice(k.length+1)):null
  let result,allowed
  const positive=/^(Allow|Recover|Share|Keep|Accept|No price issue)/.test(expected)
  if(['daily-v1','daily-v2','unpriced-v2','svc-v1','svc-v2'].includes(k)) {
    const svc=k.startsWith('svc')
    const data=daily(svc?'Philly and Fries'+(k==='svc-v2'?' $11':''):x,allDay,svc?x:'')
    if(!svc && x==='Fish.') data.daily[0].rows[0].finding='absent'
    // Service and meal fields are separately printed in these mocks. Do not infer missing service.
    if(svc) {
      const [first,...rest]=data.daily[0].rows
      data.daily=[section([first],'Lunch'),section(rest,'All Day')]
    }
    result=inspect(data,{...source,requirePrice:k==='daily-v2'})
    assert.deepEqual(result.plan.filter(r=>r.id!==1).map(r=>r.content),allDay)
    allowed=!!published(result)
    if(positive) {
      assert.deepEqual(cents(published(result)),/unpriced|No price/.test(expected)?[]:
        [expected.includes('10.25')?1025:expected.includes('.75')?75:1100])
    }
  } else if(k==='shared') {
    const [h,w]=x
    const p=week([shared([h,w].filter(Boolean).join(' ').replace('11 AM-1:30 PM','').replace(/\s+/g,' ').trim())])
    p.zHeading=h.includes('Lunch')?'Weekly Lunch Specials':'Weekly Specials'
    p.weekly[0].window=(w||h).includes('11 AM-1:30 PM')?'11 AM-1:30 PM':''
    result=inspect(p)
    assert.equal(published(result,5).content,'Chili $12')
    assert.deepEqual(result.plan.slice(0,-1).map(x=>x.content),positive?lunches.slice(0,4).map(t=>t+' - $9.75'):[])
    allowed=!!published(result)
  } else if(k==='single'||k==='weekly-row') {
    const raw=k==='single'?'Philly and Fries '+x:x[1]
    const p=poster('weekly',[section([row(1,raw,'',dates[4],raw.includes('$')?'printed':'absent')],'Lunch')],'Friday Lunch Specials')
    result=inspect(p,{...source,date:dates[4]})
    allowed=!!published(result)
    if(allowed) {
      assert.equal(result.plan[0].content,'Philly and Fries'+(raw.includes('$')?' $11':''))
      assert.equal(result.plan[0].slot,dates[4]+'/lunch//1')
      if(k==='weekly-row') assert.ok([raw,'Philly and Fries'].includes(x[0]))
    }
  } else if(k==='mexican') {
    const [ev,description]=x
    const chunks=ev.split(/ (?=Add )/)
    const p=menu([chunks.map((s,i)=>part(s,i?'addon':'base'))])
    if(chunks[0].endsWith('.')) p.mexican[0].rows[0].finding='disputed'
    result=inspect(p,menuSource)
    const proposed=structuredClone(result.plan)
    if(proposed.length) proposed[0].content='Burrito $9\n'+description.replace(' Add ','\nAdd ')
    allowed=!!proposed.length && verifyProjection(result,proposed)
    if(allowed) assert.deepEqual(cents(proposed[0]),chunks.map((_,i)=>i?100:900))
    if(proposed.length&&!allowed) {
      const db=begin()
      assert.throws(()=>simulate(db,reserve(db,menuSource),decide(menuSource,[json(p)],'single'),proposed),/Projection/)
      assert.equal(db.menuRevision,0)
    }
  } else {
    const m=k==='nov10'?fixture('nov10-mexican-night'):fixture('dec8-mexican-night')[key.split(' ')[1]]
    result=inspect(historicalMenu(m),menuSource)
    allowed=result.plan.length===m.groups.flatMap(g=>g.items).length
    if(allowed) assert.deepEqual(cents(result.plan[5]),[900,850,600])
  }
  if(process.env.PRIVATE_TRACE==='1') console.log('DIAGNOSTIC '+json({
    key,expected,allowed,raw:result.raw,plan:result.plan,issues:result.issues,
    projectionRejected:!allowed && k==='mexican' && result.plan.length>0
  }))
  assert.equal(allowed,positive,json(result.issues))
  if(!allowed && k!=='mexican') assert.ok(result.issues.length)
}
for(const [,id,key,expected] of d) {
  test(id+' '+key,()=>diagnostic(key,expected))
  if(id==='D199') test('D199 duplicate',()=>diagnostic(key,expected))
}
for(const [i,mode] of ['conditional','always','single'].entries()) for(const mark of [true,false]) {
  test((mark?'S0'+(i+1):'S04')+' '+mode,()=>{
    const s={...source,date:'2026-12-12'}
    const saturday=JSON.parse(original)
    const rows=saturday.offers.map(x=>mark?x.evidence:x.evidence.replace(/\.$/,''))
    const mock=daily(rows[0],rows.slice(1),'',s.date)
    mock.zHeading=saturday.poster_evidence
    const raw=json(mock), decision=decide(s,[raw,raw],mode)
    assert.equal(decision.calls,mode==='always'?2:1)
    assert.deepEqual(decision.result.plan.map(p=>p.content),['Philly and Fries $11',...allDay])
    assert.deepEqual(decision.result.plan.map(p=>p.slot),['lunch//1','all-day//1','all-day//2'].map(k=>s.date+'/'+k))
    const db=begin()
    assert.ok(simulate(db,reserve(db,s),decision))
    assert.equal(reserve(db,s),null)
    assert.equal(decision.attempts[0].raw,raw)
    assert.equal(Buffer.byteLength(original),1049)
  })
}
