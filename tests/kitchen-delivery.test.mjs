// Render the production routes against a disposable copy of the specials fixture.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {experimental_AstroContainer as AstroContainer} from 'astro/container';
import {builtRoute} from './built-output.mjs';
import {fixture} from './specials-fixture.mjs';
import {adminSessionEnv} from './admin-session-fixture.mjs';
import {deliveryWindow} from '../src/lib/delivery.js';
import {hoursExpiry,hoursInstant} from '../src/lib/temporary-hours-time.js';
import {readHoursPresentation} from '../src/lib/temporary-hours.js';
import {saveHoursSource,withdrawHoursSource} from '../workers/fb-feed/temporary-hours-store.js';
import {reconcileDelivery} from '../workers/fb-feed/delivery.js';

const container=await AstroContainer.create();
const pages=Object.fromEntries(await Promise.all(['index','specials','contact','admin'].map(async name=>[name,(await builtRoute(name)).default])));
const origin='http://localhost';
const cookie='gb_session='+'a'.repeat(32);
const thursday='2026-12-10';
const saturday='2026-12-12';
const regular='Delivery M–F 11 AM–1:30 PM';
const unavailable='Delivery is unavailable at this time';
const at=(date,minute)=>new Date(hoursInstant(date,minute));

function setup(t,setting='available') {
  // Register the close before the fixture removes its directory on Windows.
  let sql;
  t.after(()=>sql?.close());
  const f=fixture(t);
  sql=new DatabaseSync(f.path);
  for (const file of ['0022_delivery_automation','0031_temporary_hours'])
    sql.exec(readFileSync('migrations/'+file+'.sql','utf8'));
  function prepare(query,args=[]) {
    const stmt=sql.prepare(query);
    return {bind:(...values)=>prepare(query,values),all:async()=>({results:stmt.all(...args)}),
      first:async()=>stmt.get(...args)??null,run:()=>({meta:{changes:stmt.run(...args).changes}})};
  }
  const DB={prepare,batch:async commands=>{
    sql.exec('BEGIN');
    try {const results=commands.map(q=>q.run());sql.exec('COMMIT');return results;}
    catch (error) {sql.exec('ROLLBACK');throw error;}
  }};
  const env={...adminSessionEnv(),DB,TEMPORARY_HOURS_MODE:'ON',SPECIALS_EVIDENCE_VERSION:'2'};
  const save=(key,value)=>sql.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,value);
  save('delivery_display',setting);
  function notice(date,scope='kitchen',action='early-close',open='',close='16:00',revision=1) {
    const clock=value=>value?+value.slice(0,2)*60 + +value.slice(3):null;
    const from=clock(open),to=clock(close);
    const overnight=action==='schedule' && to<from;
    const tomorrow=new Date(Date.parse(date)+86400000).toISOString().slice(0,10);
    const end=['schedule','early-close'].includes(action)?hoursInstant(overnight?tomorrow:date,to):null;
    const start=['schedule','late-open'].includes(action)?hoursInstant(date,from):null;
    sql.prepare("INSERT INTO temporary_hours(id,kind,state,service_date,scope,action,opens_ms,closes_ms,expires_ms,evidence_ms,updated_ms) VALUES(?,'notice',?,?,?,?,?,?,?,?,?)")
      .run(date+scope+revision,action==='cancel'?'cancelled':'active',date,scope,action,start,end,overnight?end:hoursExpiry(date),revision,revision);
  }
  function automatic(date=thursday) {
    const w=deliveryWindow(at(date,660));
    sql.prepare('INSERT INTO delivery_automation(id,day,active,expires_at,observed_at,source_ids) VALUES(1,?,1,?,?,?)')
      .run(date,w.expiresAt,at(date,630).toISOString(),'[]');
  }
  const current=()=>sql.prepare("SELECT value FROM settings WHERE key='delivery_display'").get().value;
  const context=now=>({runtime:{now,env}});
  async function render(name,now) {
    const path=name==='index'?'/':name==='admin'?'/admin?settings=1':'/'+name;
    return container.renderToString(pages[name],{request:new Request(origin+path,{headers:name==='admin'?{cookie}:{}}),locals:context(now)});
  }
  async function inspect(now,{heading=[],absent=[],block=undefined},routes=['index','specials']) {
    const writes=sql.prepare('SELECT total_changes() AS n').get().n;
    for (const name of routes) {
      const html=await render(name,now);
      const header=html.match(/<div class="announce" role="region" aria-label="Announcement"[^>]*>([\s\S]*?)<\/div>/)?.[1];
      const key=name+' '+now.toISOString();
      assert.ok(header,key+': accessible announcement region');
      for (const value of heading) assert.equal(header.split(value).length,2,key+' expected once '+value+' '+header);
      for (const value of absent) assert.ok(!header.includes(value),key+' unexpected '+value+' '+header);
      assert.ok(!header.includes('delivery-notice')||header.includes('class="qualifier"')||header.includes(unavailable),key);
      if (name==='specials' && block!==undefined) {
        const line=html.match(/<div class="delivery-block[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
        if (block===null) assert.equal(line,undefined,key);
        else assert.ok(line?.includes(block),key+' expected '+block+' '+line);
      }
    }
    assert.equal(sql.prepare('SELECT total_changes() AS n').get().n,writes,'rendering is read only');
  }
  const submit=async(now,fields)=>{
    const body=new FormData();
    body.set('action','save-temporary-hours');
    for (const [key,value] of Object.entries(fields)) body.set('hours_'+key,value);
    const request=new Request(origin+'/admin',{method:'POST',body,headers:{cookie,origin}});
    const response=await container.renderToResponse(pages.admin,{request,locals:context(now)});
    assert.equal(response.status,303);
    return new URL(response.headers.get('location'),origin).searchParams.get('saved');
  };
  return {sql,env,notice,save,automatic,inspect,current,render,submit};
}

