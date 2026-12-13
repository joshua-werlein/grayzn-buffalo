import { chicagoCalendarDate, isIsoCalendarDate, mondayForIsoDate, calendarDayOfWeek, calendarDatesFrom } from './weekly-specials';
import { visibleGroups, displayedSpecial, DAY_NAMES } from './specials-store';
import { mexicanNightDetailVisible } from './mexican-night-visibility.js';
import { chicagoMidnight } from './analytics';
import { eventState } from './special-events';
import { plainValue } from '../../workers/fb-feed/alert-detail.js';
import { applySharedWeeklyLunchPrice, validateWeeklyLunch, canonicalizeSlotContent } from '../../workers/fb-feed/reconcile.js';
import { routeEventSource, eventCue, isEventMessage, retailPromotionCue } from '../../workers/fb-feed/events.js';
import { IMAGE_VERIFICATION_CONFLICT, normalizeWeeklyRange, factKey, noActionableSpecials } from '../../workers/fb-feed/evidence.js';
import {approvalEvents} from '../../workers/fb-feed/staff-review.js';
import {readWingAttention,wingHoldReason} from '../../workers/fb-feed/wing-review.js';
import {isWingOffer} from '../../workers/fb-feed/wing-night.js';
import {splitMexicanItem} from './mexican-item.js';
import {WING_OPTIONS_GROUP,wingOptionPositions} from './wing-wednesday.js';

const MAX_IMPORTS = 30, MAX_JSON = 24000;
// Facebook stores offsets as +0000; SQLite date functions only accept +00:00, Z or no offset.
const SQL_CREATED = `CASE WHEN fb_created_time GLOB '????-??-??[T ]??:??:??*[+-][0-9][0-9][0-9][0-9]'
  THEN substr(fb_created_time,1,length(fb_created_time)-2)||':'||substr(fb_created_time,-2) ELSE fb_created_time END`;
