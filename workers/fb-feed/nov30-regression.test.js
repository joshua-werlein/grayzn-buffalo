import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {harness} from './test-fixture.js';
import {reconcilePosterEvidence} from './reconcile.js';
import {normalizeEvidenceOffer,analyzeDailyEvidence,sameOffer,sameMealIdentity} from './evidence.js';
import {reconcileToday,reconcileWeeklyLunch} from './guarded-auto.js';
import {dailyPublicationObservation} from './alert-policy.js';
import {beginAlertScan,finishAlertScan,dispatchVerifiedAlerts} from './alert-runtime.js';
const evidence=JSON.parse(readFileSync(new URL('../../tests/fixtures/nov30-facebook-posters.json',import.meta.url),'utf8'));
const [weekly,daily]=evidence[0].results;
const raw=JSON.parse(daily.extracted_json);
const corrected=()=>{const p=structuredClone(raw);p.offers[0].evidence=p.offers[0].evidence.replace(' FROM 11-1:30',' 11-1:30');return analyzeDailyEvidence(p);};
const ids=[weekly.id,daily.id];
async function setup(t,{control=false,delayedBound=false}={}) {
  const f=harness(t,{now:'2026-11-30T16:00:00Z'});
  f.env.SPECIALS_EVIDENCE_VERSION='2';f.env.SPECIALS_ALERT_MODE='OBSERVE';
  f.sql("UPDATE weekly_specials SET week_start_date='2026-11-30',week_end_date='2026-12-06',updated_at='2026-11-30 15:25:48' WHERE id=9000");
  for(const row of [weekly,daily]) {
    const copy={...row};if(control&&row===daily)copy.candidate_json=JSON.stringify(corrected());
    f.sql(`INSERT INTO special_imports(${Object.keys(copy).join(',')}) VALUES(${Object.keys(copy).map(()=>'?').join(',')})`,...Object.values(copy));
  }
  f.sql("INSERT INTO special_import_events(import_id,event_type,detail,occurred_at) VALUES(?,'review','GUARDED_WEEKLY_LUNCH: no date range; 5 slot(s)','2026-11-30 15:25:48')",weekly.id);
  f.sql("UPDATE special_slots SET content=?,last_auto_value=?,origin='automation' WHERE group_id=? AND position=1",JSON.parse(weekly.candidate_json).entries[0].content,JSON.parse(weekly.candidate_json).entries[0].content,f.slots(1,'lunch')[0].group_id);
  if(delayedBound) f.sql("UPDATE weekly_specials SET updated_at='2026-11-30 15:40:00' WHERE id=9000");
  const reconcile=inspectOnly=>reconcileToday(f.env,{sourceIds:ids,today:'2026-11-30',weekday:1,inspectOnly});
  return {...f,reconcile};
}
test('actual stored offer: attached FROM window validates unchanged meal and price',()=>{
  assert.equal(normalizeEvidenceOffer(raw.offers[0]).content,raw.offers[0].content);
  const o={...raw.offers[0],evidence:raw.offers[0].evidence.replace(' FROM 11-1:30',' 11-1:30')};
  assert.equal(normalizeEvidenceOffer(o).content,raw.offers[0].content);
  assert.throws(()=>normalizeEvidenceOffer({...o,content:o.content.replace('9.75','9.76')}),/Conflicting offer price/);
  assert.throws(()=>normalizeEvidenceOffer({...o,content:o.content.replace('Chicken','Turkey')}),/Meal facts differ/);
  assert.throws(()=>normalizeEvidenceOffer({...o,evidence:o.evidence.replace('DRINK','DRINK FROM')}),/Meal facts differ/);
});
test('actual evidence publishes both all-day slots and replaces weekly lunch with its daily price',async t=>{
  const f=await setup(t);const r=await f.reconcile(false);
  assert.equal(r.written,true);assert.deepEqual(r.blocked,[]);
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
  assert.deepEqual(f.slots(1,'all-day').slice(0,2).map(s=>s.content),['Club On Rye Bread with Side Salad, Chili or Coleslaw $10.25','Grilled Ham and Cheese with a Cup of Chili or Coleslaw $7.25']);
  assert.equal(Object.keys(JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value).times).length,3);
});
test('actual evidence retains the stored 10:06 staff correction and suppresses its historical alert',async t=>{
  const f=await setup(t);await f.reconcile(false);
  f.sql("UPDATE special_slots SET content=?,origin='manual',manual_edited_at='2026-11-30T16:06:22.222Z' WHERE group_id=? AND position=1",evidence[2].results[0].content,f.slots(1,'lunch')[0].group_id);
  f.state.now=Date.parse('2026-11-30T16:30:00Z');
  assert.equal(dailyPublicationObservation(await f.reconcile(true)).state,'attention');
  const db=new DatabaseSync(f.path);
  for(const migration of ['0022_delivery_automation.sql','0023_facebook_alert_incidents.sql','0024_facebook_alert_evidence.sql']) db.exec(readFileSync('migrations/'+migration,'utf8'));
  db.close();
  seedLegacyAlert(f);
  const scan=await beginAlertScan(f.env,'2026-11-30');await finishAlertScan(f.env,scan,ids);
  assert.equal(f.sql("SELECT evaluation_state FROM facebook_alert_scans")[0].evaluation_state,'complete');
  assert.equal(f.sql("SELECT state FROM facebook_alert_incidents WHERE scope='daily'")[0].state,'suppressed');
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(corrected()),daily.id);
  f.state.now+=1000;
  const controlScan=await beginAlertScan(f.env,'2026-11-30');await finishAlertScan(f.env,controlScan,ids);
  assert.equal(f.sql("SELECT state FROM facebook_alert_incidents WHERE scope='daily'")[0].state,'suppressed');
  assert.equal(f.slots(1,'lunch')[0].content,evidence[2].results[0].content);
});
test('control: corrected service phrase publishes lunch despite unrelated all-day audit, and weekly replay retains daily price',async t=>{
  const f=await setup(t);await f.reconcile(false);
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(corrected()),daily.id);
  const r=await f.reconcile(false);assert.equal(r.written,false);assert.deepEqual(r.blocked??[],[]);
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
  await reconcileWeeklyLunch(f.env,'2026-11-30',{sourceIds:ids});
  await reconcileWeeklyLunch(f.env,'2026-11-30',{sourceIds:ids});
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
});
test('legacy guard: delayed weekly bound plus unrelated all-day audit retains daily lunch eligibility',async t=>{
  const f=await setup(t,{delayedBound:true});
  const hold=structuredClone(raw);hold.offers[0].uncertainties=['Portion is unclear'];
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(hold)),daily.id);
  await f.reconcile(false);
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(corrected()),daily.id);
  const r=await f.reconcile(true);assert.equal(r.requiresWrite,true);assert.deepEqual(r.blocked,[]);
  assert.equal(f.slots(1,'lunch')[0].content,'Chicken Strips and French Fries and a Drink');
  f.sql("DELETE FROM special_import_events WHERE detail LIKE 'GUARDED_AUTO: %'");
  assert.equal((await f.reconcile(true)).requiresWrite,true);
  await f.reconcile(false);assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
});
test('control: validated older daily evidence preserves the actual newer staff correction',async t=>{
  const f=await setup(t,{control:true});
  f.sql("UPDATE special_slots SET content=?,origin='manual',manual_edited_at='2026-11-30T16:06:22.222Z' WHERE group_id=? AND position=1",evidence[2].results[0].content,f.slots(1,'lunch')[0].group_id);
  const r=await f.reconcile(true);assert.match(r.blocked.find(b=>b.service==='lunch').reason,/Staff edit|staff edit/);
  assert.equal(f.slots(1,'lunch')[0].content,evidence[2].results[0].content);
});

