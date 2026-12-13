import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {sectionFixture,food,promotion} from './structured-fixture.js'
import {readLedger} from './section-ledger.js'
import {verifiedSections,resolveSections} from './section-reader.js'
import {IMAGE_VERIFICATION_CONFLICT} from './evidence.js'
import {WIRE,packWire,packResponse} from '../../prototype/wire.mjs'
import {daily,menu,dates,week,shared,part,section,row,poster} from '../../prototype/examples.mjs'
import {digest} from '../../prototype/sha256.mjs'
import {captureReading} from './section-request.js'

test('receipt digest is identical in Worker and native SHA-256',()=>{
  for(const n of [0,1,55,56,63,64,65,24000,64000]){
    const text='a'.repeat(n)
    for(const s of [text,text+'☃️ Açaí $1.50 ¢']){
      assert.equal(digest(s),createHash('sha256').update(s).digest('hex'))
    }
  }
})
for(const mode of ['single','conditional','always'])test('section identity, accepted meals, delivery, staff and repeat '+mode,async t=>{
  const f=sectionFixture(t,{mode}), data=food()
  const r=await f.run(...(mode==='always'?[data,data]:[data]))
  assert.equal(r.processing_status,'staged',r.validation_reason)
  assert.equal(r.parser_version,19)
  const p=await verifiedSections(f.env.DB,r)
  assert.equal(p.packet.result.plan.length,3)
  assert.equal(p.packet.result.fee.cents,200)
  assert.equal(f.slots(1,'lunch')[0].content,'Roast Beef $12')
  assert.deepEqual(f.slots(1,'all-day').slice(0,2).map(o=>o.content),['Chicken Sandwich $9','Hot Ham $8'])
  assert.equal(f.sql('SELECT active FROM delivery_automation')[0]?.active,1)
  assert.equal(f.calls[0].max_completion_tokens,4096)
  assert.equal(f.calls[0].response_format.json_schema.name,'section_proof')
  const n=f.calls.length
  assert.equal(n,mode==='always'?2:1)
  assert.equal(f.sql("SELECT count(*) n FROM special_import_events WHERE event_type='extract'")[0].n,n)
  assert.throws(()=>f.sql("UPDATE special_evidence_parts SET body='x'"))
  assert.throws(()=>f.sql("DELETE FROM special_evidence_parts"))
  assert.throws(()=>f.sql("UPDATE special_imports SET candidate_json='{}'"))
  await assert.rejects(verifiedSections(f.env.DB,{...r,fb_post_id:'different'}))
  await assert.rejects(verifiedSections(f.env.DB,{...r,candidate_json:'{}'}))
  const g=f.slots(1,'lunch')[0].group_id
  f.sql("UPDATE special_slots SET content='Staff correction',manual_locked=1,manual_edited_at=? WHERE group_id=? AND position=1",dates[0]+'T15:05:00Z',g)
  f.state.now+=600000
  delete f.env.SPECIALS_STRUCTURED_FORMAT
  await f.run()
  assert.equal(f.slots(1,'lunch')[0].content,'Staff correction')
  assert.equal(f.imports().length,1)
  assert.equal(f.calls.length,n)
  assert.equal((await readLedger(f.env.DB,f.imports()[0])).readings[0].raw,packResponse(data))
})

