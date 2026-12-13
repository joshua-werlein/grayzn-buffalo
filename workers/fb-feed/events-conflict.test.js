import test from 'node:test';
import assert from 'node:assert/strict';
import {harness} from './test-fixture.js';
import {reconcileToday} from './guarded-auto.js';
import {reconcileEvents} from './event-store.js';
import {reconcileDelivery} from './delivery.js';

const today='2026-12-12';
const reason='Conflicting image verification; nothing published';
const poster=(...items)=>({
  day_of_week:6, day_evidence:'Saturday', poster_evidence:"TONIGHT'S BREWERS GAME SPECIAL",
  delivery:{status:'none',evidence:'',date_evidence:'',uncertainties:[]},
  offers:items.map(content=>({content,evidence:content,service_time:'',service_evidence:'',date_evidence:'',uncertainties:[]})),
});
const disputed=poster('Burger $19'), verified=poster('Burger $9','Chicken $10');
const retail={...poster('Buy $50 Gift Card Get $55'),day_evidence:'',day_of_week:-1,poster_evidence:'Gift Card Deal Today'};
const mixed={...disputed,offers:[{...disputed.offers[0],service_time:'Lunch',service_evidence:'Lunch'}]};
const cancellation={...poster(),poster_evidence:"TONIGHT'S BREWERS GAME SPECIAL CANCELLED"};

function setup(t,day=today) {
  const f=harness(t,{now:day+'T15:00:00Z',caption:''});
  Object.assign(f.env,{SPECIALS_EVIDENCE_VERSION:'2',SPECIALS_VERIFICATION_STRATEGY:'conditional',SPECIAL_EVENTS_MODE:'AUTO'});
  Object.assign(f.state.posts[0],{created_time:day+'T14:00:00Z',updated_time:day+'T14:00:00Z'});
  f.sql("UPDATE weekly_specials SET week_start_date='2026-12-07',week_end_date='2026-12-13' WHERE id=9000");
  const snapshot=()=>({
    events:f.sql('SELECT * FROM special_events ORDER BY id'),
    offers:f.sql('SELECT * FROM special_event_offers ORDER BY event_id,position'),
  });
  const seed=(id,post,raw,conflict=true)=>{
    const time=day+(id==='original'?'T13:00:00Z':'T14:00:00Z');
    f.sql(`INSERT INTO special_imports(id,fb_post_id,fb_created_time,fb_updated_time,image_r2_key,image_hash,
      parser_version,processing_status,validation_result,validation_reason,extracted_json,candidate_json)
      VALUES(?,?,?,?,?,?,19,?,?,?,?,?)`,id,post,time,time,'image/'+id,id,
      conflict?'failed':'staged',conflict?'rejected':'ok',conflict?reason:'poster evidence',
      typeof raw==='string'?raw:JSON.stringify(raw),conflict?null:JSON.stringify(raw));
  };
  return {...f,seed,snapshot,reconcile:(...sourceIds)=>reconcileEvents(f.env,{sourceIds,today:day})};
}

test('F10 conditional repair drops an offer and changes a price, the rejected reading cannot publish',async t=>{
  const f=setup(t);
  const readings=[poster('Burger $9','Chicken $10.'),disputed];
  f.env.AI.run=async()=>({response:JSON.stringify(readings.shift())});
  await f.run();
  const [row]=f.imports();
  assert.deepEqual([readings.length,row.processing_status,row.validation_result,row.validation_reason,row.candidate_json],
    [0,'failed','rejected',reason,null]);
  assert.deepEqual(JSON.parse(row.extracted_json),disputed);
  assert.deepEqual(f.snapshot(),{events:[],offers:[]});
  assert.equal(f.sql("SELECT count(*) n FROM special_slots WHERE group_id LIKE 'auto-%' AND content<>''")[0].n,0);
});

test('F11 agreeing readings publish the full verified event',async t=>{
  const f=setup(t);
  f.env.SPECIALS_VERIFICATION_STRATEGY='always';
  f.state.candidate=verified;
  await f.run();
  assert.equal(f.state.aiCalls,2);
  const {events,offers}=f.snapshot();
  assert.deepEqual(events.map(e=>e.status),['published']);
  assert.deepEqual(offers.map(o=>o.content),['Burger $9','Chicken $10']);
});

