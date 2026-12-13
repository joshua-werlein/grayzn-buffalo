import {DELIVERY_HOURS,deliveryWindow,resolveDeliveryDisplay} from './delivery.js';
import {dateOffset,hourMinute,hoursClock,hoursDate,hoursExpiry,hoursInstant} from './temporary-hours-time.js';
import {materialHoursNotice,readHoursRows} from '../../workers/fb-feed/temporary-hours-store.js';

// A group whose whole service window is closed: its offers are not shown.
export const TEMPORARY_UNAVAILABLE='Unavailable due to temporary hours';
const dayLabel = new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'});
const scopeLabel = {kitchen:'Kitchen',bar:'Bar',business:'Grayz’n Buffalo'};
const textClock = ms=>hoursClock(hourMinute(ms));
const displayEnd = n=>hoursDate(n.closes_ms)!==n.service_date ? textClock(n.closes_ms)+' next day' : textClock(n.closes_ms);

function noticeText(n) {
  const name=scopeLabel[n.scope];
  const action=n.action==='closed'?'closed'
    : n.action==='early-close'?'closes at '+textClock(n.closes_ms)
    : n.action==='late-open'?'opens at '+textClock(n.opens_ms)
    : textClock(n.opens_ms)+'–'+displayEnd(n);
  return dayLabel.format(new Date(n.service_date+'T12:00:00Z'))+' · '+name+' '+action
    +(n.source_state==='uncertain' || n.source_state==='held'?' · Call to confirm':'');
}

const sameSchedule=(a,b)=>a.action===b.action && a.opens_ms===b.opens_ms && a.closes_ms===b.closes_ms && a.expires_ms===b.expires_ms;

// Existing receipts use the end of the operating day (normally 2 AM).
// Recompute the public handoff on each request so a later correction to the
// next day's opening takes effect without rewriting either source record.
const affectsKitchen=n=>n.scope==='kitchen'||n.scope==='business';
function carriesToOpening(n,yesterday) {
  if (n.service_date!==yesterday || !affectsKitchen(n)) return false;
  if (n.action==='closed' || n.action==='schedule') return true;
  // A printed "until" is a finite exception, even if it matches the default.
  return n.action==='early-close' && n.expires_ms===hoursExpiry(yesterday)
    && !/\buntil\b/i.test(n.evidence??'');
}

function isClosed(n,now) {
  return n.action==='closed' || (n.opens_ms!=null && now<n.opens_ms)
    || (n.closes_ms!=null && now>=n.closes_ms);
}

// Resolve the newest revision before evaluating expiry. An older closing
// must never resurface after its correction, cancellation or withdrawal.
function selectNotices(rows,now,today) {
  const yesterday=dateOffset(today,-1);
  const dates=new Map();
  for (const row of rows) {
    const key=row.service_date+':'+row.scope;
    const list=dates.get(key) ?? [];
    list.push(row);
    dates.set(key,list);
  }
  const chosen=[], conflicts=[];
  for (const list of dates.values()) {
    const latest=Math.max(...list.map(n=>n.evidence_ms));
    const newest=list.filter(n=>n.evidence_ms===latest);
    if (newest.some(n=>!sameSchedule(n,newest[0]))) {
      // Never choose one tied revision for the public schedule. Keep the
      // disputed bounds to guard against advertising a closed service.
      conflicts.push(...newest.filter(n=>affectsKitchen(n) && n.action!=='cancel'));
      continue;
    }
    if (newest[0].action==='cancel') continue;
    const healthy=list.filter(n=>sameSchedule(n,newest[0]) && (n.post_id===null || n.source_state==='ready'));
    const row=healthy[0] ?? newest[0];
    const carry=carriesToOpening(row,yesterday);
    if (row.expires_ms<=now && !carry) continue;
    const material=healthy.length || materialHoursNotice({...row,day_start_ms:hoursInstant(row.service_date,600),
      expires_ms:carry?hoursExpiry(today):row.expires_ms},now);
    if (material) chosen.push({...row,evidence_ms:latest});
  }
  // Consecutive closed dates each own their own notice. An explicit schedule
  // supplies its own opening, subject to any wider business restriction.
  const openings=chosen.filter(n=>n.service_date===today && affectsKitchen(n) && n.opens_ms!=null);
  const opens=openings.length ? Math.max(...openings.map(n=>n.opens_ms)) : hoursInstant(today,600);
  const applies=n=>{
    if (n.expires_ms<=now && !carriesToOpening(n,yesterday)) return false;
    if (n.action==='late-open' && now>=n.opens_ms && n.service_date<today) return false;
    if (n.service_date!==yesterday || !affectsKitchen(n)) return true;
    if (n.action==='early-close' && !carriesToOpening(n,yesterday)) return now<n.expires_ms;
    return now<opens || (n.action==='schedule' && now<n.closes_ms);
  };
  return {notices:chosen.filter(applies),conflicts:conflicts.filter(applies)};
}


