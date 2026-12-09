// December 7, 2026 regressions (Monday). Preserved evidence:
// C:/Users/Jwerl/dev/.archives/development-audits/grayzn-facebook-2026-12-07/evidence
// - 583672228384067_1794819922185884 (6:43 AM): WEEKLY LUNCH SPECIALS (11-1:30),
//   five unpriced weekday rows, footer "ALL SPECIALS COME WITH A DRINK." and
//   "DELIVERY AVAILABLE 11-1:30." Held for all five weekdays (7:00 AM alert).
// - 583672228384067_1794820458852497 (6:44 AM): MONDAY SPECIALS, three priced
//   offers, "DELIVERY AVAILABLE 11-1:30". Delivery stayed hidden all day.
// - 583672228384067_1793994688935074 (Dec 6) and _1794981982169678 (Dec 7):
//   byte-identical reposts (SHA-256 9d301d05…) of the December 3 kitchen
//   notice "closing at 4 PM on Monday, December 7th".
// AI responses are mocked; these cover validation, reconciliation and display.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {mealOnlyRejection} from './delivery.js';
import {readHoursRows,withdrawHoursSource} from './temporary-hours-store.js';
import {runHoursPipeline} from './temporary-hours.js';
import {hoursPresentation,TEMPORARY_UNAVAILABLE} from '../../src/lib/temporary-hours.js';

// ── Delivery: which rejected sources may stop withholding delivery ─────────────
const weeklyRaw = {type:'weekly-lunch',poster_evidence:'WEEKLY LUNCH SPECIALS (11-1:30) ALL SPECIALS COME WITH A DRINK. DELIVERY AVAILABLE 11-1:30.',
  date_range:'',service_time:'11-1:30',entries:[{day_of_week:1,content:'2 Topping Pizza Bread and a Drink',evidence:'MONDAY - 2 TOPPING PIZZA BREAD',uncertainties:[]}]};
const rejected = {processing_status:'failed',validation_result:'rejected',image_r2_key:'special-imports/x.jpg',review_status:'pending',caption:'',
  validation_reason:'No verified weekly meals: [{"day":1,"reason":"Weekly meal facts differ from original evidence"}]'};
const mexicanRaw = {type:'mexican-night',poster_evidence:'MEXICAN NIGHT',schedule:'Tuesdays 5-10 PM',
  groups:[{label:'Entrees',items:[{title:'Burrito $9.00',description:'Beef',evidence:'Burrito $9.00 Chicken',uncertainties:[]}]}]};
const mexicanRejected = {...rejected,review_status:'accepted',validation_reason:'Mexican Night item facts differ from original evidence: "Burrito $9.00"'};

test('December 7: a weekly poster rejected only for its meals is neutral for delivery', () => {
  assert.equal(mealOnlyRejection(rejected,weeklyRaw),true);
  assert.equal(mealOnlyRejection(mexicanRejected,mexicanRaw),true);
});

test('December 7: every ambiguous or delivery-related rejection keeps the fail-closed veto', () => {
  const cases = {
    'not finished':[{...rejected,processing_status:'processing'},weeklyRaw],
    'not rejected':[{...rejected,validation_result:'ok'},weeklyRaw],
    'no image':[{...rejected,image_r2_key:null},weeklyRaw],
    'staff dismissed':[{...rejected,review_status:'dismissed'},weeklyRaw],
    'staff edited':[{...rejected,review_status:'edited'},weeklyRaw],
    'unparseable reading':[rejected,undefined],
    'daily-shaped reading':[rejected,{day_of_week:1,poster_evidence:'MONDAY SPECIALS',offers:[]}],
    'delivery field':[rejected,{...weeklyRaw,delivery:{status:'none',evidence:'',date_evidence:'',uncertainties:[]}}],
    'printed cancellation':[rejected,{...weeklyRaw,poster_evidence:'WEEKLY LUNCH SPECIALS NO DELIVERY THIS WEEK'}],
    'cancellation in a row':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],evidence:'MONDAY - PIZZA BREAD (DELIVERY CANCELLED)'}]}],
    'uncertain delivery':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],uncertainties:['delivery hours unreadable']}]}],
    'restricted delivery':[rejected,{...weeklyRaw,poster_evidence:'DELIVERY ONLY MONDAY'}],
    'caption cancellation':[{...rejected,caption:'No delivery today, sorry!'},weeklyRaw],
    // Independent review P1: positive evidence is required, not a denylist miss.
    'no stored reason':[{...rejected,validation_reason:''},weeklyRaw],
    'malformed shape reason':[{...rejected,validation_reason:'Missing weekly evidence entries'},weeklyRaw],
    'unknown row reason':[{...rejected,validation_reason:'No verified weekly meals: [{"day":1,"reason":"Invalid offer evidence"}]'},weeklyRaw],
    'reason misses a row':[rejected,{...weeklyRaw,entries:[...weeklyRaw.entries,{...weeklyRaw.entries[0],day_of_week:2}]}],
    'reason not JSON':[{...rejected,validation_reason:'No verified weekly meals: ['},weeklyRaw],
    'empty entries':[rejected,{...weeklyRaw,entries:[]}],
    'missing entries':[rejected,{...weeklyRaw,entries:undefined}],
    'entry without evidence':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],evidence:''}]}],
    'malformed uncertainties':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],uncertainties:'none'}]}],
    'blurry delivery note':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],uncertainties:['Delivery text is blurry']}]}],
    'unexplained AI note':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],uncertainties:['Footer partly cut off']}]}],
    'delivery in a row':[rejected,{...weeklyRaw,entries:[{...weeklyRaw.entries[0],evidence:'MONDAY - PIZZA BREAD (DELIVERY 11-1)'}]}],
    'qualified delivery footer':[rejected,{...weeklyRaw,poster_evidence:'WEEKLY LUNCH SPECIALS. LIMITED DELIVERY AVAILABLE'}],
    'questioned delivery footer':[rejected,{...weeklyRaw,poster_evidence:'WEEKLY LUNCH SPECIALS. DELIVERY AVAILABLE?'}],
    'hybrid groups':[rejected,{...weeklyRaw,groups:[]}],
    'Mexican without items':[mexicanRejected,{...mexicanRaw,groups:[]}],
    'Mexican uncertain item':[{...mexicanRejected,validation_reason:'Uncertain Mexican Night item: "Burrito $9.00"'},mexicanRaw],
  };
  for (const [name,[source,raw]] of Object.entries(cases)) assert.equal(mealOnlyRejection(source,raw),false,name);
});

