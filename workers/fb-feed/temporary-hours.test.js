import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {hoursDate,hoursExpiry,hoursInstant} from '../../src/lib/temporary-hours-time.js';
import {hoursPresentation,staffHoursInput} from '../../src/lib/temporary-hours.js';
import {deliveryWindow,resolveDeliveryDisplay} from '../../src/lib/delivery.js';
import {decodeHoursReading,hoursRequest,mergeHoursEvidence,parseHoursEvidence} from './temporary-hours-evidence.js';
import {claimHoursAlert,claimHoursRead,readHoursRows,recordHoursRecheck,saveHoursSource,saveStaffHours,
  sourceRecord,unsettledHoursNotices,withdrawHoursSource} from './temporary-hours-store.js';
import worker,{runImportPipeline} from './worker.js';
import {hoursWebhookChanges,runHoursPipeline} from './temporary-hours.js';
import {harness} from './test-fixture.js';

const publish=Date.parse('2026-12-03T23:18:50Z');
const day='2026-12-07';
const exact='OUR KITCHEN WILL BE CLOSING AT 4 PM ON MONDAY, DECEMBER 7TH FOR OUR EMPLOYEE CHRISTMAS PARTY.';
const closure = parseHoursEvidence([exact],publish).notices[0];
const migrations=['0017_special_import_tracking.sql','0022_delivery_automation.sql','0031_temporary_hours.sql'];