export const reviewText = (value: unknown, max = 180): string => plainValue(typeof value === 'string' ? value : '', max);
export function reviewTimestamp(value: unknown): string {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(value)) return '';
  const iso=value.replace(' ','T') + (/Z$|[+-]\d{2}:?\d{2}$/.test(value)?'':'Z');
  const time=new Date(iso);
  return Number.isFinite(time.getTime())?time.toISOString().slice(0,19).replace('T',' '):'';
}
// Staff-facing Chicago time for a reviewTimestamp() value (UTC stays in troubleshooting).
export function reviewLocalTime(utc: string): string {
  const time=new Date(utc.replace(' ','T')+'Z');
  return utc && Number.isFinite(time.getTime()) ? time.toLocaleString('en-US',{timeZone:'America/Chicago',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '';
}
export function reviewServiceTime(value: unknown): string {
  return typeof value==='string' && value.length<=80 && /^[\d\sAPMapm:.–—-]+$/.test(value) ? value : reviewText(value,80);
}
export function reviewDate(input: string | null, now = new Date()): string {
  const day = input ?? chicagoCalendarDate(now);
  const today = chicagoCalendarDate(now);
  if (!isIsoCalendarDate(day)) throw Error('Choose a valid date within the last 30 days.');
  const days = Math.round((Date.parse(today + 'T12:00:00Z') - Date.parse(day + 'T12:00:00Z')) / 86400000);
  if (days < 0 || days > 29) throw Error('Choose a valid date within the last 30 days.');
  return day;
}
export function parseReviewEvidence(value: unknown): any {
  if (typeof value !== 'string' || value.length > MAX_JSON) return null;
  try { const parsed = JSON.parse(value.replace(/^```(?:json)?\s*|\s*```$/g, '')); return parsed && typeof parsed === 'object' ? parsed : null; }
  catch { return null; }
}

// A pin or either stored projection identifies a section import, even if
// the other copy is missing or malformed. Never offer it to the legacy form.
export function isSectionImport(source: any): boolean {
  return String(source.classification_reason ?? '').startsWith('section-proof/')
    || [source.extracted_json,source.candidate_json].some(value =>
      Object.prototype.hasOwnProperty.call(parseReviewEvidence(value) ?? {},'section_proof'));
}
export function facebookLink(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' || !['facebook.com','www.facebook.com','m.facebook.com'].includes(url.hostname) || url.username || url.password || url.port) return null;
    url.search = ''; url.hash = ''; return url.href;
  } catch { return null; }
}
export function reviewReason(value: unknown): string {
  const text = typeof value === 'string' ? value : '';
  if(text.startsWith('STAFF_DISMISS:')) return 'Staff removed this post from the review list.';
  if(text.startsWith('STAFF_RESTORE:')) return 'Staff restored this post to the review list.';
  if(text.startsWith('STAFF_APPROVAL:')) return 'Staff-confirmed publication; approved values and prior values are retained in the import audit.';
  if (text.startsWith('GUARDED_AUTO_CONFLICT:')) {
    const reasons = new Map<string,number>();
    for (const match of text.slice(0,6000).matchAll(/"reason"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
      try { const reason=reviewText(JSON.parse(match[1]),180); if(reason) reasons.set(reason,(reasons.get(reason)??0)+1); } catch { /* Truncated historical audit. */ }
    }
    return reasons.size ? [...reasons].slice(0,8).map(([reason,count])=>`${reason} (${count} ${count===1?'item':'items'})`).join('; ')
      : 'Publication held; complete reconciliation detail is unavailable.';
  }
  return reviewText(text,600);
}
export function importOutcome(source: any, events: any[]) {
  // Dismiss/restore only change list membership, never publication status.
  events=events.filter(e=>!/^STAFF_(?:DISMISS|RESTORE):/.test(e.detail??''));
  const approvals=approvalEvents(events);
  if(approvals.some((a: any)=>a.complete)) return {status:'Staff Approved',reason:'Approved and published by staff. Saved values stay until a newer Facebook post replaces them.'};
  if(approvals.length) return {status:'Partially Staff Approved',reason:'Selected offers were published and protected. Remaining offers still need review.'};
  if(source.validation_reason===IMAGE_VERIFICATION_CONFLICT)
    return {status:'Held',reason:'The image readings conflict. Check the original poster and any existing event before publishing.'};
  const raw=parseReviewEvidence(source.extracted_json)??parseReviewEvidence(source.candidate_json);
  // A complete reading with nothing to publish (closure, greeting, announcement):
  // kept for the record, never a staff task. Same structural test as the Worker.
  if(!['pending','processing'].includes(source.processing_status) && noActionableSpecials(raw,source.caption))
    return {status:'No Specials',reason:'No specials were found in this post (for example a closure, greeting or general announcement). Nothing was published from it; it is kept for the record.'};
  if(['mexican-night','weekly-lunch'].includes(raw?.type)) events=events.filter(e=>!/^GUARDED_AUTO(?::|_CONFLICT:)/.test(e.detail??''));
  const latest = events.find(e => e.event_type === 'review');
  const detail = typeof latest?.detail === 'string' ? latest.detail : '';
  // Slots this post published in any recorded run: a later run with nothing new
  // to write (0 slots) or a cleared conflict must not hide an earlier publication.
  const count = Math.max(0, ...events.filter(e => e.event_type === 'review' && /^GUARDED_(?:AUTO|WEEKLY_LUNCH|MEXICAN_NIGHT):/.test(e.detail ?? ''))
    .map(e => Number(e.detail.match(/; (\d+) (?:slot|item)\(s\)/)?.[1] ?? 0)));
  const conflict = /CONFLICT|blocked proposals|no publication/i.test(detail);
  const status = conflict ? (count > 0 ? 'Partially Published' : 'Held') : count > 0 ? 'Published'
    : source.processing_status === 'failed' ? 'Failed'
    : source.validation_result === 'rejected' ? 'Held'
    : ['pending','processing'].includes(source.processing_status) ? 'Processing' : 'Staged — publication unconfirmed';
  return {status, reason: reviewReason(detail || source.validation_reason || source.classification_reason) || 'No publication audit is available.'};
}
// Staff-facing grouping of importOutcome() statuses: one of four plain labels
// (plus Processing while the worker is still running).
const NEEDS_REVIEW: Record<string,string>={
  'Partially Staff Approved':'Some offers were approved by staff. The rest still need a look.',
  'Partially Published':'Some specials were published automatically. The rest were held for staff to check.',
  'Held':'Automation did not publish this post. Check it against Facebook and approve it, or fix the day in the editor.',
};
export function statusBadge(status: string) {
  if(status==='Staff Approved') return {label:'Staff Approved',tone:'approved',help:'Staff checked and published this post. Only a newer verified Facebook update can replace these values automatically.'};
  if(status==='Published') return {label:'Published',tone:'published',help:'Automation published this post to the website. No action needed.'};
  if(status==='Failed') return {label:'Failed',tone:'failed',help:'Automation could not read or publish this post. Check it against Facebook and fix the specials if needed.'};
  if(status==='No Specials') return {label:'No Specials',tone:'neutral',help:'This post has no specials (for example a closure, greeting or announcement). Nothing to publish and no action needed.'};
  if(status==='Processing') return {label:'Processing',tone:'neutral',help:'Automation is still working on this post. Check back shortly.'};
  return {label:'Needs Review',tone:'review',help:NEEDS_REVIEW[status]??'Automation could not confirm this post was published. Check it against Facebook and approve it, or fix the day in the editor.'};
}
export function protectionLabel(protection: string) {
  return protection.startsWith('Until') ? 'Edited by staff — until a newer Facebook post'
    : protection.startsWith('Yes') ? 'Edited by staff — older lock, kept' : 'Automation can update';
}
function sourceDate(value: unknown): string | null {
  const date = new Date(String(value));
  return Number.isFinite(date.getTime()) ? chicagoCalendarDate(date) : null;
}
function weeklyMatches(raw: any, source: any, week: any): boolean {
  if (!week) return false;
  const day = sourceDate(source.fb_created_time);
  if (!day) return false;
  if (!raw.date_range) return mondayForIsoDate(day) === week.week_start_date;
  const match = /^(\d{1,2})\/(\d{1,2})-(\d{1,2})\/(\d{1,2})$/.exec(raw.date_range);
  if (!match || calendarDayOfWeek(week.week_start_date) !== 1) return false;
  const friday = calendarDatesFrom(week.week_start_date, 5)[4];
  const year = Number(week.week_start_date.slice(0,4)), sourceYear = Number(day.slice(0,4));
  return [sourceYear,sourceYear+1].includes(year) && Number(week.week_start_date.slice(5,7)) === +match[1]
    && Number(week.week_start_date.slice(8)) === +match[2] && Number(friday.slice(5,7)) === +match[3] && Number(friday.slice(8)) === +match[4];
}
export function extractedForDay(source: any, day: string, week: any) {
  const raw = parseReviewEvidence(source.candidate_json) ?? parseReviewEvidence(source.extracted_json);
  if (!raw) return {values: [] as string[], scope: 'Missing or malformed extraction', relevant: sourceDate(source.fb_created_time) === day};
  if (raw.type === 'weekly-lunch') {
    if (!weeklyMatches(raw,source,week)) return {values: [], scope: 'Weekly date association unavailable', relevant: sourceDate(source.fb_created_time) === day};
    try {
      const weekly = applySharedWeeklyLunchPrice(validateWeeklyLunch(normalizeWeeklyRange(raw)));
      return {values: weekly.entries.filter((e: any) => e.day_of_week === calendarDayOfWeek(day)).map((e: any) => reviewText(e.content)), scope: 'Weekly Lunch', relevant: true};
    } catch { return {values: [], scope: 'Malformed weekly extraction', relevant: true}; }
  }
  if (raw.type === 'mexican-night') return {values: Array.isArray(raw.groups) ? raw.groups.slice(0,12).flatMap((g: any) => Array.isArray(g?.items) ? g.items.slice(0,4).map((i: any) => reviewText([i?.title,i?.description].filter(v => typeof v === 'string').join(' '),300)) : []) : [], scope: 'Mexican Night', relevant: sourceDate(source.fb_created_time) === day};
  const values = Array.isArray(raw.offers) ? raw.offers.slice(0,20).map((o: any) => reviewText(o?.content))
    : Array.isArray(raw) ? raw.slice(0,12).filter((g: any) => g?.day_of_week === calendarDayOfWeek(day)).flatMap((g: any) => Array.isArray(g.items) ? g.items.slice(0,4).map((i: any) => reviewText([i?.content,i?.price].filter(v => typeof v === 'string').join(' '))) : []) : [];
  let scope='Daily specials';
  const retail=retailPromotionCue(raw);
  if (retail || raw?.section_proof || source.validation_reason===IMAGE_VERIFICATION_CONFLICT) {
    const date=sourceDate(source.fb_created_time);
    const route=date && routeEventSource({candidate:raw,caption:source.caption,postDate:date,canonicalize:canonicalizeSlotContent});
    if (route && route.route==='event') scope='Special Event';
    else if (retail) scope='Gift card promotion';
  }
  return {values:values.filter(Boolean),scope,relevant:sourceDate(source.fb_created_time)===day};
}
// Facebook is the canonical source (docs/facebook-specials-source-of-truth.md): no
// website value is protected from a newer verified post. A staff edit or approval is
// kept only against posts published before it. A lock saved before edit times were
// recorded cannot be shown older than any post, so automation keeps it (guarded-auto.js).
export function protectedValue(slot: any): string {
  if (slot.manual_edited_at) return 'Until a newer Facebook post — staff edit';
  if (slot.manual_locked === 1 && (slot.content?.trim() || slot.price?.trim())) return 'Legacy staff edit — replaceable by newer Facebook evidence';
  return 'No — a verified Facebook post replaces it; other publication safeguards still apply';
}
// Each post's Wing Wednesday decision. It is optional: a failure here leaves the daily,
// weekly and Mexican Night review exactly as it was.
async function readWingDecisions(env: any, query: (sql: string, ...args: any[]) => Promise<any[]>, ids: string) {
  try {
    const [decisions,attention,slots]=await Promise.all([
      query('SELECT import_id,outcome,detail FROM wing_wednesday_decisions WHERE import_id IN (SELECT value FROM json_each(?1)) LIMIT 31',ids),
      readWingAttention(env),
      query('SELECT position,content FROM special_slots WHERE group_id=?1 ORDER BY position LIMIT 4',WING_OPTIONS_GROUP),
    ]);
    const current=slots.filter((s: any)=>(s.content??'').trim());
    const title=(position: number)=>splitMexicanItem(slots.find((s: any)=>s.position===position)?.content ?? '').title;
    const spots=wingOptionPositions(slots);
    return (source: any)=>{
      const decision=decisions.find((d: any)=>d.import_id===source.id);
      if(!decision) return null;
      const raw=parseReviewEvidence(source.candidate_json)??parseReviewEvidence(source.extracted_json);
      const offers=Array.isArray(raw?.offers) ? raw.offers.filter(isWingOffer) : [];
      return {outcome:decision.outcome,reason:reviewText(wingHoldReason(decision.detail),300),attention:attention?.import_id===source.id,revision:attention?.revision ?? 0,
        unresolvedMask:attention?.unresolved_mask ?? 0,
        proposed:offers.flatMap((o: any)=>[o.content,o.evidence].filter((v: unknown)=>typeof v==='string' && v.trim()).map((v: string)=>reviewText(v))).filter((v: string,i: number,all: string[])=>all.indexOf(v)===i),
        current:current.map((s: any)=>reviewText(s.content)),boneIn:title(spots.boneIn),boneless:title(spots.boneless),boneInBit:1<<(spots.boneIn-1),bonelessBit:1<<(spots.boneless-1),editor:'/admin/specials#wing-form'};
    };
  } catch { return ()=>null; }
}
// Prefill for "Publish as a Special Event". Staff check and correct every field
// before saving; createEvent() validates it again. kind 'event': the event
// classifier recognized a one-time promotion (a holiday, game day or similar) and
// withheld it, so the event form is the recommended way to publish. kind
// 'override': an ordinary daily-specials reading; the event form is only a
// collapsed fallback for a misclassified event poster. A daily-specials poster
// whose specials are already on the website is offered neither (see readAutomationReview).
export function eventDraftFor(source: any, day: string) {
  if (source.validation_reason===IMAGE_VERIFICATION_CONFLICT) return null;
  const raw = parseReviewEvidence(source.candidate_json) ?? parseReviewEvidence(source.extracted_json);
  if (!Array.isArray(raw?.offers) || !raw.offers.length) return null;
  const weekday = calendarDayOfWeek(day);
  let routed: any = null;
  try { routed = routeEventSource({candidate: raw, caption: String(source.caption ?? ''), postDate: day, canonicalize: canonicalizeSlotContent}); }
  catch { /* Staff fill the fields. */ }
  if (routed?.route==='retail') return null;
  const draft = routed?.route === 'event' && !routed.cancellation ? routed.draft ?? null : null;
  const canonical = (text: string) => { try { return canonicalizeSlotContent(text, weekday, 'custom'); } catch { return ''; } };
  const heading = reviewText(String(raw.poster_evidence ?? ''), 80);
  // Greetings and conditions are the Event Message, never a priced special.
  const lines = raw.offers.slice(0,8).filter((o: any) => typeof o?.content === 'string' && o.content.trim());
  const offers = draft?.offers?.length ? draft.offers : lines.filter((o: any) => !isEventMessage(o)).map((o: any) => canonical(o.content)).filter(Boolean);
  const details = draft ? draft.details : [...new Set(lines.filter((o: any) => isEventMessage(o)).map((o: any) => canonical(o.content)).filter(Boolean))].join('\n');
  return {kind: draft ? 'event' as const : 'override' as const, values: {
    title: reviewText(draft?.title ?? (eventCue(heading) ? canonical(heading) : ''), 80),
    event_date: draft?.event_date && draft.event_date >= day ? draft.event_date : day,
    hours: draft?.start_time && draft?.end_time ? 'hours' as const : 'all-day' as const,
    start_time: draft?.start_time ?? null, end_time: draft?.end_time ?? null, time_text: '', display_from: null,
    offers: offers.slice(0,4).map((o: string) => reviewText(o, 150)).filter(Boolean),
    details: String(details ?? '').slice(0,300)}};
}
// An override is offered only when nothing from the post reached the website and
// staff have not approved any of it: the event can then never duplicate or
// replace a published daily special. createEvent() repeats this check.
function eventOptionFor(source: any, day: string, published: boolean, audit: any[]) {
  const option = eventDraftFor(source, day);
  if (!option || option.kind === 'event') return option;
  return published || approvalEvents(audit).length ? null : option;
}
export async function readAutomationReview(env: any, day: string, now = new Date()) {
  reviewDate(day, now);
  const query = async (sql: string, ...args: any[]) => (await env.DB.prepare(sql).bind(...args).all()).results ?? [];
  const from = new Date(mondayForIsoDate(day) + 'T12:00:00Z'); from.setUTCDate(from.getUTCDate()-1);
  const until = calendarDatesFrom(day,2)[1];
  const imports = await query(`SELECT id,fb_post_id,fb_created_time,fetched_at,processed_at,permalink_url,target_collection_id,substr(caption,1,1000) caption,
    processing_status,review_status,validation_result,substr(validation_reason,1,600) validation_reason,substr(classification_reason,1,600) classification_reason,
    CASE WHEN length(candidate_json)<=24000 THEN candidate_json END candidate_json,
    CASE WHEN length(extracted_json)<=24000 THEN extracted_json END extracted_json
    FROM special_imports WHERE julianday(${SQL_CREATED})>=julianday(?1) AND julianday(${SQL_CREATED})<julianday(?2) ORDER BY fetched_at DESC,id DESC LIMIT 31`,new Date(chicagoMidnight(from.toISOString().slice(0,10))).toISOString(),new Date(chicagoMidnight(until)).toISOString());
  const selected = imports.slice(0,MAX_IMPORTS);
  const ids = JSON.stringify(selected.map((i: any) => i.id));
  const events = await query(`SELECT e.id,e.import_id,e.event_type,
    CASE WHEN e.detail LIKE 'STAFF_APPROVAL:%' THEN 'STAFF_APPROVAL:'||json_object('version',1,'complete',json_extract(substr(e.detail,16),'$.complete'),'rows',json('[]'))
    ELSE substr(e.detail,1,6000) END detail,e.occurred_at
    FROM special_import_events e WHERE e.import_id IN (SELECT value FROM json_each(?1))
    AND e.id IN (SELECT h.id FROM special_import_events h WHERE h.import_id=e.import_id ORDER BY h.id DESC LIMIT 8)
    ORDER BY e.id DESC LIMIT 240`,ids);
  const weeks = await query(`SELECT w.id,w.week_start_date,w.week_end_date,c.id collection_id FROM weekly_specials w
    JOIN special_collections c ON c.weekly_special_id=w.id AND c.kind='week'
    WHERE w.week_start_date<=?1 AND w.week_end_date>=?1 ORDER BY w.id LIMIT 2`,day);
  const week = weeks.length === 1 ? weeks[0] : null;
  const collections = await query("SELECT id,updated_at FROM special_collections WHERE id='mexican-night' LIMIT 1");
  const collectionIds = JSON.stringify([...(week ? [week.collection_id] : []),...collections.map((c: any)=>c.id)]);
  const groups = await query(`SELECT id,collection_id,day_of_week,service,label,service_time,sort,enabled FROM special_groups
    WHERE collection_id IN (SELECT value FROM json_each(?1)) AND (collection_id='mexican-night' OR day_of_week=?2)
    ORDER BY sort,id LIMIT 65`,collectionIds,calendarDayOfWeek(day));
  if (groups.length > 64) throw Error('Too many saved groups to compare safely.');
  const slots = await query(`SELECT s.* FROM special_slots s WHERE s.group_id IN (SELECT value FROM json_each(?1)) ORDER BY s.group_id,s.position LIMIT 257`,JSON.stringify(groups.map((g: any)=>g.id)));
  if (slots.length > 256) throw Error('Too many saved values to compare safely.');
  const withSlots = groups.map((g: any)=>({...g,slots:slots.filter((s: any)=>s.group_id===g.id)}));
  const publicGroups = visibleGroups(withSlots.filter((g: any)=>g.collection_id===week?.collection_id));
  const currentGroups = withSlots.map((g: any)=>({...g,label:reviewText(g.label),time:reviewServiceTime(g.service_time),
    visibility:g.collection_id==='mexican-night' ? (mexicanNightDetailVisible(collections[0]?.updated_at,now) ? 'Shown on the website now' : 'Saved — not shown right now (outside Mexican Night dates)')
      : !g.enabled ? 'Saved but hidden' : !publicGroups.some(p=>p.id===g.id) ? 'Saved but not shown (empty or a duplicate)'
      : day < chicagoCalendarDate(now) ? 'Past date — no longer on the specials board'
      : 'Shown on the specials board',
    slots:g.slots.filter((s: any)=>(s.content??'').trim() || s.price).map((s: any)=>({position:s.position,value:reviewText(displayedSpecial(s),300),visibility:g.collection_id==='mexican-night' ? (g.enabled===1 && mexicanNightDetailVisible(collections[0]?.updated_at,now)?'Shown in the current Mexican Night window':'Saved — not shown right now') : day<chicagoCalendarDate(now)?'Past date — not shown':publicGroups.some(p=>p.id===g.id && p.slots.some(v=>v.position===s.position))?'Shown on the specials board':'Saved but not shown (hidden or a duplicate)',owner:s.origin==='automation'?'Automation':s.manual_locked===1?'Staff corrected':s.origin==='manual'?'Recurring default':'Older saved value',protection:protectedValue(s)}))}));
  let specialEvents: any[] = [], eventsUnavailable = false;
  try {
    // This day's events, and any event linked to one of this day's posts (a staff
    // event published from a held post may be scheduled for a later date).
    specialEvents = await query(`SELECT id,title,event_date,start_time,end_time,status,origin,manual_locked,source_import_id,source_post_id,review_reason
      FROM special_events WHERE event_date=?1 OR source_post_id IN (SELECT value FROM json_each(?2)) ORDER BY id LIMIT 21`,day,JSON.stringify(selected.map((i: any)=>i.fb_post_id)));
    if(specialEvents.length>20) throw Error('Event limit');
    const offers = await query(`SELECT event_id,content FROM special_event_offers WHERE event_id IN (SELECT value FROM json_each(?1)) ORDER BY event_id,position LIMIT 80`,JSON.stringify(specialEvents.map(e=>e.id)));
    specialEvents = specialEvents.map(e=>({...e,title:reviewText(e.title),reason:reviewText(e.review_reason,600),values:offers.filter((o: any)=>o.event_id===e.id).map((o: any)=>reviewText(o.content)),visibility:e.status==='published' && eventState(e,now)!=='expired'?'Visible on the public site':'Saved; not currently visible',editor:'/admin/specials#special-events'}));
  } catch { eventsUnavailable=true; specialEvents=[]; }
  const editor = week ? `/admin/specials?week=${week.id}#weekly-day-${[1,2,3,4,5,6,0].indexOf(calendarDayOfWeek(day))}` : '/admin/specials';
  const wingFor = await readWingDecisions(env,query,ids);
  const history = selected.map((source: any)=>{
    const extracted=extractedForDay(source,day,week), audit=events.filter((e: any)=>e.import_id===source.id);
    const linkedEvents=specialEvents.filter(e=>e.source_import_id===source.id || (!!e.source_post_id && e.source_post_id===source.fb_post_id));
    // A post published as a special event is done: its specials are the event's offers.
    // An older card for this post cannot resolve a newly disputed reading.
    const conflict=source.validation_reason===IMAGE_VERIFICATION_CONFLICT;
    const event=linkedEvents.find(e=>e.status==='published' && (!conflict || (e.manual_locked && e.source_import_id===source.id)));
    // An event automation withheld for this post still needs staff (publish it as a special event below).
    const withheld=linkedEvents.find(e=>e.status==='review' && e.origin==='automation');
    const outcome=event ? {status:'Published',reason:`Published as a special event: ${event.title}.`}
      : conflict ? importOutcome(source,audit)
      : withheld ? {status:'Held',reason:`Special event held: ${withheld.reason || 'the evidence was incomplete'}`}
      : extracted.scope==='Gift card promotion' ? {status:'No Specials',reason:'This gift card promotion has no verified one-time event date.'}
      : importOutcome(source,audit);
    const retail=['Special Event','Gift card promotion'].includes(extracted.scope);
    const website=extracted.scope==='Mexican Night' ? currentGroups.filter((g: any)=>g.collection_id==='mexican-night')
      : currentGroups.filter((g: any)=>g.collection_id===week?.collection_id && (extracted.scope!=='Weekly Lunch' || g.service==='lunch'));
    const current = linkedEvents.length ? linkedEvents.flatMap(e=>e.values) : retail ? [] : website.flatMap((g: any)=>g.slots.map((s: any)=>s.value));
    const receipt=parseReviewEvidence(source.extracted_json)?.section_proof;
    const sectionReceipt=String(source.classification_reason??'').startsWith('section-proof/compact-2|') && typeof receipt==='string' && /^[a-f0-9]{64}$/.test(receipt) ? receipt : null;
    const sectionImport=isSectionImport(source);
    return {sectionImport,sectionReceipt,id:source.id,source:reviewText(source.fb_post_id,90),created:reviewTimestamp(source.fb_created_time),fetched:reviewTimestamp(source.fetched_at),processed:reviewTimestamp(source.processed_at),link:facebookLink(source.permalink_url),reviewStatus:source.review_status,dismissed:source.review_status==='dismissed',...extracted,...outcome,
      specialEvent:event?{title:event.title,date:event.event_date}:null,
      eventOption:linkedEvents.every(e=>e.status==='review' && e.origin==='automation') && day===chicagoCalendarDate(now) && ['Daily specials','Special Event'].includes(extracted.scope)
        ? eventOptionFor(source,day,extracted.values.some((value: string)=>current.some((v: string)=>factKey(v)===factKey(value))),audit) : null,
      values:extracted.values.map((value: string)=>({value,onWebsite:current.some((v: string)=>factKey(v)===factKey(value))})),
      editor:linkedEvents.length || retail?'/admin/specials#special-events':extracted.scope==='Mexican Night'?'/admin/specials#mexican-form':editor,
      audits:audit.slice(0,4).map((e: any)=>({type:reviewText(e.event_type,30),at:reviewTimestamp(e.occurred_at),detail:reviewReason(e.detail)})),
      wing:wingFor(source),relevant:extracted.relevant || linkedEvents.length>0};
  }).filter((i: any)=>i.relevant);
  return {day,dayName:DAY_NAMES[calendarDayOfWeek(day)],editor,history,groups:currentGroups,specialEvents,eventsUnavailable,truncated:imports.length>MAX_IMPORTS,ambiguousWeek:weeks.length>1};
}