// Actual immutable evening extraction and targeted controls. These reproduce
// known failures; TODO cases express desired behavior before a runtime fix.
const eveningEvidence=JSON.parse(readFileSync(new URL('../../tests/fixtures/nov30-facebook-posters.json',import.meta.url),'utf8'));
const evening=eveningEvidence[0].results[2];
const eveningRaw=JSON.parse(evening.extracted_json);
const allIds=[...ids,evening.id];
const insertSource=(f,row)=>f.sql(`INSERT INTO special_imports(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`,...Object.values(row));
async function eveningSetup(t,{morningControl=false,repeatControl=false}={}) {
  const f=await setup(t);await f.reconcile(false);
  f.state.now=Date.parse('2026-11-30T22:06:00Z');
  for(const slot of eveningEvidence[2].results.filter(s=>s.position<=2)) {
    const group=f.slots(1,slot.service)[0]?.group_id;if(!group)continue;
    f.sql('UPDATE special_slots SET content=?,price=?,section_link=?,origin=?,manual_locked=?,last_auto_value=?,manual_edited_at=? WHERE group_id=? AND position=?',slot.content,slot.price,slot.section_link,slot.origin,slot.manual_locked,slot.last_auto_value,slot.manual_edited_at,group,slot.position);
  }
  if(morningControl)f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(corrected()),daily.id);
  const row={...evening};
  if(repeatControl) {
    // Diagnostic ONLY: exactly agreeing readings prove the independent layout
    // issue. No production evidence is repaired or semantically broadened.
    const p=structuredClone(eveningRaw);
    p.offers[2]={...raw.offers[1]};p.offers[3]={...raw.offers[2]};
    row.candidate_json=JSON.stringify(analyzeDailyEvidence(p));
  }
  insertSource(f,row);
  return {...f,reconcileEvening:(inspectOnly=true,sourceIds=allIds)=>reconcileToday(f.env,{sourceIds,today:'2026-11-30',weekday:1,inspectOnly})};
}
const nightlyTexts=f=>f.slots(1,'nightly').slice(0,2).map(s=>s.content);
const oldNightly=eveningEvidence[2].results.filter(s=>s.service==='nightly'&&s.position<=2).map(s=>s.content);
function installAlertSchema(f) {
  const db=new DatabaseSync(f.path);
  try {for(const migration of ['0022_delivery_automation.sql','0023_facebook_alert_incidents.sql','0024_facebook_alert_evidence.sql'])db.exec(readFileSync('migrations/'+migration,'utf8'));}
  finally {db.close();}
}
test('November 30 evening: actual extraction preserves $14 and $18.75; only service resolution is outstanding',()=>{
  const analyzed=analyzeDailyEvidence(eveningRaw);
  assert.equal(normalizeEvidenceOffer(eveningRaw.offers[0]).content,'2 BURGERS WITH AN ORDER OF FRIES $14');
  assert.equal(normalizeEvidenceOffer(eveningRaw.offers[1]).content,'HALF RACK RIBS WITH MAC AND CHEESE AND COLESLAW $18.75');
  assert.equal(analyzed.issues.length,4);
  assert.ok(analyzed.issues.every(i=>i.reason==='Service not established by evidence'));
});
test('November 30 evening: repeat matcher rejects actual Bread/article differences but accepts presentation-only changes',()=>{
  assert.equal(sameOffer(raw.offers[1].content,eveningRaw.offers[2].content),false);
  assert.equal(sameOffer(raw.offers[2].content,eveningRaw.offers[3].content),false);
  assert.equal(sameOffer(raw.offers[2].content,raw.offers[2].content.toUpperCase().replace('AND','&')),true);
  assert.equal(sameOffer(raw.offers[1].content,raw.offers[1].content.replace('10.25','10.26')),false);
  assert.equal(sameOffer(raw.offers[1].content,raw.offers[1].content.replace(' or ',' and ')),false);
});
test('November 30 evening: full three-source replay publishes nightly prices and retains only the intentional staff hold',async t=>{
  const f=await eveningSetup(t),before=f.slots(1,'lunch')[0];
  const r=await f.reconcileEvening();
  assert.equal(r.requiresWrite,true);assert.equal(r.blocked.length,1);
  assert.equal(r.blocked.filter(b=>b.service==='unknown').length,0);
  assert.ok(r.blocked.some(b=>b.service==='lunch'&&/staff edit/i.test(b.reason)));
  assert.ok(!r.blocked.some(b=>b.service==='all-day'));
  await f.reconcileEvening(false);assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
  assert.deepEqual(f.slots(1,'lunch')[0],before);
  const times=JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value).times;
  assert.equal(Object.keys(times).filter(k=>k.includes('nightly')).length,2);
});
test('November 30 evening: morning normalization and repeat classification independently preserve valid nightly proposals',async t=>{
  const f=await eveningSetup(t,{morningControl:true});
  const r=await f.reconcileEvening();
  assert.equal(r.blocked.filter(b=>b.service==='unknown').length,0);
  assert.equal(r.requiresWrite,true);
  assert.ok(r.blocked.some(b=>b.service==='lunch'&&/staff edit/i.test(b.reason)));
});
test('November 30 evening: omitting morning sources still recognizes the actual known All Day pair',async t=>{
  const f=await eveningSetup(t);
  const r=await f.reconcileEvening(true,[evening.id]);
  assert.equal(r.blocked.filter(b=>b.service==='unknown').length,0);
  assert.equal(r.requiresWrite,true);assert.deepEqual(nightlyTexts(f),oldNightly);
});
test('November 30 evening control: exactly agreeing repeat readings publish nightly prices despite unresolved morning lunch',async t=>{
  const f=await eveningSetup(t,{repeatControl:true});
  const hold=structuredClone(raw);hold.offers[0].uncertainties=['Portion is unclear'];
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(hold)),daily.id);
  const lunchBefore=f.slots(1,'lunch')[0],allDayBefore=f.slots(1,'all-day');
  const r=await f.reconcileEvening(false);
  assert.equal(r.written,true);assert.ok(r.blocked.some(b=>b.service==='lunch'));
  assert.deepEqual(nightlyTexts(f),['2 Burgers with an Order of Fries $14','Half Rack Ribs with Mac and Cheese and Coleslaw $18.75']);
  assert.deepEqual(f.slots(1,'lunch')[0],lunchBefore);
  assert.deepEqual(f.slots(1,'all-day'),allDayBefore);
  await reconcileWeeklyLunch(f.env,'2026-11-30',{sourceIds:allIds});
  await f.reconcileEvening(false);
  assert.deepEqual(f.slots(1,'lunch')[0],lunchBefore);
  assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
  assert.equal(f.slots(1,'nightly').filter(s=>s.content).length,2);
});
test('November 30 evening: already-sent morning incident cannot absorb a distinct evening failure',async t=>{
  const f=await eveningSetup(t);installAlertSchema(f);
  uncertainEvening(f);await f.reconcileEvening(false);
  const incident={...eveningEvidence[4].results.find(r=>r.scope==='daily')};
  incident.observed_ms=Math.min(incident.observed_ms,f.state.now-1);
  f.sql(`INSERT INTO facebook_alert_incidents(${Object.keys(incident).join(',')}) VALUES(${Object.keys(incident).map(()=>'?').join(',')})`,...Object.values(incident));
  f.env.SPECIALS_ALERT_MODE='MOCK';const sent=[];
  const scan=await beginAlertScan(f.env,'2026-11-30');await finishAlertScan(f.env,scan,allIds,{send:async m=>sent.push(m)});
  assert.equal(f.sql('SELECT evaluation_state FROM facebook_alert_scans')[0].evaluation_state,'complete');
  const rows=f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily'");
  assert.equal(rows.length,2);assert.equal(rows.find(r=>r.incident_key===incident.incident_key).sent_ms,incident.sent_ms);
  const next=rows.find(r=>r.incident_key!==incident.incident_key);assert.equal(next.state,'attention');assert.equal(next.sent_ms,null);
  assert.equal(rows.find(r=>r.incident_key===incident.incident_key).attempts,1);
  f.state.now+=31*60000;
  await dispatchVerifiedAlerts(f.env,{send:async m=>sent.push(m)});
  assert.equal(sent.filter(m=>m.incidentKey===next.incident_key).length,1);
  assert.equal(f.sql("SELECT attempts FROM facebook_alert_incidents WHERE incident_key=?",incident.incident_key)[0].attempts,1);
});
test('desired November 30 evening: actual evidence publishes both nightly prices while preserving All Day and staff lunch',async t=>{
  const f=await eveningSetup(t),lunchBefore=f.slots(1,'lunch')[0],allDayBefore=f.slots(1,'all-day');
  await f.reconcileEvening(false);
  assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
  assert.deepEqual(f.slots(1,'all-day'),allDayBefore);assert.deepEqual(f.slots(1,'lunch')[0],lunchBefore);
});


