import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pack,TAG} from './contract.mjs'
import {COMPACT} from './compact.mjs'
import {begin,reserve,release,advanceDay,simulate,remember,stored,priorWriter,decide} from './decision.mjs'
import {source,menuSource,dates,fixture,daily,menu,note,week,shared,json} from './examples.mjs'

const s={...source,format:COMPACT,captionHash:'a'.repeat(16)}
const id=k=>String(k).repeat(32)
const other=(k,time,props={})=>({...s,post:'post'+k,version:'version'+k,importId:id(k),time,...props})
const slot=s.date+'/lunch//1'
const raw=pack(daily('Fish $11'))
const turn=(db,p,wire=raw)=>simulate(db,reserve(db,p),decide(p,[wire]))
const published='Staff-approved lunch $9'
function old(source=s,kind='daily',target=slot) {
  const content=published
  const receipt={slot:target,key:source.importId,time:source.time,kind,content}
  const original=kind==='weekly'?{type:'weekly-lunch',entries:[{day_of_week:1,content:'Original Fish $8'}]}:
    {day_of_week:1,evidence_version:2,offers:[{content:'Original Fish $8'}]}
  return {format:2,parser:19,raw:json(original),status:'accepted',source,saved:[{slot:target,content}],publication:[receipt]}
}
test('F26–28 H15 source identity, read pin, daily budget and retries survive comment aliases',()=>{
  const db=begin(dates[0])
  db.reservations=49
  const first=reserve(db,{...source,captionHash:s.captionHash},COMPACT)
  assert.equal(first.source.format,COMPACT)
  assert.equal(first.budget,1)
  assert.throws(()=>advanceDay(db,dates[1]))
  const d=decide(first.source,[raw,raw],'always',first.budget)
  assert.equal(d.veto,'Required reading unavailable')
  assert.equal(simulate(db,first,d),false)
  assert.equal(db.reservations,50)
  assert.equal(reserve(db,s),null)
  advanceDay(db,dates[1])
  assert.throws(()=>advanceDay(db,dates[0]))
  const alias=other('2',200,{post:s.post,version:'comments-only'})
  const retry=reserve(db,alias,TAG)
  assert.equal(retry.format,COMPACT)
  assert.equal(retry.key,s.importId)
  assert.equal(retry.source.time,100)
  assert.equal(retry.budget,2)
  assert.ok(simulate(db,retry,decide(retry.source,[raw,raw],'always',retry.budget)))
  assert.equal(db.jobs[s.importId].calls,3)
  assert.equal(db.reservations,2)
  assert.equal(db.history[s.importId].mode,'always')
  assert.equal(reserve(db,alias),null)
  assert.equal(db.jobs[alias.importId],undefined)
  assert.equal(reserve(db,s),null)
  assert.equal(db.slots[slot].time,100)
  assert.equal(db.slots[slot].content,'Fish $11')
  const reopened=begin()
  remember(reopened,db.history[s.importId])
  assert.equal(reopened.history[s.importId].raw,raw)
  assert.equal(reserve(reopened,alias),null)
})
test('F26–28 pending, excluded, malformed eligibility, zero budget, unknown reader and stale ticket',()=>{
  const db=begin()
  for(const flags of [{excluded:true},{pending:true},{cancelled:true},{eligible:'false'},{eligible:false},{eligible:undefined}])
    assert.equal(reserve(db,{...s,...flags}),null)
  assert.equal(reserve(db,s,'future'),null)
  assert.equal(db.reservations,0)
  const t=reserve(db,s)
  assert.equal(simulate(db,t,decide(s,[raw,raw],'always',0)),false)
  assert.equal(db.seen[t.key],undefined)
  release(db,t)
  const retry=reserve(db,s,TAG)
  assert.equal(retry.format,COMPACT)
  assert.equal(simulate(db,t,decide(s,[raw])),false)
  db.revision++
  assert.equal(simulate(db,retry,decide(s,[raw,raw],'always')),false)
  release(db,retry,2)
  release(db,retry,2)
  assert.equal(db.reservations,3)
  assert.equal(reserve(db,s),null)
  assert.deepEqual(db.slots,{})
  const pinned=begin()
  const old=reserve(pinned,s,2)
  release(pinned,old)
  const same=reserve(pinned,s,COMPACT)
  assert.equal(same.format,2)
  assert.equal(simulate(pinned,same,decide(s,[raw])),false)
})
test('F26–28 reserve additional reading before any simulated inference',()=>{
  const db=begin()
  db.reservations=48
  const t=reserve(db,s)
  assert.equal(t.budget,2)
  assert.equal(reserve(db,other('3',300)),null)
  assert.equal(db.reservations,49)
  assert.ok(simulate(db,t,decide(s,[raw,raw],'always',t.budget)))
  assert.equal(db.reservations,50)
  assert.equal(reserve(db,other('3',300)),null)
  const released=begin()
  released.reservations=48
  release(released,reserve(released,s))
  assert.equal(reserve(released,other('3',300)).budget,1)
})
test('H15 staff edits survive comment-only aliases and older posts, fresh evidence remains authoritative',()=>{
  const db=begin()
  assert.ok(turn(db,s))
  db.slots[slot]={manual:true,content:published,time:150}
  const alias=other('2',200,{post:s.post,version:'different-updated-time'})
  assert.equal(reserve(db,alias),null)
  assert.ok(turn(db,other('3',130)))
  assert.equal(db.slots[slot].content,published)
  const unknown={...alias}
  delete unknown.captionHash
  assert.equal(reserve(db,unknown),null)
  const fresh={...alias,captionHash:'b'.repeat(16)}
  const p=daily('Fish and Chips')
  p.daily[0].rows[0].finding='absent'
  assert.ok(turn(db,fresh,pack(p)))
  assert.equal(db.slots[slot].content,'Fish and Chips')
  assert.equal(db.slots[slot].key,fresh.importId)
  assert.equal(db.history[fresh.importId].publication[0].content,'Fish and Chips')
})
test('U09 scoped verification binds both attempts and retains only final offers in stored candidate',()=>{
  const a=pack(daily('Fish $11 or $12',['Bacon Melt $9','Chicken Wrap $7']))
  const b=pack(daily('Fish $11',['Bacon Melt $19','Chicken Wrap $7']))
  const db=begin(), decision=decide(s,[a,b])
  assert.equal(decision.result.limited,true)
  assert.ok(simulate(db,reserve(db,s),decision))
  const record=db.history[s.importId]
  assert.equal(record.raw,a)
  assert.equal(record.additional,b)
  assert.deepEqual(stored(record).display.map(p=>p.content),['Chicken Wrap $7'])
  assert.deepEqual(record.publication.map(p=>p.content),['Chicken Wrap $7'])
  for(const change of [{additional:undefined},{additional:a},{additional:b+' '},{raw:b},{mode:'always'},
    {candidate:decision.attempts[0].candidateRaw},{index:1},{source:{...s,date:dates[1]}}])
    assert.equal(stored({...record,...change}).status,'held')
  const corrected=daily('Cod $11 or $12')
  corrected.daily[0].rows[0].finding='disputed'
  const second=begin(), c=pack(corrected), r=pack(daily('Cod $11'))
  const changed=decide(s,[c,r])
  assert.equal(changed.corrections.length,1)
  assert.ok(simulate(second,reserve(second,s),changed))
  const after=second.history[s.importId]
  assert.equal(after.index,1)
  assert.equal(after.additional,c)
  assert.equal(stored(after).display[0].content,'Cod $11')
  assert.equal(stored({...after,additional:r}).status,'held')
})
test('F26–28 H01–19 historical arrays, daily, weekly and menu extraction stay display-only',()=>{
  const saved=[{slot,content:published}]
  const groups=[{day_of_week:1,label:'Lunch',service:'lunch',items:[{content:'Fish',price:'$9'}]},
    {day_of_week:1,label:'Dinner',service:'nightly',items:[{content:'Steak $12'}]}]
  const prior={...old(),parser:18,format:1,raw:json(groups),saved}
  const snapshot=stored(prior)
  assert.equal(snapshot.writable,false)
  assert.deepEqual(snapshot.display,saved)
  assert.deepEqual(snapshot.extracted.map(x=>x.text),['Fish $9','Steak $12'])
  const db=begin()
  remember(db,prior)
  assert.deepEqual(priorWriter(db,prior.publication[0]),prior.publication[0])
  for(const [kind,destination] of [['weekly',slot],['daily',dates[1]+'/lunch//1'],['daily',s.date+'/all-day//1']]) {
    const record={...old(s,kind,destination),parser:18,format:1,raw:json(groups)}
    assert.throws(()=>remember(begin(),record))
  }
  const night={...old(s,'daily',s.date+'/nightly//1'),parser:18,format:1,raw:json(groups)}
  remember(begin(),night)
  for(const [raw,n] of [[fixture('oct26-monday-night').morning,3],
    [fixture('contract2-eval/oct12-weekly.final-reread').reading,5],
    [fixture('contract2-eval/oct06-mexican-night.final-reread').reading,12]]) {
    const view=stored({raw:json(raw),parser:19,status:'accepted'})
    assert.equal(view.extracted.length,n)
    assert.equal(view.display,undefined)
    assert.equal(view.writable,false)
  }
  assert.equal(stored({...prior,raw:json([...groups,groups[0]])}).status,'held')
  for(const raw of [json({offers:[{}]}),json({offers:[],entries:[]}),json({offers:[],d:[]}),
    json({offers:[],evidence_version:99}),json({offers:[],type:'weekly-lunch'}),'{"offers":[],"offers":[]}'])
    assert.equal(stored({...old(),raw}).status,'held')
  for(const status of ['removed','failed','rejected','staged','pending']) {
    const record={...prior,status}
    assert.equal(stored(record).display,undefined)
    assert.throws(()=>remember(begin(),record))
    const state=begin()
    record.publication=[]
    if(['staged','pending'].includes(status)) assert.throws(()=>remember(state,record))
    else {
      remember(state,record)
      assert.equal(reserve(state,s),null)
      assert.equal(priorWriter(state,prior.publication[0]),null)
    }
  }
})
test('Historical publication and latest candidate remain independent, require exact date, kind, owner, slot, time',()=>{
  const prior=old()
  const proof=prior.publication[0]
  const db=begin()
  remember(db,prior)
  assert.equal(stored(prior).extracted[0].text,'Original Fish $8')
  assert.equal(priorWriter(db,proof).content,published)
  assert.equal(priorWriter(db,{slot,content:published}),null)
  assert.deepEqual(db.slots,{})
  for(const change of [{key:id('4')},{time:101},{content:'Original Fish $8'},{slot:dates[1]+'/lunch//1'},
    {slot:s.date+'/event//9'},{slot:s.date+'/lunch//2'},{kind:'weekly'},{kind:'mexican'}]) {
    assert.equal(priorWriter(db,{...proof,...change}),null)
    assert.throws(()=>remember(begin(),{...prior,publication:[{...proof,...change}]}))
  }
  const missing=old(s,'weekly',dates[1]+'/lunch//1')
  assert.throws(()=>remember(begin(),missing))
  assert.throws(()=>remember(begin(),{...prior,saved:[...prior.saved,...prior.saved]}))
  assert.throws(()=>remember(begin(),{...prior,saved:undefined}))
  assert.throws(()=>remember(begin(),{...prior,publication:[proof,proof]}))
  assert.throws(()=>remember(db,prior))
})
test('Ties, out-of-order history, old proposals, precedence and original receipt protection',()=>{
  const a=old(), b=old(other('2',100)), c=old(other('3',200))
  for(const history of [[a,b],[b,a],[c,a,b],[a,c,b],[b,a,c]]) {
    const db=begin()
    for(const item of history) remember(db,item)
    const winner=history.includes(c)?c:null
    for(const item of history)
      assert.deepEqual(priorWriter(db,item.publication[0]),item===winner?item.publication[0]:null)
    assert.ok(turn(db,other('4',99)))
    assert.equal(db.slots[slot],undefined)
    assert.deepEqual(db.history[id('4')].publication.map(p=>p.slot),[s.date+'/all-day//1',s.date+'/all-day//2'])
  }
  const newerVersion=old(other('2',200,{post:s.post,image:'d'.repeat(16)}))
  const db=begin()
  remember(db,newerVersion)
  remember(db,a)
  assert.equal(reserve(db,other('3',150,{post:s.post,image:'b'.repeat(16)})),null)
  const weekly=other('5',300)
  assert.ok(turn(db,weekly,pack(week([shared()]))))
  assert.equal(db.slots[slot],undefined)
  assert.equal(db.slots[dates[1]+'/lunch//1'].kind,'weekly')
  assert.deepEqual(priorWriter(db,newerVersion.publication[0]),newerVersion.publication[0])
})
test('H21–22 omitted menu rows cease current authority, original receipts retained across restore',()=>{
  const a={...s,date:menuSource.date}, b=other('2',200,{date:menuSource.date})
  const db=begin()
  assert.ok(turn(db,a,pack(menu(['Cod $9','Burrito $11']))))
  const first=db.history[a.importId], removed=first.publication[1]
  assert.deepEqual(priorWriter(db,removed),removed)
  assert.ok(turn(db,b,pack(menu(['Cod $10']))))
  const next=db.history[b.importId]
  assert.equal(db.slots[removed.slot],undefined)
  assert.equal(priorWriter(db,removed),null)
  for(const order of [[first,next],[next,first]]) {
    const restore=begin()
    for(const record of order) remember(restore,record)
    assert.equal(priorWriter(restore,removed),null)
    assert.deepEqual(priorWriter(restore,next.publication[0]),next.publication[0])
    assert.deepEqual(restore.history[a.importId].publication[1],removed)
    assert.ok(turn(restore,other('3',150,{date:menuSource.date}),pack(menu(['Cod $9','Burrito $12']))))
    assert.equal(restore.menuRevision,0)
  }
})
test('U09 delivery stays independent of food-only uncertainty and preserves manual overrides',()=>{
  const poster=daily('Fish $11 or $12')
  poster.zNotices=[note('delivery','Delivery Available')]
  const a=pack(poster)
  for(const manual of [false,true]) {
    const db=begin()
    if(manual) db.delivery={manual:true,value:'unavailable',time:1}
    assert.ok(simulate(db,reserve(db,s),decide(s,[a,a])))
    assert.equal(db.delivery.value,manual?'unavailable':'available')
    assert.equal(db.slots[slot],undefined)
    assert.equal(db.slots[s.date+'/all-day//1'].content,'Chicken Sandwich $9')
  }
  poster.zNotices=[note('delivery','Delivery Unavailable')]
  const db=begin()
  assert.ok(simulate(db,reserve(db,s),decide(s,[a,pack(poster)],'always')))
  assert.equal(db.delivery,null)
  assert.deepEqual(db.slots,{})
  const held=db.history[s.importId]
  assert.equal(stored(held).status,'rejected')
  assert.deepEqual(stored(held).rejected.readings.map(r=>r.raw),[a,pack(poster)])
  assert.equal(stored(held).display,undefined)
  const previous=begin()
  remember(previous,held)
  assert.equal(reserve(previous,s),null)
  const fake=structuredClone(held)
  fake.rejected.readings[0].raw+=' '
  assert.equal(stored(fake).status,'held')
})
test('Empty miss never recovers without a genuine printed lunch service clock',()=>{
  for(const window of ['','Lunch']) {
    const p=week([shared()])
    p.weekly[0].window=window
    const a=json({d:[],zN:[],x:[],y:[],z:[[p.zHeading,p.zRange,'•',window].join(' '),'',true]})
    assert.ok(decide({...s,expectedKind:'weekly'},[a,pack(p)]).veto)
  }
})