test('structured unpriced lunch still has a verified absence and no invented amount',async t=>{
  const f=sectionFixture(t)
  const d=daily('Roast Beef with Mashed Potatoes')
  d.daily[0].rows[0].finding='absent'
  const r=await f.run(d)
  assert.equal(r.processing_status,'staged')
  assert.equal(f.slots(1,'lunch')[0].content,'Roast Beef with Mashed Potatoes')
})
test('structured weekly shared price goes only to declared lunch rows',async t=>{
  const f=sectionFixture(t)
  const r=await f.run(week([shared()]))
  assert.equal(r.processing_status,'staged',r.validation_reason)
  const p=await verifiedSections(f.env.DB,r)
  assert.equal(p.packet.result.plan.filter(x=>x.references[0]?.printed.role==='shared').length,4)
  for(let i=1;i<=5;i++)assert.match(f.slots(i,'lunch')[0].content,i===5?/Chili.*\$12/:/\$9\.75/)
})
test('structured Mexican night goes to its own dated section and keeps defaults',async t=>{
  const f=sectionFixture(t,{date:dates[1]})
  const defaults=()=>f.sql("SELECT group_id,position,content FROM special_slots WHERE group_id IN (SELECT id FROM special_groups WHERE collection_id='mexican-night-defaults')")
  const old=defaults()
  const r=await f.run(menu([[part('Fish Tacos $13')],[part('Chimichanga $12')]]))
  assert.equal(r.processing_status,'staged',r.validation_reason)
  assert.equal((await verifiedSections(f.env.DB,r)).packet.result.plan.length,2)
  assert.deepEqual(defaults(),old)
  assert.ok(f.sql("SELECT s.content FROM special_slots s JOIN special_groups g ON g.id=s.group_id WHERE g.collection_id='mexican-night' AND s.content LIKE '%$13%'").length)
})
test('structured event reread agreement publishes exactly one event',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  const r=await f.run(promotion(),promotion())
  assert.equal(r.processing_status,'staged',r.validation_reason)
  await f.run()
  assert.deepEqual(f.sql('SELECT status FROM special_events'),[{status:'published'}])
  assert.deepEqual(f.sql('SELECT content FROM special_event_offers ORDER BY position').map(o=>o.content),['Burger $9','Chicken $10'])
})
test('event verification conflict cannot create, recover as lunch or recur',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  const r=await f.run(promotion(),promotion('$19'))
  assert.equal(r.validation_reason,IMAGE_VERIFICATION_CONFLICT)
  assert.equal(r.candidate_json,null)
  assert.equal((await readLedger(f.env.DB,r)).readings.length,2)
  await f.run()
  assert.equal(f.sql('SELECT count(*) n FROM special_events')[0].n,0)
  assert.equal(f.slots(1,'lunch')[0].content,'')
  assert.equal(f.calls.length,2)
})
test('provider truncation, contradictory evidence, extra keys, missing bindings and malformed JSON never authorize writing',async t=>{
  const f=sectionFixture(t,{mode:'single'})
  const raw=packWire(food())
  const r=await f.run({response:raw,finish_reason:'length'})
  assert.equal(r.validation_result,'rejected')
  assert.equal((await readLedger(f.env.DB,r)).readings[0].raw,raw)
  for(const value of [raw.slice(0,-1),raw.replace('{','{"valid":true,'),raw.replace('{','{"k":"m",'),raw.replace('"complete":true','"complete":false'),raw.replace('"t":1','"t":0'),'null','[]','{}']){
    const packet=resolveSections(r,[{raw:value,complete:true,pass:'initial'}],f.state.now)
    assert.equal(packet.validationResult,'rejected')
    assert.equal(packet.candidateJson,null)
  }
})
test('mandatory second reading cannot spend beyond daily budget',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  f.env.SPECIALS_AI_DAILY_LIMIT='1'
  const r=await f.run(food())
  assert.equal(r.validation_result,'rejected')
  assert.equal(r.candidate_json,null)
  assert.equal(f.calls.length,1)
  assert.equal(f.slots(1,'lunch')[0].content,'')
})
test('DRY_RUN verifies but does not publish and retention cascades the immutable originals',async t=>{
  const f=sectionFixture(t,{strategy:'DRY_RUN'})
  const r=await f.run(food())
  assert.equal(r.processing_status,'staged')
  assert.equal(f.slots(1,'lunch')[0].content,'')
  f.sql('DELETE FROM special_imports WHERE id=?',r.id)
  assert.equal(f.sql('SELECT count(*) n FROM special_evidence_parts')[0].n,0)
})

test('real storage keeps both large readings without packing them into a single event',async t=>{
  const {exceptionalMenu}=await import('../../prototype/wire-capacity.mjs')
  const f=sectionFixture(t,{date:dates[1],mode:'always'})
  const raw=packWire(exceptionalMenu()).padEnd(24000)
  const other=' '+raw.slice(0,-1)
  const r=await f.run(raw,other)
  const {receipt,readings}=await readLedger(f.env.DB,r)
  assert.ok(receipt.accepted)
  assert.deepEqual(readings.map(o=>o.raw),[raw,other])
  assert.ok(r.candidate_json.length<=24000 && raw.length+other.length+r.candidate_json.length>64000)
  assert.equal((await verifiedSections(f.env.DB,r)).packet.result.plan.length,48)
  assert.ok(f.sql('SELECT max(length(body)) n FROM special_evidence_parts')[0].n<=24000)
  assert.ok(f.sql('SELECT max(length(detail)) n FROM special_import_events')[0].n<=64000)
})

