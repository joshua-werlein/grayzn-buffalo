import { adminSessionEnv } from './admin-session-fixture.mjs';
import {builtRoute,builtComponent} from './built-output.mjs';
// Run npm run build first: exercise the compiled production Astro components.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {experimental_AstroContainer as AstroContainer} from 'astro/container';
import {fixture} from './specials-fixture.mjs';
import {loadTs} from './load-ts.mjs';
import {normalizeMenuCase} from '../src/lib/text-case.js';
const s=loadTs('src/lib/specials-store.ts');
const dates=loadTs('src/lib/weekly-specials.ts');
const groupModule={$:await builtComponent('SpecialGroup')};
const publicPage=(await builtRoute('specials')).default;
const homePage=(await builtRoute('index')).default;
const adminPage=(await builtRoute('admin/specials')).default;
const container=await AstroContainer.create();

test('December 7 kitchen notice renders on both boards without changing specials or delivery rows',async t=>{
  const beforeClose=new Date('2026-12-07T17:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:beforeClose});
  const f=fixture(t);
  const migration=readFileSync('migrations/0031_temporary_hours.sql','utf8');
  f.execute({statements:migration.split(';').filter(sql=>sql.trim()).map(sql=>({sql,args:[]}))});
  f.sql(readFileSync('migrations/0022_delivery_automation.sql','utf8'));
  f.env.TEMPORARY_HOURS_MODE='ON';
  const week=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  for (const group of week.groups.filter(g=>g.day_of_week===1 && ['lunch','all-day','nightly'].includes(g.service))) {
    group.slots[0].content='December 7 '+group.service+' fixture';
  }
  await s.saveCollection(f.env,week,{start:'2026-12-07',end:'2026-12-13'});
  f.sql("INSERT INTO delivery_automation(id,day,active,expires_at,observed_at,source_ids) VALUES(1,'2026-12-07',1,'2026-12-07T19:30:00.000Z','2026-12-07T16:30:00.000Z','[]')");
  const times={expiry:Date.parse('2026-12-08T08:00:00Z'),close:Date.parse('2026-12-07T22:00:00Z'),posted:Date.parse('2026-12-03T23:18:50Z')};
  f.sql("INSERT INTO temporary_hours(id,kind,state,service_date,scope,action,closes_ms,expires_ms,evidence_ms,updated_ms) VALUES('fixture','notice','active','2026-12-07','kitchen','early-close',?,?,?,?)",times.close,times.expiry,times.posted,times.posted);
  const snapshot=()=>[f.sql('SELECT * FROM special_slots ORDER BY group_id,position'),f.sql('SELECT * FROM delivery_automation')];
  const before=snapshot();
  for (const [component,path] of [[homePage,'/'],[publicPage,'/specials']]) {
    const render=now=>container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env,now}}});
    const html=await render(beforeClose);
    // The December 12 decision supersedes simultaneous banners and the
    // previous 2 AM public expiry, while preserving food and stored records.
    assert.doesNotMatch(html,/Kitchen closes at 4 PM/,path);
    assert.match(html,/Available until 4 PM/);
    assert.match(html,/Unavailable due to temporary hours/);
    assert.match(html,/December 7 lunch fixture/i);
    assert.match(html,/Delivery M–F 11 AM–1:30 PM/);
    assert.doesNotMatch(html,/Bar closes|Grayz’n Buffalo closed/);
    for (const at of ['2026-12-07T19:30:00Z',times.close,times.expiry,'2026-12-08T15:59:59Z']) {
      const later=await render(new Date(at));
      assert.equal(later.split('Kitchen closes at 4 PM').length,2,path+': one notice after delivery');
      assert.doesNotMatch(later,/Delivery M–F|Bar closes|Grayz’n Buffalo closed/);
    }
    assert.doesNotMatch(await render(new Date('2026-12-08T16:00:00Z')),/Kitchen closes at 4 PM/);
  }
  assert.deepEqual(snapshot(),before);
});

