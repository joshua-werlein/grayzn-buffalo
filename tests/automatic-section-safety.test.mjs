// Active replacements for archived surface-review/combined-v1 cases 1, 20, 27–29.
// Exercise guarded writes in a disposable fixture. No production format selector changes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { sectionFixture, food } from '../workers/fb-feed/structured-fixture.js'
import { daily, dates, part } from '../prototype/examples.mjs'
import { adminSessionEnv } from './admin-session-fixture.mjs'
import { builtRoute } from './built-output.mjs'
import { loadTs } from './load-ts.mjs'

const { POST } = await builtRoute('admin/automation/approve')
const { approvalModel } = loadTs('src/lib/automation-approval.ts')
const { readWeek, collectionFromForm, saveCollection } = loadTs('src/lib/specials-store.ts')
const lunches = f => f.slots(1,'lunch').map(s=>s.content).filter(Boolean)
const audit = f => f.sql("SELECT count(*) AS n FROM special_import_events WHERE event_type='review' AND detail LIKE 'STAFF_APPROVAL:%'")[0].n

async function readOnly(f,source,values) {
  const now = new Date(f.state.now)
  const url = new URL('https://example.invalid/admin/automation/approve')
  const env = { ...f.env, ...adminSessionEnv() }
  await assert.rejects(approvalModel(env,source.id,dates[0],now),/read-only/)
  // Submit directly. A disabled preview alone would not exercise the POST boundary.
  const snapshot = () => f.execute({statements:[
    'SELECT group_id,position,content,price,origin,manual_locked,manual_edited_at FROM special_slots ORDER BY group_id,position',
    'SELECT id,revision FROM special_collections ORDER BY id',
    'SELECT id,review_status,processing_status,extracted_json,candidate_json FROM special_imports ORDER BY id',
    'SELECT event_type,detail FROM special_import_events ORDER BY rowid',
    'SELECT active FROM delivery_automation ORDER BY rowid',
    'SELECT id,status FROM special_events ORDER BY id'
  ].map(sql=>({sql,args:[]}))}).map(r=>r.results)
  const before = snapshot()
  for (const content of values) for (const mode of ['preview','publish']) {
    const input = {importId:source.id,day:dates[0],requestId:crypto.randomUUID(),confirmed:true,
      rows:[{key:'d:0',destination:'lunch',content,override:true}]}
    const response = await POST({url,cookies:{get:()=>({value:'a'.repeat(32)})},
      locals:{runtime:{env,now}},request:new Request(url,{method:'POST',
        headers:{origin:url.origin,'content-type':'application/json'},body:JSON.stringify({mode,input})})})
    assert.equal(response.status,400)
    assert.match((await response.json()).error,/read-only/)
    assert.deepEqual(snapshot(),before)
  }
  assert.equal(audit(f),0)
}

const cases = [
  ['portion cents', [part('Fish'),part('Small $2','size','legend'),part('Large 300¢','size','legend')],
    'Fish Small $2 Large 300¢','Fish Small $2 Large 900¢'],
  ['choice price swap', [part('Chicken $10','option'),part('or Beef $15','option')],
    'Chicken $10 or Beef $15','Chicken $15 or Beef $10'],
  ['equal price loss', [part('Chicken $10','option'),part('or Beef $10','option')],
    'Chicken $10 or Beef $10','Chicken $10 or Beef'],
  ['paid add-on swap', [part('Burger $10'),part('Add Bacon $2','addon')],
    'Burger $10 Add Bacon $2','Burger $2 Add Bacon $10']
]
for (const [risk,parts,expected,corrupted] of cases) {
  test('automatic section ownership and read-only review protect '+risk,async t=>{
    const f = sectionFixture(t,{mode:'always'})
    const p = daily(parts)
    const r = await f.run(p,p)
    assert.equal(r.processing_status,'staged')
    assert.equal(r.review_status,'pending')
    assert.deepEqual(lunches(f),[expected])
    assert.equal(f.slots(1,'lunch')[0].origin,'automation')
    await readOnly(f,r,[expected,corrupted])
    await f.run()
    assert.equal(f.calls.length,2)
    assert.deepEqual(lunches(f),[expected])
    assert.equal(audit(f),0)
  })
}

test('automatic section protects a Specials editor correction until a newer verified source',async t=>{
  const f = sectionFixture(t,{mode:'always'})
  const source = await f.run(food(),food())
  assert.deepEqual(lunches(f),['Roast Beef $12'])
  const corrected = 'Seasoned Roast Beef $12'
  await readOnly(f,source,[corrected])
  f.state.now += 60000
  const week = await readWeek(f.env,9000)
  const current = week.collection
  const form = new FormData()
  form.set('revision',String(current.revision))
  form.set('group_count',String(current.groups.length))
  for (const [i,g] of current.groups.entries()) {
    const prefix = 'g'+i+'_'
    for (const [key,value] of Object.entries({id:g.id,day:g.day_of_week,service:g.service,label:g.label,time:g.service_time}))
      form.set(prefix+key,String(value))
    if (g.enabled) form.set(prefix+'enabled','on')
    for (const slot of g.slots) {
      const change = g.day_of_week===1 && g.service==='lunch' && slot.position===1
      form.set(prefix+slot.position+'_content',change ? corrected : slot.content ?? '')
    }
  }
  await saveCollection(f.env,collectionFromForm(form,current),{start:week.week_start_date,end:week.week_end_date})
  const edited = f.slots(1,'lunch')[0]
  assert.equal(edited.origin,'manual')
  assert.equal(edited.content,corrected)
  assert.equal(Date.parse(edited.manual_edited_at),f.state.now)
  f.state.now += 60000
  await f.run()
  assert.deepEqual(f.slots(1,'lunch')[0],edited)
  assert.equal(f.calls.length,2)
  f.state.now += 12*60000
  const stamp = dates[0]+'T15:10:00Z'
  f.state.posts.push({...f.state.posts[0],id:'p2',created_time:stamp,updated_time:stamp,
    full_picture:'https://cdn.example/p2.jpg'})
  const newer = daily('Roast Beef $17')
  await f.run(newer,newer)
  assert.deepEqual(lunches(f),['Roast Beef $17'])
  assert.equal(f.slots(1,'lunch')[0].origin,'automation')
  assert.equal(audit(f),0)
})