// A whole-business adjustment also limits a narrower posted schedule. Avoid
// advertising service past the venue's close or before it opens.
function bannerNotices(notices,now) {
  const business=new Map(notices.filter(n=>n.scope==='business').map(n=>[n.service_date,n]));
  return notices.flatMap(n=>{
    if (n.action==='late-open' && now>=n.opens_ms) return [];
    const outer=business.get(n.service_date);
    if (!outer || n.scope==='business') return [n];
    if (outer.action==='closed') return [];
    if (n.action==='closed') return [n];
    if (n.action==='early-close' && outer.closes_ms!=null && outer.closes_ms<=n.closes_ms) return [];
    if (n.action==='late-open' && outer.opens_ms!=null && outer.opens_ms>=n.opens_ms) return [];
    const opens=n.opens_ms==null ? outer.opens_ms : Math.max(n.opens_ms,outer.opens_ms??n.opens_ms);
    const closes=n.closes_ms==null ? outer.closes_ms : Math.min(n.closes_ms,outer.closes_ms??n.closes_ms);
    if (opens!=null && closes!=null && opens>=closes) return [{...n,action:'closed'}];
    return n.action==='schedule'?[{...n,opens_ms:opens,closes_ms:closes}]:[n];
  });
}

function serviceWindow(date, from, to) {
  const start=hoursInstant(date,from);
  const end=to>=1440 ? hoursInstant(dateOffset(date,1),to-1440,true) : hoursInstant(date,to);
  return [start,end];
}

function rangeFor(date,from,to,notices) {
  const [start,end]=serviceWindow(date,from,to);
  if (start==null || end==null) return {start,end,first:start,last:end};
  if (notices.some(notice=>notice.action==='closed')) return {start,end,first:end,last:end};
  return {start,end,first:Math.max(start,...notices.map(n=>n.opens_ms ?? start)),last:Math.min(end,...notices.map(n=>n.closes_ms ?? end))};
}

function printedWindow(text) {
  const matches=/^\s*(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])?\.?\s*m?\.?\s*[-–—]\s*(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*([ap])\.?\s*m\.?\s*$/i.exec(text ?? '');
  if (!matches) return null;
  const [,h1,m1,a1,h2,m2,a2]=matches;
  const meridiem=a1?.toLowerCase() ?? (+h1>+h2 && +h1!==12 && a2.toLowerCase()==='p'?'a':a2.toLowerCase());
  const clock=(h,m,a)=>(+h%12+(a==='p'?12:0))*60+ +(m??0);
  const start=clock(h1,m1,meridiem), end=clock(h2,m2,a2.toLowerCase());
  return [start,end>start?end:end+1440];
}