test('desired November 30 evening: a distinct evening failure gets its own unsent incident after morning dispatch',async t=>{
  const f=await eveningSetup(t);installAlertSchema(f);
  uncertainEvening(f);await f.reconcileEvening(false);
  const incident={...eveningEvidence[4].results.find(r=>r.scope==='daily')};
  incident.observed_ms=Math.min(incident.observed_ms,f.state.now-1);
  f.sql(`INSERT INTO facebook_alert_incidents(${Object.keys(incident).join(',')}) VALUES(${Object.keys(incident).map(()=>'?').join(',')})`,...Object.values(incident));
  const scan=await beginAlertScan(f.env,'2026-11-30');await finishAlertScan(f.env,scan,allIds);
  const rows=f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily'");
  assert.ok(rows.some(r=>r.incident_key!==incident.incident_key&&r.sent_ms===null&&r.state==='attention'));
  assert.equal(rows.find(r=>r.incident_key===incident.incident_key).sent_ms,incident.sent_ms);
});

test('November 30: attached service window preserves the exact original meal and price',()=>{
  assert.equal(normalizeEvidenceOffer(raw.offers[0]).content,raw.offers[0].content);
  for(const phrase of ['11-1:30','FROM 11-1:30','from: 11 – 1:30','Served from 11-1:30','Available 11-1:30','FROM 11-130']) {
    const o={...raw.offers[0],evidence:raw.offers[0].evidence.replace('FROM 11-1:30',phrase)};
    assert.equal(normalizeEvidenceOffer(o).content,raw.offers[0].content);
  }
  for(const [before,after] of [['9.75','9.76'],['Chicken','Turkey'],['French Fries','Beer Fries'],['a Drink','2 Drinks']])
    assert.throws(()=>normalizeEvidenceOffer({...raw.offers[0],content:raw.offers[0].content.replace(before,after)}));
  assert.throws(()=>normalizeEvidenceOffer({...raw.offers[0],evidence:raw.offers[0].evidence.replace('DRINK','DRINK FROM')}),/Meal facts/);
  const range={content:'Chicken Strips $9.75',evidence:'1-2 Piece Chicken Strips $9.75',service_time:''};
  assert.throws(()=>normalizeEvidenceOffer(range),/Meal facts/);
});
test('November 30: original daily evidence upgrades weekly lunch and carries every price into slot provenance',async t=>{
  const f=await setup(t),r=await f.reconcile(false);
  assert.equal(r.written,true);assert.deepEqual(r.blocked,[]);
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
  assert.deepEqual(f.slots(1,'all-day').slice(0,2).map(s=>s.content),['Club On Rye Bread with Side Salad, Chili or Coleslaw $10.25','Grilled Ham and Cheese with a Cup of Chili or Coleslaw $7.25']);
  const times=JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value).times;
  assert.equal(Object.keys(times).length,3);assert.equal(times[f.slots(1,'lunch')[0].group_id+':1'].time,Date.parse(daily.fb_created_time));
  for(let i=0;i<2;i++){await reconcileWeeklyLunch(f.env,'2026-11-30',{sourceIds:ids});await f.reconcile(false);}
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
  assert.equal(f.imports().find(s=>s.id===daily.id).extracted_json,daily.extracted_json);
});
test('November 30: delayed weekly save and unrelated publications cannot remove daily lunch eligibility',async t=>{
  const f=await setup(t,{delayedBound:true});
  const hold=structuredClone(raw);hold.offers[0].uncertainties=['Portion is unclear'];
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(hold)),daily.id);
  await f.reconcile(false);assert.equal(f.slots(1,'lunch')[0].content,'Chicken Strips and French Fries and a Drink');
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',daily.candidate_json,daily.id);
  const r=await f.reconcile(false);assert.equal(r.written,true);assert.deepEqual(r.blocked,[]);
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
});
test('November 30: unknown legacy provenance is an actionable hold, not false resolution',async t=>{
  const f=await setup(t,{delayedBound:true});
  f.sql("UPDATE special_slots SET content='Unknown prior offer $12',last_auto_value='Unknown prior offer $12' WHERE group_id=? AND position=1",f.slots(1,'lunch')[0].group_id);
  const r=await f.reconcile(true);
  assert.ok(r.blocked.some(b=>b.reason==='Existing publication provenance is unresolved'));
  assert.equal(dailyPublicationObservation(r).state,'attention');
});
test('November 30: bounded cross-poster identity does not weaken original-evidence validation',()=>{
  assert.equal(sameMealIdentity(raw.offers[1].content,eveningRaw.offers[2].content),true);
  assert.equal(sameMealIdentity(raw.offers[2].content,eveningRaw.offers[3].content),true);
  assert.equal(sameOffer(raw.offers[1].content,eveningRaw.offers[2].content),false);
  for(const [before,after] of [['10.25','10.26'],['Rye Bread','Wheat Bread'],['Side Salad','French Fries'],[' or ',' and ']])
    assert.equal(sameMealIdentity(raw.offers[1].content,raw.offers[1].content.replace(before,after)),false);
  assert.equal(sameMealIdentity('Ham with a Cup of Chili $7.25','Ham with 2 Cups of Chili $7.25'),false);
  assert.throws(()=>normalizeEvidenceOffer({...raw.offers[1],content:eveningRaw.offers[2].content}),/Meal facts/);
});
test('November 30: actual evening evidence publishes both nightly prices and preserves All Day text and provenance',async t=>{
  const f=await eveningSetup(t),lunchBefore=f.slots(1,'lunch')[0],allDayBefore=f.slots(1,'all-day');
  const timesBefore=JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value).times;
  const r=await f.reconcileEvening(false);assert.equal(r.written,true);
  assert.deepEqual(nightlyTexts(f),['2 Burgers with an Order of Fries $14','Half Rack Ribs with Mac and Cheese and Coleslaw $18.75']);
  assert.deepEqual(f.slots(1,'lunch')[0],lunchBefore);assert.deepEqual(f.slots(1,'all-day'),allDayBefore);
  assert.equal(f.slots(1,'nightly').filter(s=>s.content).length,2);
  const times=JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value).times;
  for(const slot of allDayBefore)assert.deepEqual(times[slot.group_id+':'+slot.position],timesBefore[slot.group_id+':'+slot.position]);
  for(let i=0;i<2;i++){await reconcileWeeklyLunch(f.env,'2026-11-30',{sourceIds:allIds});await f.reconcileEvening(false);}
  assert.deepEqual(f.slots(1,'lunch')[0],lunchBefore);assert.deepEqual(f.slots(1,'all-day'),allDayBefore);
});
test('November 30: genuine unresolved lunch cannot block independently verified nightly offers',async t=>{
  const f=await eveningSetup(t),p=structuredClone(raw);p.offers[0].uncertainties=['Portion is unclear'];
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(p)),daily.id);
  const r=await f.reconcileEvening(false);assert.ok(r.blocked.some(b=>b.service==='lunch'));
  assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
});
test('November 30: uncertain trailing repeat holds only its affected service, not verified Nightly prefix',async t=>{
  const f=await eveningSetup(t),p=structuredClone(eveningRaw);
  p.offers[2].content=p.offers[2].content.replace('SIDE SALAD','FRENCH FRIES');p.offers[2].evidence=p.offers[2].evidence.replace('SIDE SALAD','FRENCH FRIES');
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(p)),evening.id);
  const r=await f.reconcileEvening(false);assert.ok(r.blocked.some(b=>b.service==='unknown'));
  assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
});
test('November 30: a trailing competing Nightly dish prevents unsafe positional inference',async t=>{
  const f=await eveningSetup(t),p=structuredClone(eveningRaw);
  p.offers[2]={...p.offers[0],content:p.offers[0].content.replace('$14','$15'),evidence:p.offers[0].evidence.replace('$14','$15')};
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(p)),evening.id);
  const r=await f.reconcileEvening(true);assert.equal(r.requiresWrite,false);assert.ok(r.blocked.some(b=>b.service==='unknown'));
});
test('November 30: actual evening-only scan recognizes established All Day identities',async t=>{
  const f=await eveningSetup(t);await f.reconcileEvening(false,[evening.id]);
  assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
});
test('November 30: reordered and unnumbered equivalent repeats do not become Nightly offers',async t=>{
  const f=await eveningSetup(t),p=structuredClone(eveningRaw);
  p.offers=[p.offers[3],p.offers[0],p.offers[2],p.offers[1]].map(o=>({...o,evidence:o.evidence.replace(/^\d\) /,'')}));
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(p)),evening.id);
  await f.reconcileEvening(false);assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
  assert.equal(f.slots(1,'nightly').filter(s=>s.content).length,2);
});
function seedLegacyAlert(f) {
  const incident={...eveningEvidence[4].results.find(r=>r.scope==='daily')};
  incident.observed_ms=Math.min(incident.observed_ms,f.state.now-1);
  f.sql(`INSERT INTO facebook_alert_incidents(${Object.keys(incident).join(',')}) VALUES(${Object.keys(incident).map(()=>'?').join(',')})`,...Object.values(incident));return incident;
}
function uncertainEvening(f) {
  const p=structuredClone(eveningRaw);p.offers[1].uncertainties=['Rib portion is unclear'];
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(p)),evening.id);
}
async function observe(f,sourceIds=allIds,sent=[]) {
  const scan=await beginAlertScan(f.env,'2026-11-30');await finishAlertScan(f.env,scan,sourceIds,{send:async m=>sent.push(m)});
  assert.equal(f.sql('SELECT evaluation_state FROM facebook_alert_scans')[0].evaluation_state,'complete');return sent;
}
test('November 30: recovery and newer staff correction suppress the historical sent morning incident without changing history',async t=>{
  const f=await eveningSetup(t);await f.reconcileEvening(false);installAlertSchema(f);const old=seedLegacyAlert(f);
  await observe(f);const row=f.sql("SELECT * FROM facebook_alert_incidents WHERE incident_key=?",old.incident_key)[0];
  assert.ok(['resolved','suppressed'].includes(row.state));assert.equal(row.sent_ms,old.sent_ms);assert.equal(row.attempts,old.attempts);
  assert.equal(f.slots(1,'lunch')[0].manual_edited_at,'2026-11-30T16:06:22.222Z');
});
test('November 30: a distinct evening failure has its own grace, fenced dispatch and stable deduplication after morning send',async t=>{
  const f=await eveningSetup(t);uncertainEvening(f);await f.reconcileEvening(false);installAlertSchema(f);const old=seedLegacyAlert(f);
  f.env.SPECIALS_ALERT_MODE='MOCK';const sent=[];await observe(f,allIds,sent);
  const eveningRow=()=>f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily' AND incident_key<>? AND state='attention'",old.incident_key)[0];
  const first=eveningRow();assert.ok(first);assert.equal(first.sent_ms,null);assert.equal(sent.length,0);
  f.state.now+=10*60000;await observe(f,[...allIds].reverse(),sent);assert.equal(eveningRow().incident_key,first.incident_key);assert.equal(eveningRow().due_ms,first.due_ms);
  f.state.now=first.due_ms+1;await observe(f,allIds,sent);
  assert.equal(sent.filter(m=>m.incidentKey===first.incident_key).length,1);
  await dispatchVerifiedAlerts(f.env,{send:async m=>sent.push(m)});assert.equal(sent.filter(m=>m.incidentKey===first.incident_key).length,1);
  assert.equal(f.sql('SELECT sent_ms FROM facebook_alert_incidents WHERE incident_key=?',old.incident_key)[0].sent_ms,old.sent_ms);
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',evening.candidate_json,evening.id);await f.reconcileEvening(false);f.state.now++;await observe(f,allIds,sent);
  assert.equal(f.sql('SELECT state FROM facebook_alert_incidents WHERE incident_key=?',first.incident_key)[0].state,'suppressed');
});
test('November 30: recovery before grace suppresses the new evening email',async t=>{
  const f=await eveningSetup(t);uncertainEvening(f);await f.reconcileEvening(false);installAlertSchema(f);seedLegacyAlert(f);
  f.env.SPECIALS_ALERT_MODE='MOCK';const sent=[];await observe(f,allIds,sent);
  f.state.now+=5*60000;f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',evening.candidate_json,evening.id);
  await f.reconcileEvening(false);await observe(f,allIds,sent);f.state.now+=31*60000;await dispatchVerifiedAlerts(f.env,{send:async m=>sent.push(m)});
  assert.equal(sent.filter(m=>m.incidentKey.includes(':daily:')).length,0);
  assert.equal(f.sql("SELECT count(*) n FROM facebook_alert_incidents WHERE scope='daily' AND state='attention'")[0].n,0);
});



const DAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
for(const day of [0,1,2,3,4,5,6])test(`service layout audit: day ${day} retains supported capacities and equivalent All Day repeats`,()=>{
  const date=['2026-12-06','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05'][day];
  const p=structuredClone(eveningRaw);p.day_of_week=day;p.day_evidence=DAYS[day];p.poster_evidence=DAYS[day]+' NIGHT SPECIALS';
  if(day===3||day===4){p.offers.splice(1,1);p.offers[0].service_time='5-10';p.offers[0].service_evidence='5-10';}
  const result=reconcilePosterEvidence([analyzeDailyEvidence(p)],day,raw.offers.slice(1),{today:date,verifiedSameDaySources:new Set([0])});
  const nightly=result.targets.find(t=>t.service==='nightly');
  if([0,2,6].includes(day))assert.equal(nightly,undefined);
  else {assert.equal(nightly.items.length,[1,5].includes(day)?2:1);assert.ok(nightly.items.every(o=>!/(?:Club|Ham)/i.test(o.content)));}
});
test('verified caption can supply missing service context, while model fields and untrusted captions cannot',()=>{
  const p=structuredClone(eveningRaw);p.poster_evidence='SPECIALS';
  const options={today:'2026-11-30',verifiedSameDaySources:new Set([0]),sourceCaptions:[evening.caption]};
  assert.equal(reconcilePosterEvidence([analyzeDailyEvidence(p)],1,raw.offers.slice(1),options).targets.find(t=>t.service==='nightly').items.length,2);
  const spoof={...analyzeDailyEvidence(p),verifiedCaptionService:'nightly',verifiedCaptionHeading:'Monday Night'};
  assert.equal(reconcilePosterEvidence([spoof],1,raw.offers.slice(1),{today:'2026-11-30',sourceCaptions:[evening.caption]}).targets.find(t=>t.service==='nightly'),undefined);
});
test('service normalization retains piece, size and quantity ranges as meal facts',()=>{
  for(const unit of ['Piece','Pieces','oz','inch','People','Chicken']) {
    const o={content:`1-2 ${unit} Chicken $9.75`,evidence:`1-2 ${unit} Chicken $9.75`,service_time:''};
    assert.equal(normalizeEvidenceOffer(o).content,o.content);
    assert.throws(()=>normalizeEvidenceOffer({...o,content:'Chicken $9.75'}),/Meal facts/);
  }
});
test('Special Events audit: a later independent held promotion receives a new alert after an earlier send',async t=>{
  const f=await eveningSetup(t);installAlertSchema(f);f.env.SPECIAL_EVENTS_MODE='AUTO';f.env.SPECIALS_ALERT_MODE='MOCK';
  const add=(id,source)=>f.sql("INSERT INTO special_events(id,title,event_date,status,origin,date_basis,source_post_id,source_import_id,review_reason) VALUES(?,?,'2026-11-30','review','automation','printed-weekday',?,?,'Withheld: Missing meal price')",id,'Promotion '+id,source.fb_post_id,source.id);
  add('evt:first',evening);const sent=[];await observe(f,allIds,sent);f.state.now+=31*60000;await observe(f,allIds,sent);
  assert.equal(sent.filter(m=>m.code==='special_event_held').length,1);
  const next={...evening,id:evening.id+'_event2',fb_post_id:'583672228384067_1786992766301999',fb_created_time:new Date(f.state.now).toISOString(),fb_updated_time:new Date(f.state.now).toISOString()};
  insertSource(f,next);add('evt:second',next);f.state.now++;await observe(f,[...allIds,next.id],sent);
  assert.equal(sent.filter(m=>m.code==='special_event_held').length,1);
  assert.equal(f.sql("SELECT count(*) n FROM facebook_alert_incidents WHERE scope='event' AND state='attention' AND sent_ms IS NULL")[0].n,1);
  f.state.now+=31*60000;await observe(f,[...allIds,next.id],sent);await observe(f,[...allIds,next.id],sent);
  assert.equal(sent.filter(m=>m.code==='special_event_held').length,2);
});
test('Mexican Night audit: a later source failure cannot inherit an earlier sent incident',async t=>{
  const f=harness(t,{now:'2026-11-10T21:30:00Z'});installAlertSchema(f);
  f.env.SPECIALS_EVIDENCE_VERSION='2';f.env.SPECIALS_ALERT_MODE='MOCK';
  f.sql("UPDATE weekly_specials SET week_start_date='2026-11-09',week_end_date='2026-11-15' WHERE id=9000");
  const source={...evening,id:evening.id+'_mex1',fb_post_id:'583672228384067_1763389068662303',fb_created_time:'2026-11-10T21:29:15Z',fb_updated_time:'2026-11-10T21:29:15Z',caption:'Mexican Night 5-10pm',target_kind:'section',target_collection_id:'mexican-night',processing_status:'failed',validation_result:'rejected',validation_reason:'Uncertain Mexican Night item',candidate_json:null,extracted_json:'{}',failure_kind:'permanent'};
  insertSource(f,source);const sent=[];
  const evaluate=async ids=>{const scan=await beginAlertScan(f.env,'2026-11-10');await finishAlertScan(f.env,scan,ids,{send:async m=>sent.push(m)});assert.equal(f.sql("SELECT evaluation_state FROM facebook_alert_scans WHERE day='2026-11-10'")[0].evaluation_state,'complete');};
  await evaluate([source.id]);f.state.now+=31*60000;await evaluate([source.id]);assert.equal(sent.filter(m=>m.code==='mexican_night_failed').length,1);
  const next={...source,id:source.id+'_new',fb_post_id:'583672228384067_1763389068662399',fb_created_time:new Date(f.state.now).toISOString(),fb_updated_time:new Date(f.state.now).toISOString()};
  insertSource(f,next);f.state.now++;await evaluate([source.id,next.id]);assert.equal(sent.filter(m=>m.code==='mexican_night_failed').length,1);
  f.state.now+=31*60000;await evaluate([source.id,next.id]);await evaluate([source.id,next.id]);assert.equal(sent.filter(m=>m.code==='mexican_night_failed').length,2);
});


