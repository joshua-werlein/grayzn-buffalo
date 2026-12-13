import test from 'node:test'
import assert from 'node:assert/strict'
import {experimental_AstroContainer as AstroContainer} from 'astro/container'
import {loadTs} from './load-ts.mjs'
import {builtRoute} from './built-output.mjs'
import {adminSessionEnv} from './admin-session-fixture.mjs'
import {sectionFixture,promotion,food} from '../workers/fb-feed/structured-fixture.js'
import {part,daily,week,shared,menu,dates} from '../prototype/examples.mjs'
const container=await AstroContainer.create()
const admin=(await builtRoute('admin/automation')).default
const page=(await builtRoute('specials')).default
const cases=[
  ['daily','single',food(),dates[0],/Roast Beef \$12/i],
  ['modifiers','conditional',daily([part('Fish'),part('Small $2','size','legend'),part('Large 300¢','size','legend')]),dates[0],/Fish Small \$2 Large 300¢/i],
  ['weekly','conditional',week([shared()]),dates[0],/Cod and Fries[^<>]*\$9\.75/i],
  ['event','always',promotion(),dates[0],/Burger \$9/i],
  ['Mexican','always',menu([[part('Fish Tacos $13')]]),dates[1],/Fish Tacos \$13/i],
  ['event hold','always',promotion(),dates[0],null]
]
for(const [name,mode,p,date,expected] of cases)test('structured mock → guarded D1 → compiled review and public board: '+name,async t=>{
  const f=sectionFixture(t,{mode,date})
  const record=await f.run(...(mode==='always'?[p,expected?p:promotion('$19')]:[p]))
  const now=new Date(f.state.now)
  const render=(component,path,privatePage)=>container.renderToString(component,{
    request:new Request('https://grayznbuffalo.com/'+path,{headers:privatePage?{cookie:'gb_session='+'a'.repeat(32)}:{}}),
    locals:{runtime:{env:{...f.env,...adminSessionEnv()},now}}})
  const staff=await render(admin,'admin/automation',true)
  const receipt=JSON.parse(record.extracted_json).section_proof.slice(0,16)
  assert.ok(staff.includes(receipt),'Staff receipt')
  assert.doesNotMatch(staff,/<form[^>]*data-approval-form/)
  assert.match(staff,/Verified Facebook specials publish automatically/)
  assert.equal(f.sql("SELECT count(*) n FROM special_import_events WHERE event_type='review' AND detail LIKE 'STAFF_APPROVAL:%'")[0].n,0)
  const publicHtml=await render(page,'specials',false)
  assert.ok(!publicHtml.includes(receipt))
  const text=s=>s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
  if(expected){
    assert.ok(expected.test(text(staff)),'Staff price and label visible')
    if(name==='event')assert.match(publicHtml,/class="event-card__offer"[^>]*>Burger<\/span><span class="event-card__price"[^>]*>\$9<\/span>/)
    assert.ok(expected.test(text(publicHtml)),'Public price and label visible')
  } else {
    assert.ok(!/Burger \$(9|19)\b/i.test(text(publicHtml)))
    assert.equal(f.sql('SELECT count(*) n FROM special_events')[0].n,0)
  }
})

test('automatic pricing retains cents and portions without a staff decision',async t=>{
  const {approvalModel,approveImport}=loadTs('src/lib/automation-approval.ts')
  const f=sectionFixture(t,{mode:'always'})
  const p=daily([part('Fish'),part('Small $2','size','legend'),part('Large 300¢','size','legend')])
  const r=await f.run(p,p),now=new Date(f.state.now)
  assert.equal(r.review_status,'pending')
  const original='Fish Small $2 Large 300¢'
  assert.equal(f.slots(1,'lunch')[0].content,original)
  await assert.rejects(approvalModel(f.env,r.id,dates[0],now),/read-only/)
  for(const content of [original,'Fish Small $2 Large 900¢','Fish Small 300¢ Large $2','Fish Small $2']){
    await assert.rejects(approveImport(f.env,{importId:r.id,day:dates[0],requestId:crypto.randomUUID(),
      confirmed:true,rows:[{key:'d:0',destination:'nightly',content,override:true}]},now),/read-only/)
  }
  assert.equal(f.slots(1,'lunch')[0].content,original)
  assert.ok(f.slots(1,'nightly').every(s=>!s.content))
})

test('verified event has no meal approval path even when submitted directly',async t=>{
  const {approvalModel}=loadTs('src/lib/automation-approval.ts')
  const f=sectionFixture(t,{mode:'always'}), r=await f.run(promotion(),promotion())
  await assert.rejects(approvalModel(f.env,r.id,dates[0],new Date(f.state.now)))
  assert.equal(f.slots(1,'lunch')[0].content,'')
  assert.deepEqual(f.sql('SELECT status FROM special_events'),[{status:'published'}])
})
