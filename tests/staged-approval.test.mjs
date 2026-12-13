import test from 'node:test'
import assert from 'node:assert/strict'
import {loadTs} from './load-ts.mjs'
import {adminSessionEnv} from './admin-session-fixture.mjs'
import {sectionFixture,food,promotion} from '../workers/fb-feed/structured-fixture.js'
import {week,shared,menu,part,dates} from '../prototype/examples.mjs'
import {assess,disabled,commitment} from '../tools/approach-c-stage/promotion.mjs'

import {builtRoute} from './built-output.mjs'
const {POST}=await builtRoute('admin/automation/approve')
const {approvalModel,approvalPageContext}=loadTs('src/lib/automation-approval.ts')
const cases=[
  ['daily',food(),dates[0]],['weekly',week([shared()]),dates[0]],
  ['mexican',menu([[part('Fish Tacos $13')]]),dates[1]],['events',promotion(),dates[0]]
]
const roles=['evaluator','reviewer','owner']
async function approval(category,now) {
  const build='a'.repeat(64), protocol='b'.repeat(64)
  const grant={category,build,protocol,panel:'c'.repeat(64),labels:'d'.repeat(64),results:'e'.repeat(64),
    review:'f'.repeat(64),imageTrial:'human-adjudicated-blind',passed:true,
    families:{daily:20,weekly:10,mexican:10,events:20},start:now-1,end:now+100}
  const keys={},signatures={}
  for(const role of roles){
    const pair=await crypto.subtle.generateKey('Ed25519',true,['sign','verify'])
    keys[role]=pair.publicKey
    signatures[role]=await crypto.subtle.sign('Ed25519',pair.privateKey,commitment(grant,role))
  }
  return {build,protocol,grant,keys,signatures,modes:{...disabled,[category]:'automatic'}}
}

for(const [category,poster,date] of cases)test('offline activation requires its own category and all three attestations: '+category,async t=>{
  const f=sectionFixture(t,{strategy:'DRY_RUN',date})
  const r=await f.run(poster)
  const snapshot=()=>['special_slots','special_events','special_imports','delivery_automation',
    'special_import_events','special_collections'].map(n=>f.sql('SELECT * FROM '+n))
  const before=snapshot()
  const check=(control,now=f.state.now)=>assess(f.env.DB,r.id,control,now)
  const valid=await approval(category,f.state.now)
  const pass=await check(valid)
  assert.equal(pass.action,'simulate-guarded-reconciliation')
  assert.equal(pass.category,category)
  assert.equal(pass.receipt,JSON.parse(r.extracted_json).section_proof)
  assert.deepEqual(await check({...valid,modes:{...disabled,[category]:'staff'}}),{action:'hold'})
  for(const rejected of [undefined,{modes:disabled},{...valid,modes:{...disabled,all:'automatic'}},
    {...valid,modes:disabled},{...valid,build:'1'.repeat(64)},{...valid,protocol:'2'.repeat(64)},
    {...valid,grant:{...valid.grant,category:'other'}},
    {...valid,grant:{...valid.grant,passed:false}},
    {...valid,grant:{...valid.grant,imageTrial:'synthetic'}},
    {...valid,grant:{...valid.grant,families:{daily:30,weekly:0,mexican:10,events:20}}},
    ...roles.map(role=>({...valid,signatures:{...valid.signatures,[role]:new Uint8Array(64)}}))])
    assert.deepEqual(await check(rejected),{action:'hold'})
  assert.deepEqual(await check(valid,valid.grant.end),{action:'hold'})
  assert.deepEqual(snapshot(),before)
  f.sql("UPDATE special_imports SET review_status='dismissed' WHERE id=?",r.id)
  assert.deepEqual(await check(valid),{action:'hold'})
})

for(const [category,poster,date] of cases)test('legacy review cannot preview or publish a section import: '+category,async t=>{
  const f=sectionFixture(t,{strategy:'DRY_RUN',date})
  const r=await f.run(poster)
  const now=new Date(f.state.now)
  const url=new URL('https://example.org/admin/automation/approve')
  const env={...f.env,...adminSessionEnv()}
  const before=()=>['special_slots','special_events','special_imports','delivery_automation',
    'special_import_events','special_collections'].map(n=>f.sql('SELECT * FROM '+n))
  const original=before()
  const context=await approvalPageContext(env,[r.id],date)
  await assert.rejects(approvalModel(env,r.id,date,now,context),/read-only/)
  const input={importId:r.id,day:date,requestId:crypto.randomUUID(),confirmed:true,
    rows:[{key:'d:0',destination:'lunch',content:'Roast Beef $19',override:true}]}
  const send=(mode,login=true,origin=url.origin)=>POST({
    request:new Request(url,{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({mode,input})}),url,
    cookies:{get:()=>login?{value:'a'.repeat(32)}:undefined},locals:{runtime:{env,now}}})
  assert.equal((await send('publish',false)).status,401)
  assert.equal((await send('publish',true,'https://elsewhere.example')).status,403)
  for(const mode of ['preview','publish']){
    const response=await send(mode)
    assert.equal(response.status,400)
    assert.match((await response.json()).error,/read-only/)
  }
  assert.deepEqual(before(),original)
})

test('an incomplete section record never falls back to the legacy form',()=>{
  const {isSectionImport}=loadTs('src/lib/automation-review.ts')
  assert.equal(isSectionImport({classification_reason:'section-proof/unknown'}),true)
  for(const field of ['candidate_json','extracted_json']){
    assert.equal(isSectionImport({[field]:'{"section_proof":null}'}),true)
  }
  assert.equal(isSectionImport({candidate_json:'{"offers":[]}'}),false)
})

test('approval badge explains when a newer verified post can replace a correction',()=>{
  const {statusBadge}=loadTs('src/lib/automation-review.ts')
  assert.match(statusBadge('Staff Approved').help,/newer verified Facebook update/)
})