test('December 7: duplicate closure reposts show one notice and hide unavailable evening offers',async t=>{
  const beforeClose=new Date('2026-12-07T17:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:beforeClose});
  const f=fixture(t);
  const migration=readFileSync('migrations/0031_temporary_hours.sql','utf8');
  f.execute({statements:migration.split(';').filter(sql=>sql.trim()).map(sql=>({sql,args:[]}))});
  f.env.TEMPORARY_HOURS_MODE='ON';
  const week=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  for (const group of week.groups.filter(g=>g.day_of_week===1 && ['lunch','all-day','nightly'].includes(g.service))) {
    group.slots[0].content='December 7 '+group.service+' fixture $9';
  }
  await s.saveCollection(f.env,week,{start:'2026-12-07',end:'2026-12-13'});
  const close=Date.parse('2026-12-07T22:00:00Z'),expiry=Date.parse('2026-12-08T08:00:00Z');
  // The December 3 original and the byte-identical December 6 and 7 reposts.
  for (const [post,posted] of [['583672228384067_1790484622619414','2026-12-03T23:18:50Z'],['583672228384067_1793994688935074','2026-12-06T19:51:57Z'],['583672228384067_1794981982169678','2026-12-07T15:15:26Z']]) {
    const ms=Date.parse(posted);
    f.sql("INSERT INTO temporary_hours(id,kind,state,post_id,updated_ms) VALUES(?,'source','ready',?,?)",'post:'+post,post,ms);
    f.sql("INSERT INTO temporary_hours(id,kind,state,post_id,service_date,scope,action,closes_ms,expires_ms,evidence_ms,updated_ms) VALUES(?,'notice','active',?,'2026-12-07','kitchen','early-close',?,?,?,?)",'notice:'+post,post,close,expiry,ms,ms);
  }
  for (const [component,path] of [[homePage,'/'],[publicPage,'/specials']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env,now:beforeClose}}});
    assert.equal(html.split('Kitchen closes at 4 PM').length,2,path+': one banner for three equivalent sources');
    assert.match(html,/December 7 lunch fixture/i);
    assert.match(html,/December 7 all-day fixture/i,'all-day stays listed before the close');
    assert.doesNotMatch(html,/December 7 nightly fixture/i,path+': unavailable evening offers are hidden');
    assert.match(html,/Unavailable due to temporary hours/);
    if(path==='/specials') {
      assert.match(html,/Nightly Specials[\s\S]{0,400}Today: Unavailable due to temporary hours/);
      assert.doesNotMatch(html,/Happy Hour[\s\S]{0,300}Today:/,'a kitchen closure does not qualify bar service');
      assert.doesNotMatch(html,/Lunch Specials<\/span>[\s\S]{0,200}Today:/,'lunch is unaffected by a 4 PM close');
    }
  }
});

test('a staff closure entry is not repeated under a temporary-hours notice',async t=>{
  const group={id:1,label:'Nightly',service:'nightly',service_time:'5–10 PM',enabled:1,day_of_week:1,
    slots:[{position:1,content:'Closed',price:'',section_link:''}]};
  const html=await container.renderToString(groupModule.$,{props:{group,temporaryAvailability:'Unavailable due to temporary hours'}});
  assert.match(html,/Closed/);
  assert.doesNotMatch(html,/Unavailable due to temporary hours/);
  const offers=await container.renderToString(groupModule.$,{props:{group:{...group,slots:[{position:1,content:'Steak Night $18',price:'',section_link:''}]},temporaryAvailability:'Unavailable due to temporary hours'}});
  assert.match(offers,/Unavailable due to temporary hours/);
  assert.doesNotMatch(offers,/Steak Night/);
});

test('both public boards show one holiday closure per service without service hours',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-23T16:00:00Z')});
  const f=fixture(t);
  f.sql("UPDATE special_slots SET content='',price='',section_link=''");
  const week=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  const closure='Closed — Happy Thanksgiving';
  for(const group of week.groups.filter(g=>g.day_of_week===4 && ['lunch','all-day','nightly'].includes(g.service))) {
    group.slots[0].content=closure;
    if(group.service==='all-day') group.slots[1].content=closure;
  }
  await s.saveCollection(f.env,week,{start:'2026-11-23',end:'2026-11-29'});
  for(const [component,path] of [[homePage,'/'],[publicPage,'/specials']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env}}});
    const closureGroups=[...html.matchAll(/<section class="special-group[^"]*"[^>]*>([\s\S]*?)<\/section>/g)]
      .map(match=>match[1]).filter(group=>group.includes(closure));
    assert.equal(closureGroups.length,3,path);
    for(const group of closureGroups) {
      assert.equal(group.split(closure).length,2,path);
      assert.doesNotMatch(group,/<p[^>]*>[^<]*<span/,path);
    }
  }
});