test('newer verified evening evidence replaces a different earlier staff All Day correction',async t=>{
  const f=await eveningSetup(t),slot=f.slots(1,'all-day')[0];
  f.sql("UPDATE special_slots SET content='Staff replacement $12',origin='manual',manual_edited_at='2026-11-30T21:00:00Z' WHERE group_id=? AND position=1",slot.group_id);
  await f.reconcileEvening(false);assert.equal(f.slots(1,'all-day')[0].content,'Club On Rye with Side Salad, Chili or Coleslaw $10.25');
  assert.equal(f.slots(1,'all-day')[0].origin,'automation');
});
test('an unchanged evening poster cannot undo a later staff All Day correction',async t=>{
  const f=await eveningSetup(t),slot=f.slots(1,'all-day')[0];
  f.sql("UPDATE special_slots SET content='Staff replacement $12',origin='manual',manual_edited_at='2026-11-30T22:00:00Z' WHERE group_id=? AND position=1",slot.group_id);
  const r=await f.reconcileEvening(false);assert.equal(f.slots(1,'all-day')[0].content,'Staff replacement $12');
  assert.ok(r.blocked.some(b=>b.service==='all-day'&&/staff edit/i.test(b.reason)));
  assert.match(nightlyTexts(f)[0],/\$14$/);
});
test('delivery audit: independent later availability evidence cannot inherit a previous sent failure',async t=>{
  const f=await setup(t);await f.reconcile(false);installAlertSchema(f);f.env.SPECIALS_ALERT_MODE='MOCK';
  f.state.now=Date.parse('2026-11-30T17:05:00Z');const sent=[];await observe(f,ids,sent);
  f.state.now+=31*60000;await observe(f,ids,sent);assert.equal(sent.filter(m=>m.code==='delivery_failed').length,1);
  const next={...daily,id:daily.id+'_delivery2',fb_post_id:'583672228384067_1786682199666399',fb_created_time:new Date(f.state.now).toISOString(),fb_updated_time:new Date(f.state.now).toISOString()};
  insertSource(f,next);f.state.now++;await observe(f,[...ids,next.id],sent);assert.equal(sent.filter(m=>m.code==='delivery_failed').length,1);
  f.state.now+=31*60000;await observe(f,[...ids,next.id],sent);await observe(f,[...ids,next.id],sent);
  assert.equal(sent.filter(m=>m.code==='delivery_failed').length,2);
});



