import {parserVersionFor,classifyCaption} from './classify.js';
import {reconcileToday,reconcileWeeklyLunch,dailyPosterWeekday,weeklyLunchAlertTargets} from './guarded-auto.js';
import {verifiedPostTimes} from './graph.js';
import {staffOwnedSectionSlot,sqlTime} from './mexican-night-defaults.js';
import {hasPrintedPrice,serviceFromEvidence} from './evidence.js';
import {reconcileDelivery} from './delivery.js';
import {validateCurrentDay,hasWeeklyLunchEvidence,singleDayLunchEvidence,singleDayLunchEvidenceV2,canonicalizeSlotContent,WEEKLY_LUNCH_SHAPE_ERROR,MEXICAN_NIGHT_SHAPE_ERROR} from './reconcile.js';
import {factKey} from './evidence.js';
import {deliveryWindow,resolveDeliveryDisplay} from '../../src/lib/delivery.js';
import {dailyPublicationObservation,importAlertObservation} from './alert-policy.js';
import {ALERT_GRACE_MS,dispatchAlert,alertEvidenceFence,alertEvidenceReads} from './alert-store.js';
import {alertTransport} from './alert-email.js';
import {dailyAlertDetail,deliveryAlertDetail,weeklyAlertDetail,wingAlertDetail,imageAlertDetail,mexicanAlertDetail,eventAlertDetail,NEWER_STAFF_EDIT} from './alert-detail.js';
import {activeEventsMode} from './event-store.js';
import {imageImportObservation} from './image-alert.js';
import {readWingAttention} from './wing-review.js';
import {isWingOffer} from './wing-night.js';
import {mexicanItemKey} from './mexican-menu.js';
import {splitMexicanItem} from '../../src/lib/mexican-item.js';

const MODES=['OBSERVE','MOCK','EMAIL'];
const FRESH_MS=90*60*1000;
const PROOF_VERSION=2;
// Each dispatchAlert claims, fences and sends at most one incident; a
// superseded claim keeps its lease, so the next iteration reaches another.
// Covers daily, delivery and weekly with headroom; bounded by the send timeout.
const MAX_DISPATCH_PER_RUN=6;
const hour=now=>Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',hourCycle:'h23'}).format(new Date(now)));
const active=env=>MODES.includes(env.SPECIALS_ALERT_MODE) && env.SPECIALS_IMPORT_MODE==='GUARDED_AUTO';
const safeError=()=>console.error('Facebook alert subsystem unavailable');
function canonical(value) {
  if(Array.isArray(value)) return value.map(canonical);
  if(value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
async function digest(value) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(value)))))]
    .map(v=>v.toString(16).padStart(2,'0')).join('');
}

// Start BEFORE Graph fetching: incomplete/newer scans invalidate older evidence.
// Errors here are isolated from the import lifecycle and never enable dispatch.
export async function beginAlertScan(env,day,started=Date.now()) {
  if(!active(env)) return null;
  try {
    const token=crypto.randomUUID(),parser=parserVersionFor(env);
    await env.DB.prepare(`INSERT INTO facebook_alert_scans(day,token,started_ms,parser)
      VALUES(?1,?2,?3,?4) ON CONFLICT(day) DO UPDATE SET token=excluded.token,
      started_ms=excluded.started_ms,parser=excluded.parser,completed_ms=NULL,source_ids=NULL,
      evaluated_ms=NULL,evaluation_state='pending',evaluation_error=NULL
      WHERE excluded.started_ms>=facebook_alert_scans.started_ms`).bind(day,token,started,parser).run();
    return {day,token,started,parser};
  } catch {safeError();return null;}
}

// A transactional read captures sources (including newer-version detection),
// ownership, staff locks, revisions, delivery and migration guard state. Only
// its hash is persisted. Content is never copied into the outbox or telemetry.
async function snapshot(env,scan,version=PROOF_VERSION,targets=null) {
  if(version===PROOF_VERSION && !targets) {
    const {results:sources}=await env.DB.prepare(`SELECT candidate_json,extracted_json,fb_created_time,processing_status,
      validation_result,image_r2_key,review_status FROM special_imports WHERE id IN (SELECT value FROM json_each(?1))`)
      .bind(scan.source_ids).all();
    targets=weeklyLunchAlertTargets(env,sources,scan.day);
  }
  // Events linked to this scan's posts: at most one per post (unique source).
  const events=await activeEventsMode(env)!=='OFF';
  const result=await env.DB.batch(alertEvidenceReads(env.DB,scan.day,scan.source_ids,targets,events));
  const data=result.map(r=>r.results);
  const sourceIds=JSON.parse(scan.source_ids);
  if(data[0].length!==sourceIds.length || data[0].some(s=>s.superseded || s.parser_version!==scan.parser)) return null;
  // The scope comes from the same sources as the snapshot. A source that changes
  // between the preliminary read and the batch cannot certify the wrong targets.
  if(targets && JSON.stringify(targets)!==JSON.stringify(weeklyLunchAlertTargets(env,data[0],scan.day))) return null;
  return {data,targets,hash:await digest(targets?{data,targets}:data),sourceIds,day:scan.day};
}

function currentSource(s,scan,now) {
  const time=Date.parse(s.fb_created_time);
  return Number.isFinite(time) && time<=now && deliveryWindow(new Date(time)).day===scan.day;
}
function dedicated(s) {
  if([WEEKLY_LUNCH_SHAPE_ERROR,MEXICAN_NIGHT_SHAPE_ERROR].includes(s.validation_reason)) return true;
  try {
    const c=JSON.parse(s.candidate_json || s.extracted_json);
    return ['weekly-lunch','mexican-night'].includes(c?.type) && !('offers' in c) && !('day_of_week' in c);
  } catch {return s.target_kind==='section' || (s.target_kind==='week' && s.target_day==null);}
}
// Weekly Lunch has its own scope: daily publication never proves it, and the
// daily assessment above excludes these sources via dedicated().
const unfence=s=>String(s).replace(/^```(?:json)?\n?|\n?```$/gm,'').trim();
// A one-day lunch poster in the weekly shape is daily evidence (validateExtraction).
// Recognition that then fails price checks is still daily-owned.
function singleDay(c) {
  try {return !!(singleDayLunchEvidenceV2(c) || singleDayLunchEvidence(c));} catch {return true;}
}
function weeklyReading(s) {
  try {
    const c=JSON.parse(unfence(s.candidate_json || s.extracted_json));
    if(c?.type==='weekly-lunch' && !('offers' in c) && !singleDay(c)) return c;
  } catch { /* Shape is decided below without trusting malformed output. */ }
  return null;
}
function weeklySource(s) {
  if(weeklyReading(s)) return true;
  // A weekly poster read as daily offers that never recovered its weekly shape.
  if(s.validation_reason===WEEKLY_LUNCH_SHAPE_ERROR) return true;
  return !s.candidate_json && !s.extracted_json && hasWeeklyLunchEvidence(String(s.caption??''));
}
// Advertised rows of a failed reading: weekday and a comparison key only. The
// raw text is never displayed; unusable rows make coverage unprovable.
function advertised(s) {
  const entries=weeklyReading({extracted_json:s.extracted_json})?.entries;
  if(!Array.isArray(entries) || !entries.length) return null;
  const rows=entries.map(e=>Number.isInteger(e?.day_of_week) && e.day_of_week>=1 && e.day_of_week<=5
    && typeof e.content==='string' && e.content.trim() ? {day:e.day_of_week,key:factKey(e.content)} : null);
  return rows.every(Boolean)?rows:null;
}
const WEEKLY_PUBLICATION_HOLDS=new Set(['missing_destination','ineligible']);
// The validator's whole-poster rejection after every row failed independently
// ("No verified weekly meals: [...]"). Only its own fixed reasons map to codes;
// anything else stays the generic rejection. No AI text is carried.
const WEEKLY_ROW_CODES={'Weekly meal facts differ from original evidence':'row_facts_differ',
  'Meal facts differ from original evidence':'row_facts_differ',
  'Missing or uncertain weekly meal evidence':'row_uncertain','Uncertain extracted offer':'row_uncertain',
  'Ambiguous price evidence':'row_price','Ambiguous offer price evidence':'row_price','Conflicting offer price':'row_price',
  'Missing price in original meal evidence':'row_price','Missing corroborating price evidence':'row_price'};