test('weekday delivery and city-limit qualifier lead until 1:30, then the upcoming kitchen close takes over',async t=>{
  const f=setup(t,'auto');
  f.automatic();
  f.notice(thursday);
  f.notice(thursday,'bar','early-close','','22:00');
  f.save('announcement_1','Staff message');
  const before=new Date(+at(thursday,810)-1);
  await f.inspect(before,{heading:[regular,'within Mondovi city limits.','Bar closes at 10 PM','Staff message'],
    absent:['Kitchen closes'],block:'Monday–Friday'},['index','specials','contact']);
  const html=await f.render('index',before);
  assert.ok(html.indexOf(regular)<html.indexOf('Bar closes at 10 PM'));
  await f.inspect(at(thursday,810),{heading:['Kitchen closes at 4 PM','Staff message'],absent:['delivery-notice'],block:null});
  assert.equal(f.current(),'auto');
});

test('a later opening and earlier business close shorten both delivery surfaces',async t=>{
  const f=setup(t,'auto');
  f.automatic();
  f.notice(thursday,'kitchen','late-open','11:45');
  f.notice(thursday,'business','early-close','','12:30');
  await f.inspect(at(thursday,704),{heading:['Kitchen opens at 11:45 AM'],absent:['delivery-notice'],block:unavailable});
  const shortened='Delivery today 11:45 AM–12:30 PM';
  for(const minute of [705,749]) await f.inspect(at(thursday,minute),{heading:[shortened],absent:[regular,'Kitchen opens','closes at'],block:shortened});
  await f.inspect(at(thursday,750),{heading:['Grayz’n Buffalo closes at 12:30 PM'],absent:['delivery-notice','Kitchen opens'],block:unavailable});
});