test('mandatory reread cannot move a size price across a cents amount',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  const d=daily([part('Fish'),part('Small $2','size','legend'),part('Large 300¢','size','legend')])
  await f.run(d,d)
  assert.equal(f.slots(1,'lunch')[0].content,'Fish Small $2 Large 300¢')
})

test('a conflicting promotion beside an independent daily poster cannot replace or suppress lunch',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  const time=dates[0]+'T13:15:00Z'
  f.state.posts.push({...f.state.posts[0],id:'p2',full_picture:'https://cdn.example/second.jpg',created_time:time,updated_time:time})
  await f.run(promotion(),promotion('$19'),food(),food())
  await f.run()
  assert.equal(f.sql('SELECT count(*) n FROM special_events')[0].n,0)
  assert.equal(f.slots(1,'lunch')[0].content,'Roast Beef $12')
})

test('usage, finish and representation are consistent with the reserved token budget',()=>{
  const response=packResponse(food())
  const usage={prompt_tokens:1400,completion_tokens:4096}
  const read=(counts,finish_reason='stop')=>captureReading({response,usage:counts,finish_reason},'initial',20)
  assert.equal(read(usage).complete,true)
  for(const bad of [null,{}, {...usage,prompt_tokens:-1},{...usage,prompt_tokens:0}, {...usage,total_tokens:4096},
    {...usage,prompt_tokens:252000},...[-1,0,0.5,4097,'42',null].map(completion_tokens=>({...usage,completion_tokens}))]){
    const held=read(bad)
    assert.equal(held.complete,false)
    assert.deepEqual(held.usage,bad)
    assert.equal(held.raw,response)
  }
  assert.equal(captureReading({response,usage},'initial',5).complete,false)
  assert.equal(read(usage,'length').complete,false)
  assert.equal(read(undefined).output,null)
  assert.equal(captureReading({response:JSON.parse(response)},'initial',3).representation,'serialized')
})

const recoveredLunch=()=>poster('weekly',[section([row(1,'Roast Beef $12')],'Lunch','11-1:30')],'Monday Lunch Specials')
for(const phase of ['first','full','delivery'])for(const committed of [false,true])
test('unaudited '+phase+' response cannot be sealed after '+(committed?'lost acknowledgment':'failed append'),async t=>{
  const f=sectionFixture(t,{strategy:'DRY_RUN',mode:phase==='full'?'always':'conditional'})
  const db=f.env.DB,batch=db.batch.bind(db),i=phase==='first'?0:1
  db.batch=async statements=>{
    if(statements.some(s=>s.sql.startsWith('INSERT INTO special_evidence_parts') && s.args[3]===i)){
      if(committed)await batch(statements)
      throw Error('D1 transport timeout')
    }
    return batch(statements)
  }
  const input=phase==='delivery'?[recoveredLunch(),{response:JSON.stringify({delivery:'Delivery available 11-1:30',date:dates[0],complete:true})}]:
    phase==='first'?[food()]:[food(),food()]
  const r=await f.run(...input)
  assert.equal(r.failure_kind,'transient_storage')
  assert.equal(r.candidate_json,null)
  assert.equal(r.processing_status,'pending')
  const buckets=()=>f.sql('SELECT DISTINCT reading FROM special_evidence_parts WHERE attempt=? ORDER BY reading',r.attempt_token).map(p=>p.reading)
  assert.deepEqual(buckets(),[0,1].slice(0,i+Number(committed)))
  assert.equal(f.sql("SELECT count(*) AS n FROM special_import_events WHERE event_type='extract'")[0].n,i+1)
  if(phase==='first' && committed){
    db.batch=batch
    f.state.now+=31*60000
    const staged=await f.run(food())
    assert.notEqual(staged.attempt_token,r.attempt_token)
    assert.deepEqual(buckets(),[0])
    assert.ok((await verifiedSections(db,staged)).candidateJson)
  }
})