function fixture(t) {
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  for (const name of migrations) sqlite.exec(readFileSync(new URL('../../migrations/'+name,import.meta.url),'utf8'));
  function prepare(sql,args=[]) {
    const stmt=sqlite.prepare(sql);
    return {bind:(...binds)=>prepare(sql,binds),first:async()=>stmt.get(...args) ?? null,
      all:async()=>({results:stmt.all(...args)}),run:()=>({meta:{changes:stmt.run(...args).changes}})};
  }
  const db={prepare,batch:async statements=>{
    sqlite.exec('BEGIN');
    try {
      const results=statements.map(statement=>statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch(error) {sqlite.exec('ROLLBACK');throw error;}
  }};
  function save(id, evidenceMs, notices, prior=null,{uncertain=false,now=evidenceMs}={}) {
    return saveHoursSource(db,{id,prior,caption:'',observedMs:evidenceMs,evidenceMs,imageHash:null,imageHint:'',notices,now,uncertain});
  }
  return {db,sqlite,save,publicRows:async now=>(await readHoursRows(db,now)).results};
}

test('December 7 poster applies at 4 PM and expires at 2 AM, without inferring a bar closure',async t=>{
  const {save,publicRows}=fixture(t);
  assert.equal(closure.scope,'kitchen');
  assert.equal(closure.date,day);
  assert.equal(closure.closesMs,Date.parse('2026-12-07T22:00:00Z'));
  assert.equal(closure.expiresMs,Date.parse('2026-12-08T08:00:00Z'));
  await save('123_1',publish,[closure]);
  const instant=new Date('2026-12-07T17:15:00Z');
  const site=hoursPresentation(await publicRows(+instant),instant);
  assert.deepEqual(site.banners,['Mon, Dec 7 · Kitchen closes at 4 PM']);
  assert.equal(site.food(day,{service:'lunch'}),'');
  assert.equal(site.food(day,{service:'all-day'}),'Available until 4 PM');
  assert.match(site.food(day,{service:'nightly'}),/Unavailable/);
  assert.equal(site.food(day,{label:'Happy Hour'}),'');
  const w=deliveryWindow(instant);
  assert.equal(site.delivery(resolveDeliveryDisplay('auto',{active:1,day:w.day,expires_at:w.expiresAt},instant)).status,'available');
  const closing=closure.closesMs;
  assert.equal(hoursPresentation(await publicRows(closing-1),new Date(closing-1)).food(day,{service:'all-day'}),'Available until 4 PM');
  assert.equal(hoursPresentation(await publicRows(closing),new Date(closing)).food(day,{service:'all-day'}),'Unavailable due to temporary hours');
  const end=closure.expiresMs;
  assert.equal(hoursPresentation(await publicRows(end-1),new Date(end-1)).banners.length,1);
  assert.deepEqual((await publicRows(end)),[]);
});

test('finite operating evidence, corrections, exact dates and deterministic conflicts',()=>{
  const read=text=>parseHoursEvidence([text],publish);
  assert.equal(read('Our bar closes at 11 PM tomorrow.').notices[0].scope,'bar');
  assert.equal(read('We are closed Thanksgiving Day 11/26.').notices.length,0,'past date');
  assert.equal(parseHoursEvidence(['We are closed Thanksgiving Day 11/26.'],Date.parse('2026-11-25T20:00:00Z')).notices[0].action,'closed');
  assert.equal(read('Kitchen opens late at 2 PM tomorrow.').notices[0].action,'late-open');
  assert.equal(read('We open at 10 AM tomorrow.').notices.length,0);
  assert.equal(read('We open at 2 PM tomorrow due to snow.').notices[0].action,'late-open');
  assert.equal(read('The kitchen is closed until 2 PM tomorrow.').notices[0].action,'late-open');
  assert.deepEqual(read('Kitchen closes at 4 PM Monday December 7. The bar will remain open.').notices.map(n=>n.scope),['kitchen']);
  assert.deepEqual(read('Holiday hours Christmas Eve: Bar 10 AM–1 AM; kitchen noon–6 PM.').notices.map(n=>n.scope),['bar','kitchen']);
  const replacement=read('Correction: the kitchen closure moves from Monday December 7 to Tuesday December 8 at 3 PM.');
  assert.deepEqual(replacement.notices.map(n=>[n.date,n.action]),[['2026-12-07','cancel'],['2026-12-08','early-close']]);
  assert.equal(read('The December 7 kitchen closure is cancelled.').notices[0].action,'cancel');
  assert.deepEqual(read('Kitchen closes at 4 PM tomorrow because the party was cancelled.').notices.map(n=>n.action),['early-close']);
  const overnightCancellation='The December 7 kitchen closure is cancelled.';
  assert.equal(parseHoursEvidence([overnightCancellation],Date.parse('2026-12-08T07:00:00Z')).notices[0].action,'cancel');
  assert.equal(parseHoursEvidence([overnightCancellation],Date.parse('2026-12-08T08:00:00Z')).notices.length,0);
  assert.equal(read('Kitchen closes at 4 PM today until 1 AM.').notices[0].expiresMs,Date.parse('2026-12-04T07:00:00Z'));
  assert.equal(read('Kitchen closes at 4 PM today until further notice.').notices.length,0);
  assert.equal(read('DELIVERY AVAILABLE 11-1:30').uncertain,false);
  assert.equal(read('TONIGHT @ GRAYZ’N BUFFALO 5-10PM!').notices.length,0);
  assert.equal(read('THURSDAY: CLOSED — HAPPY THANKSGIVING').uncertain,true);
  assert.equal(read('Kitchen closes Monday December 8 at 4 PM.').uncertain,true);
  assert.equal(read('Kitchen closes December 7 at 4.').uncertain,true);
  const conflict=mergeHoursEvidence(['We are closed all day Monday December 7.'],{operating_hours:[exact],uncertainties:[]},publish);
  assert.equal(conflict.uncertain,true);
  assert.equal(decodeHoursReading({response:'{"operating_hours":[],"uncertainties":[]}' }).operating_hours.length,0);
  assert.deepEqual(decodeHoursReading({response:{operating_hours:[exact],uncertainties:[]}})?.operating_hours,[exact]);
  assert.equal(decodeHoursReading({response:'```json\n{"operating_hours":[],"uncertainties":[]}\n```'})?.uncertainties.length,0);
  assert.equal(decodeHoursReading({response:{operating_hours:[exact],uncertainties:[],extra:true}}),null);
  assert.equal(decodeHoursReading({response:'{"operating_hours":[4],"uncertainties":[]}' }),null);
});

test('Gemma receives uncertainty first and a truncated hours quote remains unpublished',()=>{
  const request=hoursRequest('data:image/jpeg;base64,fixture',false);
  const {schema}=request.response_format.json_schema;
  assert.deepEqual(Object.keys(schema.properties),['uncertainties','operating_hours']);
  assert.deepEqual(schema.required,['uncertainties','operating_hours']);
  assert.equal(request.max_completion_tokens,700);
  const unfinished={choices:[{finish_reason:'length',message:{content:`{"operating_hours":[${JSON.stringify(exact)}]${' \n'.repeat(250)}`}}]};
  assert.equal(decodeHoursReading(unfinished),null);
  const completed={choices:[{finish_reason:'stop',message:{content:JSON.stringify({uncertainties:[],operating_hours:[exact]})}}]};
  assert.deepEqual(mergeHoursEvidence([],decodeHoursReading(completed),publish),{notices:[closure],uncertain:false});
});

test('Chicago expiry crosses the year and DST without inventing an explicit clock instant',()=>{
  assert.equal(hoursExpiry('2026-12-31'),Date.parse('2027-01-01T08:00:00Z'));
  assert.equal(hoursExpiry('2027-03-13'),Date.parse('2027-03-14T08:00:00Z'));
  assert.equal(hoursInstant('2027-03-14',120),null);
  assert.equal(hoursExpiry('2027-11-06'),Date.parse('2027-11-07T08:00:00Z'));
  assert.equal(hoursInstant('2027-11-07',90),null);
  assert.equal(hoursDate(Date.parse('2026-12-08T05:59:59Z')),day);
});

test('only overlapping kitchen or business schedules restrict the existing delivery display',()=>{
  const now=new Date('2026-12-07T18:00:00Z');
  const base={service_date:day,scope:'kitchen',action:'early-close',closes_ms:hoursInstant(day,750),
    opens_ms:null,expires_ms:hoursExpiry(day),evidence_ms:publish,post_id:null};
  assert.equal(hoursPresentation([base],now).delivery('available').hours,'Delivery today 11 AM–12:30 PM');
  assert.equal(hoursPresentation([base],new Date(+now+3600000)).delivery('available').status,'unavailable');
  assert.equal(hoursPresentation([{...base,scope:'bar'}],now).delivery('available').status,'available');
  assert.equal(hoursPresentation([base],now).delivery('hidden').status,'hidden');
  const late={...base,action:'late-open',opens_ms:hoursInstant(day,720),closes_ms:null};
  assert.equal(hoursPresentation([late],new Date(+now-1)).delivery('available').status,'unavailable');
  assert.equal(hoursPresentation([late],now).delivery('available').hours,'Delivery today 12 PM–1:30 PM');
  const olderBusinessClosure={...base,scope:'business',action:'closed',closes_ms:null,evidence_ms:publish-1};
  const closed=hoursPresentation([base,olderBusinessClosure],now);
  assert.equal(closed.delivery('available').status,'unavailable');
  assert.equal(closed.food(day,{service:'lunch'}),'Unavailable due to temporary hours');
  assert.deepEqual(closed.banners,['Mon, Dec 7 · Grayz’n Buffalo closed']);
});

test('independent duplicates survive a deletion; superseded schedules and stale claims cannot resurface',async t=>{
  const {db,save,publicRows}=fixture(t);
  await save('123_1',publish,[closure]);
  await save('123_2',publish+1000,[closure]);
  assert.ok(await withdrawHoursSource(db,'123_2',publish+2000,publish+2000));
  let view=hoursPresentation(await publicRows(publish+3000),new Date(publish+3000));
  assert.equal(view.banners.length,1);
  const change={...closure,closesMs:closure.closesMs+3600000};
  await save('123_3',publish+6000,[change]);
  await save('123_4',publish+5000,[closure]); // late arrival
  assert.equal(await withdrawHoursSource(db,'123_3',publish+5500,publish+6500),false);
  assert.equal(await withdrawHoursSource(db,'123_3',publish+7000,publish+7000),true);
  assert.deepEqual(await publicRows(publish+7000),[]);
  assert.equal(await save('123_3',publish+8000,[closure]),false);
  assert.equal(await withdrawHoursSource(db,'123_3',publish+9000,publish+9000),false);
});

test('staff timestamp, cancellation and replacement are fenced by the actual saved revision',async t=>{
  const {db,save,publicRows}=fixture(t);
  await save('123_1',publish,[closure]);
  const correction={...closure,closesMs:closure.closesMs+3600000};
  assert.equal(await saveStaffHours(db,correction,0,publish+2000),false);
  assert.equal(await saveStaffHours(db,correction,publish,publish+2000),true);
  const source=await sourceRecord(db,'123_1');
  assert.equal(await save('123_1',publish,[closure],source),true);
  let view=hoursPresentation(await publicRows(publish+3000),new Date(publish+3000));
  assert.match(view.banners[0],/5 PM/);
  await save('123_2',publish+4000,[{...closure,action:'cancel',closesMs:null}]);
  view=hoursPresentation(await publicRows(publish+5000),new Date(publish+5000));
  assert.deepEqual(view.banners,[]);
  await save('123_3',publish+6000,[closure]);
  view=hoursPresentation(await publicRows(publish+7000),new Date(publish+7000));
  assert.match(view.banners[0],/4 PM/);
  assert.equal(await save('123_1',publish+6500,[correction],source),false);
  const invalidForm=new FormData();
  for(const [k,v] of Object.entries({hours_date:day,hours_scope:'kitchen',hours_action:'early-close',hours_close:'23:70'})) invalidForm.set(k,v);
  assert.equal(staffHoursInput(invalidForm,publish),null);
});

test('late exhaustion is quiet until material, limits retries and claims at most one alert',async t=>{
  const {db,save} = fixture(t);
  const now=Date.parse('2026-12-07T21:30:00Z');
  await save('123_1',publish,[closure]);
  let row=await sourceRecord(db,'123_1');
  assert.equal(await recordHoursRecheck(db,{...row,post_id:'123_1'},now,false),false);
  row=await sourceRecord(db,'123_1');
  assert.equal(row.next_check_ms,now+120000);
  assert.equal(await recordHoursRecheck(db,{...row,post_id:'123_1'},now+120000,false),false);
  row=await sourceRecord(db,'123_1');
  assert.equal(row.next_check_ms,now+900000);
  assert.equal(await recordHoursRecheck(db,{...row,post_id:'123_1'},now+900000,false),true);
  const {results:[notice]}=await unsettledHoursNotices(db,now+900000);
  assert.ok(await claimHoursAlert(db,notice,now+900000));
  assert.equal(await claimHoursAlert(db,notice,now+900001),null);
});

test('a verified same-post date move retires the old interval and keeps independent evidence',async t=>{
  const {db,save,publicRows}=fixture(t);
  await save('123_1',publish,[closure]);
  await save('123_2',publish+1,[closure]);
  const original=await sourceRecord(db,'123_2');
  const moved=parseHoursEvidence(['Kitchen closes at 3 PM on Tuesday December 8.'],publish).notices[0];
  await save('123_2',publish+1000,[moved],original);
  let rows=await publicRows(publish+1001);
  assert.equal(rows.filter(n=>n.service_date===day).length,1);
  assert.equal(rows.find(n=>n.service_date===day).post_id,'123_1');
  assert.ok(rows.some(n=>n.service_date==='2026-12-08'));
  await save('123_3',publish+2000,[{...closure,action:'cancel',closesMs:null}]);
  rows=await publicRows(publish+2001);
  const view=hoursPresentation(rows,new Date(publish+2001));
  assert.deepEqual(view.banners,['Tue, Dec 8 · Kitchen closes at 3 PM']);
});

test('a partial edit of a multi-day notice preserves the other verified dates',async t=>{
  const {db,save,publicRows}=fixture(t);
  const tuesday=parseHoursEvidence(['Kitchen closes at 3 PM on Tuesday December 8.'],publish).notices[0];
  await save('123_2',publish,[closure,tuesday]);
  const original=await sourceRecord(db,'123_2');
  await save('123_2',publish+1000,[{...tuesday,closesMs:tuesday.closesMs+3600000}],original);
  const rows=await publicRows(publish+1001);
  assert.deepEqual(rows.map(row=>[row.service_date,row.closes_ms]),[[day,closure.closesMs],['2026-12-08',tuesday.closesMs+3600000]]);
});

test('new image bytes are read once with independent source-relative dates and a bounded reread',async t=>{
  const {db,sqlite,publicRows}=fixture(t);
  let now=publish+60000, calls=0;
  t.mock.method(Date,'now',()=>now);
  const env={DB:db,TEMPORARY_HOURS_MODE:'ON',FB_PAGE_ID:'123',FB_SYSTEM_TOKEN:'test',
    AI:{run:async (_model,request)=>{
      calls++;
      const picture=request.messages[1].content[1].image_url.url;
      const isOther=picture.endsWith('Agg=');
      const isReread=request.messages[1].content[0].text.includes('Look again');
      return {response:JSON.stringify({operating_hours:[isOther && !isReread?'Kitchen closes at 4 PM':'Kitchen closes at 4 PM tomorrow.'],uncertainties:[]})};
    }}};
  const make=(id,created,byte)=>({id:'123_'+id,created_time:new Date(created).toISOString(),full_picture:'https://scontent.fbcdn.net/'+id+'.jpg',byte});
  const a=make(1,publish,1), b=make(2,publish+86400000,1), c=make(3,publish,8);
  let posts=[a,c];
  const deps={fetchPosts:async (_env,_now,window)=>{assert.ok(window.until-window.since>=172800);return posts;},
    readImage:async (_env,raw)=>({bytes:Uint8Array.of(2,raw.byte).buffer,format:{contentType:'image/jpeg'}}),
    encodeImage:async bytes=>Buffer.from(bytes).toString('base64')};
  await runHoursPipeline(env,deps,{now});
  assert.equal(calls,3);
  await runHoursPipeline(env,deps,{now});
  assert.equal(calls,3);
  now+=86400000;
  posts=[b]; // different date, identical pixels
  t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}));
  await runHoursPipeline(env,deps,{now});
  assert.equal(calls,3);
  const rows=await publicRows(now);
  assert.ok(rows.some(row=>row.service_date==='2026-12-05'));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM special_import_events WHERE detail='Temporary hours image evidence'").get().n,3);
});