for(const date of [thursday,saturday]) for(const scope of ['kitchen','business'])
  test(date+' '+scope+' closing blocks manual Available through reopening and preserves the selection',async t=>{
    const f=setup(t);
    f.notice(date,scope);
    const label=scope==='business'?'Grayz’n Buffalo':'Kitchen';
    const next=date===thursday?'2026-12-11':'2026-12-13';
    await f.inspect(at(date,690),{heading:[regular],absent:['closes at']});
    for (const now of [at(date,960),at(date,1439),at(next,120),at(next,599)])
      await f.inspect(now,{heading:[label+' closes at 4 PM'],absent:['delivery-notice'],block:unavailable});
    await f.inspect(at(next,600),{heading:[regular],absent:['closes at'],block:'Monday–Friday'});
    assert.equal(f.current(),'available');
  });

test('manual Available after service gives the upcoming closure priority and resumes next morning',async t=>{
  const f=setup(t);
  f.notice(thursday);
  await f.inspect(at(thursday,820),{heading:['Kitchen closes at 4 PM'],absent:['delivery-notice'],block:null});
  assert.equal(f.current(),'available');
});

test('a weekend kitchen closure covers the entire day, while bar-only changes leave delivery alone',async t=>{
  const f=setup(t);
  f.notice(saturday,'bar','closed');
  await f.inspect(at(saturday,900),{heading:[regular,'Bar closed']});
  f.notice(saturday,'kitchen','closed');
  await f.inspect(at(saturday,900),{heading:['Kitchen closed','Bar closed'],absent:[regular],block:unavailable});
  f.notice(saturday,'business','closed');
  await f.inspect(at(saturday,900),{heading:['Grayz’n Buffalo closed'],absent:[regular,'Kitchen closed','Bar closed'],block:unavailable});
});

test('consecutive closures, a delayed reopening, then an earlier correction and cancellation',async t=>{
  const f=setup(t);
  f.notice(thursday);
  f.notice('2026-12-11','business','closed');
  f.notice(saturday,'kitchen','closed');
  const sun='2026-12-13';
  f.notice(sun,'business','late-open','12:15');
  for (const date of ['2026-12-11',saturday]) for (const minute of [120,601,1200])
    await f.inspect(at(date,minute),{absent:['delivery-notice'],block:unavailable});
  await f.inspect(at(sun,734),{heading:['Grayz’n Buffalo opens at 12:15 PM'],absent:[regular],block:unavailable});
  await f.inspect(at(sun,735),{heading:[regular],absent:['closed','opens at']});
  f.notice(sun,'business','late-open','11:15','',2);
  await f.inspect(at(sun,675),{heading:[regular],absent:['closed','opens at']});
  f.notice(sun,'business','cancel','','',3);
  await f.inspect(at(sun,600),{heading:[regular],absent:['closed','opens at']});
});

test('an overnight kitchen schedule closes at the stated time, then waits for the adjusted opening',async t=>{
  const f=setup(t);
  f.notice(saturday,'kitchen','schedule','16:00','01:00');
  const sun='2026-12-13';
  f.notice(sun,'business','late-open','11:45');
  await f.inspect(at(sun,59),{heading:[regular],absent:[unavailable]});
  await f.inspect(at(sun,60),{absent:[regular],block:unavailable});
  await f.inspect(at(sun,704),{heading:['opens at 11:45 AM'],absent:[regular],block:unavailable});
  await f.inspect(at(sun,705),{heading:[regular],absent:['opens at','next day']});
});

for (const [date,until] of [['2027-03-13','2027-03-14T15:00:00Z'],['2027-11-06','2027-11-07T16:00:00Z']])
  test(date+' closure crosses the Chicago DST transition and ends precisely at 10 AM',async t=>{
    const f=setup(t);
    f.notice(date);
    const opening=new Date(until);
    for(const before of [new Date(+opening-1),new Date(+opening-9*3600000),new Date(+opening-7*3600000)])
      await f.inspect(before,{heading:['Kitchen closes at 4 PM'],absent:[regular],block:unavailable});
    await f.inspect(opening,{heading:[regular],absent:['Kitchen closes']});
  });