test('compiled home banner and specials accept the legacy Worker deadline only before 1:30 PM, with manual overrides intact',async t=>{
  const f=fixture(t);
  f.sql(readFileSync('migrations/0022_delivery_automation.sql','utf8'));
  f.sql("INSERT OR REPLACE INTO settings(key,value) VALUES('delivery_display','auto')");
  f.sql("INSERT INTO delivery_automation(id,day,active,expires_at,observed_at,source_ids) VALUES(1,'2026-10-28',1,'2026-10-28T20:00:00.000Z','2026-10-28T16:16:00.000Z','[]')");
  // Freeze both new Date() and Date.now() for the shared request clock.
  const beforeCutoff=Date.parse('2026-10-28T18:29:59Z');
  t.mock.timers.enable({apis:['Date'],now:beforeCutoff});
  const render=(component,path)=>container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env}}});
  for(const [component,path] of [[homePage,'/'],[publicPage,'/specials']]) {
    const automatic=await render(component,path);
    assert.match(automatic,/class="delivery-notice"/);
    assert.match(automatic,/<span class="qualifier"[^>]*>within Mondovi city limits\.<\/span>/);
    assert.match(automatic,/Delivery M–F 11 AM–1:30 PM/);
    if(path==='/specials') assert.match(automatic,/class="delivery-block"[^>]*><p[^>]*><strong[^>]*>Delivery<\/strong> — Monday–Friday, 11 AM – 1:30 PM, within Mondovi city limits\.<\/p>/);
    t.mock.timers.setTime(Date.parse('2026-10-28T18:30:00Z'));
    assert.doesNotMatch(await render(component,path),/class="delivery-notice"|class="delivery-block"/);
    t.mock.timers.setTime(Date.parse('2026-10-29T16:00:00Z'));
    assert.doesNotMatch(await render(component,path),/class="delivery-notice"|class="delivery-block"/);
    for(const manual of ['available','unavailable','hidden']) {
      f.sql("UPDATE settings SET value=? WHERE key='delivery_display'",manual);
      const html=await render(component,path);
      if(manual==='hidden') assert.doesNotMatch(html,/class="delivery-notice"|class="delivery-block"/);
      else {
        assert.match(html,/class="delivery-notice"/);
        if(manual==='unavailable') assert.match(html,/Delivery is unavailable at this time/);
        else assert.match(html,/within Mondovi city limits\./);
      }
    }
    f.sql("UPDATE settings SET value='auto' WHERE key='delivery_display'");
    t.mock.timers.setTime(beforeCutoff);
  }
});

test('October 21 repaired records render identical meals and wing prices on both public pages',async t=>{
  const {reconcilePosterEvidence}=await import('../workers/fb-feed/reconcile.js');
  const rows=JSON.parse(readFileSync('tests/fixtures/oct21-production.json','utf8'))[0].results;
  const candidates=rows.map(r=>r.candidate_json?JSON.parse(r.candidate_json):JSON.parse(r.extracted_json));
  const plan=reconcilePosterEvidence(candidates,3,[],{today:'2026-10-21'});
  const f=fixture(t),today=dates.chicagoCalendarDate(),start=dates.mondayForIsoDate(today);
  f.sql("UPDATE special_slots SET content='',price='',section_link=''");
  const collection=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  collection.groups=plan.targets.map((target,i)=>{
    const g=s.blankGroup(dates.calendarDayOfWeek(today),i);g.service='custom';g.label=target.role??target.service;
    target.items.forEach(item=>g.slots[item.position-1].content=item.content);return g;
  });
  await s.saveCollection(f.env,collection,{start,end:dates.standardWeekEndDate(start)});
  const before=f.sql('SELECT * FROM special_slots ORDER BY group_id,position');
  for(const [component,path] of [[publicPage,'/specials'],[homePage,'/']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env}}});
    for(const text of ['French Dip','Pizza Burger','Grilled Ham','$9.75','$10.25','$7.25','$.89','$.99','Chicken Noodle']) assert.ok(html.includes(text),text);
    assert.ok(!html.includes('Chicken Salad Sandwich'));
    assert.ok(!html.includes('Add Fries'));
  }
  assert.deepEqual(f.sql('SELECT * FROM special_slots ORDER BY group_id,position'),before);
});

test('October 22 Pizza Night renders one combined special with both sizes and prices on both public pages',async t=>{
  const {reconcilePosterEvidence,singleDayLunchEvidenceV2}=await import('../workers/fb-feed/reconcile.js');
  const {analyzeDailyEvidence}=await import('../workers/fb-feed/evidence.js');
  const morning=singleDayLunchEvidenceV2(JSON.parse(readFileSync('tests/fixtures/oct22-delivery.json','utf8')));
  const evening=analyzeDailyEvidence(JSON.parse(readFileSync('tests/fixtures/oct22-pizza-night.json','utf8')));
  const plan=reconcilePosterEvidence([morning,evening],4,[],{today:'2026-10-22',verifiedSameDaySources:new Set([0,1])});
  const f=fixture(t),today=dates.chicagoCalendarDate(),start=dates.mondayForIsoDate(today);
  f.sql("UPDATE special_slots SET content='',price='',section_link=''");
  const collection=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  collection.groups=plan.targets.map((target,i)=>{
    const g=s.blankGroup(dates.calendarDayOfWeek(today),i);g.service='custom';g.label=target.role??target.service;
    target.items.forEach(item=>g.slots[item.position-1].content=item.content);return g;
  });
  await s.saveCollection(f.env,collection,{start,end:dates.standardWeekEndDate(start)});
  for(const [component,path] of [[publicPage,'/specials'],[homePage,'/']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env}}});
    assert.match(html,/12 inch 3-Topping Pizza \$13\.50\n16 inch 3-Topping Pizza \$16</,path);
    for(const text of ['Pulled Pork','$9.75','BLT Wrap','$10.25','Grilled Ham','$7.25','Chicken Noodle']) assert.ok(html.includes(text),`${path} ${text}`);
  }
});