test('the hours inference reservation is atomic per image and capped in the existing ledger',async t=>{
  const {db}=fixture(t);
  const tokens=await Promise.all([claimHoursRead(db,'reuse',false,publish),claimHoursRead(db,'reuse',false,publish)]);
  assert.equal(tokens.filter(Boolean).length,1);
  for(let i=0;i<11;i++) assert.ok(await claimHoursRead(db,String(i),false,publish));
  assert.equal(await claimHoursRead(db,'beyond',false,publish),null);
});

test('hours reservations do not consume the sole remaining meal inference',async t=>{
  const f=harness(t);
  for (const statement of readFileSync(new URL('../../migrations/0031_temporary_hours.sql',import.meta.url),'utf8').split(';').filter(s=>s.trim())) f.sql(statement);
  const env={...f.env,SPECIALS_AI_DAILY_LIMIT:'1'};
  assert.ok(await claimHoursRead(env.DB,'hours-bytes',false,f.state.now));
  await runImportPipeline(env);
  assert.equal(f.state.aiCalls,1);
});

test('cron processes text-only overnight, and signed exact deletion is gated by verified proof',async t=>{
  const {db,publicRows}=fixture(t);
  const now=Date.parse('2026-12-04T06:05:00Z');
  t.mock.method(Date,'now',()=>now);
  const raw={id:'123_7',created_time:'2026-12-04T05:45:00Z',message:'Kitchen closes at 4 PM Monday December 7.'};
  const pending=[];
  const env={DB:db,FB_KV:{get:async()=>null,put:async()=>{}},PHOTOS:{list:async()=>({objects:[],truncated:false})},
    TEMPORARY_HOURS_MODE:'ON',SPECIALS_IMPORT_MODE:'OFF',FB_PAGE_ID:'123',FB_SYSTEM_TOKEN:'test',FB_APP_SECRET:'local-key',
    WEBHOOK_TRIGGER_MODE:'RUN',IMPORT_TRIGGER:{send:async message=>pending.push(message)}};
  t.mock.method(globalThis,'fetch',async url=>{
    if (new URL(url).searchParams.has('since')) return Response.json({data:[raw]});
    return Response.json({data:[]});
  });
  const scheduled=[];
  await worker.scheduled({},env,{waitUntil:promise=>scheduled.push(promise)});
  await Promise.all(scheduled);
  assert.equal((await publicRows(now)).length,1);
  await runImportPipeline(env);
  const value={item:'post',verb:'delete',post_id:'123_7'};
  const entries=[{id:'123',time:now/1000,changes:[{field:'feed',value}]}];
  assert.deepEqual(hoursWebhookChanges([{...entries[0],id:'999'}],'123',now),[]);
  assert.deepEqual(hoursWebhookChanges([{...entries[0],time:0}],'123',now),[]);
  const body=JSON.stringify({object:'page',entry:entries});
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode('local-key'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signature=Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body))).toString('hex');
  const req=()=>new Request('https://example.test/api/facebook-webhook',{method:'POST',body,headers:{'x-hub-signature-256':'sha256='+signature}});
  assert.equal((await worker.fetch(req(),env,{})).status,200);
  const deps={fetchPosts:async()=>[raw]};
  await runHoursPipeline(env,deps,{changes:pending[0].hoursChanges,now});
  assert.equal((await publicRows(now)).length,1);
  await runHoursPipeline({...env,TEMPORARY_HOURS_DELETE_PROOF:'VERIFIED_POST_DELETE'},deps,{changes:pending[0].hoursChanges,now});
  assert.equal((await publicRows(now)).length,0);
});