export function hoursPresentation(rows,instant=new Date(),indeterminate=false) {
  const now=instant.getTime(), today=hoursDate(now);
  const {notices,conflicts}=selectNotices(rows,now,today);
  const applicable=(date,scope)=>notices.filter(n=>n.service_date===date && (n.scope===scope || n.scope==='business'));
  const restrictions=applicable(today,'kitchen');
  const previous=applicable(dateOffset(today,-1),'kitchen');
  // Yesterday's late shift can continue after midnight, but cannot override
  // today's restriction once the next service day would normally begin.
  // An explicit earlier shift or closing can move the handoff earlier.
  const handoff=Math.min(hoursInstant(today,600),...restrictions.map(n=>n.opens_ms ?? n.closes_ms ?? Infinity));
  const overnightOpen=now<handoff && previous.some(n=>n.action==='schedule' && now<n.closes_ms)
    && !previous.some(n=>isClosed(n,now));
  const activeToday=restrictions.some(n=>isClosed(n,now));
  const closed=previous.some(n=>isClosed(n,now)) || (!overnightOpen && activeToday);
  const visible=bannerNotices(notices,now).filter(n=>{
    // A current full closure or delayed opening explains the continuing
    // restriction more accurately than yesterday's date.
    if (affectsKitchen(n) && n.service_date<today && activeToday && !overnightOpen) return false;
    return true;
  });
  const window=deliveryWindow(instant);
  const disputed=conflicts.some(n=>{
    if (n.service_date>today) return false;
    if (isClosed(n,now)) return true;
    if (n.service_date!==today || !window.open) return false;
    // Even after both possible openings, claiming an ordinary 11 AM start
    // is unsafe if either version would shorten the advertised window.
    const {start,end,first,last}=rangeFor(today,660,810,[n]);
    return first!==start || last!==end;
  });
  function delivery(status) {
    if (status!=='available') return {status,hours:DELIVERY_HOURS};
    if (closed) return {status:'unavailable',hours:DELIVERY_HOURS};
    if (indeterminate || disputed) return {status:'hidden',hours:DELIVERY_HOURS};
    // Staff Available normally advertises the regular M–F hours even outside
    // service. There is no inferred weekend delivery window to shorten.
    if (!window.open || !restrictions.length) return {status,hours:DELIVERY_HOURS};
    const {start,end,first,last}=rangeFor(today,660,810,restrictions);
    if (first===start && last===end) return {status,hours:DELIVERY_HOURS};
    if (first>=last || now>=last || now<first && first>start) return {status:'unavailable',hours:DELIVERY_HOURS};
    return {status,hours:'Delivery today '+textClock(first)+'–'+textClock(last)};
  }
  return {
    previousScopes:[...previous,...conflicts.filter(n=>n.service_date<today)].map(n=>n.scope),
    banners:visible.map(noticeText),
    delivery,
    // Use one instant and one settings snapshot for the masthead and the
    // Specials block. The original automatic deadline still owns eligibility.
    resolveDeliveryDisplay(manual,automatic) {
      const requested=resolveDeliveryDisplay(manual,automatic,instant);
      const display=delivery(requested);
      const first=display.status==='available' && (window.open || window.weekday===0 || window.weekday===6);
      const banners=visible.filter(n=>!affectsKitchen(n) || !first);
      const notice=banners.some(affectsKitchen);
      // The closing notice takes over when delivery ends. Avoid a second
      // automatic "unavailable" header while keeping the Specials explanation.
      const status=display.status==='available' && notice ? 'hidden' : display.status;
      const bannerStatus=requested==='available' && notice ? 'hidden' : status;
      return {status,bannerStatus,hours:display.hours,banners:banners.map(noticeText)};
    },
    food(date,{service='',service_time='',label='',affectedScope=''}={}) {
      const scope=affectedScope || (/happy hour|\bbar\b/i.test(label)?'bar':'kitchen');
      const restrictions=applicable(date,scope);
      if (!restrictions.length) return '';
      const defaults=service==='lunch'?[660,810]:service==='nightly'?[1020,1320]:[600,1560];
      const [from,to]=printedWindow(service_time) ?? defaults;
      const {start,end,first,last}=rangeFor(date,from,to,restrictions);
      if (first>=last || (date===today && start<now && now>=last && last<end)) return TEMPORARY_UNAVAILABLE;
      if (first>start && last<end) return textClock(first)+'–'+textClock(last)+' only';
      if (first>start) return 'Available from '+textClock(first);
      if (last<end) return 'Available until '+textClock(last);
      return '';
    },
  };
}

