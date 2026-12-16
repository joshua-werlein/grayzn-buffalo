import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,offer,poster} from './test-fixture.js';
import {chicagoDayWindow} from './worker.js';
import {offerKey,reconcilePosters} from './reconcile.js';
import {loadTs} from '../../tests/load-ts.mjs';
import {pruneImportHistory} from './guarded-auto.js';
import {normalizeMenuCase} from '../../src/lib/text-case.js';
const store=loadTs('src/lib/specials-store.ts');
const wing='Wing Night — Bone-In $.89 each / Boneless $.99 each';
const wingCanonical='Wing Night!\nBone-In Wings $.89 each\nBoneless Wings $.99 each';
const pair=[offer('Jalapeno Burger w/ Side Salad, Chili or Coleslaw $10.25'),offer('Chicken Salad Sandwich w/ Cup of Chili or Coleslaw $7.25')];
const lunch=offer('Chicken Bacon Ranch Quesadilla & a Drink $9.75','11-1:30');
const dayPoster=day=>poster(day,'Specials',[lunch,...pair]);
const nightPoster=day=>poster(day,day===3?'Specials':'Night Specials 5-10',[
  ...(day===3?[offer(wing,wing,'5-10 PM')]:[offer('2 Burgers and 1 Order of Fries $14'),offer('Half Rack Ribs with Mac & Cheese & Coleslaw $18.75')]),
  ...pair.map(o=>offer(o.content.replace('w/','with').replace(' $',' — $'))),
]);
const contents=(f,day,service)=>f.slots(day,service).map(s=>s.content);