test('November 30 actual 4:31 PM staff recovery remains intact and suppresses publication failure without erasing sent history',async t=>{
  const f=await eveningSetup(t);f.state.now=Date.parse('2026-11-30T22:40:00Z');
  for(const [position,content] of [[1,'2 Burgers and 1 Order of French Fries $14'],[2,'Half Rack Ribs with Mac N Cheese & Coleslaw $18.75']])
    f.sql("UPDATE special_slots SET content=?,origin='manual',manual_edited_at='2026-11-30T22:31:51.348Z' WHERE group_id=? AND position=?",content,f.slots(1,'nightly')[0].group_id,position);
  const before=f.slots(1,'nightly'),lunch=f.slots(1,'lunch')[0];
  const result=await f.reconcileEvening(false);
  assert.equal(result.written,false); // No menu content needs replacement.
  assert.equal(result.publicationStatus,'staff_correction_retained');
  assert.ok(result.blocked.every(b=>/staff edit/i.test(b.reason)));
  assert.deepEqual(f.slots(1,'nightly'),before);assert.deepEqual(f.slots(1,'lunch')[0],lunch);
  installAlertSchema(f);const prior=seedLegacyAlert(f);await observe(f);
  const row=f.sql('SELECT * FROM facebook_alert_incidents WHERE incident_key=?',prior.incident_key)[0];
  assert.equal(row.state,'suppressed');assert.equal(row.sent_ms,prior.sent_ms);
  assert.equal(f.sql("SELECT count(*) n FROM facebook_alert_incidents WHERE scope='daily' AND state='attention'")[0].n,0);
});



