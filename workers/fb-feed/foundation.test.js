import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import foundation from './foundation.js'
import containment from './containment.js'
import {harness} from './test-fixture.js'
import {sectionFixture, food} from './structured-fixture.js'
import {verifiedSections} from './section-reader.js'
import {PIN} from './section-ledger.js'

test('the checked-in release entry is the locked foundation with no writer switch',()=>{
  const config=readFileSync('workers/fb-feed/wrangler.toml','utf8')
  assert.match(config,/^main = "foundation.js"$/m)
  assert.doesNotMatch(config,/SPECIALS_STRUCTURED_FORMAT/)
  assert.match(config,/^SPECIALS_EVIDENCE_VERSION = "2"$/m)
})

async function trigger(entry,kind,env) {
  const tasks=[], ctx={waitUntil:p=>tasks.push(p)}, retries=[]
  if(kind==='scheduled')await entry.scheduled({},env,ctx)
  else await entry.queue({messages:[{body:{type:'facebook-feed-change'}}],
    retryAll:o=>retries.push(o)},env,ctx)
  await Promise.all(tasks)
  return retries
}

for(const kind of ['queue','scheduled'])test('legacy remains authoritative under stale writer setting: '+kind,async t=>{
  const f=harness(t)
  const env={...f.env,FB_KV:{get:async()=>null,put:async()=>{}},
    SPECIALS_EVIDENCE_VERSION:'2', SPECIALS_STRUCTURED_FORMAT:PIN}
  assert.deepEqual(await trigger(foundation,kind,env),[])
  assert.equal(f.imports().length,1)
  const row=f.imports()[0]
  assert.equal(row.parser_version,19)
  assert.equal(row.classification_reason.includes('section-proof/'),false)
  assert.ok(f.state.aiCalls>0)
  assert.equal(env.SPECIALS_STRUCTURED_FORMAT,PIN)
})

for(const pending of [false,true])test('no reconciliation, retirement or prune under '+(pending?'pending':'sealed')+' pins',async t=>{
  const f=sectionFixture(t,{strategy:'DRY_RUN'})
  const r=await f.run(pending?Error('upstream timeout'):food())
  assert.equal(r.processing_status,pending?'pending':'staged')
  const read=()=>['special_imports','special_import_events','special_evidence_parts',
    'special_slots','special_events','delivery_automation'].map(name=>f.sql('SELECT * FROM '+name))
  const before=read(), n=f.state.calls.length
  f.state.now+=3600000
  for (const entry of [foundation,containment]) {
    await trigger(entry,'scheduled',f.env)
    assert.deepEqual(await trigger(entry,'queue',f.env),[{delaySeconds:900}])
  }
  assert.deepEqual(read(),before)
  assert.equal(f.state.calls.length,n)
  if(!pending)assert.ok((await verifiedSections(f.env.DB,f.imports()[0])).candidateJson)
})

test('unknown DB state holds before any background I/O and containment needs no DB',async()=>{
  for(const entry of [foundation,containment]){
    let queries=0
    const env={DB:{prepare(){queries++; throw Error('offline')}}}
    assert.deepEqual(await trigger(entry,'queue',env),[{delaySeconds:900}])
    assert.equal(queries,entry===foundation?1:0)
  }
  const response=await containment.fetch(new Request('https://example.org/api/facebook-webhook',{method:'POST'}),{})
  assert.equal(response.status,503)
})

test('post-write containment keeps public feed reads with no import bindings',async t=>{
  const prev=globalThis.caches
  globalThis.caches={default:{match:async()=>null,put:async()=>{}}}
  t.after(()=>{if(prev===undefined)delete globalThis.caches;else globalThis.caches=prev})
  let reads=0
  const response=await containment.fetch(new Request('https://example.org/api/facebook-feed'),
    {FB_KV:{get:async()=>{reads++;return null}}},{waitUntil(){}})
  assert.equal(reads,1)
  assert.equal(response.status,200)
  assert.deepEqual((await response.json()).posts,[])
})