export function weeklyRowReasons(reason) {
  const prefix='No verified weekly meals: ';
  if(typeof reason!=='string' || !reason.startsWith(prefix) || reason.length>4000) return [];
  try {
    const rows=JSON.parse(reason.slice(prefix.length));
    if(!Array.isArray(rows)) return [];
    return rows.flatMap(r=>Number.isInteger(r?.day) && r.day>=1 && r.day<=5 && Object.hasOwn(WEEKLY_ROW_CODES,r?.reason)
      ? [{day:r.day,reason:WEEKLY_ROW_CODES[r.reason]}] : []);
  } catch {return [];}
}

// Same-day deduplication identity for Weekly Lunch. Equivalent posters with
// different Facebook IDs share it; a different week, weekday or meal is a new
// incident. Cause/category changes for the same meals are not. Only a digest
// is stored; meal text never enters the alert tables.
async function weeklyFingerprint(scan,sources,failures,inspection) {
  const range=v=>typeof v==='string' && /^\d{1,2}\/\d{1,2}-\d{1,2}\/\d{1,2}$/.test(v)?v:null;
  const printed=s=>{try {return range(JSON.parse(unfence(s.extracted_json))?.date_range);} catch {return null;}};
  const tokens=new Set();
  for(const f of failures) {
    const week=f.weekStart ?? range(f.dateRange) ?? printed(sources.find(s=>s.id===f.sourceId) ?? {}) ?? scan.day;
    if(f.rows) for(const r of f.rows) tokens.add(`${week}|${r.day}|${r.key}`);
    else if(Number.isInteger(f.day)) {
      // This failure's own source meal: a conflict is identified by every
      // conflicting meal (one failure per source), never the first match.
      const key=inspection.find(r=>r.sourceId===f.sourceId)?.entries?.find(e=>e.day===f.day)?.key ?? '';
      tokens.add(`${week}|${f.day}|${key}`);
    } else {
      // Unreadable or unscoped source: the image identity, never its text.
      const s=sources.find(x=>x.id===f.sourceId);
      tokens.add(`${week}|source|${s?.image_hash ?? s?.fb_post_id ?? f.reason}`);
    }
  }
  return (await digest([...tokens].sort())).slice(0,16);
}