test('retained failed contract-2 evidence recovers under current validation without re-extraction or import mutation',async t=>{
  const f=await setup(t);
  f.sql("UPDATE special_imports SET processing_status='failed',validation_result='rejected',validation_reason='Meal facts differ from original evidence',candidate_json=NULL WHERE id=?",daily.id);
  const before=f.imports().find(s=>s.id===daily.id);
  const result=await f.reconcile(false);assert.equal(result.written,true);assert.deepEqual(result.rejectedSources,[]);
  assert.equal(f.slots(1,'lunch')[0].content,raw.offers[0].content);
  assert.deepEqual(f.imports().find(s=>s.id===daily.id),before);assert.equal(f.state.aiCalls,0);
});

test('retained failed contract-2 evidence with a genuine meal mismatch still holds',async t=>{
  const f=await setup(t),p=structuredClone(raw);p.offers[0].content=p.offers[0].content.replace('Chicken','Turkey');
  f.sql("UPDATE special_imports SET processing_status='failed',validation_result='rejected',validation_reason='Meal facts differ from original evidence',extracted_json=?,candidate_json=NULL WHERE id=?",JSON.stringify(p),daily.id);
  const result=await f.reconcile(true);assert.equal(result.requiresWrite,false);assert.ok(result.rejectedSources.length||result.blocked.length);
  assert.equal(f.slots(1,'lunch')[0].content,'Chicken Strips and French Fries and a Drink');assert.equal(f.state.aiCalls,0);
});

test('retained failed weekly/daily hybrid cannot masquerade as a repaired daily reading',async t=>{
  const f=await setup(t),p={...raw,type:'weekly-lunch',poster_evidence:'WEEKLY LUNCH SPECIALS'};
  f.sql("UPDATE special_imports SET processing_status='failed',validation_result='rejected',validation_reason='Weekly lunch evidence requires weekday entries, not daily offers',extracted_json=?,candidate_json=NULL WHERE id=?",JSON.stringify(p),daily.id);
  const result=await f.reconcile(true);assert.ok(result.rejectedSources.length);assert.equal(result.requiresWrite,false);
});

test('independent terminal daily imports retain identities when unrelated sources arrive',async t=>{
  const f=await setup(t);await f.reconcile(false);installAlertSchema(f);f.env.SPECIALS_ALERT_MODE='MOCK';
  const failed={...daily,id:daily.id+'_failed1',fb_post_id:'583672228384067_1786682199666401',caption:'Monday Lunch Specials',target_kind:'week',target_day:1,target_service:'lunch',processing_status:'failed',validation_result:'rejected',candidate_json:null,extracted_json:null,validation_reason:'Workers AI extraction failed',failure_kind:'permanent'};
  insertSource(f,failed);const sourceIds=[...ids,failed.id],sent=[];await observe(f,sourceIds,sent);
  const active=()=>f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily' AND state='attention'");
  assert.equal(active().length,1);const first=active()[0];
  f.sql("UPDATE special_imports SET validation_reason='Workers AI extraction failed: different provider wording' WHERE id=?",failed.id);
  f.state.now++;await observe(f,sourceIds,sent);
  assert.equal(active()[0].incident_key,first.incident_key);assert.equal(active()[0].due_ms,first.due_ms);
  const other={...failed,id:failed.id+'_night',fb_post_id:'583672228384067_1786682199666402',caption:'Monday Night Specials',target_service:'nightly'};
  insertSource(f,other);f.state.now++;await observe(f,[...sourceIds,other.id],sent);
  assert.equal(active().length,2);assert.ok(active().some(r=>r.incident_key===first.incident_key&&r.due_ms===first.due_ms));
  f.state.now+=31*60000;await observe(f,[...sourceIds,other.id],sent);await observe(f,[...sourceIds,other.id],sent);
  assert.equal(sent.filter(m=>m.incidentKey.includes(':daily:')).length,2);
});


test('comment-only Facebook version changes retain an unresolved failure identity and grace',async t=>{
  const f=await eveningSetup(t);uncertainEvening(f);await f.reconcileEvening(false);installAlertSchema(f);seedLegacyAlert(f);
  await observe(f);const first=f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily' AND state='attention'")[0];
  const old=f.imports().find(s=>s.id===evening.id),comment={...old,id:old.id+'_comment',fb_updated_time:new Date(f.state.now+60000).toISOString()};
  insertSource(f,comment);f.state.now+=60001;await observe(f,[...ids,comment.id]);
  const rows=f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily' AND state='attention'");
  assert.equal(rows.length,1);assert.equal(rows[0].incident_key,first.incident_key);assert.equal(rows[0].due_ms,first.due_ms);
});

test('an actually edited morning post cannot inherit its pre-edit legacy sent incident',async t=>{
  const f=await setup(t);await f.reconcile(false);installAlertSchema(f);seedLegacyAlert(f);
  f.state.now=Date.parse('2026-11-30T22:40:00Z');const p=structuredClone(raw);p.offers[0].uncertainties=['Portion is unclear'];
  const edited={...daily,id:daily.id+'_edited',fb_updated_time:'2026-11-30T22:39:00Z',image_hash:'genuinely-edited-image',candidate_json:JSON.stringify(analyzeDailyEvidence(p))};
  insertSource(f,edited);await observe(f,[weekly.id,edited.id]);
  const rows=f.sql("SELECT * FROM facebook_alert_incidents WHERE scope='daily' AND state='attention'");
  assert.equal(rows.length,1);assert.notEqual(rows[0].incident_key,'2026-11-30:daily:publication_blocked');assert.equal(rows[0].sent_ms,null);
});

