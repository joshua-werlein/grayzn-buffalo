import {structured} from './section-ledger.js';
import {verifySources} from './section-reader.js';
import {deliveryWindow} from '../../src/lib/delivery.js';
import {validateCurrentDay,validateWeeklyLunch,hasWeeklyLunchEvidence,WEEKDAY_ENCODING_MISMATCH} from './reconcile.js';
import {normalizeWeeklyRange,withoutAbsentPriceNotes} from './evidence.js';
import {parserVersionFor} from './classify.js';
import {retailPromotionCue} from './events.js';

export function completeDeliveryReading(d) {
  return !!d && ['available','cancelled','ambiguous','none'].includes(d.status)
    && typeof d.evidence==='string' && d.evidence.length<=600
    && typeof d.date_evidence==='string' && d.date_evidence.length<=600
    && Array.isArray(d.uncertainties) && d.uncertainties.length<=8
    && d.uncertainties.every(v=>typeof v==='string' && v.length<=300);
}

// Application-owned candidate metadata; never substitute the reread's food.
export function recoveredDeliveryReading(raw,window) {
  if (!raw || 'type' in raw || !Array.isArray(raw.offers)
    || !completeDeliveryReading(raw.delivery) || raw.day_of_week!==window.weekday
    || typeof raw.day_evidence!=='string' || raw.day_evidence.length>600
    || typeof raw.poster_evidence!=='string' || raw.poster_evidence.length>2400) return null;
  try {
    if(!validateCurrentDay({...raw,poster_evidence:`${raw.poster_evidence} ${raw.delivery.date_evidence} ${raw.delivery.evidence}`},window.weekday,window.day)) return null;
  } catch { return null; }
  return {day_of_week:raw.day_of_week,day_evidence:raw.day_evidence,
    poster_evidence:raw.poster_evidence,delivery:raw.delivery,offers:[]};
}