async function assessWeekly(env,scan,snap,now,sourceIds) {
  const sources=snap.data[0].filter(s=>currentSource(s,scan,now) && ['pending','accepted'].includes(s.review_status) && weeklySource(s));
  const result=(state,cause='publication_blocked',failures=[],inspection=[])=>({state,cause,
    detail:state==='attention'?weeklyAlertDetail({day:scan.day,data:snap.data,sources,failures,inspection}):null});
  if(!sources.length) return result('suppressed');
  if(sources.some(s=>['pending','processing'].includes(s.processing_status))) return result('pending');
  // Read-only, limited to the fenced scan sources, after the real publisher ran.
  const inspection=env.SPECIALS_EVIDENCE_VERSION==='2'
    ? (await reconcileWeeklyLunch(env,scan.day,{sourceIds,inspectOnly:true})).filter(r=>sources.some(s=>s.id===r.sourceId)) : null;
  const failures=[];let unknown=false,cause=null,suppressedDays=0;
  // Daily-poster precedence requires actual publication: the weekday's lunch
  // slot in the verified snapshot (already proven automation-managed by the
  // 'retained' hold) shows one of a current staged daily poster's offers. A
  // staged daily poster alone proves nothing; anything else retained, e.g. an
  // earlier weekly reading, is an unreplaced discrepancy to review.
  const dailyOffers=new Map();
  for(const s of snap.data[0].filter(s=>currentSource(s,scan,now) && s.processing_status==='staged'
    && s.validation_result==='ok' && ['pending','accepted'].includes(s.review_status) && !weeklySource(s))) {
    try {
      const c=JSON.parse(s.candidate_json),day=dailyPosterWeekday(c,s.fb_created_time,scan.day);
      if(day===null) continue;
      for(const o of c.offers) if(typeof o?.content==='string')
        dailyOffers.set(day,(dailyOffers.get(day)??new Set()).add(canonicalizeSlotContent(o.content,day,'lunch')));
    } catch { /* Not daily evidence. */ }
  }
  const [,,collections,groups,slots]=snap.data;
  const lunchSlot=(weekId,day)=>{
    const collection=collections.find(c=>c.weekly_special_id===weekId && c.kind==='week');
    const group=groups.filter(g=>g.collection_id===collection?.id && g.day_of_week===day && g.service==='lunch' && g.enabled===1);
    return group.length===1 ? slots.find(x=>x.group_id===group[0].id && x.position===1) : null;
  };
  // December 7: staff entering a held weekday's lunch AFTER the poster is the
  // requested correction, not an outage. A newer Facebook poster still wins.
  // Ordering uses the verified source-version time (publication's ordering), not
  // the post's original creation time: an edited caption or image is newer
  // evidence. An unknown version order never proves a staff correction.
  const versionTimes=await verifiedPostTimes(env,sources);
  const staffCorrected=(weekId,day,source)=>{
    const slot=lunchSlot(weekId,day);
    const edited=Date.parse(slot?.manual_edited_at ?? ''),posted=versionTimes.get(source?.id);
    return !!slot?.content?.trim() && slot.origin==='manual' && slot.manual_locked===1
      && Number.isFinite(edited) && Number.isFinite(posted) && edited>posted;
  };
  const weekContaining=day=>(snap.data[1] ?? []).filter(w=>w.week_start_date<=day && w.week_end_date>=day);
  const dailyPublished=(weekId,day)=>{
    const slot=lunchSlot(weekId,day);
    return !!slot?.content && slot.origin==='automation' && slot.manual_locked===0 && slot.last_auto_value===slot.content
      && !!dailyOffers.get(day)?.has(slot.content);
  };
  const removedDays=new Map();
  const {results:removals}=await env.DB.prepare(`SELECT import_id,detail FROM special_import_events WHERE import_id IN (SELECT value FROM json_each(?1))
    AND event_type='review' AND detail LIKE 'GUARDED_WEEKLY_LUNCH:%; price removed: %'`).bind(JSON.stringify(sources.map(s=>s.id))).all();
  for(const e of removals) removedDays.set(e.import_id,[...new Set([...(removedDays.get(e.import_id)??[]),
    ...e.detail.split(' | section-writes=')[0].split('; price removed: ').at(-1).split(',').map(Number).filter(d=>Number.isInteger(d) && d>=1 && d<=5)])]);
  for(const r of inspection??[]) {
    const own=[];
    if(r.reason==='no_matching_week') own.push({category:'publication',reason:'no_matching_week',dateRange:r.dateRange});
    else if(r.reason==='invalid_evidence') own.push({category:'validation',reason:'invalid_evidence'});
    const source=sources.find(s=>s.id===r.sourceId);
    for(const d of r.unresolvedDays??[]) {
      if(staffCorrected(r.weekId,d.day,source)) {suppressedDays++;continue;}
      own.push({category:'validation',reason:'unverified_meal',day:d.day,detail:d.reason});
    }
    for(const day of r.conflictDays??[]) own.push({category:'publication',reason:'source_conflict',day});
    for(const day of r.pendingDays??[]) own.push({category:'publication',reason:'unwritten',day});
    for(const h of r.held??[]) {
      if(h.reason==='invalid_evidence') own.push({category:'validation',reason:h.reason,day:h.day});
      else if(WEEKLY_PUBLICATION_HOLDS.has(h.reason)) own.push({category:'publication',reason:h.reason,day:h.day});
      else if(h.reason==='retained' && !dailyPublished(r.weekId,h.day)) own.push({category:'publication',reason:'retained_conflict',day:h.day});
      else if(h.reason!=='published') suppressedDays++;
    }
    // The published replacement stays unpriced: tell staff. A later price or staff edit ends this.
    for(const day of removedDays.get(r.sourceId)??[]) {
      const slot=lunchSlot(r.weekId,day);
      if(slot?.origin==='automation' && slot.content && !hasPrintedPrice(slot.content)) own.push({category:'publication',reason:'price_removed',day});
    }
    for(const day of r.unpricedDays??[]) {
      const slot=lunchSlot(r.weekId,day);
      if(!removedDays.get(r.sourceId)?.includes(day) && slot?.origin==='automation' && slot.content && !hasPrintedPrice(slot.content)) own.push({category:'publication',reason:'published_unpriced',day});
    }
    failures.push(...own.map(f=>({...f,sourceId:r.sourceId,weekStart:r.weekStart,weekId:r.weekId,dateRange:f.dateRange??r.dateRange})));
  }
  for(const s of sources) {
    if(s.processing_status==='staged' && s.validation_result==='ok') {
      if(!inspection?.some(r=>r.sourceId===s.id)) unknown=true;
      continue;
    }
    const observed=importAlertObservation(s,{eligible:true,resolution:'unresolved'});
    if(observed.state!=='attention') {unknown=true;continue;}
    // An equivalent poster (different Facebook ID) resolves this failure only
    // when every advertised weekday shows that same meal, verified as published.
    // Staff-locked, disabled, retained or skipped days are never proof.
    const rows=advertised(s);
    const covered=rows && rows.every(a=>(inspection??[]).some(r=>r.entries?.some(e=>e.day===a.day && e.key===a.key)
      && r.held?.some(h=>h.day===a.day && h.reason==='published')));
    if(covered) continue;
    // A rejected poster whose every advertised weekday staff have since
    // corrected (in the one week containing today) needs nothing more.
    const weeks=weekContaining(scan.day);
    if(rows && weeks.length===1 && rows.every(a=>staffCorrected(weeks[0].id,a.day,s))) {suppressedDays++;continue;}
    cause??=observed.code;
    failures.push({category:['ai_budget_exhausted','retry_exhausted','import_failed'].includes(observed.code)?'extraction':'validation',
      reason:observed.code,days:rows?.map(r=>r.day)??[],rows,sourceId:s.id,
      ...(observed.code==='validation_rejected'?{rowReasons:weeklyRowReasons(s.validation_reason)}:{})});
  }
  if(failures.length) {
    const r=result('attention',cause??(failures.some(f=>f.category==='validation')?'validation_rejected':'publication_blocked'),failures,inspection??[]);
    return {...r,fingerprint:await weeklyFingerprint(scan,sources,failures,inspection??[])};
  }
  if(unknown) return result('pending');
  // Resolved only when every held weekday is verified published; staff
  // protection or daily precedence is an explicit suppressed outcome.
  return result(suppressedDays ? 'suppressed' : 'resolved');
}

// Wing Wednesday: only a post from today's scan that still needs staff (the same
// decision the review page shows). No poster, protected values and blanks never get here.
async function assessWing(env,scan,snap,now) {
  const outcome=(state,extra={})=>({state,cause:'wing_wednesday_failed',detail:null,...extra});
  const sources=snap.data[0].filter(s=>currentSource(s,scan,now) && ['pending','accepted'].includes(s.review_status));
  if(!sources.length) return outcome('suppressed');
  if(sources.some(s=>['pending','processing'].includes(s.processing_status))) return outcome('pending');
  const held=await readWingAttention(env);
  const source=held && sources.find(s=>s.id===held.import_id);
  if(!source) return outcome('resolved');
  let offers=[];
  try {offers=JSON.parse(unfence(source.candidate_json ?? source.extracted_json))?.offers?.filter(isWingOffer) ?? [];} catch { /* Text is only for display and identity. */ }
  // A reposted poster with the same reading is the same incident, not a new one.
  const identity=offers.length ? offers.map(o=>factKey(String(o.content))) : [source.image_hash ?? source.fb_post_id];
  const proposed=offers.map(o=>String(o.content));
  return outcome('attention',{reason:held.detail,proposed,sourceIds:[source.id],fingerprint:(await digest([held.detail,identity])).slice(0,16),
    detail:wingAlertDetail({day:scan.day,source,reason:held.detail,proposed})});
}

// Mexican Night: a current post with explicit Mexican Night evidence (its caption
// or the image's own printed heading) that has not fully published. No post means
// no incident; staff ownership of the section is precedence, not a failure.
function mexicanReading(s) {
  try {
    const c=JSON.parse(unfence(s.candidate_json || s.extracted_json));
    return c?.type==='mexican-night' && !('offers' in c) ? c : null;
  } catch {return null;}
}
// A caption that merely mentions Mexican Night routes the import to the mexican-night
// collection, but that is a routing hint, not proof a menu was posted. A staged, valid
// daily-offers reading with no Mexican Night evidence of its own (December 15, 2026)
// is an ordinary daily poster. Rejected, pending, failed or shape-error posts and any
// Mexican Night menu reading are unaffected, so genuine failures stay detectable.
function dailyOnlyReading(s) {
  if(s.processing_status!=='staged' || s.validation_result!=='ok' || s.validation_reason===MEXICAN_NIGHT_SHAPE_ERROR) return false;
  try {
    const c=JSON.parse(unfence(s.candidate_json || s.extracted_json));
    return Array.isArray(c?.offers) && c.type!=='mexican-night' && !/\bmexican\s+night\b/i.test(`${c.poster_evidence ?? ''} ${c.day_evidence ?? ''}`);
  } catch {return false;}
}
const mexicanSource=s=>(s.target_collection_id==='mexican-night' && !dailyOnlyReading(s)) || s.validation_reason===MEXICAN_NIGHT_SHAPE_ERROR
  || /\bmexican\s+night\b/i.test(String(mexicanReading(s)?.poster_evidence ?? ''));
