import {DELIVERY_HOURS} from './delivery.js';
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

// Input is ordered by the indexed reader. Conflicting equal-time evidence
// has no winner. A healthy equivalent source is preferable to a stale duplicate.
function selectNotices(rows,now) {
  const dates=new Map();
  for (const row of rows) {
    if (row.expires_ms<=now) continue;
    const key=row.service_date+':'+row.scope;
    const list=dates.get(key) ?? [];
    dates.set(key,[...list,row]);
  }
  const chosen=[];
  for (const list of dates.values()) {
    const latest=Math.max(...list.map(n=>n.evidence_ms));
    const newest=list.filter(n=>n.evidence_ms===latest);
    if (newest.some(n=>!sameSchedule(n,newest[0])) || newest[0].action==='cancel') continue;
    const healthy=list.filter(n=>sameSchedule(n,newest[0]) && (n.post_id===null || n.source_state==='ready'));
    const row=healthy[0] ?? newest[0];
    if (healthy.length || materialHoursNotice({...row,day_start_ms:hoursInstant(row.service_date,600)},now)) {
      chosen.push({...row,evidence_ms:latest});
    }
  }
  return chosen;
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

export function hoursPresentation(rows,instant=new Date()) {
  const now=instant.getTime(), today=hoursDate(now);
  const notices=selectNotices(rows,now);
  const applicable=(date,scope)=>notices.filter(n=>n.service_date===date && (n.scope===scope || n.scope==='business'));
  const closedDates=new Set(notices.filter(n=>n.scope==='business' && n.action==='closed').map(n=>n.service_date));
  return {
    banners:notices.filter(n=>n.scope==='business' || !closedDates.has(n.service_date)).map(noticeText),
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
    delivery(status) {
      if (status!=='available') return {status,hours:DELIVERY_HOURS};
      const restrictions=applicable(today,'kitchen');
      if (!restrictions.length || [0,6].includes(new Date(today+'T12:00:00Z').getUTCDay())) return {status,hours:DELIVERY_HOURS};
      const {start,end,first,last}=rangeFor(today,660,810,restrictions);
      if (first===start && last===end) return {status,hours:DELIVERY_HOURS};
      if (first>=last || now>=last || now<first && first>start) return {status:'unavailable',hours:DELIVERY_HOURS};
      return {status,hours:'Delivery today '+textClock(first)+'–'+textClock(last)};
    },
  };
}

export async function readHoursPresentation(env,now=new Date()) {
  let rows=[];
  if (env.TEMPORARY_HOURS_MODE==='ON' && env.DB) {
    try {
      const result=await readHoursRows(env.DB,now.getTime());
      if (result.results.length<=128) rows=result.results;
    } catch { /* Safe across a rollout where the hours table is absent. */ }
  }
  return hoursPresentation(rows,now);
}

export async function hoursForStaff(env,now) {
  if (env.TEMPORARY_HOURS_MODE!=='ON' || !env.DB) return null;
  try {
    const {results}=await env.DB.prepare("SELECT service_date,scope,MAX(evidence_ms) AS revision FROM temporary_hours WHERE kind='notice' AND (expires_ms>?1 OR service_date>=?2) GROUP BY service_date,scope ORDER BY service_date,scope LIMIT 40").bind(now,hoursDate(now)).all();
    const {results:issues}=await env.DB.prepare("SELECT post_id,state,updated_ms,attempts FROM temporary_hours WHERE kind='source' AND state IN ('held','uncertain') AND updated_ms>?1 ORDER BY updated_ms DESC LIMIT 12")
      .bind(now-48*3600000).all();
    return {revisions:results,issues};
  } catch {return null;}
}

export function staffHoursInput(form,now) {
  const date=String(form.get('hours_date') ?? ''), scope=String(form.get('hours_scope') ?? '');
  const action=String(form.get('hours_action') ?? '');
  const expiry=hoursInstant(date,0)===null?null:hoursExpiry(date);
  if (!expiry || expiry<=now || expiry>now+33*86400000 || !Object.hasOwn(scopeLabel,scope)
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
  return {notice:{date,scope,action,opensMs,closesMs,expiresMs:overnight?closesMs:expiry,evidence:'Staff schedule correction'},expected};
}
