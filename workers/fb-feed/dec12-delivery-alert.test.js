// December 12, 2026 delivery alert diagnostics (wording only).
// The 10:30 AM Central Saturday alert said "Delivery window has ended" and listed a
// weekday expected expiration although no automatic delivery is scheduled on
// weekends. Activation, cancellation, scheduling, expiry, manual overrides, alert
// fingerprints and notification deduplication are decided elsewhere and unchanged.
// The December 12 price-validation candidates were rejected and are not part of this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryAlertDetail} from './alert-detail.js';
import {alertMessage} from './alert-email.js';
import {resolveDeliveryDisplay} from '../../src/lib/delivery.js';

const deliveryData=(saved,manual='auto')=>[[],[],[],[],[],[{value:manual}],saved?[saved]:[],[]];
const deliveryText=(detail,day,weekday)=>alertMessage(day,'publication_blocked',{detail:{day,weekday,delivery:detail}}).text;

test('December 12 alert: a weekend says no delivery is scheduled and lists no expected expiration',()=>{
  // The 10:30 AM Central alert: Friday's stored row, Saturday reconciliation.
  const now=Date.parse('2026-12-12T16:30:34.511Z');
  const saved={id:1,day:'2026-12-11',active:0,expires_at:'2026-12-11T19:30:00.000Z'};
  const detail=deliveryAlertDetail(deliveryData(saved),{status:'expired'},now);
  assert.equal(detail.scheduled,false);assert.equal(detail.windowEnded,false);
  assert.equal(detail.expectedExpiry,null);assert.equal(detail.visibility,'hidden');
  const text=deliveryText(detail,'2026-12-12','Saturday');
  assert.match(text,/No delivery service scheduled today\./);
  assert.match(text,/Delivery expiration: none expected \(no automatic delivery scheduled today\); stored 2026-12-11T19:30:00\.000Z/);
  assert.doesNotMatch(text,/2026-12-12T19:30/);
  assert.doesNotMatch(text,/window (?:has )?ended/i);
  // Sunday too.
  const sunday=deliveryAlertDetail(deliveryData(saved),{status:'expired'},Date.parse('2026-12-13T17:00:00Z'));
  assert.match(deliveryText(sunday,'2026-12-13','Sunday'),/No delivery service scheduled today\./);
});

test('December 12 alert: a weekday after 1:30 PM says the window ended at 1:30 PM',()=>{
  const now=Date.parse('2026-12-11T20:00:00Z'); // Friday 2 PM Central
  const saved={id:1,day:'2026-12-11',active:0,expires_at:'2026-12-11T19:30:00.000Z'};
  const detail=deliveryAlertDetail(deliveryData(saved),{status:'expired'},now);
  assert.equal(detail.scheduled,true);assert.equal(detail.windowEnded,true);
  const text=deliveryText(detail,'2026-12-11','Friday');
  assert.match(text,/Delivery window ended at 1:30 PM; this snapshot does not establish whether delivery was active earlier\./);
  assert.match(text,/Delivery expiration: expected 2026-12-11T19:30:00\.000Z; stored 2026-12-11T19:30:00\.000Z/);
  assert.doesNotMatch(text,/No delivery service scheduled/);
});

test('December 12 alert: open-window states keep their existing diagnostics',()=>{
  const now=Date.parse('2026-12-11T17:00:00Z'); // Friday 11 AM Central
  const saved={id:1,day:'2026-12-11',active:1,expires_at:'2026-12-11T19:30:00.000Z'};
  for (const status of ['expected','pending','hidden','withheld','failed']) {
    const detail=deliveryAlertDetail(deliveryData(saved),{status,sourceOutcomes:[]},now);
    assert.equal(detail.scheduled,true);assert.equal(detail.windowEnded,false);
    const text=deliveryText(detail,'2026-12-11','Friday');
    assert.match(text,new RegExp(`reconciliation: ${status}`));
    assert.match(text,/Delivery expiration: expected 2026-12-11T19:30:00\.000Z/);
    assert.doesNotMatch(text,/No delivery service scheduled|window (?:has )?ended/i);
    assert.equal(/Delivery withheld:/.test(text),status==='withheld');
  }
  // A detail stored before this change (no schedule fields) keeps the earlier sentence.
  const legacy={setting:'auto',reconciliation:'expired',visibility:'hidden',checkedAt:'2026-12-11T20:00:00.000Z',
    expectedExpiry:'2026-12-11T19:30:00.000Z',storedExpiry:'2026-12-11T19:30:00.000Z',mismatch:false,compatible:true,evidence:[]};
  const text=deliveryText(legacy,'2026-12-11','Friday');
  assert.match(text,/Delivery window has ended; this snapshot does not establish/);
  assert.match(text,/Delivery expiration: expected 2026-12-11T19:30:00\.000Z/);
});

test('December 12 alert: display resolution and manual overrides are unchanged on weekends',()=>{
  const saturday=new Date('2026-12-12T16:30:00Z');
  const sameDay={active:1,day:'2026-12-12',expires_at:'2026-12-12T19:30:00.000Z'};
  assert.equal(resolveDeliveryDisplay('auto',sameDay,saturday),'hidden');
  for (const manual of ['available','unavailable','hidden']) {
    assert.equal(resolveDeliveryDisplay(manual,sameDay,saturday),manual);
    const detail=deliveryAlertDetail(deliveryData({id:1,...sameDay},manual),{status:'expired'},+saturday);
    assert.equal(detail.setting,manual);assert.equal(detail.visibility,manual);
  }
});

test('December 12 alert: a weekend manual Delivery display is named, not reported as no delivery',()=>{
  const saturday=Date.parse('2026-12-12T16:30:00Z');
  const saved={id:1,day:'2026-12-11',active:0,expires_at:'2026-12-11T19:30:00.000Z'};
  for (const manual of ['available','unavailable','hidden']) {
    const detail=deliveryAlertDetail(deliveryData(saved,manual),{status:'expired'},saturday);
    assert.equal(detail.setting,manual);assert.equal(detail.visibility,manual);assert.equal(detail.scheduled,false);
    const text=deliveryText(detail,'2026-12-12','Saturday');
    assert.match(text,new RegExp(`No automatic delivery is scheduled today; the Delivery display is set manually to ${manual}\.`));
    assert.doesNotMatch(text,/No delivery service scheduled today/);
    assert.match(text,new RegExp(`Delivery visibility at .*: ${manual}`));
  }
});