// After publication: saved/recurring entries the current poster did not confirm and
// that therefore still show without a price. (a) a whole item absent from the
// validated reading; (b) an add-on/substitution line kept under a dish whose poster
// entry printed no description. Ordinary ingredient fallbacks are not reported.
const PRICED=/\$\s*\d|\d\s*(?:¢|c\b|cents?\b)/i;
const ACCESSORY_LINE=/^\s*(?:add|substitute|sub|extra)\b/i;
function unconfirmedMexicanEntries(reading,groups,slots,ids) {
  if(!Array.isArray(reading?.groups)) return [];
  const printed=new Map(reading.groups.flatMap(g=>(g.items??[]).map(i=>[mexicanItemKey(String(i.title ?? '')),String(i.description ?? '')])));
  const entries=[];
  for(const g of groups.filter(g=>ids.has(g.id) && g.enabled).sort((a,b)=>a.sort-b.sort || String(a.id).localeCompare(String(b.id))))
    for(const s of slots.filter(s=>s.group_id===g.id && s.content?.trim()).sort((a,b)=>a.position-b.position)) {
      const {title,description}=splitMexicanItem(s.content),key=mexicanItemKey(title);
      if(!printed.has(key)) { if(!PRICED.test(`${title} ${s.price ?? ''}`)) entries.push(title.trim()); continue; }
      if(printed.get(key).trim()) continue;
      for(const line of description.split(/\r\n|\r|\n/)) if(ACCESSORY_LINE.test(line) && !PRICED.test(line)) entries.push(line.trim());
    }
  return entries;
}
const MEXICAN_FAILURE={ai_budget_exhausted:'AI daily limit',retry_exhausted:'Retries exhausted',import_failed:'Import failed',validation_rejected:'Poster validation'};
async function assessMexican(env,scan,snap,now) {
  const outcome=(state,extra={})=>({state,cause:'mexican_night_failed',detail:null,...extra});
  const sources=snap.data[0].filter(s=>currentSource(s,scan,now) && ['pending','accepted'].includes(s.review_status) && mexicanSource(s));
  if(!sources.length) return outcome('suppressed');
  if(sources.some(s=>['pending','processing'].includes(s.processing_status))) return outcome('pending');
  const [,,collections,groups,slots]=snap.data;
  const collection=collections.find(c=>c.id==='mexican-night');
  const ids=new Set(groups.filter(g=>g.collection_id==='mexican-night').map(g=>g.id));
  // The newest post is the current menu evidence, as reconcileMexicanNight uses it.
  const times=await verifiedPostTimes(env,sources);
  const [source]=sources.sort((a,b)=>times.get(b.id)-times.get(a.id));
  // A staff save after this post is a correction the post must not undo: no failure.
  // A post published after the save replaces it (guarded-auto.js), so it is assessed.
  if(collection?.section_source==='manual' || slots.some(s=>ids.has(s.group_id) && staffOwnedSectionSlot(s))) {
    const savedMs=sqlTime(collection?.updated_at),postedMs=times.get(source.id);
    if(Number.isFinite(savedMs) && !(Number.isFinite(postedMs) && postedMs>savedMs)) return outcome('suppressed');
  }
  const {results:events}=await env.DB.prepare(`SELECT detail FROM special_import_events WHERE import_id=?1 AND event_type='review'
    AND (detail LIKE 'GUARDED_MEXICAN_NIGHT:%' OR detail LIKE 'REVIEW_REQUIRED_MEXICAN_SCHEDULE:%')`).bind(source.id).all();
  const attention=category=>outcome('attention',{sourceIds:[source.id],detail:mexicanAlertDetail({day:scan.day,source,category})});
  if(source.processing_status==='staged' && source.validation_result==='ok') {
    if(events.some(e=>e.detail.startsWith('GUARDED_MEXICAN_NIGHT:'))) {
      // Published normally. Missing information is reported, never treated as a failure.
      const entries=unconfirmedMexicanEntries(mexicanReading({candidate_json:source.candidate_json}),groups,slots,ids);
      return entries.length ? outcome('attention',{cause:'mexican_night_incomplete',sourceIds:[source.id],
        detail:mexicanAlertDetail({day:scan.day,source,category:'Unconfirmed recurring entries',entries})}) : outcome('resolved');
    }
    return attention(events.length ? 'Printed schedule differs' : 'Publication held');
  }
  const observed=importAlertObservation(source,{eligible:true,resolution:'unresolved'});
  if(observed.state!=='attention') return outcome('pending');
  return attention(String(source.validation_reason ?? '').startsWith('Workers AI extraction failed:') ? 'AI extraction' : MEXICAN_FAILURE[observed.code]);
}

// Special events: a current post the event classifier recognized as a one-time
// promotion, but whose event was withheld for insufficient or conflicting
// evidence (date, hours, price). Distinct from the daily specials alert: the
// post never blocks or alerts the daily specials. Staff publishing, editing or
// removing the event resolves it; a post that no longer shows an event is not a failure.
const WITHDRAWN=/^Withheld: the Facebook post no longer shows an event/;
function assessEvent(scan,snap,now) {
  const outcome=(state,detail=null)=>({state,cause:'special_event_held',detail});
  const events=snap.data[8];
  if(!events) return outcome('suppressed');
  const sources=snap.data[0].filter(s=>currentSource(s,scan,now) && ['pending','accepted'].includes(s.review_status));
  const held=events.filter(e=>e.status==='review' && e.origin==='automation' && e.manual_locked===0 && !WITHDRAWN.test(e.review_reason ?? '')
    && sources.some(s=>s.fb_post_id===e.source_post_id))
    .sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  if(!held.length) return outcome('resolved');
  const source=sources.find(s=>s.fb_post_id===held[0].source_post_id);
  return {...outcome('attention',eventAlertDetail({day:scan.day,source,title:held[0].title,eventDate:held[0].event_date,reason:held[0].review_reason,count:held.length})),
    sourceIds:sources.filter(s=>held.some(e=>e.source_post_id===s.fb_post_id)).map(s=>s.id).sort(),
    failureIdentity:held.map(e=>[e.id,e.source_post_id,e.review_reason])};
}

function intentional(s,data,weekday) {
  const [,weeks,collections,groups]=data;
  if(weeks.length!==1 || !s.target_service) return false;
  const collection=collections.find(c=>c.weekly_special_id===weeks[0].id && c.kind==='week');
  const destinations=groups.filter(g=>g.collection_id===collection?.id && g.day_of_week===weekday && g.service===s.target_service);
  // Only a staff-disabled destination. A staff lock no longer keeps verified Facebook
  // content off the website, so a failed import for a locked slot is actionable.
  return destinations.length===1 && destinations[0].enabled===0;
}