test('October 23 renders two independent Nightly offers and preserves previously published daytime prices on both pages',async t=>{
  const {reconcilePosterEvidence}=await import('../workers/fb-feed/reconcile.js');
  const {analyzeDailyEvidence}=await import('../workers/fb-feed/evidence.js');
  const posters=JSON.parse(readFileSync('tests/fixtures/oct23-friday-night.json','utf8'));
  const candidates=[JSON.parse(readFileSync('tests/fixtures/oct23-delivery.json','utf8')),posters.friday_night,posters.brewers_event].map(analyzeDailyEvidence);
  const plan=reconcilePosterEvidence(candidates,5,[],{today:'2026-10-23',verifiedSameDaySources:new Set([0,1,2])});
  const f=fixture(t),today=dates.chicagoCalendarDate(),start=dates.mondayForIsoDate(today);
  f.sql("UPDATE special_slots SET content='',price='',section_link=''");
  const collection=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  assert.equal(plan.targets.find(t=>t.service==='nightly').items.length,2);
  collection.groups=plan.targets.map((target,i)=>{
    const g=s.blankGroup(dates.calendarDayOfWeek(today),i);g.service='custom';g.label=target.role??target.service;
    target.items.forEach(item=>g.slots[item.position-1].content=item.content);return g;
  });
  await s.saveCollection(f.env,collection,{start,end:dates.standardWeekEndDate(start)});
  for(const [component,path] of [[publicPage,'/specials'],[homePage,'/']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env}}});
    assert.match(html,/Chicken Stir Fry \$12\.99\nSteak Stir Fry \$13\.99</,path);
    for(const text of ['3 Jumbo Shrimp','$12.99/$13.99','$10.25','$7.25','$9.75','Chicken Noodle']) assert.ok(html.includes(text),`${path} ${text}`);
    assert.ok(!html.includes('$10.75'));
    assert.doesNotMatch(html,/pulled pork sandwich/i,`${path} special event stays out of daily specials`);
  }
});

test('October 15–16 accepted production evidence displays every meal price and choice',async()=>{
  const {reconcilePosterEvidence}=await import('../workers/fb-feed/reconcile.js');
  const evidence=JSON.parse(readFileSync('tests/fixtures/oct15-16-production.json','utf8')).imports[0].results;
  for(const [i,day] of [[0,4],[1,5]]) {
    const result=reconcilePosterEvidence([JSON.parse(evidence[i].candidate_json)],day,[],{
      today:`2026-10-${i===0?'15':'16'}`,verifiedSameDaySources:new Set([0])});
    let html='';
    for(const target of result.targets) {
      const group=s.blankGroup(day);group.service=target.service;group.label=target.role??target.service;
      target.items.forEach(item=>{group.slots[item.position-1].content=item.content;});
      html+=await container.renderToString(groupModule.$,{props:{group}});
    }
    for(const price of ['$9.75','$10.25','$7.25']) assert.ok(html.includes(price));
    assert.match(html,/French Onion [Oo]r Chili/);
    if(i===1) assert.match(html,/Cheeseburger or Fish Sandwich/);
  }
});

// Sunday midnight in Chicago, just before the fall DST transition.
const mexicanPublishedAt = '2026-11-01T05:00:00Z';

function setMexicanPublicationTime(f, publishedAt) {
  // SQLite's CURRENT_TIMESTAMP is independent of the JavaScript test clock.
  f.sql("UPDATE special_collections SET updated_at=? WHERE id='mexican-night'", publishedAt);
}