for (const caption of ['', 'Come join us!', 'Wednesday Specials']) test(`image with ${JSON.stringify(caption)} reaches vision without service caption`,async t=>{
  const f=harness(t,{caption,candidate:dayPoster(3)});await f.run();
  assert.equal(f.state.aiCalls,1);assert.deepEqual(contents(f,3,'lunch'),[lunch.content,'','','']);
  assert.deepEqual(contents(f,3,'all-day'),[...pair.map(o=>o.content),'','']);
});
for (const [day,date] of [[1,'2030-01-07'],[3,'2030-01-09'],[5,'2030-01-11']]) {
  for (const nightFirst of [false,true]) test(`day ${day}: ${nightFirst?'night before day':'day before night'} reconciles automatically with exactly one AI call per source`,async t=>{
    const f=harness(t,{now:date+'T23:00:00Z',caption:'Specials',candidate:nightFirst?nightPoster(day):dayPoster(day)});
    f.state.posts[0].created_time=date+'T14:00:00Z';f.state.posts[0].updated_time=date+'T14:00:00Z';
    await f.run();
    const expectedPair=day===3 && nightFirst ? nightPoster(day).offers.slice(1).map(o=>normalizeMenuCase(o.content)) : pair.map(o=>o.content);
    if (nightFirst) {if(day===3) assert.deepEqual(contents(f,day,'all-day'),[...expectedPair,'','']);else assert.ok(contents(f,day,'all-day').every(s=>s===''));assert.equal(contents(f,day,'nightly')[0],day===3?wingCanonical:'');}
    const established=contents(f,day,'all-day');
    f.state.posts.push({...f.state.posts[0],id:'p2',created_time:date+'T20:00:00Z',updated_time:date+'T20:00:00Z'});
    f.state.candidate=nightFirst?dayPoster(day):nightPoster(day);await f.run();
    assert.equal(f.state.aiCalls,2);assert.equal(contents(f,day,'lunch')[0],lunch.content);
    assert.deepEqual(contents(f,day,'all-day'),[...expectedPair,'','']);
    assert.deepEqual(contents(f,day,'nightly'),day===3?[wingCanonical,'','','']:['2 Burgers and 1 Order of Fries $14','Half Rack Ribs with Mac & Cheese & Coleslaw $18.75','','']);
    if (!nightFirst) assert.deepEqual(contents(f,day,'all-day'),established);
    const rev=f.sql("SELECT revision FROM special_collections WHERE id='auto-week'")[0].revision;
    await f.run();assert.equal(f.state.aiCalls,2);assert.equal(f.sql("SELECT revision FROM special_collections WHERE id='auto-week'")[0].revision,rev);
  });
}
test('normalization preserves prices and dish identity while handling punctuation, case, spacing and w/',()=>{
  assert.equal(offerKey(' Chicken Salad Sandwich w/ Cup of Chili or Coleslaw $7.25 '),offerKey('CHICKEN Salad Sandwich with Cup of Chili or Coleslaw — $ 7.25'));
  assert.equal(offerKey('Ribs $14.00'),offerKey('Ribs $14'));
  assert.notEqual(offerKey('Ribs $14'),offerKey('Ribs $14.01'));
  assert.notEqual(offerKey('Chicken Salad $7.25'),offerKey('Chicken Sandwich $7.25'));
});
test('night poster with changed repeat prices preserves All Day and publishes unrelated night offers',async t=>{
  const f=harness(t,{now:'2030-01-07T23:00:00Z',candidate:dayPoster(1)});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';await f.run();
  const before=contents(f,1,'all-day');f.state.posts.push({...f.state.posts[0],id:'night'});
  f.state.candidate=nightPoster(1);f.state.candidate.offers[2].content=f.state.candidate.offers[2].content.replace('10.25','10.50');await f.run();
  assert.deepEqual(contents(f,1,'all-day'),before);
  assert.deepEqual(contents(f,1,'nightly'),['2 Burgers and 1 Order of Fries $14','Half Rack Ribs with Mac & Cheese & Coleslaw $18.75','','']);
  assert.match(f.sql("SELECT detail FROM special_import_events WHERE event_type='review' ORDER BY id DESC")[0].detail,/Repeated All Day price conflict/);
});
// Facebook is the canonical source (docs/facebook-specials-source-of-truth.md): the
// post (14:00) replaces every previous value except a staff edit recorded after it.
const AFTER_POST='2030-01-09T14:30:00.000Z',BEFORE_POST='2030-01-09T13:30:00.000Z';
for(const [name,content,origin,lock,baseline,edited,expected] of [
  ['eligible blank','','legacy',0,null,null,wingCanonical],
  ['manual value','Manual','manual',0,null,null,wingCanonical],
  ['manual blank','','manual',0,null,null,wingCanonical],['locked blank','','automation',1,null,null,wingCanonical],
  ['legacy locked value','Old','automation',1,'Old',null,wingCanonical],['owned baseline','Old','automation',0,'Old',null,wingCanonical],
  ['missing baseline','Old','automation',0,null,null,wingCanonical],['manual edit','Corrected','automation',0,'Old',null,wingCanonical],
  ['manual clear','','automation',0,'Old',null,wingCanonical],['legacy value','Legacy','legacy',0,'Legacy',null,wingCanonical],
  ['legacy confirmed manual','Staff pick','manual',1,null,null,wingCanonical],
  ['staff edit before the post','Staff pick','manual',0,null,BEFORE_POST,wingCanonical],
  ['staff lock before the post','Staff pick','manual',1,null,BEFORE_POST,wingCanonical],
  ['staff edit after the post','Staff pick','manual',0,null,AFTER_POST,'Staff pick'],
  ['staff lock after the post','Staff pick','manual',1,null,AFTER_POST,'Staff pick'],
  ['staff clear after the post','','legacy',0,'Old',AFTER_POST,''],
]) test(`ownership: ${name}`,async t=>{
  const f=harness(t);f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=?,manual_edited_at=? WHERE group_id=? AND position=1',content,origin,lock,baseline,edited,f.slots()[0].group_id);
  await f.run();assert.equal(f.slots()[0].content,expected);
});
for(const [value,expectedLock] of [['Bartender correction',0],['',0]]) test(`admin save ${JSON.stringify(value)} wins`,async t=>{
  const f=harness(t);await f.run();const w=await store.readWeek(f.env,9000);w.collection.groups.find(g=>g.day_of_week===3&&g.service==='nightly').slots[0].content=value;
  await store.saveCollection(f.env,w.collection,{start:w.week_start_date,end:w.week_end_date});
  f.state.posts[0].updated_time='2030-01-09T14:30:00Z';await f.run();assert.equal(f.slots()[0].content,normalizeMenuCase(value));assert.equal(f.slots()[0].manual_locked,expectedLock);
});
test('concurrent unchanged claims extract once; changed source replaces only its previous evidence',async t=>{
  const f=harness(t,{candidate:dayPoster(3)});await Promise.all([f.run(),f.run()]);assert.equal(f.state.aiCalls,1);
  f.state.posts[0].updated_time='2030-01-09T14:30:00Z';f.state.candidate.offers[0].content='Pizza Bread & Drink $9.75';
  f.state.posts[0].message+=' corrected';
  await f.run();assert.equal(f.state.aiCalls,2);assert.equal(f.slots(3,'lunch')[0].content,'Pizza Bread & Drink $9.75');
});
test('parser 3 source claim cannot block parser 4 extraction',async t=>{
  const f=harness(t);f.sql("INSERT INTO special_imports(id,fb_post_id,fb_created_time,parser_version) VALUES('old','p1','2030-01-09T14:00:00Z',3)");
  await f.run();assert.equal(f.state.aiCalls,1);assert.equal(f.slots()[0].content,wingCanonical);
});
for(const mode of ['OFF','DRY_RUN','UNKNOWN']) test(`${mode} never writes specials or creates weeks`,async t=>{
  const f=harness(t,{mode,week:false});const before=f.sql('SELECT * FROM weekly_specials');await f.run();assert.deepEqual(f.sql('SELECT * FROM weekly_specials'),before);assert.equal(f.state.aiCalls,mode==='DRY_RUN'?1:0);
});
for(const failure of ['wrong day','conflicting weekdays','no image','malformed JSON','invalid image','two wings','conflicting service']) test(`${failure} fails closed`,async t=>{
  const f=harness(t);
  if(failure==='wrong day') f.state.candidate.day_of_week=4;
  if(failure==='conflicting weekdays') f.state.candidate.day_evidence='Wednesday Thursday';
  if(failure==='no image') delete f.state.posts[0].full_picture;
  if(failure==='malformed JSON') f.env.AI.run=async()=>({response:'bad'});
  if(failure==='invalid image') t.mock.method(globalThis,'fetch',async input=>String(input).includes('graph.facebook.com')?Response.json({data:f.state.posts}):new Response('bad',{headers:{'content-type':'image/jpeg'}}));
  if(failure==='two wings') f.state.candidate.offers.push(offer('Wing Night $5','Wing Night'));
  if(failure==='conflicting service') f.state.candidate.offers[0].service_time='Lunch Night';
  await f.run();assert.equal(f.slots()[0].content,'');
});
test('non-wing Wednesday poster publishes as the ordinary nightly special',async t=>{
  const f=harness(t);f.state.candidate=poster(3,'Night Specials',[offer('Dinner $14','Night')]);
  await f.run();assert.equal(f.slots()[0].content,'Dinner $14');
});
test('missing printed weekday uses verified same-day timestamp without discarding a matching numeric day',async t=>{
  const f=harness(t);f.state.candidate.day_evidence='';
  await f.run();assert.equal(f.slots()[0].content,wingCanonical);assert.equal(f.state.aiCalls,1);
});
test('Tuesday Mexican Night remains isolated, Thursday supports one night item, weekend keeps configured services',()=>{
  assert.deepEqual(reconcilePosters([poster(2,'Mexican Night',[offer('Tacos $5','Night')])],2),[]);
  assert.equal(reconcilePosters([poster(4,'Night Specials',[offer('Steak $15','5-10 PM')])],4)[0].items[0].content,'Steak $15');
  assert.deepEqual(reconcilePosters([poster(6,'Night Specials',[offer('Dinner $5','Night')])],6),[]);
  assert.equal(reconcilePosters([poster(6,'Lunch',[offer('Saturday Special $5','Lunch')])],6)[0].service,'lunch');
});
for(const condition of ['overlap','missing group','disabled group','duplicate group']) test(`${condition} fails closed`,async t=>{
  const f=harness(t);
  if(condition==='overlap') f.sql("INSERT INTO weekly_specials(id,week_start_date,week_end_date) VALUES(9001,'2030-01-08','2030-01-12')");
  if(condition==='missing group') f.sql("DELETE FROM special_groups WHERE collection_id='auto-week' AND day_of_week=3 AND service='nightly'");
  if(condition==='disabled group') f.sql("UPDATE special_groups SET enabled=0 WHERE collection_id='auto-week'");
  if(condition==='duplicate group') f.sql("INSERT INTO special_groups(id,collection_id,day_of_week,service,label) VALUES('extra','auto-week',3,'nightly','Extra')");
  const before=f.sql("SELECT * FROM special_slots WHERE group_id NOT LIKE 'ww-%' ORDER BY group_id,position");await f.run();assert.deepEqual(f.sql("SELECT * FROM special_slots WHERE group_id NOT LIKE 'ww-%' ORDER BY group_id,position"),before);
});
test('manual race invalidates the whole plan; transaction failure rolls back writes and audit',async t=>{
  const f=harness(t,{candidate:dayPoster(3)});const batch=f.env.DB.batch;
  f.env.DB.batch=async statements=>{if(statements[0].sql.startsWith('UPDATE special_collections')) f.sql("UPDATE special_slots SET content='Staff',origin='manual',manual_locked=1 WHERE group_id=? AND position=2",f.slots(3,'all-day')[0].group_id);return batch(statements)};
  await f.run();assert.equal(f.slots(3,'lunch')[0].content,'');assert.equal(f.slots(3,'all-day')[1].content,'Staff');
  f.env.DB.batch=statements=>batch(statements[0].sql.startsWith('UPDATE special_collections')?[...statements,{sql:'INSERT INTO missing_table VALUES(1)',args:[]}]:statements);
  await assert.rejects(()=>f.run());assert.equal(f.slots(3,'lunch')[0].content,'');assert.equal(f.sql("SELECT revision FROM special_collections WHERE id='auto-week'")[0].revision,0);
});
test('a malformed post invalidates the scan; valid posts are still restricted to today',async t=>{
  const f=harness(t);const p=f.state.posts[0];f.state.posts.push({...p,id:'y',created_time:'2030-01-09T05:59:59Z'},{...p,id:'future',created_time:'2030-01-10T06:00:00Z'},{...p,id:'bad',created_time:'bad'});
  await f.run();assert.equal(f.state.aiCalls,0);
  f.state.posts.pop();
  await f.run();assert.equal(f.state.aiCalls,1);assert.equal(f.state.calls[0].searchParams.get('since'),String(Date.parse('2030-01-09T06:00:00Z')/1000));assert.notEqual(f.state.calls[0].searchParams.get('limit'),'20');
});
for(const [hour,expected] of [['12:59:59',0],['13:00:00',1],['01:59:59',1],['02:00:00',0]]) test(`Chicago hour boundary ${hour}`,async t=>{
  const f=harness(t,{now:`2030-01-${hour.startsWith('0')?'10':'09'}T${hour}Z`});f.state.posts[0].created_time='2030-01-09T12:00:00Z';await f.run();assert.equal(f.state.aiCalls,expected);
});
test('slow AI crossing 8 PM saves evidence without publishing',async t=>{
  const f=harness(t,{now:'2030-01-10T01:59:59Z'});f.env.AI.run=async()=>{f.state.now=Date.parse('2030-01-10T02:00:00Z');return {response:JSON.stringify(f.state.candidate)}};
  await f.run();assert.equal(f.slots()[0].content,'');
});
test('Chicago date windows cover DST and year rollover',()=>{
  for(const [date,start,end] of [['2026-03-08T17:00:00Z','2026-03-08T06:00:00Z','2026-03-09T05:00:00Z'],['2026-11-01T18:00:00Z','2026-11-01T05:00:00Z','2026-11-02T06:00:00Z'],['2027-01-01T02:00:00Z','2026-12-31T06:00:00Z','2027-01-01T06:00:00Z']]) {
    const w=chicagoDayWindow(new Date(date));assert.equal(w.since,Date.parse(start)/1000);assert.equal(w.until,Date.parse(end)/1000);
  }
});
test('history cleanup removes only records beyond 30 days and cascades events',async t=>{
  const f=harness(t);await f.run();const before=f.slots();f.sql("INSERT INTO special_imports(id,fb_post_id,fb_created_time,fetched_at) VALUES('old','old','2020-01-01','2020-01-01')");f.sql("INSERT INTO special_import_events(import_id,event_type) VALUES('old','stage')");await pruneImportHistory(f.env,new Date(f.state.now));assert.equal(f.sql("SELECT * FROM special_imports WHERE id='old'").length,0);assert.deepEqual(f.slots(),before);
});
test('saved automation All Day pair resolves a later night poster without rewriting the pair',async t=>{
  const f=harness(t,{now:'2030-01-07T23:00:00Z',candidate:dayPoster(1)});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';await f.run();
  const before=f.slots(1,'all-day');
  f.state.posts=[{...f.state.posts[0],id:'night'}];f.state.candidate=nightPoster(1);await f.run();
  assert.deepEqual(f.slots(1,'all-day'),before);assert.equal(f.slots(1,'nightly')[0].content,'2 Burgers and 1 Order of Fries $14');
});
test('different Page claims cannot reuse the same post ID extraction',async t=>{
  const f=harness(t);await f.run();f.env.FB_PAGE_ID='other-page';await f.run();
  assert.equal(f.state.aiCalls,2);assert.equal(f.imports().length,2);
});
test('concurrent scans reserve the daily AI limit atomically',async t=>{
  const f=harness(t);f.env.SPECIALS_AI_DAILY_LIMIT='1';
  f.state.posts.push({...f.state.posts[0],id:'second'});
  await Promise.all([f.run(),f.run()]);assert.equal(f.state.aiCalls,1);
});
// ── New safe() behavior tests ───────────────────────────────────────────────
test('new safe(): blank slot with origin=legacy,manual_locked=0 is eligible',async t=>{
  const f=harness(t);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=? WHERE group_id=? AND position=1','','legacy',0,null,f.slots()[0].group_id);
  await f.run();assert.equal(f.slots()[0].content,wingCanonical);
});
test('new safe(): blank slot with origin=manual,manual_locked=1 is NOW eligible',async t=>{
  const f=harness(t);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=? WHERE group_id=? AND position=1','','manual',1,null,f.slots()[0].group_id);
  await f.run();assert.equal(f.slots()[0].content,wingCanonical);
});
test('a legacy staff lock with no edit time yields to post-migration evidence',async t=>{
  const f=harness(t);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=? WHERE group_id=? AND position=1','Staff special','manual',1,null,f.slots()[0].group_id);
  await f.run();assert.equal(f.slots()[0].content,wingCanonical);
});
test('new safe(): prior automation value unchanged with manual_locked=0 is eligible',async t=>{
  const f=harness(t);
  // Slot holds an old raw extraction; automation now proposes canonical form → eligible and updates
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=? WHERE group_id=? AND position=1',wing,'automation',0,wing,f.slots()[0].group_id);
  await f.run();assert.equal(f.slots()[0].content,wingCanonical);
});
test('new safe(): a staff lock on an automation value replaces only when its edit time is older than the post',async t=>{
  const f=harness(t);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=?,manual_edited_at=? WHERE group_id=? AND position=1',wing,'automation',1,wing,'2030-01-09T13:30:00.000Z',f.slots()[0].group_id);
  await f.run();assert.equal(f.slots()[0].content,wingCanonical);assert.equal(f.slots()[0].manual_locked,0);
  assert.equal(f.slots()[0].origin,'automation');
});
// These tests exercise ownership with explicit service evidence. The same
// unlabelled four-row poster is covered separately as an ambiguous hold.
const mondayServices=()=>poster(1,'Monday Specials',[
  offer('Offer A','Nightly','Nightly'),offer('Offer B','Nightly','Nightly'),
  offer('Offer C','All Day','All Day'),offer('Offer D','All Day','All Day')
]);
test('Monday verified service groups fill blank slots with manual_locked=1,origin=manual (new rule)',async t=>{
  const f=harness(t,{now:'2030-01-07T15:00:00Z',candidate:mondayServices()});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';
  // Set all Monday nightly slots to manual_locked=1,origin=manual blank (new week initial state)
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='all-day'")[0];
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=? WHERE group_id=?','manual','',nightGroup.id);
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=? WHERE group_id=?','manual','',allDayGroup.id);
  await f.run();
  assert.equal(f.slots(1,'nightly')[0].content,'Offer a');
  assert.equal(f.slots(1,'all-day')[0].content,'Offer C');
});
test('a staff correction after the post blocks write to that specific group while others fill',async t=>{
  const f=harness(t,{now:'2030-01-07T15:00:00Z',candidate:mondayServices()});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='all-day'")[0];
  // Nightly group has a staff entry (protected), all-day is blank but locked
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=?,manual_edited_at=? WHERE group_id=? AND position=1','manual','Staff pick','2030-01-07T14:30:00.000Z',nightGroup.id);
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=? WHERE group_id=?','manual','',allDayGroup.id);
  await f.run();
  // Nightly group blocked entirely (staff value in position 1)
  assert.equal(f.slots(1,'nightly')[0].content,'Staff pick');
  // All-day group fills (blank slots)
  assert.equal(f.slots(1,'all-day')[0].content,'Offer C');
});
test('newWeekFromDefaults creates blank slots as manual_locked=0',async t=>{
  const f=harness(t,{week:false});
  const defaults=await store.readCollection(f.env,'defaults');
  const newWeek=store.newWeekFromDefaults(defaults);
  for(const group of newWeek.groups) {
    for(const slot of group.slots) {
      if(!slot.content || !slot.content.trim()) {
        assert.equal(slot.manual_locked,0,`blank slot in group ${group.service} day ${group.day_of_week} should be manual_locked=0`);
      }
    }
  }
});
test('newWeekFromDefaults populated default slots have manual_locked=0',async t=>{
  const f=harness(t,{week:false});
  const defaults=await store.readCollection(f.env,'defaults');
  const newWeek=store.newWeekFromDefaults(defaults);
  for(const group of newWeek.groups) {
    for(const slot of group.slots) {
      if(slot.content && slot.content.trim()) {
        assert.equal(slot.manual_locked,0,`populated default slot in group ${group.service} day ${group.day_of_week} should be manual_locked=0`);
        assert.equal(slot.origin,'manual',`populated default slot should have origin='manual'`);
      }
    }
  }
});
// ── Arm 3: recurring-default precedence tests ──────────────────────────────────
test('arm 3: recurring default slot (origin=manual,manual_locked=0,non-empty) is eligible for automation',async t=>{
  // A populated default created by newWeekFromDefaults has origin='manual',manual_locked=0.
  // Arm 3 makes it eligible so Facebook evidence can replace it.
  const f=harness(t);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=? WHERE group_id=? AND position=1',
    'Chicken Salad Sandwich $7.25','manual',0,null,f.slots()[0].group_id);
  await f.run();
  assert.equal(f.slots()[0].content,wingCanonical);
});
test('arm 3: a confirmed manual entry is kept only against posts published before its edit',async t=>{
  // Staff saves record manual_edited_at. A post older than the edit never undoes it.
  const f=harness(t);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=?,last_auto_value=?,manual_edited_at=? WHERE group_id=? AND position=1',
    'Staff-entered special','manual',1,null,'2030-01-09T14:30:00.000Z',f.slots()[0].group_id);
  await f.run();
  assert.equal(f.slots()[0].content,'Staff-entered special');
  assert.equal(f.slots()[0].manual_locked,1);
  // A newer post replaces it. (This legacy-contract harness times a value by its oldest
  // current source, so the newer post stands alone; contract 2 is in nov12-source-of-truth.)
  f.state.posts=[{...f.state.posts[0],id:'p-newer',created_time:'2030-01-09T14:45:00Z',updated_time:'2030-01-09T14:45:00Z'}];
  await f.run();
  assert.equal(f.slots()[0].content,wingCanonical);
});
test('Monday four-offer heading without service evidence retains recurring defaults',async t=>{
  const f=harness(t,{now:'2030-01-07T15:00:00Z',candidate:poster(1,'Monday Night Specials',[offer('Offer A'),offer('Offer B'),offer('Offer C'),offer('Offer D')])});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='all-day'")[0];
  // Simulate recurring defaults: only positions 1-2 populated (positions 3-4 blank so the
  // "never leave orphan values" guard does not fire). origin='manual',manual_locked=0.
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position IN (1,2)','Default special','manual',0,nightGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position IN (1,2)','Default AD special','manual',0,allDayGroup.id);
  await f.run();
  assert.deepEqual(f.slots(1,'nightly').map(r=>r.content),['Default special','Default special','','']);
  assert.deepEqual(f.slots(1,'all-day').map(r=>r.content),['Default AD special','Default AD special','','']);
});
test('Friday four-offer heading without service evidence retains recurring defaults',async t=>{
  const f=harness(t,{now:'2030-01-11T15:00:00Z',candidate:poster(5,'Friday Night Specials',[offer('Fri A'),offer('Fri B'),offer('Fri C'),offer('Fri D')])});
  f.state.posts[0].created_time='2030-01-11T14:00:00Z';
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=5 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=5 AND service='all-day'")[0];
  // Simulate recurring defaults: only positions 1-2 populated (positions 3-4 blank so the
  // "never leave orphan values" guard does not fire). origin='manual',manual_locked=0.
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position IN (1,2)','Friday default nightly','manual',0,nightGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position IN (1,2)','Friday default all-day','manual',0,allDayGroup.id);
  await f.run();
  assert.deepEqual(f.slots(5,'nightly').map(r=>r.content),['Friday default nightly','Friday default nightly','','']);
  assert.deepEqual(f.slots(5,'all-day').map(r=>r.content),['Friday default all-day','Friday default all-day','','']);
});
test('an extra populated nightly slot holds an ambiguous replacement',async t=>{
  const f=harness(t,{now:'2030-01-09T15:00:00Z'});
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=3 AND service='nightly'")[0];
  // Position 1 has a confirmed manual entry (manual_locked=1, origin='manual', populated)
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1',
    'Confirmed manual entry','manual',1,nightGroup.id);
  // Position 2 has a recurring default (would normally be eligible under Arm 3)
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=2',
    'Recurring default value','manual',0,nightGroup.id);
  await f.run();
  // The extra slot exceeds this service's capacity, so the entire group is held.
  assert.equal(f.slots()[0].content,'Confirmed manual entry');
  assert.equal(f.slots()[1].content,'Recurring default value');
});
// ── Per-slot protection tests ─────────────────────────────────────────────
test('per-slot: Monday nightly pos-1 protected, pos-2 blank → pos-2 filled, pos-1 unchanged',async t=>{
  const f=harness(t,{now:'2030-01-07T15:00:00Z',candidate:mondayServices()});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='all-day'")[0];
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1','Staff pick','manual',1,nightGroup.id);
  f.sql("UPDATE special_slots SET manual_edited_at='2030-01-07T14:30:00.000Z' WHERE group_id=? AND position=1",nightGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=2','','legacy',0,nightGroup.id);
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=? WHERE group_id=?','manual','',allDayGroup.id);
  await f.run();
  assert.equal(f.slots(1,'nightly')[0].content,'Staff pick');
  assert.equal(f.slots(1,'nightly')[1].content,'Offer B');
  assert.equal(f.slots(1,'all-day')[0].content,'Offer C');
});
test('per-slot: Monday nightly pos-1 blank, pos-2 protected → pos-1 filled, pos-2 unchanged',async t=>{
  const f=harness(t,{now:'2030-01-07T15:00:00Z',candidate:mondayServices()});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='all-day'")[0];
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1','','legacy',0,nightGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=2','Staff B','manual',1,nightGroup.id);
  f.sql("UPDATE special_slots SET manual_edited_at='2030-01-07T14:30:00.000Z' WHERE group_id=? AND position=2",nightGroup.id);
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=? WHERE group_id=?','manual','',allDayGroup.id);
  await f.run();
  assert.equal(f.slots(1,'nightly')[0].content,'Offer a');
  assert.equal(f.slots(1,'nightly')[1].content,'Staff B');
  assert.equal(f.slots(1,'all-day')[0].content,'Offer C');
});
test('per-slot: both Monday nightly slots protected → nightly unchanged, all-day still fills',async t=>{
  const f=harness(t,{now:'2030-01-07T15:00:00Z',candidate:mondayServices()});
  f.state.posts[0].created_time='2030-01-07T14:00:00Z';
  const nightGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='nightly'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=1 AND service='all-day'")[0];
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1','Staff A','manual',1,nightGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=2','Staff B','manual',1,nightGroup.id);
  f.sql("UPDATE special_slots SET manual_edited_at='2030-01-07T14:30:00.000Z' WHERE group_id=? AND position IN (1,2)",nightGroup.id);
  f.sql('UPDATE special_slots SET manual_locked=1,origin=?,content=? WHERE group_id=?','manual','',allDayGroup.id);
  await f.run();
  assert.equal(f.slots(1,'nightly')[0].content,'Staff A');
  assert.equal(f.slots(1,'nightly')[1].content,'Staff B');
  assert.equal(f.slots(1,'all-day')[0].content,'Offer C');
});
test('per-slot: Thursday all-day pos-1 recurring default, pos-2 confirmed manual → pos-1 replaced, pos-2 unchanged',async t=>{
  const f=harness(t,{now:'2030-01-10T15:00:00Z',candidate:dayPoster(4)});
  f.state.posts[0].created_time='2030-01-10T14:00:00Z';
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=4 AND service='all-day'")[0];
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1','Default special','manual',0,allDayGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=2','Staff choice','manual',1,allDayGroup.id);
  f.sql("UPDATE special_slots SET manual_edited_at='2030-01-10T14:30:00.000Z' WHERE group_id=? AND position=2",allDayGroup.id);
  await f.run();
  assert.equal(f.slots(4,'all-day')[0].content,pair[0].content);
  assert.equal(f.slots(4,'all-day')[1].content,'Staff choice');
  assert.equal(f.slots(4,'lunch')[0].content,lunch.content);
});