function staffProtectionOnly(daily,data,day,weekday) {
  const blocked=Array.isArray(daily?.blocked)?daily.blocked:[];
  const detail=blocked.length && !daily.rejectedSources?.length ? dailyAlertDetail(daily,data,day,weekday) : null;
  return !!detail && detail.protectedCount===blocked.length;
}

// Stable publication failures, not changing scan snapshots. Keep each source
// version/service independent; related positions on that poster share a grace
// and notification. The complete business snapshot still fences every send.
async function dailyFailures(daily,food,cause,snap,scan,weekday,versionOf) {
  if(food.state!=='attention') return [];
  const groups=new Map();
  const add=(item,kind)=>{
    const ids=[...new Set(item.source_ids?.length?item.source_ids:item.source_id?[item.source_id]:daily.alertSnapshot?.sourceIds??[])].sort();
    let service=kind==='priceless'?'unpriced':item.service??'post';
    if(service==='unknown' && ids.length===1) {
      try {const c=JSON.parse(snap.data[0].find(s=>s.id===ids[0])?.candidate_json??'null');
        const heading=serviceFromEvidence(`${c?.day_evidence??''} ${c?.poster_evidence??''}`);
        if(!['unknown','conflict'].includes(heading))service=heading;
      } catch { /* Retain explicitly unknown scope. */ }
    }
    const versions=[...new Set(ids.map(id=>JSON.stringify(versionOf(id))))].sort();
    const key=JSON.stringify([versions,service]);
    if(!groups.has(key))groups.set(key,{ids,service,cause:item.cause??cause,blocked:[],rejected:[],priceless:[],required:[]});
    else groups.get(key).ids=[...new Set([...groups.get(key).ids,...ids])].sort();
    groups.get(key)[kind].push(item);
  };
  (daily.blocked??[]).forEach((b,index)=>{
    if(b.reason!==NEWER_STAFF_EDIT && !daily.alertSnapshot?.intentionalBlockedIndices?.includes(index))add(b,'blocked');
  });
  (daily.rejectedSources??[]).forEach(r=>add(r,'rejected'));
  (food.terminalFailures??[]).forEach(r=>add(r,'rejected'));
  (daily.pricelessOffers??[]).forEach(p=>add(p,'priceless'));
  if(daily.requiresWrite)(daily.requiredPublications??[]).forEach(p=>add(p,'required'));
  if(!groups.size)add({source_ids:daily.alertSnapshot?.sourceIds??JSON.parse(scan.source_ids),reason:cause},'blocked');
  const observations=[];
  for(const g of groups.values()) {
    const identity=[[...new Set(g.ids.map(id=>JSON.stringify(versionOf(id))))].sort(),g.service,[...new Set([...g.blocked,...g.rejected].map(i=>i.cause??i.reason??cause))].sort(),g.priceless.length?'unpriced':'',g.required.length?'publication_incomplete':''];
    const fingerprint=(await digest(identity)).slice(0,32);
    const retained=(daily.blocked??[]).filter((b,index)=>b.reason===NEWER_STAFF_EDIT||daily.alertSnapshot?.intentionalBlockedIndices?.includes(index));
    const detail=dailyAlertDetail({...daily,blocked:[...g.blocked,...retained],rejectedSources:g.rejected,pricelessOffers:g.priceless},snap.data,scan.day,weekday);
    observations.push({state:'attention',cause:g.cause,fingerprint,sourceIds:g.ids,sourceVersions:g.ids.map(versionOf),service:g.service,detail});
  }
  return observations.sort((a,b)=>{
    const time=o=>Math.min(...o.sourceIds.map(id=>Date.parse(snap.data[0].find(s=>s.id===id)?.fb_created_time)).filter(Number.isFinite));
    return time(a)-time(b)||a.fingerprint.localeCompare(b.fingerprint);
  });
}