export async function readHoursPresentation(env,now=new Date()) {
  if (env.TEMPORARY_HOURS_MODE!=='ON') return hoursPresentation([],now);
  let rows;
  try {
    // Include yesterday's operating day even after its stored expiry.
    // Selection below still honors explicit endpoints and cancellations.
    const result=await readHoursRows(env.DB,hoursInstant(hoursDate(+now),0)-1);
    if (result.success!==false && Array.isArray(result.results) && result.results.length<=128) rows=result.results;
  } catch { /* An unreadable hours table cannot prove delivery is available. */ }
  return hoursPresentation(rows ?? [],now,rows===undefined);
}

export async function hoursForStaff(env,now) {
  if (env.TEMPORARY_HOURS_MODE!=='ON' || !env.DB) return null;
  try {
    const today=hoursDate(now), yesterday=dateOffset(today,-1);
    const {results}=await env.DB.prepare("SELECT service_date,scope,MAX(evidence_ms) AS revision,MAX(expires_ms) AS ends FROM temporary_hours WHERE kind='notice' AND service_date>=?1 GROUP BY service_date,scope ORDER BY service_date,scope LIMIT 43")
      .bind(yesterday).all();
    // Keep revision fencing across all receipts. A superseded or withdrawn
    // shift can have a later endpoint than its replacement, so after the
    // legacy cutoff only a still-applicable decision permits a carry edit.
    const cutoff=hoursExpiry(yesterday);
    const carried=results.some(n=>n.service_date===yesterday && affectsKitchen(n) && (now>=cutoff || n.ends<=now))
      ? (await readHoursPresentation(env,new Date(now))).previousScopes : [];
    const revisions=results.filter(n=>n.service_date>=today
      || (n.ends>now && (now<cutoff || n.scope==='bar')) || carried.includes(n.scope)).slice(0,40);
    const {results:issues}=await env.DB.prepare("SELECT post_id,state,updated_ms,attempts FROM temporary_hours WHERE kind='source' AND state IN ('held','uncertain') AND updated_ms>?1 ORDER BY updated_ms DESC LIMIT 12")
      .bind(now-48*3600000).all();
    return {revisions,issues};
  } catch {return null;}
}

export function staffHoursInput(form,now,revisions=[]) {
  const date=String(form.get('hours_date') ?? ''), scope=String(form.get('hours_scope') ?? '');
  const action=String(form.get('hours_action') ?? '');
  const expiry=hoursInstant(date,0)===null?null:hoursExpiry(date);
  if (!expiry || expiry>now+33*86400000 || !Object.hasOwn(scopeLabel,scope)
    || !['closed','early-close','late-open','schedule','cancel'].includes(action)) return null;
  const clock=name=>{
    const match=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(form.get(name) ?? ''));
    return match?+match[1]*60 + +match[2]:null;
  };
  const open=clock('hours_open'), close=clock('hours_close');
  const needsOpen=['late-open','schedule'].includes(action), needsClose=['early-close','schedule'].includes(action);
  const overnight=action==='schedule' && close<open;
  const opensMs=needsOpen?hoursInstant(date,open):null;
  const closesMs=needsClose?hoursInstant(overnight?dateOffset(date,1):date,close):null;
  if (needsOpen && opensMs===null || needsClose && closesMs===null || (action==='schedule' && opensMs>=closesMs)) return null;
  const encoded=form.get('hours_revision');
  const expected=encoded===null || encoded==='' ? 0 : Number(encoded);
  if (!Number.isSafeInteger(expected) || expected<0 || expected>=now) return null;
  // After the legacy expiry, only an existing, still relevant adjustment
  // may be corrected. saveStaffHours also fences this revision at write time.
  if (expiry<=now && !(scope!=='bar' && date===dateOffset(hoursDate(now),-1) && expected>0
    && revisions.some(r=>r.service_date===date && r.scope===scope && r.revision===expected))) return null;
  return {notice:{date,scope,action,opensMs,closesMs,expiresMs:overnight?closesMs:expiry,evidence:'Staff schedule correction'},expected};
}