test('weekday delivery remains independent of event routing and disputed evidence remains ineligible',async t=>{
  const friday='2026-12-11', f=setup(t,friday);
  const weekday={day_of_week:5,day_evidence:'Friday'};
  const daily={...poster('Salad $8'),...weekday,poster_evidence:'Friday Daily Specials',
    delivery:{...verified.delivery,status:'available',evidence:'DELIVERY AVAILABLE 11-1:30'}};
  f.seed('delivery','daily',daily,false);
  f.seed('original','verified',{...verified,...weekday},false);
  const inspect=()=>reconcileDelivery(f.env,{sourceIds:f.imports().map(i=>i.id),observedAt:friday+'T15:00:00Z',inspectOnly:true});
  assert.equal((await f.reconcile('original','delivery')).changes,1);
  assert.equal((await inspect()).expectedActive,true);
  f.seed('conflict','cancel',{...cancellation,...weekday});
  assert.equal((await f.reconcile('conflict')).changes,0);
  assert.equal((await inspect()).status,'withheld');
});

for (const [name,raw,post] of [
  ['create',disputed],['retail review insert',retail],['mixed poster',mixed],
  ['same-post update',disputed,'game'],['newer repost',disputed,'repost'],
  ['cancel',cancellation,'cancel'],['withdraw regular',{...disputed,poster_evidence:'Daily Specials'},'game'],
  ['withdraw retail',{...retail,poster_evidence:'Gift Card Deal Every Saturday'},'game'],
  ['withdraw malformed','{','game'],
]) test('forced verification conflict cannot mutate events via '+name,async t=>{
  const f=setup(t);
  if(post) {
    f.seed('original','game',verified,false);
    assert.equal((await f.reconcile('original')).changes,1);
    assert.equal(f.snapshot().events[0].status,'published');
  }
  const before=f.snapshot();
  f.seed('conflict',post??'game',raw);
  for(let scan=0;scan<2;scan++) {
    const result=await f.reconcile('conflict');
    assert.deepEqual(f.snapshot(),before);
    assert.equal(result.changes,0);
  }
});

test('a conflicting event reread in a weekly shape cannot publish a daily lunch',async t=>{
  const f=setup(t);
  f.state.posts[0].message='Saturday Specials';
  const readings=[poster('Burger $9','Chicken $10.'),{
    type:'weekly-lunch',poster_evidence:'Saturday Lunch Specials',service_time:'11-1:30',date_range:null,
    entries:[{day_of_week:6,content:'Burger $19',evidence:'Burger $19',uncertainties:[]}],
  }];
  f.env.AI.run=async()=>({response:JSON.stringify(readings.shift())});
  await f.run();
  const [row]=f.imports();
  assert.deepEqual([readings.length,row.processing_status,row.validation_result,row.validation_reason,row.candidate_json],
    [0,'failed','rejected',reason,null]);
  assert.deepEqual(f.snapshot(),{events:[],offers:[]});
  assert.equal(f.slots(6,'lunch')[0].content,'');
});

test('a rejected one-day lunch cannot publish through the unpriced V2 recovery either',async t=>{
  const f=setup(t);
  f.seed('disputed','event',{type:'weekly-lunch',poster_evidence:'Saturday Lunch Specials',service_time:'11-1:30',
    date_range:null,entries:[{day_of_week:6,content:'Burger',evidence:'Burger',uncertainties:[]}]});
  const result=await reconcileToday(f.env,{sourceIds:['disputed'],today,weekday:6});
  assert.equal(f.slots(6,'lunch')[0].content,'');
  assert.equal(result.rejectedSources[0].reason,reason);
});

test('a rejected full weekly schedule cannot suppress independently verified daily lunch',async t=>{
  const monday='2026-12-07',f=setup(t,monday);
  const daily={...poster('Burger $10'),day_of_week:1,day_evidence:'Monday',poster_evidence:'Monday Lunch Specials'};
  daily.offers[0].service_time=daily.offers[0].service_evidence='Lunch';
  f.seed('daily','monday',daily,false);
  f.seed('conflict','weekly',{type:'weekly-lunch',poster_evidence:'Weekly Lunch Specials',service_time:'11-1:30',
    date_range:'12/7-12/11',entries:[1,2,3,4,5].map(day_of_week=>({day_of_week,content:'Salad $12',evidence:'Salad $12',uncertainties:[]}))});
  await reconcileToday(f.env,{sourceIds:['daily','conflict'],today:monday,weekday:1});
  assert.equal(f.slots(1,'lunch')[0].content,'Burger $10');
});