async function assess(env,scan,snap) {
  // Daily classification and fallback editor links only use weeks covering today.
  const [imports,weeks,...rest]=snap.data;
  snap={...snap,data:[imports,weeks.filter(w=>w.week_start_date<=scan.day && w.week_end_date>=scan.day),...rest]};
  const now=Date.now(),w=deliveryWindow(new Date(now)),sourceIds=JSON.parse(scan.source_ids);
  const sources=snap.data[0].filter(s=>currentSource(s,scan,now));
  const eligible=sources.filter(s=>['pending','accepted'].includes(s.review_status));
  const verifiedTimes=await verifiedPostTimes(env,snap.data[0]);
  const versionOf=id=>{
    const source=snap.data[0].find(s=>s.id===id);
    return [source?.fb_post_id??id,source?.image_hash??null,source?.caption_hash??'',verifiedTimes.get(id)??null];
  };
  const daily=await reconcileToday(env,{sourceIds,today:scan.day,weekday:w.weekday,inspectOnly:true});
  let food=dailyPublicationObservation(daily),cause='publication_blocked';
  // Retries keep the same downstream veto as the publication pipeline.
  if(eligible.some(s=>['pending','processing'].includes(s.processing_status))) food={state:'pending'};
  else {
    const terminal=eligible.filter(s=>{
      if(dedicated(s) || daily.excludedSourceIds?.includes(s.id) || intentional(s,snap.data,w.weekday)) return false;
      // A current read-only reconciliation covers recoverable historical failed
      // evidence. Staged/ok alone never proves that publication succeeded.
      if(daily.alertSnapshot?.sources.some(row=>row.id===s.id)) return false;
      const caption=classifyCaption(s.caption);
      try {
        if(!validateCurrentDay({day_of_week:caption.day,day_evidence:s.caption,poster_evidence:s.caption},w.weekday,scan.day)) return false;
      } catch {return false;}
      return caption.day===w.weekday && ['week','ambiguous'].includes(caption.kind)
        && importAlertObservation(s,{eligible:true,resolution:'unresolved'}).state==='attention';
    });
    if(terminal.length) {
      const terminalFailures=terminal.map(s=>({source_id:s.id,service:s.target_service??'post',reason:s.validation_reason,
        cause:importAlertObservation(s,{eligible:true,resolution:'unresolved'}).code}));
      food={state:'attention',terminalFailures};
      cause=terminalFailures[0].cause;
    } else if(daily.requiresWrite && food.state!=='suppressed') food={state:'attention'};
    // Staff corrections newer than the post, as the only hold, are not a failure; no email.
    else if(food.state==='attention' && staffProtectionOnly(daily,snap.data,scan.day,w.weekday)) food={state:'suppressed'};
    else if(!eligible.length || !sourceIds.length) food={state:'suppressed'};
    else if(food.state==='unknown') food={state:'pending'};
    // Published without a printed price: not a failure, but staff are told.
    if(daily.pricelessOffers?.length && ['resolved','suppressed'].includes(food.state)) {food={state:'attention'};cause='publication_blocked';}
  }
  // Do not fabricate a failure from a failed image with no explicit current-day
  // specials caption. Unknown coverage is pending review, not claimed evidence.
  let delivery={state:'suppressed',cause:'delivery_failed'};
  const manual=snap.data[5].find(setting=>setting.key==='delivery_display')?.value ?? 'auto';
  const expected=await reconcileDelivery(env,{sourceIds,observedAt:new Date(now).toISOString(),inspectOnly:true});
  if(w.open && manual==='auto') {
    const saved=snap.data[6].find(s=>s.id===1);
    if(expected.expectedActive) delivery.state=resolveDeliveryDisplay(manual,saved,new Date(now))==='available'?'resolved':'attention';
    // A current poster printed delivery, but another current source (rejected,
    // conflicting or staff-excluded) withholds it. The fail-closed hold stays;
    // staff are told instead of the outage staying silent. Still-processing
    // sources report 'pending', never 'withheld'. An explicit cancellation is an
    // intentional outcome, not an outage.
    else if(expected.status==='withheld' && (expected.sourceOutcomes??[]).some(s=>s.status==='available')
      && !(expected.sourceOutcomes??[]).some(s=>s.status==='cancelled')) delivery.state='attention';
    else if(['pending','withheld'].includes(expected.status)) delivery.state='pending';
  }
  if(delivery.state==='attention') {
    delivery.sourceIds=(expected.sourceOutcomes??[]).filter(s=>s.status==='available').map(s=>s.id).sort();
    delivery.sourceVersions=delivery.sourceIds.map(versionOf);
    delivery.fingerprint=(await digest([[...new Set(delivery.sourceVersions.map(v=>JSON.stringify(v)))].sort(),'delivery_failed',w.expiresAt])).slice(0,32);
  }
  // Diagnostics for the email only; never part of the state, cause or proof.
  const detail=dailyAlertDetail(daily,snap.data,scan.day,w.weekday);
  const deliveryDetail=deliveryAlertDetail(snap.data,expected,now);
  if(detail) detail.delivery=deliveryDetail;
  delivery.detail={scope:'delivery',day:scan.day,weekday:detail?.weekday,delivery:deliveryDetail};
  const weekly=await assessWeekly(env,scan,snap,now,sourceIds);
  let wing={state:'pending',cause:'wing_wednesday_failed',detail:null};
  try {wing=await assessWing(env,scan,snap,now);} catch {safeError();}
  let mexican={state:'pending',cause:'mexican_night_failed',detail:null};
  try {mexican=await assessMexican(env,scan,snap,now);} catch {safeError();}
  let event={state:'pending',cause:'special_event_held',detail:null};
  try {event=assessEvent(scan,snap,now);} catch {safeError();}
  for(const observed of [mexican,event])if(observed.state==='attention') {
    observed.sourceVersions=observed.sourceIds.map(versionOf);
    observed.fingerprint=(await digest([[...new Set(observed.sourceVersions.map(v=>JSON.stringify(v)))].sort(),observed.cause,observed.failureIdentity??observed.detail?.category])).slice(0,32);
  }
  const images={};
  for(const source of sources) {
    const scope=`image_${(await digest(source.fb_post_id)).slice(0,24)}`;
    const caption=classifyCaption(source.caption);
    // Known daily/weekly/section failures keep their existing alert route.
    // Wrong-day evidence and staff decisions also retain their suppression.
    let covered=dedicated(source) || weeklySource(source) || caption.kind==='section' || intentional(source,snap.data,w.weekday)
      || (caption.day===w.weekday && ['week','ambiguous'].includes(caption.kind));
    if(Number.isInteger(caption.day) && caption.day>=0) {
      try {covered ||= !validateCurrentDay({day_of_week:caption.day,day_evidence:source.caption,poster_evidence:source.caption},w.weekday,scan.day);}
      catch {covered=true;}
    }
    const observation=covered?{state:'suppressed',cause:'automation_failed'}:imageImportObservation(source);
    const sourceVersions=[versionOf(source.id)];
    images[scope]={...observation,sourceIds:[source.id],sourceVersions,
      ...(observation.state==='attention'?{fingerprint:(await digest([sourceVersions,observation.cause,observation.category])).slice(0,32)}:{}),
      detail:imageAlertDetail({day:scan.day,source,category:observation.category})};
  }
  const failures=await dailyFailures(daily,food,cause,snap,scan,w.weekday,versionOf);
  for(const failure of failures)if(failure.detail)failure.detail.delivery=deliveryDetail;
  // Group a Wing hold only with an unsent failure from the SAME poster. A
  // different Lunch failure must not consume its grace period or notification.
  const related=wing.state==='attention'&&failures.find(f=>wing.sourceIds?.some(id=>f.sourceIds.includes(id)));
  if(related?.detail) {
    const {results:sent}=await env.DB.prepare("SELECT incident_key,proof_json FROM facebook_alert_incidents WHERE day=?1 AND scope='daily' AND dispatch_state<>'ready'").bind(scan.day).all();
    const coveredElsewhere=sent.some(row=>{
      try {const proof=JSON.parse(row.proof_json??'null');
        return proof?.fingerprint!==related.fingerprint && (proof?.wingFingerprint===wing.fingerprint
          || !proof?.fingerprint&&row.incident_key===`${scan.day}:daily:publication_blocked`);
      } catch {return row.incident_key===`${scan.day}:daily:publication_blocked`;}
    });
    if(!coveredElsewhere) {
      related.wingFingerprint=wing.fingerprint;
      related.detail.wingWednesday={reason:wing.detail?.reason,editorUrl:wing.detail?.editorUrl};
      if(detail)detail.wingWednesday=related.detail.wingWednesday;
      wing={...wing,state:'suppressed',fingerprint:undefined,detail:null};
    }
  }
  return {daily:{state:food.state,cause,detail,failures},delivery,weekly,wing,mexican,event,...images};
}

// Retain the first daily key for compatibility and sent history. Later distinct
// failures get stable keys. A legacy key is attributed only to sources already
// posted at its original observation, never to a later evening poster.
async function recordIndependent(env,scan,scope,code,observation,evidence,writeToken) {
  const base=`${scan.day}:${scope}:${code}`;
  const old=await env.DB.prepare('SELECT * FROM facebook_alert_incidents WHERE incident_key=?1').bind(base).first();
  let priorProof;try {priorProof=JSON.parse(old?.proof_json??'null');}catch { /* Legacy record. */ }
  let binding=priorProof?.fingerprint;
  const failures=observation.failures??(observation.state==='attention'&&observation.fingerprint?[observation]:[]);
  if(!binding)binding=(old?failures.find(f=>f.sourceVersions?.length&&f.sourceVersions.every(v=>Number.isFinite(v[3])&&v[3]<=old.first_seen_ms)):failures[0])?.fingerprint??(old?'legacy-retired':undefined);
  const active=failures.map(f=>({key:f.fingerprint===binding?base:`${base}:${f.fingerprint}`,observation:f}));
  const keys=active.map(f=>f.key);
  const state=['pending','suppressed'].includes(observation.state)?observation.state:'resolved';
  const statements=[env.DB.prepare(`UPDATE facebook_alert_incidents SET state=?3,observed_ms=?4
    WHERE day=?1 AND scope=?6 AND incident_key NOT IN (SELECT value FROM json_each(?2)) AND observed_ms<=?4
      AND EXISTS(SELECT 1 FROM facebook_alert_scans WHERE day=?1 AND token=?5 AND completed_ms IS NOT NULL)`)
    .bind(scan.day,JSON.stringify(keys),state,scan.started_ms,writeToken,scope)];
  for(const f of active)statements.push(recordVerified(env,scan,scope,f.observation,evidence,writeToken,f.key));
  // Keep the binding in a recovered base proof so a recurrence of another
  // source never inherits its sent timestamp. Do not create empty incidents.
  if(old&&!keys.includes(base))statements.push(recordVerified(env,scan,scope,{...observation,state,fingerprint:binding,
    ...(priorProof?.wingFingerprint?{wingFingerprint:priorProof.wingFingerprint}:{})},evidence,writeToken,base));
  return statements;
}