test('today-only pagination processes more than twenty posts without following arbitrary next URLs',async t=>{
  const f=harness(t,{mode:'DRY_RUN'});const urls=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);urls.push(url);const offset=url.searchParams.has('after')?20:0;
    return Response.json({data:Array.from({length:offset?1:20},(_,i)=>({...f.state.posts[0],id:String(offset+i),full_picture:null})),
      ...(offset?{}:{paging:{next:'https://untrusted.example/',cursors:{after:'page2'}}})});
  });
  await f.run();assert.equal(f.imports().length,21);assert.equal(urls.length,2);
  assert.equal(urls[0].searchParams.get('since'),urls[1].searchParams.get('since'));assert.equal(urls[1].hostname,'graph.facebook.com');
});

// ── Saturday / Sunday weekend integration tests ─────────────────────────────
test('Saturday 3-offer Specials poster fills Saturday Special + All Day slots',async t=>{
  const satCandidate=poster(6,'Saturday Specials',[lunch,...pair]);
  const f=harness(t,{now:'2030-01-12T15:00:00Z',caption:'Saturday Specials',candidate:satCandidate});
  f.state.posts[0].created_time='2030-01-12T14:00:00Z';f.state.posts[0].updated_time='2030-01-12T14:00:00Z';
  await f.run();
  assert.equal(contents(f,6,'lunch')[0],lunch.content);
  assert.deepEqual(contents(f,6,'all-day'),[...pair.map(o=>o.content),'','']);
});
test('Sunday 3-offer Specials poster fills Sunday Special + All Day slots',async t=>{
  const sunCandidate=poster(0,'Sunday Specials',[lunch,...pair]);
  const f=harness(t,{now:'2030-01-13T15:00:00Z',caption:'Sunday Specials',candidate:sunCandidate});
  f.state.posts[0].created_time='2030-01-13T14:00:00Z';f.state.posts[0].updated_time='2030-01-13T14:00:00Z';
  await f.run();
  assert.equal(contents(f,0,'lunch')[0],lunch.content);
  assert.deepEqual(contents(f,0,'all-day'),[...pair.map(o=>o.content),'','']);
});