test('automated Mexican items reopen as stacked title and description controls',async t=>{
  const {harness}=await import('../workers/fb-feed/test-fixture.js');
  const f=harness(t,{caption:'Mexican Night',candidate:{type:'mexican-night',poster_evidence:'Mexican Night',schedule:'Tuesdays 5–10 PM',groups:[{label:'Entrees',items:[{title:'Burrito $10',description:'Beans\nSalsa'}]},{label:'Add-Ons',items:[{title:'Chicken +$1',description:''}]}]}});
  await f.run();Object.assign(f.env, adminSessionEnv());
  const html=await container.renderToString(adminPage,{request:new Request('http://localhost/admin/specials',{headers:{cookie:'gb_session='+'a'.repeat(32)}}),locals:{runtime:{env:f.env}}});
  const form=html.match(/<form[^>]*id="mexican-form"[\s\S]*?<\/form>/)[0];
  assert.match(form,/name="g0_1_title"[^>]*value="Burrito \$10"/);
  assert.match(form,/name="g0_1_description"[^>]*>Beans\nSalsa<\/textarea>/);
  assert.match(form,/name="g1_1_title"[^>]*value="Chicken \+\$1\.00"/);
  assert.match(form,/name="g1_1_description"[^>]*><\/textarea>/);
  assert.match(form,/Description \(optional\)/);
  assert.doesNotMatch(form,/name="g\d+_\d+_(?:price|content)"/);
});
test('compiled shared renderer emits exactly 0–4 populated items and escapes imported-looking markup',async()=>{
  for(let count=0;count<=4;count++) {
    const group=s.blankGroup(1);group.label='Nightly';group.slots.forEach((slot,i)=>slot.content=i<count ? `Offer-${i}`:'');
    const html=await container.renderToString(groupModule.$,{props:{group}});
    assert.equal((html.match(/<li[ >]/g)||[]).length,count);
    if(!count) assert.equal(html.trim(),'');
  }
  const group=s.blankGroup(5);group.label='Nightly';group.slots[0].content='<script>bad()</script>';
  const html=await container.renderToString(groupModule.$,{props:{group}});
  assert.ok(!html.includes('<script>bad'));assert.ok(html.includes('&lt;script&gt;'));
});
test('homepage and specials hide empty days/groups, render four items and keep Mexican Night separate',async t=>{
  const now = new Date('2026-11-02T06:00:00Z'); // Monday midnight CST, start of the specials board week.
  t.mock.timers.enable({apis:['Date'],now:now.getTime()});
  const f=fixture(t);f.sql("UPDATE special_slots SET content='',price='',section_link=''");
  const today=dates.chicagoCalendarDate(now);
  let row=f.sql('SELECT id FROM weekly_specials WHERE week_start_date<=? AND week_end_date>=?',today,today)[0];
  if(!row) {
    const week=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
    const start=dates.mondayForIsoDate(today);
    row=await s.saveCollection(f.env,week,{start,end:dates.standardWeekEndDate(start)});
  }
  const week=await s.readWeek(f.env,row.id);
  const group=week.collection.groups.find(g=>g.day_of_week===dates.calendarDayOfWeek(today) && g.service==='lunch');
  group.slots.forEach((slot,i)=>slot.content=`VisibleSpecial${i+1}`);
  group.slots[0].section_link='mexican-night';
  await s.saveCollection(f.env,week.collection,{start:week.week_start_date,end:week.week_end_date});
  const mexican=await s.readCollection(f.env,'mexican-night');const menu=s.blankGroup(-1);menu.label='Test menu';menu.slots[0].content='SeparateMexicanItem';mexican.groups=[menu];await s.saveCollection(f.env,mexican);
  setMexicanPublicationTime(f, mexicanPublishedAt);
  for(const [component,path] of [[publicPage,'/specials'],[homePage,'/']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env,now}}});
    for(let i=1;i<=4;i++) assert.ok(html.includes(`VisibleSpecial${i}`));
    assert.ok(!html.includes('No special posted.'));
    assert.ok(html.includes('/specials#mexican-night'));
    assert.equal((html.match(/class="special-group"/g)||[]).length,1);
    if(path==='/specials') { assert.ok(html.includes('id="mexican-night"'));assert.ok(html.includes('SeparateMexicanItem')); }
    else assert.ok(!html.includes('SeparateMexicanItem'));
  }
});