// Weekly Lunch and Wing Wednesday: the current failure has its own fingerprinted key.
// Every other incident of the day in that scope takes the current state (superseded by a newer,
// different failure, or resolved/pending/suppressed), so an unsent stale
// failure cannot send and a resolution clears all of them.
function recordFingerprinted(env,scan,scope,code,observation,evidence,writeToken) {
  const key=observation.state==='attention' && observation.fingerprint ? `${scan.day}:${scope}:${code}:${observation.fingerprint}` : '';
  const others=env.DB.prepare(`UPDATE facebook_alert_incidents SET state=?3,observed_ms=?4
    WHERE day=?1 AND scope='${scope}' AND incident_key<>?2 AND observed_ms<=?4
      AND EXISTS(SELECT 1 FROM facebook_alert_scans WHERE day=?1 AND token=?5 AND completed_ms IS NOT NULL)`)
    .bind(scan.day,key,observation.state==='attention'?'suppressed':observation.state,scan.started_ms,writeToken);
  return key ? [others,recordVerified(env,scan,scope,observation,evidence,writeToken,key)] : [others];
}

function recordVerified(env,scan,scope,observation,evidence,writeToken,incidentKey=null) {
  const code=scope.startsWith('image_')?'automation_failed':scope==='daily'?'publication_blocked':scope==='weekly'?'weekly_lunch_failed':scope==='wing'?'wing_wednesday_failed':scope==='mexican'?'mexican_night_failed':scope==='event'?'special_event_held':'delivery_failed';
  const deliveryEnd=Date.parse(deliveryWindow(new Date(scan.completed_ms)).expiresAt);
  const proof=JSON.stringify({version:PROOF_VERSION,token:scan.token,hash:evidence.hash,cause:observation.cause,parser:scan.parser,
    ...(observation.fingerprint?{fingerprint:observation.fingerprint}:{}),
    ...(observation.wingFingerprint?{wingFingerprint:observation.wingFingerprint}:{}),
    expires_ms:scope==='delivery' ? Math.min(scan.completed_ms+FRESH_MS,deliveryEnd) : scan.completed_ms+FRESH_MS});
  return env.DB.prepare(`INSERT INTO facebook_alert_incidents
    (incident_key,day,scope,code,state,first_seen_ms,observed_ms,due_ms,proof_json)
    SELECT ?1,?2,?3,?4,?5,?6,?6,?7,?8 WHERE EXISTS(SELECT 1 FROM facebook_alert_scans
      WHERE day=?2 AND token=?9 AND completed_ms IS NOT NULL)
      AND (?5='attention' OR EXISTS(SELECT 1 FROM facebook_alert_incidents WHERE incident_key=?1))
    ON CONFLICT(incident_key) DO UPDATE SET state=excluded.state,observed_ms=excluded.observed_ms,proof_json=excluded.proof_json,
      first_seen_ms=CASE WHEN facebook_alert_incidents.sent_ms IS NOT NULL OR (facebook_alert_incidents.state='attention' AND excluded.state='attention')
        THEN facebook_alert_incidents.first_seen_ms ELSE excluded.first_seen_ms END,
      due_ms=CASE WHEN facebook_alert_incidents.sent_ms IS NOT NULL OR (facebook_alert_incidents.state='attention' AND excluded.state='attention')
        THEN facebook_alert_incidents.due_ms ELSE excluded.due_ms END
    WHERE excluded.observed_ms>=facebook_alert_incidents.observed_ms`)
    .bind(incidentKey ?? `${scan.day}:${scope}:${code}`,scan.day,scope,code,observation.state,scan.started_ms,
      scan.completed_ms+ALERT_GRACE_MS,proof,writeToken);
}

export async function revalidateAlert(env,row,{withEvidence=false}={}) {
  if(!active(env) || !row.proof_json) return false;
  const now=Date.now(),w=deliveryWindow(new Date(now));
  if(w.day!==row.day || hour(now)<7 || (row.scope==='delivery' && !w.open)) return false;
  const proof=JSON.parse(row.proof_json);
  if(![1,PROOF_VERSION].includes(proof.version) || proof.parser!==parserVersionFor(env)
    || !Number.isSafeInteger(proof.expires_ms) || now>=proof.expires_ms) return false;
  const scan=await env.DB.prepare('SELECT * FROM facebook_alert_scans WHERE day=?1 AND token=?2')
    .bind(row.day,proof.token).first();
  if(!scan?.completed_ms || scan.evaluation_state!=='complete' || !scan.evaluated_ms || !scan.source_ids || scan.completed_ms>now || now-scan.completed_ms>FRESH_MS) return false;
  const before=await snapshot(env,scan,proof.version);
  if(!before || before.hash!==proof.hash) return false;
  const assessed=(await assess(env,scan,before))[row.scope];
  const outcome=row.scope==='daily' && proof.fingerprint ? assessed?.failures?.find(f=>f.fingerprint===proof.fingerprint) : assessed;
  const after=await snapshot(env,scan,proof.version,before.targets);
  // A weekly or Wing Wednesday proof authorizes only the same failure fingerprint.
  const valid=outcome?.state==='attention' && outcome.cause===proof.cause && after?.hash===proof.hash
    && (!(row.scope.startsWith('image_')||['weekly','wing','mexican','event','delivery'].includes(row.scope)) || (!!proof.fingerprint && outcome.fingerprint===proof.fingerprint
      && (!['weekly','wing'].includes(row.scope)||row.incident_key.endsWith(`:${proof.fingerprint}`))));
  return valid && withEvidence?{...after,detail:outcome.detail ?? null}:valid;
}