test('an edited caption cancels a notice and duplicate older evidence stays withdrawn',async t=>{
  const {db,publicRows}=fixture(t);
  const started=publish+1000;
  const original={id:'123_8',created_time:new Date(publish).toISOString(),message:exact};
  const other={...original,id:'123_9'};
  const env={DB:db,TEMPORARY_HOURS_MODE:'ON',FB_PAGE_ID:'123',FB_SYSTEM_TOKEN:'test'};
  const revision=started+1000;
  let posts=[original,other];
  const deps={fetchPosts:async()=>posts};
  await runHoursPipeline(env,deps,{now:started});
  assert.equal(hoursPresentation(await publicRows(started),new Date(started)).banners.length,1);
  posts=[other,{...original,updated_time:new Date(revision).toISOString(),message:'The December 7 kitchen closure is cancelled.'}];
  await runHoursPipeline(env,deps,{now:revision});
  assert.equal(hoursPresentation(await publicRows(revision),new Date(revision)).banners.length,0);
  posts=[original,other];
  await runHoursPipeline(env,deps,{now:revision+1000});
  assert.equal(hoursPresentation(await publicRows(revision+1000),new Date(revision+1000)).banners.length,0);
});

test('a private replay verifies only the configured December poster outside the rolling scan',async t=>{
  const {db,sqlite,publicRows}=fixture(t);
  const now=Date.parse('2026-12-07T17:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const postId='123_7',image='https://images.fbcdn.net/closure.png';
  const post={id:postId,created_time:new Date(publish).toISOString(),full_picture:image};
  const fetched=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const target=new URL(url);
    fetched.push(target.pathname);
    assert.equal(options.redirect,'manual');
    if (target.href===image) {
      assert.equal(options.headers,undefined);
      return new Response(Uint8Array.from([137,80,78,71,13,10,26,10]),{headers:{'Content-Type':'image/png'}});
    }
    assert.equal(target.pathname,'/v26.0/'+postId);
    assert.equal(options.headers.Authorization,'Bearer local-token');
    return Response.json(post);
  });
  let readings=0;
  const env={DB:db,TEMPORARY_HOURS_MODE:'REPLAY_ONLY',TEMPORARY_HOURS_REPROCESS_POST_ID:postId,FB_PAGE_ID:'123',FB_SYSTEM_TOKEN:'local-token',
    AI:{run:async()=>{readings++;return {response:JSON.stringify({operating_hours:[exact],uncertainties:[]})};}}};
  const replay=id=>({messages:[{body:{type:'temporary-hours-reprocess',postId:id}}]});
  await worker.queue(replay('123_8'),env);
  await worker.queue(replay(postId),{...env,TEMPORARY_HOURS_MODE:'OFF'});
  assert.deepEqual(fetched,[]);
  await worker.queue(replay(postId),env);
  await worker.queue(replay(postId),env);
  assert.deepEqual(fetched,['/v26.0/123_7','/closure.png','/v26.0/123_7']);
  assert.equal(readings,1);
  assert.deepEqual(sqlite.prepare('SELECT id FROM special_imports').all().map(row=>row.id),['hours-budget:2026-12-07']);
  const view=hoursPresentation(await publicRows(now),new Date(now));
  assert.deepEqual(view.banners,['Mon, Dec 7 · Kitchen closes at 4 PM']);
  assert.equal(view.delivery('available').status,'available');
  assert.deepEqual(await publicRows(hoursExpiry(day)),[]);
});