test('Mexican menu merges stored food groups, separates accessories and preserves text and order without writes',async t=>{
  const now = new Date('2026-11-03T23:00:00Z'); // Tuesday 5 PM CST.
  t.mock.timers.enable({apis:['Date'],now:now.getTime()});
  const f=fixture(t);
  const mexican=await s.readCollection(f.env,'mexican-night');
  const entries=[
    ['Mexican Night Favorites',['Burrito - $10.25\nMeat & beans.\n\nExtra salsa.','One line item $9.00']],
    ['More Mexican Night',['Third item','Fourth item']],
    ['Entrees',['Fifth item','Sixth item']],
    ['Unexpected section',['Seventh item']],
    ['Add-Ons',['Add cheese +$1.50']],
    ['Substitutions',['Substitute chicken +$1.50']],
    ['Substitutions & Add-ons',['Substitute queso +$0.50']],
    ['Addons',['Extra salsa +$1.00']],
    ['Substitute',['<script>unsafe()</script>']],
  ];
  mexican.groups=entries.map(([label,items],sort)=>{
    const g=s.blankGroup(-1,sort);g.label=label;g.service_time='5–10 PM';
    g.slots.forEach((slot,i)=>slot.content=items[i]??'');return g;
  });
  await s.saveCollection(f.env,mexican);
  setMexicanPublicationTime(f, mexicanPublishedAt);
  const before=await s.readCollection(f.env,'mexican-night');
  const render = () => container.renderToString(publicPage,{request:new Request('http://localhost/specials'),locals:{runtime:{env:f.env,now:new Date()}}});
  const html=await render();
  const food=html.match(/<ul class="menu-grid menu-grid--food"[^>]*>([\s\S]*?)<\/ul>/)[1];
  const extras=html.match(/<ul class="menu-grid menu-grid--extras"[^>]*>([\s\S]*?)<\/ul>/)[1];
  assert.equal((food.match(/<li[ >]/g)||[]).length,7);
  assert.equal((extras.match(/<li[ >]/g)||[]).length,5);
  assert.match(food,/<strong[^>]*>Burrito - \$10.25<\/strong>/);
  assert.match(food,/<p class="menu-item-description"[^>]*>Meat &amp; Beans\.\n\nExtra Salsa\.<\/p>/);
  assert.match(food,/<strong[^>]*>One Line Item \$9.00<\/strong>/);
  assert.equal((food.match(/class="menu-item-description"/g)||[]).length,1);
  const titles=[...food.matchAll(/<strong[^>]*>(.*?)<\/strong>/g)].map(m=>m[1]);
  assert.deepEqual(titles,entries.slice(0,4).flatMap(([,items])=>items.map(item=>normalizeMenuCase(item.split('\n')[0]))));
  assert.ok(extras.indexOf('Add Cheese')<extras.indexOf('Substitute Chicken'));
  assert.ok(extras.indexOf('Substitute Chicken')<extras.indexOf('Substitute Queso'));
  assert.doesNotMatch(html,/More Mexican Night|Unexpected section|>Entrees</);
  assert.doesNotMatch(food,/Add Cheese|Substitute Chicken/);
  assert.match(extras,/&lt;script&gt;Unsafe/);
  assert.doesNotMatch(extras,/<script>/);
  assert.ok(html.indexOf('id="mex-title"')<html.indexOf('id="mexican-favorites-heading"'));
  assert.ok(html.indexOf('menu-grid--food')<html.indexOf('id="mexican-extras-heading"'));
  assert.match(html,/id="mexican-favorites-heading"[^>]*>Mexican Night Favorites<\/h3>/);
  assert.doesNotMatch(html,/<p[^>]*>5–10 PM<\/p>/);
  assert.equal((html.match(/Consuming raw or undercooked/g)||[]).length,1);
  assert.deepEqual(await s.readCollection(f.env,'mexican-night'),before);

  const chicagoSaturday = '2026-11-01T03:00:00Z';
  for (const [publishedAt, viewedAt, visible, label] of [
    [chicagoSaturday, '2026-11-01T04:59:59Z', false, 'Saturday in Chicago, already Sunday UTC'],
    [chicagoSaturday, mexicanPublishedAt, false, 'old menu at the Sunday rollover'],
    [mexicanPublishedAt, mexicanPublishedAt, true, 'new menu at the Sunday rollover'],
    [mexicanPublishedAt, '2026-11-01T06:59:59Z', true, 'just before fall DST ends'],
    [mexicanPublishedAt, '2026-11-01T07:00:00Z', true, 'just after fall DST ends'],
    [mexicanPublishedAt, '2026-11-02T05:59:59Z', true, 'last second of Sunday'],
    [mexicanPublishedAt, '2026-11-02T06:00:00Z', true, 'first second of Monday'],
    ['2026-03-08T06:00:00Z', '2026-03-08T07:59:59Z', true, 'just before spring DST starts'],
    ['2026-03-08T06:00:00Z', '2026-03-08T08:00:00Z', true, 'just after spring DST starts'],
  ]) {
    setMexicanPublicationTime(f, publishedAt);
    t.mock.timers.setTime(Date.parse(viewedAt));
    assert.equal((await render()).includes('id="mexican-night"'), visible, label);
  }
});