// ── Recurring defaults (origin='manual', manual_locked=0) on Saturday ────────
test('Saturday recurring defaults (origin=manual,manual_locked=0) can be replaced by Facebook evidence',async t=>{
  const satCandidate=poster(6,'Saturday Specials',[lunch,...pair]);
  const f=harness(t,{now:'2030-01-12T15:00:00Z',candidate:satCandidate});
  f.state.posts[0].created_time='2030-01-12T14:00:00Z';f.state.posts[0].updated_time='2030-01-12T14:00:00Z';
  const lunchGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=6 AND service='lunch'")[0];
  const allDayGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=6 AND service='all-day'")[0];
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1','Saturday Default Lunch','manual',0,lunchGroup.id);
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position IN (1,2)','Saturday Default AD','manual',0,allDayGroup.id);
  await f.run();
  assert.equal(contents(f,6,'lunch')[0],lunch.content);
  assert.equal(contents(f,6,'all-day')[0],pair[0].content);
});
test('Saturday staff corrections after the post remain; one before the post does not',async t=>{
  const satCandidate=poster(6,'Saturday Specials',[lunch,...pair]);
  const f=harness(t,{now:'2030-01-12T15:00:00Z',candidate:satCandidate});
  f.state.posts[0].created_time='2030-01-12T14:00:00Z';f.state.posts[0].updated_time='2030-01-12T14:00:00Z';
  const lunchGroup=f.sql("SELECT id FROM special_groups WHERE collection_id='auto-week' AND day_of_week=6 AND service='lunch'")[0];
  f.sql('UPDATE special_slots SET content=?,origin=?,manual_locked=? WHERE group_id=? AND position=1','Staff Saturday Lunch','manual',1,lunchGroup.id);
  f.sql("UPDATE special_slots SET manual_edited_at='2030-01-12T14:30:00.000Z' WHERE group_id=? AND position=1",lunchGroup.id);
  await f.run();
  assert.equal(contents(f,6,'lunch')[0],'Staff Saturday Lunch');
  f.sql("UPDATE special_slots SET manual_edited_at='2030-01-12T13:30:00.000Z' WHERE group_id=? AND position=1",lunchGroup.id);
  await f.run();
  assert.equal(contents(f,6,'lunch')[0],lunch.content);
});