test('the rollout cutoff limits discovery without changing exact-source recovery or meal settings',async t=>{
  const {db}=fixture(t);
  const now=publish+3600000, cutoff=publish+600000, windows=[];
  const env={DB:db,TEMPORARY_HOURS_MODE:'ON',TEMPORARY_HOURS_DISCOVERY_FROM:new Date(cutoff).toISOString(),FB_PAGE_ID:'123',FB_SYSTEM_TOKEN:'test'};
  const deps={fetchPosts:async (_env,_now,window)=>{windows.push(window);return [];}};
  await runHoursPipeline({...env,TEMPORARY_HOURS_MODE:'REPLAY_ONLY'},deps,{now});
  await runHoursPipeline({...env,TEMPORARY_HOURS_DISCOVERY_FROM:'invalid'},deps,{now});
  assert.deepEqual(windows,[]);
  await runHoursPipeline(env,deps,{now});
  assert.equal(windows[0].since,Math.ceil(cutoff/1000));
  await runHoursPipeline(env,deps,{now:now+3*86400000});
  assert.equal(windows[1].since,Math.floor((now+86400000)/1000));
});

test('pinned replay verifies fresh image bytes and requires its cache before inference',async t=>{
  const {db,sqlite,publicRows}=fixture(t);
  const now=Date.parse('2026-12-07T17:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const postId='123_7',image='https://images.fbcdn.net/closure.png';
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10]);
  const hash=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
  const post={id:postId,created_time:new Date(publish).toISOString(),full_picture:image};
  t.mock.method(globalThis,'fetch',async url=>String(url)===image
    ?new Response(bytes,{headers:{'Content-Type':'image/png'}}):Response.json(post));
  let inferences=0;
  const env={DB:db,TEMPORARY_HOURS_MODE:'REPLAY_ONLY',TEMPORARY_HOURS_REPROCESS_POST_ID:postId,
    TEMPORARY_HOURS_REPROCESS_IMAGE_SHA256:hash,FB_PAGE_ID:'123',FB_SYSTEM_TOKEN:'test',AI:{run(){inferences++;}}};
  const job={messages:[{body:{type:'temporary-hours-reprocess',postId}}]};
  await assert.rejects(worker.queue(job,{...env,TEMPORARY_HOURS_REPROCESS_IMAGE_SHA256:'0'.repeat(64)}));
  await assert.rejects(worker.queue(job,env));
  assert.deepEqual(await publicRows(now),[]);
  sqlite.prepare("INSERT INTO temporary_hours(id,kind,state,attempts,reading_json,updated_ms) VALUES(?,'image','pending',2,?,?)")
    .run('image:'+hash,JSON.stringify({uncertainties:[],operating_hours:[exact]}),now);
  await worker.queue(job,env);
  await worker.queue(job,env);
  assert.equal(inferences,0);
  assert.equal(sqlite.prepare("SELECT attempts FROM temporary_hours WHERE kind='image'").get().attempts,2);
  assert.equal((await publicRows(now)).length,1);
});