test('an explicit until time has priority over the default carry, and disabling presentation restores the saved setting',async t=>{
  const f=setup(t);
  const end=+at('2026-12-11',60);
  f.notice(thursday);
  f.sql.prepare('UPDATE temporary_hours SET expires_ms=?').run(end);
  await f.inspect(new Date(end-1),{heading:['Kitchen closes at 4 PM'],absent:[regular]});
  await f.inspect(new Date(end),{heading:[regular],absent:['Kitchen closes']});
  f.env.TEMPORARY_HOURS_MODE='OFF';
  await f.inspect(at(thursday,1020),{heading:[regular],absent:['Kitchen closes']});
});

test('manual Hidden and Unavailable remain deliberate choices on closure and reopening',async t=>{
  const f=setup(t,'hidden');
  f.notice(thursday);
  const during=at(thursday,980),after=at('2026-12-11',680);
  await f.inspect(during,{heading:['Kitchen closes'],absent:['delivery-notice'],block:null});
  await f.inspect(after,{absent:['delivery-notice','Kitchen closes'],block:null});
  f.save('delivery_display','unavailable');
  for(const now of [during,after]) await f.inspect(now,{heading:[unavailable],absent:[regular],block:unavailable});
  assert.equal(f.current(),'unavailable');
});

test('staff can edit and cancel a carried closure from Settings, with stale revisions fenced',async t=>{
  const f=setup(t);
  let now=at(thursday,760);
  t.mock.method(Date,'now',()=>+now);
  const base={date:thursday,scope:'kitchen',action:'early-close',close:'16:00'};
  assert.equal(await f.submit(now,base),'hours');
  const revision=+now;
  now=at(thursday,780);
  assert.equal(await f.submit(now,{...base,close:'15:00',revision}),'hours');
  const edited=+now;
  await f.inspect(at(thursday,902),{heading:['Kitchen closes at 3 PM'],absent:[regular],block:unavailable});
  now=at('2026-12-11',350);
  const settings=await f.render('admin',now);
  assert.match(settings,/2026-12-10 · kitchen/);
  assert.match(settings,/<option value="available" selected/);
  assert.ok(settings.includes('name="hours_revision" value="'+edited+'"'));
  assert.notEqual(await f.submit(now,{...base,action:'cancel',revision}),'hours');
  await f.inspect(now,{heading:['Kitchen closes at 3 PM'],absent:[regular]});
  assert.equal(await f.submit(now,{...base,action:'cancel',revision:edited}),'hours');
  await f.inspect(now,{heading:[regular],absent:['Kitchen closes']});
  assert.equal(f.current(),'available');
  assert.notEqual(await f.submit(now,base),'hours','no new historical entry');
});

test('repeated guarded weekday reconciliation stays independent during a business closure',async t=>{
  const f=setup(t,'auto');
  const now=at(thursday,710);
  t.mock.method(Date,'now',()=>+now);
  const evidence=JSON.stringify({day_of_week:4,day_evidence:'Thursday',poster_evidence:'Thursday Specials',
    offers:[{content:'Soup $6',evidence:'Soup $6'}],
    delivery:{status:'available',evidence:'DELIVERY AVAILABLE',date_evidence:'Thursday',uncertainties:[]}});
  f.sql.prepare("INSERT INTO special_imports(id,fb_post_id,fb_created_time,image_r2_key,parser_version,processing_status,review_status,validation_result,extracted_json,candidate_json) VALUES('one','test',?,'fixture',19,'staged','pending','ok',?,?)")
    .run(at(thursday,600).toISOString(),evidence,evidence);
  const source={id:'123_1',prior:null,caption:'',observedMs:+now,evidenceMs:+now,imageHash:null,imageHint:'',now:+now,uncertain:false,
    notices:[{date:thursday,scope:'business',action:'closed',opensMs:null,closesMs:null,expiresMs:hoursExpiry(thursday),evidence:'Closed all day'}]};
  assert.equal(await saveHoursSource(f.env.DB,source),true);
  const run=()=>reconcileDelivery(f.env,{sourceIds:['one'],observedAt:now.toISOString()});
  const state=()=>f.sql.prepare('SELECT day,active,expires_at,observed_at,source_ids FROM delivery_automation').get();
  assert.equal((await run()).status,'published');
  const original=state();
  assert.equal(original.active,1);
  await f.inspect(now,{heading:['Grayz’n Buffalo closed'],absent:[regular],block:unavailable});
  assert.equal((await run()).status,'superseded');
  assert.deepEqual(state(),original);
  assert.equal(f.current(),'auto');
  f.notice(thursday,'business','cancel','','',+now+1);
  await f.inspect(new Date(+now+2),{heading:[regular],absent:['Grayz’n Buffalo closed']});
  assert.deepEqual(state(),original);
});