// ── Temporary hours: duplicate closure announcements ─────────────────────────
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
    try {const results=statements.map(s=>s.run());sqlite.exec('COMMIT');return results;}
    catch(error) {sqlite.exec('ROLLBACK');throw error;}
  }};
  return {db,sqlite};
}
const NOTICE='OUR KITCHEN WILL BE CLOSING AT 4 PM ON MONDAY, DECEMBER 7TH FOR OUR EMPLOYEE CHRISTMAS PARTY.';

test('December 7: three closure reposts read once per image and resolve to one kitchen notice', async t => {
  const {db,sqlite}=fixture(t);
  let now=Date.parse('2026-12-07T15:30:00Z'), calls=0;
  t.mock.method(Date,'now',()=>now);
  const env={DB:db,TEMPORARY_HOURS_MODE:'ON',FB_PAGE_ID:'583672228384067',FB_SYSTEM_TOKEN:'test',
    AI:{run:async()=>{calls++;return {response:JSON.stringify({operating_hours:[NOTICE],uncertainties:[]})};}}};
  const post=(id,created,byte)=>({id:'583672228384067_'+id,created_time:created,full_picture:'https://scontent.fbcdn.net/'+id+'.jpg',byte});
  // December 3 original (its own encoding), then the byte-identical December 6 and 7 reposts.
  const posts=[post('1790484622619414','2026-12-03T23:18:50Z',3),post('1793994688935074','2026-12-06T19:51:57Z',9),post('1794981982169678','2026-12-07T15:15:26Z',9)];
  const deps={fetchPosts:async()=>posts,
    readImage:async (_env,raw)=>({bytes:Uint8Array.of(7,raw.byte).buffer,format:{contentType:'image/jpeg'}}),
    encodeImage:async bytes=>Buffer.from(bytes).toString('base64')};
  await runHoursPipeline(env,deps,{now});
  await runHoursPipeline(env,deps,{now:now+60000});
  assert.equal(calls,2,'one reading per distinct image; the identical reposts share it');
  const notices=sqlite.prepare("SELECT state,scope,action,closes_ms,expires_ms FROM temporary_hours WHERE kind='notice' AND service_date='2026-12-07'").all();
  assert.equal(notices.length,3,'one record per source');
  assert.ok(notices.every(n=>n.state==='active' && n.scope==='kitchen' && n.action==='early-close'
    && n.closes_ms===Date.parse('2026-12-07T22:00:00Z') && n.expires_ms===Date.parse('2026-12-08T08:00:00Z')),'no conflicting schedule or scope');
  const site=hoursPresentation((await readHoursRows(db,now)).results,new Date(now));
  assert.deepEqual(site.banners,['Mon, Dec 7 · Kitchen closes at 4 PM']);
  // Deleting the newest repost leaves the independently sourced equivalent notice.
  await withdrawHoursSource(db,'583672228384067_1794981982169678',now+120000,now+120000);
  const after=hoursPresentation((await readHoursRows(db,now+180000)).results,new Date(now+180000));
  assert.deepEqual(after.banners,['Mon, Dec 7 · Kitchen closes at 4 PM']);
  // After 4 PM the evening service is unavailable; lunch is not.
  const evening=new Date('2026-12-07T23:30:00Z');
  const late=hoursPresentation((await readHoursRows(db,+evening)).results,evening);
  assert.equal(late.food('2026-12-07',{service:'nightly'}),TEMPORARY_UNAVAILABLE);
  assert.equal(late.food('2026-12-07',{service:'all-day'}),TEMPORARY_UNAVAILABLE);
  assert.equal(late.food('2026-12-07',{label:'Happy Hour',service:'custom',service_time:'5–6:30 PM'}),'','bar service is unaffected');
});