for(const mandatory of [false,true])test('no late reread and a complete receipt at '+(mandatory?'processing close':'delivery close'),async t=>{
  const f=sectionFixture(t,{mode:mandatory?'always':'conditional',strategy:'DRY_RUN'})
  f.state.now=Date.parse(mandatory?'2030-01-08T01:59:59Z':'2030-01-07T19:29:59Z')
  const invoke=f.env.AI.run
  f.env.AI.run=async(...args)=>{f.state.now+=2000;return invoke(...args)}
  const r=await f.run(mandatory?food():recoveredLunch())
  assert.equal(f.calls.length,1)
  const {receipt,readings}=await readLedger(f.env.DB,r)
  assert.equal(readings.length,1)
  assert.equal(receipt.accepted,!mandatory)
  if(!mandatory)assert.ok(JSON.parse(r.candidate_json).delivery_blocked)
  else assert.equal(r.candidate_json,null)
})

test('pausing the writer preserves pinned retry identity and reservations until resumed',async t=>{
  const f=sectionFixture(t,{strategy:'DRY_RUN'})
  const first=await f.run(Error('upstream timeout'))
  assert.equal(first.processing_status,'pending')
  f.state.now+=31*60000
  delete f.env.SPECIALS_STRUCTURED_FORMAT
  assert.deepEqual(await f.run(),first)
  assert.equal(f.calls.length,1)
  f.env.SPECIALS_STRUCTURED_FORMAT=WIRE
  const next=await f.run(food())
  assert.equal(next.id,first.id)
  assert.equal(next.retry_count,2)
  assert.equal(next.processing_status,'staged')
  assert.equal(f.calls.length,2)
})

function nextPoster(f){
  const stamp=dates[0]+'T14:45:00Z'
  f.state.posts.push({...f.state.posts[0],id:'p2',created_time:stamp,updated_time:stamp,full_picture:'https://cdn.example/next.jpg'})
  f.state.now+=60000
}

test('a changing cents price keeps its slot and an All Day repeat cannot occupy Nightly',async t=>{
  const f=sectionFixture(t,{mode:'single'})
  await f.run(daily('Beef $12',['Chicken 900¢','Hot Ham 800¢']))
  nextPoster(f)
  await f.run(poster('daily',[section([row(1,'Hot Ham 850¢')],'All Day')],'Monday Specials'))
  const board=service=>f.slots(1,service).map(s=>s.content).filter(Boolean)
  assert.deepEqual(board('all-day'),['Chicken 900¢','Hot Ham 850¢'])
  f.state.posts.push({...f.state.posts[1],id:'p3',full_picture:'https://cdn.example/night.jpg'})
  await f.run(poster('daily',[section([row(1,'Hot Ham $ 8.50'),row(2,'Haddock $17')],'Nightly')],'Monday Night Specials'))
  assert.deepEqual(board('nightly'),['Haddock $17'])
  assert.deepEqual(board('all-day'),['Chicken 900¢','Hot Ham 850¢'])
})

test('an unbound cancellation on a withheld row blocks delivery across repeat scans',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  await f.run(food(),food())
  const active=()=>f.sql('SELECT active FROM delivery_automation')[0]?.active
  assert.equal(active(),1)
  nextPoster(f)
  const other=daily('No delivery today')
  await f.run(other,other)
  assert.equal(active(),0)
  await f.run()
  assert.equal(active(),0)
  assert.equal(f.calls.length,4)
})

test('wrong service and retail text cannot enter meal slots through a paid base',async t=>{
  const f=sectionFixture(t,{mode:'always'})
  const data=daily('Gift Certificate $25',['Dinner only Steak $11','Chicken $14'])
  await f.run(data,data)
  assert.equal(f.slots(1,'lunch')[0].content,'')
  assert.deepEqual(f.slots(1,'all-day').map(s=>s.content).filter(Boolean),['Chicken $14'])
})

test('heading separators do not erase a service conflict',async t=>{
  const f=sectionFixture(t,{mode:'single',strategy:'DRY_RUN'})
  const p=poster('daily',[section([row(1,'Roast Beef $12')],'Lunch')],'All-Day Specials')
  const r=await f.run(p)
  assert.equal(r.candidate_json,null)
  for(const heading of ['All-Day Specials','All–Day Specials','All ‑ Day Specials','All  Day Specials','Monday Night Specials']){
    p.zHeading=heading
    assert.equal(resolveSections(r,[{raw:packResponse(p),pass:'initial',complete:true}],f.state.now).candidateJson,null)
  }
  p.zHeading='Monday Specials'
  assert.ok(resolveSections(r,[{raw:packResponse(p),pass:'initial',complete:true}],f.state.now).candidateJson)
})