test('more than the bounded notice page cannot expose an unexamined Available override',async t=>{
  const f=setup(t);
  for(let i=1;i<=129;i++) f.notice(thursday,'kitchen','closed','','',i);
  const presentation=await readHoursPresentation(f.env,at(thursday,700));
  assert.equal(presentation.delivery('available').status,'hidden');
  await f.inspect(at(thursday,700),{absent:[regular],block:null});
});

for(const priorScope of ['business','kitchen'])
  test('a long overnight '+priorScope+' shift cannot defeat the new day’s restrictions',async t=>{
    const f=setup(t);
    const sun='2026-12-13',scope=priorScope==='business'?'kitchen':'business';
    const label=scope==='business'?'Grayz’n Buffalo':'Kitchen';
    f.notice(saturday,priorScope,'schedule','20:00','12:00');
    f.notice(sun,scope,'closed');
    await f.inspect(at(sun,599),{heading:[regular],absent:['closed']});
    for (const minute of [600,690,719,720])
      await f.inspect(at(sun,minute),{heading:[label+' closed'],absent:['next day','delivery-notice'],block:unavailable});
    f.notice(sun,scope,'late-open','11:45','',2);
    await f.inspect(at(sun,704),{heading:[label+' opens at 11:45 AM'],absent:['next day','delivery-notice'],block:unavailable});
    await f.inspect(at(sun,705),{heading:[regular],absent:['opens at']});
    f.notice(sun,scope,'schedule','08:00','09:00',3);
    await f.inspect(at(sun,539),{heading:[regular]});
    await f.inspect(at(sun,540),{heading:[label+' 8 AM–9 AM'],absent:['delivery-notice','next day'],block:unavailable});
    assert.equal(f.current(),'available');
  });

test('ON-mode failed hours reads suppress delivery claims without changing the saved choice',async t=>{
  const f=setup(t);
  const now=at(thursday,700);
  f.automatic();
  const prepare=f.env.DB.prepare;
  let result;
  t.mock.method(f.env.DB,'prepare',query=>query.includes('FROM temporary_hours n ')
    ? {bind:()=>({all:async()=>{if(!result) throw new Error('timeout');return result;}})}
    : prepare(query));
  for(const value of [undefined,{success:false,results:[]},{results:null}]) {
    result=value;
    for(const setting of ['available','auto','hidden','unavailable']) {
      f.save('delivery_display',setting);
      if(setting==='unavailable') await f.inspect(now,{heading:[unavailable],block:unavailable});
      else await f.inspect(now,{absent:['delivery-notice'],block:null},['index','specials','contact']);
      assert.equal(f.current(),setting);
    }
  }
  f.save('delivery_display','available');
  f.env.TEMPORARY_HOURS_MODE='OFF';
  await f.inspect(now,{heading:[regular],block:'Monday–Friday'});
  const missing=await readHoursPresentation({TEMPORARY_HOURS_MODE:'ON'},now);
  assert.equal(missing.delivery('available').status,'hidden');
});

