import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,source,dates,part,row,section,poster,menuSource,historicalMenu,json,week,daily} from './examples.mjs'
import {decide,stored,begin,reserve,simulate} from './decision.mjs'
import {read,verifyProjection} from './validate.mjs'
import {longMenu} from './measure.mjs'

const cents=r=>r.plan.map(p=>p.references.map(f=>f.printed.cents))
const actual=name=>fixture('contract2-eval/'+name)
function offers(date,groups) {
  const s={...source,date}
  let i=0
  const p=poster('daily',Object.entries(groups).filter(([,lines])=>lines.length).map(([service,lines])=>section(
    lines.map(l=>row(++i,l,service,date,service==='Soup'?'absent':'printed')),service)),'Specials')
  const d=decide(s,[json(p)],'single')
  assert.equal(d.veto,undefined)
  assert.deepEqual(d.result.issues,[])
  const db=begin()
  assert.ok(simulate(db,reserve(db,s),d))
  for(const v of d.result.plan) assert.deepEqual(db.slots[v.slot].references,v.references)
  return d.result
}
test('H01–02, H13–15, H19 meal quantities, printed service amounts and time placements',()=>{
  const s=offers('2026-09-27',{Lunch:['16" Pizza & 12 Wings $30'],'All Day':['Hawaiian Burger $10.25','Chicken Salad Sandwich $7.25']})
  assert.deepEqual(cents(s),[[3000],[1025],[725]])
  const p=daily('Chicken Alfredo with Breadsticks and a Drink',['Jalapeno Burger','Ham and Cheese'],'Lunch $9.75')
  p.daily[0].rows[1].service='All Day $10.25'
  p.daily[0].rows[2].service='All Day $7.25'
  assert.deepEqual(cents(read(json(p),source)),[[975],[1025],[725]])
  const morning=offers('2026-11-30',{Lunch:['Chicken Strips $9.75'],'All Day':['Burger $10.25','Ham and Cheese $7.25']})
  assert.deepEqual(cents(morning),[[975],[1025],[725]])
})
test('H03, H11 Oct 5 and 26 nightly plus all day remain independent',()=>{
  for(const [date,lines] of [['2026-10-05',actual('oct05-mon-night').first_reading.offers],['2026-10-26',fixture('oct26-monday-night').night.offers]]) {
    const evidence=lines.map(o=>o.evidence)
    const r=offers(date,{Nightly:evidence.slice(0,2),'All Day':evidence.slice(2,4),Soup:evidence.slice(4)})
    assert.deepEqual(cents(r).slice(0,4),[[1400],[1875],[1025],[725]])
  }
})
test('H03, H07, H12, H17 historical full menu, label, modifier and legend coverage',()=>{
  const oct=actual('oct06-mexican-night.final-reread').reading
  const p=historicalMenu(oct)
  for(const group of p.mexican) for(const r of group.rows) r.date='2026-10-06'
  const s={...menuSource,date:'2026-10-06'}
  const r=read(json(p),s)
  assert.deepEqual(cents(r),[[775],[925],[1025],[975],[1225],[900,850,600],[400],[150],[150],[50],[50],[150]])
  assert.equal(r.plan[5].references.every(f=>f.also.length===1),true)
  assert.equal(r.plan[11].group,'Substitutions & Add-ons')
  const uncertain=historicalMenu(fixture('nov10-mexican-night'))
  const b=structuredClone(uncertain)
  b.mexican[0].rows[0].finding='printed'
  const reread=decide(menuSource,[json(uncertain),json(b)])
  assert.equal(reread.calls,2)
  assert.equal(reread.result.plan.length,11)
})
test('H03–05 archived weekly, wrong-shape and original schema trap stay separate',()=>{
  for(const receipt of [actual('oct12-weekly').first_reading,actual('oct12-mon-daily.schema-trap').reading,
    actual('oct06-mexican-night').first_reading]) {
    assert.equal(read(json(receipt),source).plan.length,0)
    assert.equal(stored({raw:json(receipt),format:2,parser:19,status:'failed'}).writable,false)
  }
  const weekly=actual('oct12-weekly.final-reread').reading
  const d=dates.map((_,i)=>'2026-10-'+(12+i))
  const p=week([],weekly.entries.map(e=>e.content))
  p.zRange=weekly.date_range
  p.weekly[0].window=weekly.service_time
  p.weekly[0].rows.forEach((r,i)=>r.date=d[i])
  const result=read(json(p),{...source,dates:d,range:weekly.date_range})
  assert.deepEqual(result.plan.map(p=>[p.date,p.content]),weekly.entries.map((e,i)=>[d[i],e.content]))
  const mon=actual('oct12-mon-daily').first_reading.offers
  const monday=daily(mon[0].evidence.replace(' (11-1:30)',''),mon.slice(1).map(p=>p.evidence),'11-1:30')
  monday.daily[0].rows[2].finding='disputed'
  assert.deepEqual(cents(read(json(monday),source)),[[975],[1025]])
})
test('H04 two labelled unit prices in either order, no invented side, missing label held',()=>{
  const lines=actual('oct07-wed-night').first_reading.offers.map(o=>o.evidence)
  for(const wing of [['Bone-In $.89 each','Boneless $.99 each'],['Boneless $.99 each','Bone-In $.89 each']]) {
    const r=offers('2026-10-07',{Nightly:[wing.map(x=>part(x,'unit'))],'All Day':lines.slice(1,3),Soup:[lines[3]]})
    assert.equal(r.plan[0].content,wing.join(' '))
    assert.deepEqual(cents(r).slice(1),[[1025],[725],[]])
    const edited=structuredClone(r.plan)
    edited[0].content+=' with Fries'
    assert.equal(verifyProjection(r,edited),false)
  }
  assert.equal(read(json(daily([part('Bone-in $.89','unit'),part('$.99','unit')])),source).plan.length,2)
})
test('H04, H10, H16 Sunday bundles and Saturday remain one meal with independent sides and soup',()=>{
  for(const [date,m,price] of [['2026-10-10',actual('oct10-sat-daily').first_reading,1100],
    ['2026-10-11',actual('oct11-sun-daily').first_reading,3000],
    ['2026-10-25',fixture('oct25-sunday-soup').sunday_specials,3000],['2026-11-08',fixture('nov8-sunday-specials'),3000]]) {
    const lines=m.offers.map(o=>o.evidence)
    const r=offers(date,{Lunch:lines.slice(0,1),'All Day':lines.slice(1,3),Soup:lines.slice(3)})
    assert.deepEqual(cents(r).slice(0,3),[[price],[1025],[725]])
    assert.equal(r.plan.length,lines.length)
  }
})
test('H08–09 pizza, fish and paired protein variants keep both printed prices, independent evening sandwich',()=>{
  const pizza=fixture('oct22-pizza-night').offers.map(o=>o.evidence)
  const r=offers('2026-10-22',{Nightly:[pizza.slice(0,2).map(s=>part(s,'size','row',0))],'All Day':pizza.slice(2)})
  assert.deepEqual(cents(r),[[1350,1600],[1025],[725]])
  const fish=fixture('oct23-friday-night').friday_night.offers.map(o=>o.evidence)
  const mixed=offers('2026-10-23',{Nightly:[[part(fish[0],'pair')],fish[1],fish[2],fish[3]],'All Day':[fish[4]]})
  assert.deepEqual(cents(mixed),[[1299,1399],[1299],[1399],[1075],[725]])
})
test('F23–25 large staff roundtrip and rejection without truncation',()=>{
  const p=longMenu(6,300)
  const r=read(json(p),menuSource)
  assert.equal(r.plan.length,24)
  assert.equal(Math.max(...r.plan.map(p=>p.content.length)),300)
  const record={format:r.format,parser:19,status:'accepted',raw:r.raw,saved:r.plan}
  assert.deepEqual(stored(JSON.parse(json(record))).display,r.plan)
  assert.ok(verifyProjection(r,r.plan))
  const overflow=longMenu(12,300)
  assert.ok(json(overflow).length>24000)
  assert.equal(read(json(overflow),menuSource).veto,'Raw limit')
  const short=longMenu(12,150)
  assert.ok(json(short).length<=24000)
  assert.equal(read(json(short),menuSource).veto,'Candidate limit')
})