export async function dispatchVerifiedAlerts(env,{send,timeoutMs}={}) {
  if(!active(env)) return {status:'disabled'};
  // Mock transport is a function injected by tests, never an environment URL.
  // Provider configuration is resolved before any incident is claimed or fenced.
  const transport=env.SPECIALS_ALERT_MODE==='MOCK'?send:await alertTransport(env);
  if(typeof transport!=='function') {
    if(env.SPECIALS_ALERT_MODE!=='EMAIL') return {status:'disabled'};
    console.error('Facebook alert email transport is unconfigured');
    return {status:'unconfigured'};
  }
  try {
    const counts={sent:0,uncertain:0,superseded:0};
    for(let i=0;i<MAX_DISPATCH_PER_RUN;i++) {
      const result=await dispatchAlert(env.DB,transport,{enabled:true,requireProof:true,revalidate:row=>revalidateAlert(env,row,{withEvidence:true}),timeoutMs});
      if(result.status==='idle') break;
      if(Object.hasOwn(counts,result.status)) counts[result.status]++;
    }
    console.log('Facebook alert dispatch',counts);
    return counts;
  } catch {safeError();return {status:'unavailable'};}
}

// Content-free health data for independent monitoring. Even an empty database
// returns counts; a missing heartbeat must not be mistaken for a healthy zero.
export async function readAlertHealth(env,now=Date.now()) {
  const day=deliveryWindow(new Date(now)).day;
  return env.DB.prepare(`SELECT
    (SELECT MAX(evaluated_ms) FROM facebook_alert_scans WHERE evaluation_state='complete') AS last_completed_ms,
    (SELECT MAX(completed_ms) FROM facebook_alert_scans) AS last_scan_completed_ms,
    (SELECT count(*) FROM facebook_alert_scans WHERE day=?1 AND completed_ms IS NULL) AS incomplete_scans,
    (SELECT count(*) FROM facebook_alert_scans WHERE day=?1 AND evaluation_state='pending') AS pending_evaluations,
    (SELECT count(*) FROM facebook_alert_scans WHERE day=?1 AND evaluation_state='failed') AS failed_evaluations,
    (SELECT count(*) FROM facebook_alert_scans WHERE day=?1 AND evaluation_state='skipped') AS skipped_evaluations,
    (SELECT count(*) FROM facebook_alert_incidents WHERE dispatch_state='uncertain') AS uncertain_sends,
    count(*) AS actionable,
    COALESCE(sum(CASE WHEN last_error='send_failed' THEN 1 ELSE 0 END),0) AS send_failures
    FROM facebook_alert_incidents WHERE day=?1 AND state='attention' AND sent_ms IS NULL`).bind(day).first();
}

export async function finishAlertScan(env,context,sourceIds,options={}) {
  if(!context || !active(env)) return;
  const mark=async(state,error)=>env.DB.prepare(`UPDATE facebook_alert_scans
    SET evaluation_state=?3,evaluation_error=?4,evaluated_ms=NULL
    WHERE day=?1 AND token=?2 AND evaluation_state<>'complete'`)
    .bind(context.day,context.token,state,error).run();
  try {
    const now=Date.now();
    if(deliveryWindow(new Date(now)).day!==context.day || hour(now)<7 || hour(now)>=20) {
      await mark('skipped','outside_window');return;
    }
    const result=await env.DB.prepare(`UPDATE facebook_alert_scans SET source_ids=?3,completed_ms=?4
      WHERE day=?1 AND token=?2 AND evaluation_state<>'complete'`).bind(context.day,context.token,JSON.stringify([...new Set(sourceIds)].sort()),now).run();
    if(result.meta?.changes!==1) return;
    const scan=await env.DB.prepare('SELECT * FROM facebook_alert_scans WHERE day=?1 AND token=?2').bind(context.day,context.token).first();
    if(!scan) return;
    const before=await snapshot(env,scan);
    if(!before) {await mark('skipped','evidence_changed');return;}
    const outcomes=await assess(env,scan,before),after=await snapshot(env,scan,PROOF_VERSION,before.targets);
    if(after?.hash!==before.hash) {await mark('skipped','evidence_changed');return;}
    // D1 executes this batch in one transaction. Check the full snapshot once,
    // then gate every incident write on a token issued only by that check.
    // The last statement restores the scan token used by the proofs. The
    // temporary token is never visible to dispatch or another transaction.
    const fence=alertEvidenceFence(before,4);
    const writeToken=`evaluation:${crypto.randomUUID()}`;
    const imageScopes=Object.keys(outcomes).filter(scope=>scope.startsWith('image_'));
    const persisted=await env.DB.batch([
      env.DB.prepare(`UPDATE facebook_alert_scans SET token=?3
        WHERE day=?1 AND token=?2 AND completed_ms IS NOT NULL ${fence.sql}`)
        .bind(scan.day,scan.token,writeToken,...fence.args),
      ...await recordIndependent(env,scan,'daily','publication_blocked',outcomes.daily,before,writeToken),
      ...await recordIndependent(env,scan,'delivery','delivery_failed',outcomes.delivery,before,writeToken),
      ...await recordIndependent(env,scan,'mexican','mexican_night_failed',outcomes.mexican,before,writeToken),
      ...await recordIndependent(env,scan,'event','special_event_held',outcomes.event,before,writeToken),
      ...recordFingerprinted(env,scan,'weekly','weekly_lunch_failed',outcomes.weekly,before,writeToken),
      ...recordFingerprinted(env,scan,'wing','wing_wednesday_failed',outcomes.wing,before,writeToken),
      // A removed/superseded post cannot leave an unsent technical alert live.
      env.DB.prepare(`UPDATE facebook_alert_incidents SET state='suppressed',observed_ms=?2
        WHERE day=?1 AND scope GLOB 'image_*' AND observed_ms<=?2
          AND scope NOT IN (SELECT value FROM json_each(?3))
          AND EXISTS(SELECT 1 FROM facebook_alert_scans WHERE day=?1 AND token=?4 AND completed_ms IS NOT NULL)`)
        .bind(scan.day,scan.started_ms,JSON.stringify(imageScopes),writeToken),
      ...(await Promise.all(imageScopes.map(scope=>recordIndependent(env,scan,scope,'automation_failed',outcomes[scope],before,writeToken)))).flat(),
      env.DB.prepare(`UPDATE facebook_alert_scans SET token=?3,evaluated_ms=?4,evaluation_state='complete',evaluation_error=NULL
        WHERE day=?1 AND token=?2`).bind(scan.day,writeToken,scan.token,Date.now()),
    ]);
    if(persisted.at(-1).meta?.changes!==1) {await mark('skipped','evidence_changed');return;}
    console.log('Facebook alert observation',{daily:outcomes.daily.state,delivery:outcomes.delivery.state,weekly:outcomes.weekly.state,wing:outcomes.wing.state,mexican:outcomes.mexican.state,event:outcomes.event.state});
    await dispatchVerifiedAlerts(env,options);
    console.log('Facebook alert health',await readAlertHealth(env,now));
    // Bounded retention, never deletes this day's sent deduplication records.
    await env.DB.prepare(`DELETE FROM facebook_alert_incidents WHERE incident_key IN
      (SELECT incident_key FROM facebook_alert_incidents WHERE observed_ms<?1 AND dispatch_state<>'uncertain' LIMIT 100)`)
      .bind(now-14*86400000).run();
    await env.DB.prepare('DELETE FROM facebook_alert_scans WHERE started_ms<?1').bind(now-14*86400000).run();
  } catch {
    try {await mark('failed','evaluation_failed');} catch { /* Missing/stale completion remains unhealthy during D1 outage. */ }
    safeError();
  }
}