test('tied Facebook schedules suppress disputed delivery hours without selecting a winner',async t=>{
  const f=setup(t);
  async function conflict(date,scope,a,b,action='early-close') {
    const ms=+at(date,510);
    for (const minute of [a,b]) {
      const opensMs=action==='late-open'?+at(date,minute):null;
      const closesMs=action==='early-close'?+at(date,minute):null;
      const evidence={date,scope,action,opensMs,closesMs,expiresMs:hoursExpiry(date),evidence:'Adjusted hours'};
      const source={id:'123_'+minute,prior:null,caption:'',observedMs:ms,evidenceMs:ms,imageHash:null,imageHint:'',now:ms,uncertain:false,notices:[evidence]};
      assert.equal(await saveHoursSource(f.env.DB,source),true);
    }
  }
  await conflict(saturday,'bar',620,630);
  await f.inspect(at(saturday,960),{heading:[regular],absent:['Bar closes']});
  await conflict(saturday,'kitchen',840,900);
  await f.inspect(at(saturday,700),{heading:[regular]});
  for(const now of [at(saturday,840),at(saturday,960),at('2026-12-13',599)])
    await f.inspect(now,{absent:['delivery-notice','Kitchen closes'],block:null});
  await f.inspect(at('2026-12-13',600),{heading:[regular]});
  await conflict(thursday,'business',710,750);
  await f.inspect(at(thursday,680),{absent:['delivery-notice','closes at'],block:null});
  f.notice(thursday,'business','cancel','','',+at(thursday,670));
  await f.inspect(at(thursday,680),{heading:[regular]});
  await conflict(thursday,'kitchen',690,705,'late-open');
  for(const minute of [680,696,720])
    await f.inspect(at(thursday,minute),{absent:['delivery-notice','opens at'],block:null});
  assert.equal(f.current(),'available');
});

for(const scope of ['kitchen','business']) for(const removal of ['cancelled','withdrawn'])
  test('a '+removal+' overnight '+scope+' shift loses its historical Settings form',async t=>{
    const f=setup(t);
    const sun='2026-12-13',date=saturday;
    const posted=+at(date,510),end=+at(sun,720);
    const notice={date,scope,action:'schedule',opensMs:+at(date,1200),closesMs:end,expiresMs:end,evidence:'8 PM to noon'};
    const source={id:'123_456',prior:null,caption:'',observedMs:posted,evidenceMs:posted,imageHash:null,imageHint:'',
      now:posted,uncertain:false,notices:[notice]};
    assert.equal(await saveHoursSource(f.env.DB,source),true);
    let now=at(sun,310);
    t.mock.method(Date,'now',()=>+now);
    assert.ok((await f.render('admin',now)).includes(date+' · '+scope));
    if(removal==='cancelled')
      assert.equal(await f.submit(now,{date,scope,action:'cancel',revision:posted}),'hours');
    else assert.equal(await withdrawHoursSource(f.env.DB,source.id,+now,+now),true);
    const removed=+now;
    now=at(sun,311);
    // The older source's noon end is still stored for audit, but only the
    // active decision may keep yesterday editable after the legacy deadline.
    const original=f.sql.prepare("SELECT expires_ms,state FROM temporary_hours WHERE kind='notice' AND post_id=?").get(source.id);
    assert.equal(original.expires_ms,end);
    assert.equal(original.state,removal==='cancelled'?'superseded':'withdrawn');
    assert.ok(!(await f.render('admin',now)).includes(date+' · '+scope));
    for(const revision of [posted,removed])
      assert.notEqual(await f.submit(now,{date,scope,action:'closed',revision}),'hours');
    await f.inspect(now,{heading:[regular],absent:['closed','next day'],block:'Monday–Friday'});
    assert.equal(f.current(),'available');
  });
