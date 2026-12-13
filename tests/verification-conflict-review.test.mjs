import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTs} from './load-ts.mjs';
import {harness} from '../workers/fb-feed/test-fixture.js';
const {eventDraftFor,readAutomationReview}=loadTs('src/lib/automation-review.ts');

const day='2026-12-12',now=day+'T15:00:00Z';
const heading="TONIGHT'S BREWERS GAME SPECIAL";
function source(title=heading,content='Burger $19') {
  const raw={day_of_week:6,day_evidence:'Saturday',poster_evidence:title,
    offers:[{content,evidence:content,service_time:'',service_evidence:'',date_evidence:'',uncertainties:[]}]};
  return {processing_status:'failed',validation_result:'rejected',
    validation_reason:'Conflicting image verification; nothing published',extracted_json:JSON.stringify(raw)};
}

test('a rejected verification never suggests an event draft or a daily-to-event override',()=>{
  for(const row of [source(),source('Saturday Daily Specials'),source('Gift Card Deal Today','Buy $50 Gift Card Get $55')]) {
    assert.equal(eventDraftFor(row,day),null);
  }
  const eligible={...source(),processing_status:'staged',validation_result:'ok',validation_reason:'poster evidence'};
  assert.equal(eventDraftFor(eligible,day).kind,'event');
});

test('an older published card cannot hide a rejected revision or present it for daily approval',async t=>{
  const f=harness(t,{now,caption:''});
  const row=source();
  f.sql(`INSERT INTO special_imports(id,fb_post_id,fb_created_time,processing_status,validation_result,validation_reason,extracted_json)
    VALUES('disputed','game',?,'failed','rejected',?,?)`,day+'T14:00:00Z',row.validation_reason,row.extracted_json);
  f.sql(`INSERT INTO special_events(id,title,event_date,status,origin,date_basis,source_post_id,source_import_id)
    VALUES('evt:card','Game Special',?,'published','automation','relative','game','original')`,day);
  const model=await readAutomationReview(f.env,day,new Date(now));
  const item=model.history.find(i=>i.id==='disputed');
  assert.equal(item.status,'Held');
  assert.match(item.reason,/conflict/i);
  assert.equal(item.scope,'Special Event');
  assert.equal(item.eventOption,null);
  assert.equal(item.specialEvent,null);
  assert.equal(model.specialEvents[0].status,'published');
  // A staff decision explicitly tied to this revision still counts.
  f.sql("UPDATE special_events SET source_import_id='disputed',manual_locked=1 WHERE id='evt:card'");
  const resolved=await readAutomationReview(f.env,day,new Date(now));
  assert.equal(resolved.history[0].status,'Published');
});