// ── Retry logic integration tests ────────────────────────────────────────────
test('retry: first attempt malformed, second valid → aiCalls=2, slot filled',async t=>{
  const f=harness(t);
  let callCount=0;
  f.env.AI.run=async()=>{
    callCount++;f.state.aiCalls++;
    if(callCount===1) return {response:'not valid json at all'};
    return {response:JSON.stringify(f.state.candidate)};
  };
  await f.run();
  assert.equal(f.state.aiCalls,2);
  assert.equal(f.slots()[0].content,wingCanonical);
});
test('retry: both attempts malformed → aiCalls=2, slot empty',async t=>{
  const f=harness(t);
  f.env.AI.run=async()=>{f.state.aiCalls++;return {response:'still not json'};};
  await f.run();
  assert.equal(f.state.aiCalls,2);
  assert.equal(f.slots()[0].content,'');
});
test('retry: first valid → no retry (aiCalls=1)',async t=>{
  const f=harness(t);
  await f.run();
  assert.equal(f.state.aiCalls,1);
  assert.equal(f.slots()[0].content,wingCanonical);
});
test('retry: semantic rejection (wrong day) → no retry',async t=>{
  const f=harness(t);
  f.state.candidate=poster(4,'Thursday Specials',[offer(wing,'Wing Night','5-10 PM')]);
  await f.run();
  assert.equal(f.state.aiCalls,1);
  assert.equal(f.slots()[0].content,'');
});