test('Mexican menu uses one phone column, two tablet columns and four desktop columns without reordering',()=>{
  const component=readFileSync('src/components/MexicanNightMenu.astro','utf8');
  assert.match(component,/\.menu-grid\{[^}]*grid-template-columns:1fr/);
  assert.match(component,/@media\(min-width:681px\)\{\.menu-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(component,/@media\(min-width:1100px\)\{\.menu-grid\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  assert.doesNotMatch(component,/grid-auto-flow:.*dense|\border\s*:/);
  assert.match(component,/white-space:pre-wrap/);
});
test('compiled admin preserves drafts on stale POST and rejects wrong origin without writes',async t=>{
  const f=fixture(t);Object.assign(f.env, adminSessionEnv());
  const weekRow=f.sql('SELECT * FROM weekly_specials LIMIT 1')[0];const week=await s.readWeek(f.env,weekRow.id);
  function form() {
    const body=new FormData();body.set('action','save-weekly-specials');body.set('weekly_id',String(week.id));body.set('revision',String(week.collection.revision));body.set('week_start_date',week.week_start_date);body.set('group_count',String(week.collection.groups.length));body.set('weekly_active_day','6');
    week.collection.groups.forEach((g,i)=>{for(const [key,value] of Object.entries({id:g.id,day:g.day_of_week,service:g.service,label:g.label,time:g.service_time,enabled:'on'})) body.set(`g${i}_${key}`,String(value));for(const slot of g.slots) for(const [key,value] of Object.entries({content:slot.content,price:slot.price,link:slot.section_link})) body.set(`g${i}_${slot.position}_${key}`,value??'');});
    body.set('g0_1_content','UnsavedBartenderDraft');return body;
  }
  const request=(origin)=>new Request('http://localhost/admin/specials?week='+week.id,{method:'POST',headers:{origin,cookie:'gb_session='+'a'.repeat(32)},body:form()});
  const before=f.sql('SELECT * FROM special_slots ORDER BY group_id,position');
  const rejected=await container.renderToString(adminPage,{request:request('https://wrong.example'),locals:{runtime:{env:f.env}}});
  assert.ok(rejected.includes('Invalid request origin'));
  f.sql('UPDATE special_collections SET revision=revision+1 WHERE id=?',week.collection.id);
  const html=await container.renderToString(adminPage,{request:request('http://localhost'),locals:{runtime:{env:f.env}}});
  assert.ok(html.includes('UnsavedBartenderDraft'));assert.ok(html.includes('changed after you opened'));
  assert.ok(html.includes('data-active-day="6"'));assert.deepEqual(f.sql('SELECT * FROM special_slots ORDER BY group_id,position'),before);
});

// Facebook is the canonical source (docs/facebook-specials-source-of-truth.md): the editor no
// longer offers a lock. A lock field from a form opened earlier still saves, with its edit time.
test('compiled Admin new-week POST saves recurring prefills unlocked, honors an older form\'s Lock, and renders no lock control',async t=>{
  const f=fixture(t);Object.assign(f.env, adminSessionEnv());
  const defaults=await s.readCollection(f.env,'defaults');
  const group=defaults.groups.find(g=>g.day_of_week===6 && g.service==='all-day');
  f.sql("UPDATE special_slots SET content='Recurring sandwich $10.25',price='',section_link='' WHERE group_id=? AND position=1",group.id);
  const draft=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  const body=new FormData();
  for(const [key,value] of Object.entries({action:'save-weekly-specials',weekly_id:'',revision:'0',week_start_date:'2030-01-07',group_count:String(draft.groups.length)})) body.set(key,value);
  draft.groups.forEach((g,i)=>{
    for(const [key,value] of Object.entries({id:g.id,day:g.day_of_week,service:g.service,label:g.label,time:g.service_time})) body.set(`g${i}_${key}`,String(value));
    if(g.enabled) body.set(`g${i}_enabled`,'on');
    for(const slot of g.slots) if(slot.position<=s.specialInputCount(g)) body.set(`g${i}_${slot.position}_content`,s.displayedSpecial(slot));
    if(g.day_of_week===6 && g.service==='all-day') {
      body.set(`g${i}_2_content`,'Staff correction $12');
      body.set(`g${i}_2_lock_shown`,'1');body.set(`g${i}_2_locked`,'on');
    }
  });
  const response=await container.renderToResponse(adminPage,{request:new Request('http://localhost/admin/specials?new=1',{
    method:'POST',headers:{origin:'http://localhost',cookie:'gb_session='+'a'.repeat(32)},body}),locals:{runtime:{env:f.env}}});
  assert.equal(response.status,303);
  const weekId=Number(new URL(response.headers.get('location'),'http://localhost').searchParams.get('week'));
  const slots=(await s.readWeek(f.env,weekId)).collection.groups.find(g=>g.day_of_week===6 && g.service==='all-day').slots;
  assert.deepEqual(slots.slice(0,2).map(x=>[x.content,x.origin,x.manual_locked]),
    [['Recurring Sandwich $10.25','manual',0],['Staff Correction $12','manual',1]]);
  const page=await (await container.renderToResponse(adminPage,{request:new Request(`http://localhost/admin/specials?week=${weekId}`,{
    headers:{cookie:'gb_session='+'a'.repeat(32)}}),locals:{runtime:{env:f.env}}})).text();
  assert.ok(slots[1].manual_edited_at,'the staff correction records its edit time');
  assert.doesNotMatch(page,/_locked"|Lock: keep this special even when Facebook posts something newer/);
  assert.match(page,/A newer Facebook post replaces them/);
});

test('compiled simple editor has service-specific inputs, inline prices and no database controls',async t=>{
  const f=fixture(t);Object.assign(f.env, adminSessionEnv());
  const week=f.sql('SELECT id FROM weekly_specials LIMIT 1')[0];
  const g=f.sql("SELECT id FROM special_groups WHERE collection_id=(SELECT id FROM special_collections WHERE weekly_special_id=?) AND day_of_week=1 AND service='lunch'",week.id)[0];
  f.sql("UPDATE special_slots SET content='Pizza Bread',price='$9.75' WHERE group_id=? AND position=1",g.id);
  const html=await container.renderToString(adminPage,{request:new Request('http://localhost/admin/specials?week='+week.id,{headers:{cookie:'gb_session='+'a'.repeat(32)}}),locals:{runtime:{env:f.env}}});
  const form=html.match(/<form[^>]*id="weekly-form"[\s\S]*?<\/form>/)[0];
  const fields=[...form.matchAll(/<fieldset class="group-fields"([^>]*)>([\s\S]*?)<\/fieldset>/g)];
  assert.equal(fields.length,28);
  for(const [,attrs,body] of fields) {
    const day=Number(attrs.match(/data-group-day="([^"]*)"/)[1]);
    const service=attrs.match(/data-service="([^"]*)"/)[1];
    const expected=service==='custom'?1:service==='lunch'?1:service==='all-day'?2:[0,6].includes(day)?0:[1,5].includes(day)?2:1;
    assert.equal((body.match(/<textarea /g)||[]).length,expected,`${day} ${service}`);
  }
  assert.match(form,/>Pizza Bread \$9.75<\/textarea>/);
  assert.doesNotMatch(html,/<input[^>]*(?:name="[^"]*_price"|class="import-item-price")/);
  assert.doesNotMatch(form,/Slot [1-4]|data-move|Add service\/group|>Group label/);
  assert.match(form,/Save Week/);
});

test('Admin keeps two Friday editors and surfaces legacy values read-only; both public pages preserve all saved offers',async t=>{
  const now=new Date('2026-10-30T17:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:now.getTime()});
  const f=fixture(t);Object.assign(f.env,adminSessionEnv());
  f.sql("UPDATE special_slots SET content='',price='',section_link=''");
  const week=s.newWeekFromDefaults(await s.readCollection(f.env,'defaults'));
  const row=await s.saveCollection(f.env,week,{start:'2026-10-26',end:'2026-11-01'});
  const saved=await s.readWeek(f.env,row.id);
  const group=saved.collection.groups.find(g=>g.day_of_week===5&&g.service==='nightly');
  f.sql("UPDATE special_slots SET content='SavedOffer'||position WHERE group_id=?",group.id);
  const admin=await container.renderToString(adminPage,{request:new Request('http://localhost/admin/specials?week='+row.id,{headers:{cookie:'gb_session='+'a'.repeat(32)}}),locals:{runtime:{env:f.env,now}}});
  for(const day of [0,1,2,3,4,5,6]){
    const fields=[...admin.matchAll(new RegExp('<fieldset[^>]*data-group-day="'+day+'"[^>]*data-service="nightly"[^>]*>[\\s\\S]*?</fieldset>','g'))];
    assert.ok(fields.length,'Nightly layout day '+day);
    for(const [field] of fields) assert.equal((field.match(/<textarea/g)??[]).length,[0,2,1,1,1,2,0][day]);
  }
  assert.equal((admin.match(/Previously saved Nightly offer/g)??[]).length,2);
  for(const i of [3,4]) assert.ok(admin.includes('SavedOffer'+i));
  for(const [component,path] of [[publicPage,'/specials'],[homePage,'/']]) {
    const html=await container.renderToString(component,{request:new Request('http://localhost'+path),locals:{runtime:{env:f.env,now}}});
    for(const i of [1,2,3,4]) assert.ok(html.includes('SavedOffer'+i),path+' position '+i);
  }
});
