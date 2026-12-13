import assert from 'node:assert/strict'
import {test} from 'node:test'
import {source,menuSource,dates,part,note,week,daily,row,section,poster,fixture,historicalMenu,json} from './examples.mjs'
import {decide,reserve,begin,simulate,stored} from './decision.mjs'
import {pack,limit,TAG} from './contract.mjs'
import {COMPACT} from './compact.mjs'

const actual=name=>fixture('contract2-eval/'+name)
function publish(s,d) {
  const db=begin()
  assert.equal(simulate(db,reserve(db,s),d),true)
  return db
}
function reject(s,d) {
  assert.ok(d.veto)
  const db=publish(s,d)
  assert.deepEqual(db.slots,{})
  assert.equal(db.menuRevision,0)
  assert.equal(db.delivery,null)
}
for(const format of [TAG,COMPACT]) {
  const wire=p=>format===TAG?json(p):pack(p)
  test(format+' H03 claim-bearing daily to Mexican repair preserves all October 6 lines and relationships',()=>{
    const before=actual('oct06-mexican-night').first_reading
    const p=historicalMenu(actual('oct06-mexican-night.final-reread').reading)
    const s={...menuSource,format,date:'2026-10-06',expectedKind:'mexican'}
    for(const group of p.mexican) for(const row of group.rows) row.date=s.date
    // The original daily response has no visual groups. Provide hand-labelled
    // groups to BOTH mocks and check the words, amounts and order independently.
    const first=poster('daily',p.mexican,before.poster_evidence)
    const words=t=>t.replace(/[\s•]+/gu,' ').trim()
    assert.deepEqual(first.daily.flatMap(g=>g.rows.map(r=>words(r.parts.map(p=>p.raw).join(' ')))),
      before.offers.map(o=>words(o.evidence)))
    const a=wire(first), b=wire(p)
    const d=decide(s,[a,b])
    assert.equal(d.veto,undefined)
    assert.deepEqual(d.attempts.map(x=>x.raw),[a,b])
    assert.equal(d.corrections[0].paths.length,12)
    assert.equal(d.result.plan.length,12)
    assert.equal(d.result.plan[5].references.length,3)
    assert.equal(d.result.plan[11].group,'Substitutions & Add-ons')
    const db=publish(s,d)
    assert.equal(db.menu.rows.length,12)
    assert.deepEqual(stored(db.history[s.importId]).display,d.result.plan)
    for(const change of [
      x=>x.daily.pop(), x=>x.daily.reverse(), x=>x.daily[5].rows[0].parts[3].raw='Large $8.50',
      x=>x.daily[0].rows[0].date=dates[1], x=>x.daily[1].column=7,
      x=>x.daily[2].rows[0].parts[1].parent=0, x=>x.daily[1].window='11-1:30',
      x=>x.daily[1].label='Unverified',x=>x.daily[0].rows[0].finding='unreadable',
      x=>x.zNotices=[note('fee','Delivery fee $2')], x=>x.zHeading='Tuesday',
      x=>x.zComplete=false
    ]) {
      const other=structuredClone(first)
      change(other)
      reject(s,decide(s,[wire(other),b]))
    }
    reject(s,decide(s,[a,b],'always'))
    reject(s,decide(s,[a,b],'single'))
    reject(s,decide(s,[json(before),b]))
    reject(s,decide(s,[a,wire({...p,zComplete:false})]))
    reject(s,decide(s,[a,a]))
  })
  test(format+' H03–05 empty weekly miss recovers only with matching complete heading, dates and service',()=>{
    const first=actual('oct12-weekly').first_reading
    const final=actual('oct12-weekly.final-reread').reading
    const d=dates.map((_,i)=>'2026-10-'+(12+i))
    const p=week([],final.entries.map(e=>e.content))
    p.zRange=final.date_range
    p.weekly[0].window=final.service_time
    p.weekly[0].rows.forEach((r,i)=>r.date=d[i])
    p.zHeading='WEEKLY LUNCH SPECIALS'
    const s={...source,format,expectedKind:'weekly',date:d[0],dates:d,range:p.zRange}
    const a=format===TAG?json(poster('daily',[],first.poster_evidence)):
      json({d:[],zN:[],x:[],y:[],z:[first.poster_evidence,'',true]})
    const b=wire(p), selected=decide(s,[a,b])
    assert.equal(selected.veto,undefined)
    const db=publish(s,selected)
    assert.deepEqual(Object.values(db.slots).map(o=>[o.date,o.content]),final.entries.map((e,i)=>[d[i],e.content]))
    assert.deepEqual(stored(db.history[s.importId]).display,selected.result.plan)
    const labelled=poster('daily',p.weekly,p.zHeading,[],p.zRange)
    const claim=decide(s,[wire(labelled),b])
    assert.equal(claim.result.plan.length,5)
    const moved=structuredClone(labelled)
    moved.daily[0].rows[1].parts[0].raw+=' $8'
    for(const prior of [a.replace('11AM','10AM'),a.replace('12-16','19-23'),a.replace('true','false'),
      '{}','null','{"daily":',json(first),wire(moved),wire(daily('Extra $5'))])
      reject(s,decide(s,[prior,b]))
    reject(s,decide(s,[a,b],'always'))
    reject(s,decide(s,[a,b.slice(0,-1)]))
  })
  test(format+' H08 same-day weekly response, dedicated delivery evidence, original food authority',()=>{
    const first=fixture('oct22-delivery')
    const s={...source,format,date:'2026-10-22',expectedKind:'daily',deliveryOpen:true}
    const rows=first.entries.map((e,i)=>row(i+1,e.content,['11-1:30','All Day','All Day','Soup'][i],s.date,i===3?'absent':'printed'))
    const p=poster('weekly',[section(rows)],first.poster_evidence)
    const a=wire(p), yes={delivery:'Delivery Available 11-1:30',date:s.date,complete:true}
    const b=json(yes)
    const d=decide(s,[a,b])
    assert.equal(d.veto,undefined)
    assert.deepEqual(d.result.plan.map(o=>o.content),first.entries.map(e=>e.content))
    assert.equal(d.result.plan[1].slot,s.date+'/all-day//1')
    assert.equal(d.result.plan[3].slot,s.date+'/soup//1')
    const db=publish(s,d)
    assert.equal(db.delivery.value,'available')
    assert.equal(db.delivery.index,1)
    assert.deepEqual(stored(db.history[s.importId]).display,d.result.plan)
    for(const raw of [undefined,'null',b.slice(1),json({...yes,price:'$11'}),json({...yes,date:source.date}),
      json({...yes,complete:false}),json({...yes,delivery:'Delivery $2'}),a]) {
      const state=publish(s,decide(s,[a,raw]))
      assert.equal(state.delivery,null)
      assert.equal(Object.keys(state.slots).length,4)
      assert.equal(stored(state.history[s.importId]).status,'accepted')
    }
    const over=publish(s,decide(s,[a,'x'.repeat(limit.raw+1)]))
    assert.equal(over.delivery,null)
    assert.equal(over.history[s.importId].status,'rejected')
    assert.equal(over.history[s.importId].additional,undefined)
    const held=over.diagnostics[s.importId][0]
    assert.equal(held.inputs[0].raw,a)
    assert.equal(held.inputs[1].raw,'x'.repeat(limit.raw+1))
    assert.equal(held.inputs[1].oversized,true)
    for(const edit of [x=>x.zRange='10/22',x=>x.zHeading='THURSDAY WEEKLY LUNCH',
      x=>x.weekly[0].rows.reverse(),x=>x.weekly[0].rows[0].date=source.date,
      x=>x.weekly[0].rows[2].service='Dinner']) {
      const q=structuredClone(p)
      edit(q)
      reject(s,decide(s,[wire(q),b]))
    }
    const direct=poster('weekly',[section([row(1,'Cod $11','',s.date)],'Lunch')],first.poster_evidence,
      [note('delivery',yes.delivery)])
    const one=decide(s,[wire(direct),json({...yes,delivery:'Delivery Unavailable'})])
    assert.equal(one.calls,1)
    assert.equal(publish(s,one).delivery.value,'available')
    const closed={...s,deliveryOpen:false}
    assert.equal(publish(closed,decide(closed,[wire(direct)])).delivery,null)
  })
  test(format+' disputed boundary, duplicate extra, conflicting delivery and missing amount stay isolated',()=>{
    const s={...source,format}
    for(const [a,b] of [['Burger\nTaco $2','Burger Taco $2'],['Burger\nTaco $2 or $5','Burger Taco $2']]) {
      const p=daily(a)
      if(a.includes(' or ')) p.daily[0].rows[0].finding='disputed'
      const d=decide(s,[wire(p),wire(daily(b))])
      assert.deepEqual(d.result.plan.map(v=>v.id),[2,3])
      assert.equal(publish(s,d).slots[s.date+'/lunch//1'],undefined)
    }
    for(const text of ['Burger\u2028Taco $2','Burger\u2029Taco $2','Burger $\n2','Burger 2\ncents','Burger\n$2','$2\nBurger']) {
      const raw=wire(daily(text))
      assert.deepEqual(decide(s,[raw,raw]).result.plan.map(v=>v.id),[2,3])
    }
    for(const extras of [
      [part('Add queso $2','addon'),part('Add Queso $5','addon')],
      [part('Sub fries $2','substitute'),part('Substitute fries $5','substitute')],
      [part('Add queso delivery fee $2','addon')]]) {
      const raw=wire(daily([part('Taco $9'),...extras]))
      assert.deepEqual(decide(s,[raw,raw]).result.plan.map(v=>v.id),[2,3])
    }
    for(const kind of ['weekly','daily']) {
      const absent=poster(kind,[section([row(1,'Turkey Sandwich','Lunch',dates[0],'absent')],'Lunch')],
        'Monday Lunch Specials',[note('unresolved','$9','unclear')])
      const param={...s,expectedKind:'daily'}
      const r=wire(absent)
      assert.deepEqual(publish(param,decide(param,[r,r])).slots,{})
      const verified=wire({...absent,zNotices:[]})
      assert.equal(decide(param,[verified]).result.plan.length,1)
    }
    for(const label of ['Delivery Unavailable','Cancelled','Closed']) {
      const raw=wire(poster('daily',[section([row(1,'Burger $19',label),row(2,'Melt $9')],'Lunch')],
        'Monday Specials',[note('delivery','Delivery Available')]))
      const db=publish(s,decide(s,[raw,raw]))
      assert.equal(db.delivery,null)
      assert.equal(db.slots[s.date+'/lunch//2'].content,'Melt $9')
    }
  })
}