test('image alerts deduplicate comment updates but identify a genuinely edited image as a later failure',async t=>{
  const f=await setup(t);installAlertSchema(f);f.env.SPECIALS_ALERT_MODE='MOCK';f.state.now=Date.parse('2026-11-30T22:06:00Z');
  const first={...evening,id:evening.id+'_unknown',fb_post_id:'583672228384067_1786992766301444',caption:'Community photo',processing_status:'failed',validation_result:'rejected',validation_reason:'Workers AI extraction failed: mock provider failure',candidate_json:null,extracted_json:null,failure_kind:'permanent'};
  insertSource(f,first);const sent=[];await observe(f,[first.id],sent);f.state.now+=31*60000;await observe(f,[first.id],sent);
  const images=()=>sent.filter(m=>m.code==='automation_failed');assert.equal(images().length,1);
  const comment={...first,id:first.id+'_comment',fb_updated_time:new Date(f.state.now+60000).toISOString()};
  insertSource(f,comment);f.state.now+=60001;await observe(f,[comment.id],sent);assert.equal(images().length,1);
  const edited={...comment,id:first.id+'_edited',image_hash:'changed-image-bytes',fb_updated_time:new Date(f.state.now+60000).toISOString()};
  insertSource(f,edited);f.state.now+=60001;await observe(f,[edited.id],sent);assert.equal(images().length,1);
  f.state.now+=31*60000;await observe(f,[edited.id],sent);await observe(f,[edited.id],sent);assert.equal(images().length,2);
});


test('an invalid repeat reading cannot hide contradictory original Nightly meal evidence',async t=>{
  const f=await eveningSetup(t),p=structuredClone(eveningRaw);
  p.offers[2].evidence=p.offers[0].evidence.replace('$14','$15');
  f.sql('UPDATE special_imports SET candidate_json=? WHERE id=?',JSON.stringify(analyzeDailyEvidence(p)),evening.id);
  const result=await f.reconcileEvening(true);
  assert.equal(result.requiresWrite,false);assert.ok(result.blocked.some(b=>b.service==='unknown'));
  assert.deepEqual(nightlyTexts(f),oldNightly);
});

test('a later uncertain Lunch with the same dish identity cannot block verified Nightly offers',async t=>{
  const f=await eveningSetup(t),p=structuredClone(raw);
  p.offers[0]={...p.offers[0],content:'2 Burgers with an Order of Fries $13',evidence:'2 BURGERS WITH AN ORDER OF FRIES $13 FROM 11-1:30',uncertainties:['Portion unclear']};
  const later={...daily,id:daily.id+'_lateLunch',fb_post_id:'583672228384067_1786992766301555',fb_created_time:'2026-11-30T22:05:00Z',fb_updated_time:'2026-11-30T22:05:00Z',candidate_json:JSON.stringify(analyzeDailyEvidence(p))};
  insertSource(f,later);
  const result=await f.reconcileEvening(false,[...allIds,later.id]);
  assert.ok(result.blocked.some(b=>b.service==='lunch'));assert.ok(!result.blocked.some(b=>b.service==='nightly'));
  assert.match(nightlyTexts(f)[0],/\$14$/);assert.match(nightlyTexts(f)[1],/\$18\.75$/);
});

test('equivalent Nightly repeats preserve original All Day writers while preventing older conflicting replays',async t=>{
  const f=await eveningSetup(t),before=f.slots(1,'all-day'),published=JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value).times;
  const allDay={evidence_version:2,day_of_week:1,day_evidence:'MONDAY',poster_evidence:'MONDAY ALL DAY SPECIALS',offers:raw.offers.slice(1).map(o=>({...o,content:o.content.replace('10.25','11.25'),evidence:o.evidence.replace('10.25','11.25'),service_time:'all-day',service_evidence:'all-day'}))};
  const prior={...daily,id:daily.id+'_priorAllDay',fb_post_id:'583672228384067_1786992766301666',fb_created_time:'2026-11-30T21:30:00Z',fb_updated_time:'2026-11-30T21:30:00Z',candidate_json:JSON.stringify(analyzeDailyEvidence(allDay))};
  insertSource(f,prior);await f.reconcileEvening(false,[...allIds,prior.id]);
  assert.deepEqual(f.slots(1,'all-day'),before);
  const saved=JSON.parse(f.sql("SELECT value FROM settings WHERE key='facebook_daily_post_times'")[0].value);
  for(const s of before.slice(0,2)) {
    assert.deepEqual(saved.times[s.group_id+':'+s.position],published[s.group_id+':'+s.position]);
    assert.equal(saved.authorities[s.group_id+':'+s.position].time,Date.parse(evening.fb_created_time));
  }
  await f.reconcileEvening(false,[...ids,prior.id]);assert.deepEqual(f.slots(1,'all-day'),before);
  const later={...prior,id:prior.id+'_later',fb_post_id:'583672228384067_1786992766301777',fb_created_time:'2026-11-30T22:06:00Z',fb_updated_time:'2026-11-30T22:06:00Z'};
  insertSource(f,later);await f.reconcileEvening(false,[...allIds,prior.id,later.id]);
  assert.match(f.slots(1,'all-day')[0].content,/\$11\.25$/);
});

test('bounded introducers normalize consistently in compact-window uncertainty checks without hiding conflicting service',()=>{
  const p=structuredClone(raw),o=p.offers[0];o.evidence=o.evidence.replace('FROM 11-1:30','FROM 11-130');o.service_time='11-130';o.service_evidence='FROM 11-130';
  o.uncertainties=["Time 'FROM 11-130' is likely a typo for 11-1:30"];
  assert.ok(!analyzeDailyEvidence(p).issues.some(i=>i.index===0&&i.reason!=='Service not established by evidence'));
  assert.ok(reconcilePosterEvidence([analyzeDailyEvidence(p)],1,[],{today:'2026-11-30'}).targets.some(t=>t.service==='lunch'));
  o.service_evidence='FROM 5-10';assert.ok(analyzeDailyEvidence(p).issues.some(i=>i.index===0&&i.reason==='Uncertain extracted offer'));
});