// The established weekday DAILY SPECIALS template prints no weekday at all.
// Food already trusts the stored Facebook timestamp for exactly that layout
// (evidence.js houseLayout); delivery applies the same narrow gate. Every
// printed field must still pass the date validator: any weekday, calendar date
// or future reference that is not today keeps the notice hidden.
function undatedDailyTemplate(raw,d,window) {
  if (!raw || 'type' in raw || !Array.isArray(raw.offers) || raw.day_of_week!==-1
    || typeof raw.day_evidence!=='string' || raw.day_evidence.trim()
    || typeof raw.poster_evidence!=='string' || !/^\s*(?:grayz['’]n\s+buffalo\s+bar\s*(?:&|and)\s+grill\s+)?daily\s+specials\s*$/i.test(raw.poster_evidence)
    || window.weekday<1 || window.weekday>5) return false;
  const printed=[raw.poster_evidence,d.date_evidence,d.evidence,...raw.offers.flatMap(o=>
    [o?.content,o?.evidence,o?.service_time,o?.service_evidence,o?.date_evidence])].filter(s=>typeof s==='string' && s.trim());
  try { return validateCurrentDay({...raw,poster_evidence:printed.join(' ')},window.weekday,window.day)===false; }
  catch { return false; }
}

// Keyword detection: today's daily poster saying "delivery" anywhere turns on the
// website notice, which owns the wording, hours and city-limits restriction. A
// statement that cancels delivery turns it off and is never read as availability.
// The cancelling word must apply to delivery itself ("NO DELIVERY", "DELIVERY IS
// CLOSED"); a comma ends that reach, so "Delivery available, no substitutions" stays on.
// The caption is not the poster. Weekly and Mexican Night menus are not daily posters.
const CANCELLATION=/\b(?:no(?:\s+(?:more|lunch))?|not(?:\s+\w+)?|unavailable|cancell?ed|suspended|paused)\s+delivery\b|\bdelivery\b[\s:,–—-]*(?:\w+\s+){0,3}(?:not|\w+n['’]t|unavailable|cancell?ed|suspended|paused|closed)\b/i;
function deliveryStatements(raw) {
  if (!raw || 'type' in raw) return [];
  const offers=Array.isArray(raw.offers) ? raw.offers : [];
  return [raw.delivery?.evidence,raw.poster_evidence,raw.day_evidence,
    ...offers.flatMap(o=>[o?.content,o?.evidence,o?.service_time,o?.service_evidence])]
    .filter(text=>typeof text==='string').flatMap(text=>text.split(/[\n|•·.!?;]+/))
    .filter(text=>/\bdelivery\b/i.test(text));
}
function noticeStatus(raw) {
  const statements=deliveryStatements(raw);
  if (raw?.delivery?.status==='cancelled' || statements.some(text=>CANCELLATION.test(text))) return 'cancelled';
  return statements.length ? 'available' : 'none';
}
// A reread only conflicts when it changes that result. Wording never matters.
export const deliveryReadingsAgree=(before,after)=>noticeStatus(before)===noticeStatus(after);
// trustedSameDay comes from the source's stored Facebook creation time, never
// from extracted JSON, and only admits the undated DAILY SPECIALS template.
export function deliveryEvidence(raw, window, {trustedSameDay=false}={}) {
  const d=raw?.delivery ?? {};
  const printed=[raw?.poster_evidence,d.date_evidence,d.evidence,...deliveryStatements(raw)].filter(text=>typeof text==='string');
  try {
    if (!validateCurrentDay({...raw,poster_evidence:printed.join(' ')},window.weekday,window.day)
      && !(trustedSameDay && undatedDailyTemplate(raw,d,window))) return 'none';
  } catch { return 'none'; }
  return noticeStatus(raw);
}

export async function expireDelivery(env, now = new Date(Date.now())) {
  const w=deliveryWindow(now);
  await env.DB.prepare(`UPDATE delivery_automation SET active=0,observed_at=?1
    WHERE id=1 AND active=1 AND (day<>?2 OR expires_at<=?1 OR ?3=0)`)
    .bind(now.toISOString(),w.day,w.open?1:0).run();
}

// December 7 (independent review P1): a rejected weekly or Mexican Night
// reading stops withholding delivery only with POSITIVE evidence that its
// rejection concerned meals alone. Required, all of:
// - finished, food-rejected, image-backed, not excluded by staff;
// - a structurally complete dedicated reading (weekly rows or Mexican items),
//   with no daily/delivery fields;
// - the validator's own fixed rejection reason, accounting for every row;
// - no AI uncertainty other than a closed-vocabulary "no price printed" note;
// - no delivery wording in any row or item, and any delivery wording in the
//   poster heading/footer or caption is a plain printed availability statement.
// Anything malformed, unreadable, ambiguous or unrecognized keeps the veto.
// The validator's fixed per-row reasons that concern only a row's own meal or
// price text (compared deterministically); 'Missing or uncertain' is accepted
// only together with the uncertainty check below. 'Invalid offer evidence' and
// every unlisted reason keep the veto.
const WEEKLY_MEAL_ONLY_REASONS=new Set(['Weekly meal facts differ from original evidence','Meal facts differ from original evidence',
  'Missing or uncertain weekly meal evidence','Conflicting offer price','Ambiguous price evidence','Ambiguous offer price evidence',
  'Missing price in original meal evidence','Missing corroborating price evidence']);
const MEXICAN_MEAL_ONLY_REASON=/^Mexican Night item facts differ from original evidence: "(?:[^"\\]|\\.){0,160}"$/;
const DELIVERY_WORD=/\bdeliver(?:y|ies|ing|ed)?\b/i;
const TIME=String.raw`\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?`;
// A plain availability statement, optionally with one time range. It must
// stand alone: start of text, after punctuation, or after a footer word such as
// "DRINK" when a reading joins footer lines with spaces. A qualifier before or
// after it ("limited", "only Monday", "?") leaves a delivery word behind.
const PLAIN_DELIVERY=new RegExp(String.raw`(?<=^|[\n|•·.!;,:)\]]\s*|\b(?:drinks?|specials|lunch|${TIME})\s+)(?:free\s+)?delivery\s+(?:is\s+)?available(?:\s*\(?\s*(?:from\s+)?${TIME}\s*(?:-|–|—|to)\s*${TIME}\s*\)?)?(?=\s*(?:$|[\n|•·.!;,]))`,'gi');
const plainString=(v,max)=>typeof v==='string' && v.length<=max;
const plainObject=v=>!!v && typeof v==='object' && !Array.isArray(v);
const uncertaintiesOk=(v)=>v===undefined || (Array.isArray(v) && v.length<=8 && v.every(n=>plainString(n,300)));
// Poster-wide text: no cancellation, and every delivery mention is a plain "available" statement.
function plainDeliveryText(text) {
  if (!plainString(text,2400) || CANCELLATION.test(text)) return false;
  return !DELIVERY_WORD.test(text.replace(PLAIN_DELIVERY,' '));
}
function weeklyMealOnly(source,raw) {
  const entries=raw.entries;
  if (!Array.isArray(entries) || !entries.length || entries.length>5) return false;
  const days=new Set();
  for (const e of entries) {
    if (!plainObject(e) || !Number.isInteger(e.day_of_week) || e.day_of_week<1 || e.day_of_week>5 || days.has(e.day_of_week)
      || !plainString(e.content,300) || !e.content.trim() || !plainString(e.evidence,600) || !e.evidence.trim()
      || !uncertaintiesOk(e.uncertainties)) return false;
    days.add(e.day_of_week);
    if (DELIVERY_WORD.test(e.content) || DELIVERY_WORD.test(e.evidence) || CANCELLATION.test(`${e.content} ${e.evidence}`)) return false;
    // Only a positively recognized absent-price note may remain; any other AI note is unexplained.
    if (withoutAbsentPriceNotes(e).uncertainties?.length) return false;
  }
  const prefix='No verified weekly meals: ', reason=source.validation_reason;
  if (!plainString(reason,4000) || !reason.startsWith(prefix)) return false;
  let rows;
  try { rows=JSON.parse(reason.slice(prefix.length)); } catch { return false; }
  if (!Array.isArray(rows) || rows.length!==days.size) return false;
  const seen=new Set();
  for (const r of rows) {
    if (!plainObject(r) || !days.has(r.day) || seen.has(r.day) || !WEEKLY_MEAL_ONLY_REASONS.has(r.reason)) return false;
    seen.add(r.day);
  }
  return true;
}
function mexicanMealOnly(source,raw) {
  const groups=raw.groups;
  if (!Array.isArray(groups) || !groups.length || groups.length>12) return false;
  let count=0;
  for (const g of groups) {
    if (!plainObject(g) || !Array.isArray(g.items) || !g.items.length) return false;
    for (const item of g.items) {
      count++;
      if (!plainObject(item) || !plainString(item.title,300) || !item.title.trim() || !plainString(item.description ?? '',600)
        || !plainString(item.evidence,600) || !item.evidence.trim() || !uncertaintiesOk(item.uncertainties) || item.uncertainties?.length) return false;
      const text=`${item.title} ${item.description ?? ''} ${item.evidence} ${g.label ?? ''}`;
      if (DELIVERY_WORD.test(text) || CANCELLATION.test(text)) return false;
    }
  }
  return count<=60 && plainString(source.validation_reason,200) && MEXICAN_MEAL_ONLY_REASON.test(source.validation_reason)
    && plainDeliveryText(String(raw.schedule ?? ''));
}
export function mealOnlyRejection(source,raw) {
  if (source?.processing_status!=='failed' || source.validation_result!=='rejected' || !source.image_r2_key
    || !['pending','accepted'].includes(source.review_status)) return false;
  if (!plainObject(raw) || 'delivery' in raw || 'offers' in raw || 'day_of_week' in raw) return false;
  if (!plainDeliveryText(raw.poster_evidence) || !plainDeliveryText(String(source.caption ?? ''))) return false;
  if (raw.type==='weekly-lunch') return !('groups' in raw) && weeklyMealOnly(source,raw);
  if (raw.type==='mexican-night') return !('entries' in raw) && mexicanMealOnly(source,raw);
  return false;
}

export async function reconcileDelivery(env,{sourceIds,observedAt,inspectOnly=false}) {
  const now=new Date(Date.now()), w=deliveryWindow(now);
  if (!w.open || deliveryWindow(new Date(observedAt)).day!==w.day) return {status:'expired',day:w.day,observedAt};
  const ids=JSON.stringify(sourceIds), parser=parserVersionFor(env);
  const {results:sources}=await env.DB.prepare(`SELECT * FROM special_imports
    WHERE id IN (SELECT value FROM json_each(?1)) AND parser_version=?2`).bind(ids,parser).all();
  await verifySources(env,sources);
  let available=false, blocked=sources.length!==sourceIds.length, pending=false;
  const sourceOutcomes=[];
  for (const source of sources) {
    const created=Date.parse(source.fb_created_time);
    if (!Number.isFinite(created) || created>now.getTime()) {sourceOutcomes.push({id:source.id,status:'ineligible'});continue;}
    if (deliveryWindow(new Date(created)).day!==w.day) {sourceOutcomes.push({id:source.id,status:'other_day'});continue;}
    if (['pending','processing'].includes(source.processing_status)) {blocked=true;pending=true;sourceOutcomes.push({id:source.id,status:'pending'});continue;}
    let raw,candidate;
    try {
      raw=JSON.parse(source.extracted_json);
      candidate=JSON.parse(source.candidate_json);
    } catch { /* Handled by the eligibility gate below. */ }
    if(structured(source)) {
      if(source.processing_status==='failed' && raw?.excluded_day===true){
        sourceOutcomes.push({id:source.id,status:'other_day'});continue;
      }
      if(source.processing_status==='failed' && raw?.held_menu && source.review_status==='pending' && source.image_r2_key) {
        sourceOutcomes.push({id:source.id,status:'meal_rejected'});continue;
      }
      if(candidate?.delivery_blocked) {blocked=true;sourceOutcomes.push({id:source.id,status:'withheld'});continue;}
    }
    // A verified retail-only poster with no delivery statement is outside
    // this decision, including a historical row rejected by food validation.
    if (source.image_r2_key && retailPromotionCue(raw) && !/\bdelivery\b/i.test(source.caption??'')
      && completeDeliveryReading(raw.delivery) && raw.delivery.status==='none'
      && !raw.delivery.evidence.trim() && !raw.delivery.date_evidence.trim()
      && !raw.delivery.uncertainties.length && !deliveryStatements(raw).length
      && (source.processing_status==='staged' && source.validation_result==='ok'
        && retailPromotionCue(candidate) && !candidate.delivery_blocked && !candidate.delivery_recovery
        || source.processing_status==='failed' && source.validation_result==='rejected'
          && source.validation_reason===WEEKDAY_ENCODING_MISMATCH)) {
      sourceOutcomes.push({id:source.id,status:'retail'});
      continue;
    }
    // December 7: a weekly or Mexican Night poster whose MEALS failed validation
    // is not a daily poster, so it never establishes or cancels delivery by
    // itself. Its meal rejection must not withhold delivery verified by today's
    // daily poster. Anything that could be about delivery still blocks.
    if (mealOnlyRejection(source,raw)) {sourceOutcomes.push({id:source.id,status:'meal_rejected'});continue;}
    if (source.processing_status!=='staged' || source.validation_result!=='ok'
      || !source.image_r2_key || !['pending','accepted'].includes(source.review_status)) {blocked=true;sourceOutcomes.push({id:source.id,status:'ineligible'});continue;}
    // Same timestamp trust as guarded food publication: finite, not in the
    // future and on today's Chicago date (checked above). A reread recovery
    // already required its own printed weekday and does not use this trust.
    let trustedSameDay=true;
    try {
      if (!raw || candidate===undefined) throw Error('Missing extraction');
      // A resolved weekly-shape repair drops the daily-only delivery field by
      // contract. Its comparison flag is not conflicting current-day evidence.
      // Require both durable shapes, weekly headings and complete validation;
      // hybrid, unresolved, staff-excluded and unfinished sources still block.
      if (raw?.type==='weekly-lunch' && candidate?.type==='weekly-lunch'
        && hasWeeklyLunchEvidence(raw.poster_evidence) && hasWeeklyLunchEvidence(candidate.poster_evidence)
        && !['offers','day_of_week','day_evidence','delivery','unresolved_days'].some(key=>key in raw || key in candidate)) {
        validateWeeklyLunch(normalizeWeeklyRange(raw));
        validateWeeklyLunch(candidate);
        sourceOutcomes.push({id:source.id,status:'weekly'});
        continue;
      }
      if (candidate?.delivery_blocked) {blocked=true;sourceOutcomes.push({id:source.id,status:'withheld'});continue;}
      if (candidate?.delivery_recovery) {
        const recovered=recoveredDeliveryReading(candidate.delivery_recovery,w);
        if(!recovered) {blocked=true;sourceOutcomes.push({id:source.id,status:'withheld'});continue;}
        raw=recovered;trustedSameDay=false;
      }
    } catch {blocked=true;sourceOutcomes.push({id:source.id,status:'withheld'});continue;}
    const evidence=deliveryEvidence(raw,w,{trustedSameDay});
    sourceOutcomes.push({id:source.id,status:evidence});
    available ||= evidence==='available';
    blocked ||= evidence==='cancelled';
  }
  // Snapshot fencing includes staff review and newer versions of the same post.
  // A slower scan cannot overwrite a later cancellation or expiration.
  const writeWindow=deliveryWindow(new Date(Date.now()));
  if (!writeWindow.open || writeWindow.day!==w.day) return {status:'expired',day:w.day,observedAt};
  const outcome={day:w.day,observedAt,expectedActive:available&&!blocked,sourceOutcomes,
    snapshot:{sources,sourceIds,parser,expiresAt:w.expiresAt}};
  if (inspectOnly) return {...outcome,status:available&&!blocked?'expected':pending?'pending':blocked?'withheld':'hidden'};
  try {
    const result=await env.DB.prepare(`INSERT INTO delivery_automation(id,day,active,expires_at,observed_at,source_ids)
    SELECT 1,?1,?2,?3,?4,?5 WHERE NOT EXISTS(
      SELECT 1 FROM json_each(?6) j WHERE NOT EXISTS(
        SELECT 1 FROM special_imports i WHERE i.id=json_extract(j.value,'$.id')
        AND i.parser_version=?7 AND i.extracted_json IS json_extract(j.value,'$.extracted_json')
        AND i.candidate_json IS json_extract(j.value,'$.candidate_json')
        AND i.processing_status=json_extract(j.value,'$.processing_status')
        AND i.validation_result IS json_extract(j.value,'$.validation_result')
        AND i.review_status=json_extract(j.value,'$.review_status')
        AND i.fb_created_time=json_extract(j.value,'$.fb_created_time')
        AND i.image_r2_key IS json_extract(j.value,'$.image_r2_key')
        AND NOT EXISTS(SELECT 1 FROM special_imports newer WHERE newer.fb_post_id=i.fb_post_id
          AND newer.parser_version=i.parser_version AND newer.rowid>i.rowid)))
    ON CONFLICT(id) DO UPDATE SET day=excluded.day,active=excluded.active,
      expires_at=excluded.expires_at,observed_at=excluded.observed_at,source_ids=excluded.source_ids
    WHERE excluded.observed_at>delivery_automation.observed_at`)
    .bind(w.day,available&&!blocked?1:0,w.expiresAt,observedAt,ids,JSON.stringify(sources),parser).run();
    return {...outcome,status:result.meta?.changes!==1?'superseded':available&&!blocked?'published':pending?'pending':blocked?'withheld':'hidden'};
  } catch {
    console.error('Delivery reconcile persistence error');
    return {...outcome,status:'failed'};
  }
}
