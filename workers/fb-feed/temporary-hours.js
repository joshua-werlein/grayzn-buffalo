import {GRAPH_API_VERSION} from './graph.js';
import {alertTransport} from './alert-email.js';
import {decodeHoursReading,HOURS_MODEL,hoursRequest,mergeHoursEvidence,parseHoursEvidence} from './temporary-hours-evidence.js';
import {claimHoursAlert,claimHoursRead,dueHoursSources,finishHoursRead,imageRecord,materialHoursNotice,pruneHoursRows,
  recordHoursRecheck,saveHoursSource,sourceRecord,unsettledHoursNotices,withdrawHoursSource} from './temporary-hours-store.js';
import {hoursInstant} from '../../src/lib/temporary-hours-time.js';

const LOOKBACK = 48*3600000;
const emptyReading = {operating_hours:[],uncertainties:[]};

export const hoursEnabled = env => env?.TEMPORARY_HOURS_MODE==='ON';
export const hoursReplayEnabled = env => hoursEnabled(env) || env?.TEMPORARY_HOURS_MODE==='REPLAY_ONLY';
const postIdMatches = (page,id) => /^\d{1,32}$/.test(page ?? '') && typeof id==='string'
  && id.startsWith(page+'_') && /^\d{1,32}$/.test(id.slice(page.length+1));
const textOf = v => typeof v==='string' ? v.trim().slice(0,4000) : '';

function imageHint(raw, observedMs) {
  if (!raw.full_picture) return '';
  try {
    const url=new URL(raw.full_picture);
    if (url.protocol!=='https:' || url.username || url.password
      || !/(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com)$/i.test(url.hostname)) return null;
    return observedMs+' '+url.origin+url.pathname;
  } catch {return null;}
}

async function imageInput(env, raw, readImage, encodeImage) {
  const image = await readImage(env,raw,{strict:true});
  if (!image?.bytes || !image?.format) return null;
  const digest = await crypto.subtle.digest('SHA-256', image.bytes);
  const hash = [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  return {hash, dataUrl:'data:'+image.format.contentType+';base64,'+await encodeImage(image.bytes)};
}

async function extract(env,input,cached,reread,now) {
  const key=reread?'reread_json':'reading_json';
  if (cached?.[key]) return JSON.parse(cached[key]);
  if (!env.AI?.run) return null;
  const token=await claimHoursRead(env.DB,input.hash,reread,now);
  if (!token) return null;
  let reading=null;
  try {
    const response=await env.AI.run(HOURS_MODEL,hoursRequest(input.dataUrl,reread));
    reading=decodeHoursReading(response);
    if (!reading) console.warn('Temporary hours inference returned invalid evidence', {
      reread,
      truncated:response?.choices?.[0]?.finish_reason==='length',
      completionTokens:Number.isSafeInteger(response?.usage?.completion_tokens)?response.usage.completion_tokens:null,
    });
  } catch (error) {
    // Keep diagnostics bounded. Provider errors may echo the input image.
    const code=Number.isSafeInteger(error?.code)?error.code:null;
    console.warn('Temporary hours inference failed', {reread,code});
  }
  return await finishHoursRead(env.DB,input.hash,token,reread,reading,Date.now()) ? reading : null;
}

// Post time can advance only for verified different text or image bytes. A
// comment bump, rotated CDN signature, or late Graph snapshot cannot take precedence.
async function evaluateSource(env, raw, deps, now, expectedImageHash) {
  const {id}=raw, created=Date.parse(raw.created_time), observed=Date.parse(raw.updated_time ?? raw.created_time);
  if (!postIdMatches(env.FB_PAGE_ID,id) || !(created<=observed && observed<=now)) return 'invalid';
  const prior=await sourceRecord(env.DB,id);
  if (prior?.state==='deleted' || (prior && observed<prior.observed_ms)) return 'stale';
  const caption=textOf(raw.message);
  const hint=imageHint(raw,observed);
  if (hint===null) return 'pending';
  if (prior && caption===prior.caption && hint===prior.image_hint) {
    return expectedImageHash && prior.image_hash!==expectedImageHash ? 'unexpected-image' : 'unchanged';
  }
  const input=hint?await imageInput(env,raw,deps.readImage,deps.encodeImage):null;
  if (hint && !input) return 'pending';
  const hash=input?.hash ?? null;
  if (expectedImageHash && hash!==expectedImageHash) return 'unexpected-image';
  const changed=!prior || prior.caption!==caption || prior.image_hash!==hash;
  const evidenceMs=!prior?created:changed?observed:prior.evidence_ms;
  if (prior && changed && evidenceMs<=prior.evidence_ms) return 'pending';
  if (!changed) {
    // Persist an observed-only version with the original evidence timestamp and
    // keep the existing schedule. Avoid another image GET on every poll.
    const result=await env.DB.prepare("UPDATE temporary_hours SET observed_ms=?2,image_hint=?3,revision=revision+1 WHERE id=?1 AND revision=?4 AND state<>'deleted'")
      .bind(prior.id,observed,hint,prior.revision).run();
    return result.meta.changes===1?'unchanged':'pending';
  }
  const captions=caption?caption.split(/\r?\n/).filter(Boolean):[];
  const cached=input?await imageRecord(env.DB,hash):null;
  if (expectedImageHash && !cached?.reading_json) return 'pending';
  const reading=input?await extract(env,input,cached,false,now):emptyReading;
  if (!reading && (!cached || cached.attempts<2)) return 'pending';
  let draft=mergeHoursEvidence(captions,reading ?? emptyReading,evidenceMs);
  if (input && reading && draft.uncertain) {
    const second=await extract(env,input,cached,true,Date.now());
    if (!second && (await imageRecord(env.DB,hash))?.attempts<2) return 'pending';
    if (second) {
      const firstFacts=parseHoursEvidence(reading.operating_hours,evidenceMs);
      const secondFacts=parseHoursEvidence(second.operating_hours,evidenceMs);
      // A fuller quote can supply missing context. Two contradictory verified
      // readings are held even if only one agrees with the caption.
      const compare=n=>JSON.stringify([n.date,n.scope,n.action,n.opensMs,n.closesMs,n.expiresMs]);
      const incompatible=firstFacts.notices.some(a=>secondFacts.notices.some(b=>a.scope===b.scope && compare(a)!==compare(b)));
      if (!incompatible) draft=mergeHoursEvidence(captions,second,evidenceMs);
    }
  }
  const uncertain=!reading || draft.uncertain;
  // An uncertain extraction alone never silently replaces established facts.
  const notices=uncertain || (prior && !draft.notices.length) ? [] : draft.notices;
  return await saveHoursSource(env.DB,{id,observedMs:observed,evidenceMs,caption,imageHash:hash,
    imageHint:hint,prior,notices,uncertain:uncertain || Boolean(prior?.next_check_ms && !notices.length),now}) ? 'saved' : 'pending';
}

async function getHoursPost(env,id,now) {
  if (!postIdMatches(env.FB_PAGE_ID,id)) return null;
  const url=new URL('https://graph.facebook.com/'+GRAPH_API_VERSION+'/'+id);
  url.searchParams.set('fields','id,message,created_time,updated_time,full_picture');
  try {
    const response=await fetch(url,{headers:{Authorization:'Bearer '+env.FB_SYSTEM_TOKEN},signal:AbortSignal.timeout(5000),redirect:'manual'});
    if (!response.ok) return null;
    const raw=await response.json();
    return raw?.id===id && Date.parse(raw.created_time)<=now ? raw : null;
  } catch {return null;}
}

// The private queue can catch up one explicitly configured Page post outside
// the scan window. It uses the normal evidence, budget and revision checks.
export async function replayHoursPost(env,deps,id,now=Date.now()) {
  if (!hoursReplayEnabled(env) || !env.DB || !env.FB_SYSTEM_TOKEN || !postIdMatches(env.FB_PAGE_ID,id)
    || id!==env.TEMPORARY_HOURS_REPROCESS_POST_ID) return;
  if ((await sourceRecord(env.DB,id))?.state==='deleted') return;
  const expectedImageHash=env.TEMPORARY_HOURS_REPROCESS_IMAGE_SHA256;
  if (expectedImageHash && !/^[a-f0-9]{64}$/.test(expectedImageHash)) throw new Error('Invalid temporary hours replay image pin');
  const post=await getHoursPost(env,id,now);
  // An image-pinned replay uses verified cached evidence and makes no AI calls.
  const outcome=post && await evaluateSource(expectedImageHash?{...env,AI:null}:env,post,deps,now,expectedImageHash);
  if (!outcome || outcome==='pending' || outcome==='unexpected-image') {
    throw new Error('Temporary hours replay could not verify its source');
  }
}

// Only a narrowly identified signed delete may be a confirmed deletion.
// Keep it disabled independently until a genuine Page webhook verifies the
// provider contract. sentMs is a stale-event fence, not a change timestamp.
export function hoursWebhookChanges(entries,page,now) {
  const result=[];
  for (const entry of entries) {
    if (String(entry?.id)!==page) continue;
    const sentMs=entry.time*1000;
    if (!Number.isSafeInteger(sentMs) || sentMs<=now-LOOKBACK || sentMs>now) continue;
    for (const change of Array.isArray(entry.changes)?entry.changes:[]) {
      const v=change?.value;
      if (change?.field!=='feed' || !postIdMatches(page,v?.post_id)
        || !['post','photo','status'].includes(v.item) || !['delete','remove','hide'].includes(v.verb)) continue;
      result.push({id:v.post_id,sentMs,confirmed:v.item==='post' && v.verb==='delete' && v.is_hidden!==true});
      if (result.length>=64) return result;
    }
  }
  return result;
}

async function recheck(env, row, deps, now, raw) {
  if (!raw && row.recovery_started_ms!=null && now-row.recovery_started_ms>=30*60000) {
    await recordHoursRecheck(env.DB,row,now,false);
    return;
  }
  const post=raw ?? await getHoursPost(env,row.post_id,now);
  if (post) {
    const outcome=await evaluateSource(env,post,deps,now);
    if (outcome==='saved' || outcome==='stale') return;
    const latest=await sourceRecord(env.DB,row.post_id);
    if (latest?.revision===row.revision || outcome==='unchanged') {
      await recordHoursRecheck(env.DB,{...latest,post_id:row.post_id},now,outcome==='unchanged' && !latest.held_evidence);
    }
  } else await recordHoursRecheck(env.DB,row,now,false);

  const latest=await sourceRecord(env.DB,row.post_id);
  if (latest?.state==='rechecking' && latest.next_check_ms>now) {
    try {
      await env.IMPORT_TRIGGER?.send({type:'temporary-hours-recheck'},
        {delaySeconds:Math.ceil((latest.next_check_ms-now)/1000)});
    } catch { /* The next scheduled invocation is the durable fallback. */ }
  }
}

async function alertHours(env,now) {
  const {results}=await unsettledHoursNotices(env.DB,now);
  const material=results.filter(n=>materialHoursNotice({...n,day_start_ms:hoursInstant(n.service_date,600)},now));
  if (!material.length || env.TEMPORARY_HOURS_ALERTS!=='ON') return;
  const send=await alertTransport(env);
  if (!send) return;
  for (const n of material.slice(0,4)) {
    if (!await claimHoursAlert(env.DB,n,now)) continue;
    try {
      await send({incidentKey:n.service_date+':hours-'+n.scope+':temporary_hours_recovery',
        day:n.service_date,code:'temporary_hours_recovery',signal:AbortSignal.timeout(5000)});
    } catch { /* A possibly accepted email must not be retried. */ }
  }
}

export async function runHoursPipeline(env,deps,{changes=[],rechecksOnly=false,now=Date.now()}={}) {
  if (!hoursEnabled(env) || !env.DB || !env.FB_PAGE_ID || !env.FB_SYSTEM_TOKEN) return;
  for (const change of changes.slice(0,64)) {
    if (!postIdMatches(env.FB_PAGE_ID,change?.id) || !Number.isSafeInteger(change.sentMs)
      || change.sentMs<=now-LOOKBACK || change.sentMs>now) continue;
    if (change.confirmed===true && env.TEMPORARY_HOURS_DELETE_PROOF==='VERIFIED_POST_DELETE') {
      await withdrawHoursSource(env.DB,change.id,change.sentMs,now);
    } else {
      // A replay neither resets recovery nor makes an exhausted issue noisy.
      await env.DB.prepare("UPDATE temporary_hours SET next_check_ms=?2,revision=revision+1 WHERE id=?1 AND state IN ('ready','held') AND next_check_ms>?2 AND observed_ms<=?3")
        .bind('post:'+change.id,now,change.sentMs).run();
    }
  }
  const {results:due}=await dueHoursSources(env.DB,now);
  const discoveryStart=env.TEMPORARY_HOURS_DISCOVERY_FROM ? Date.parse(env.TEMPORARY_HOURS_DISCOVERY_FROM) : 0;
  const posts=!rechecksOnly && discoveryStart<=now ? await deps.fetchPosts(env,new Date(now),{
    since:Math.max(Math.floor((now-LOOKBACK)/1000),Math.ceil(discoveryStart/1000)),until:Math.floor(now/1000)+1,
  },{maxPages:3,pageSize:50}) : null;
  const byId=new Map((posts ?? []).map(raw=>[raw.id,raw]));
  for (const row of due) await recheck(env,row,deps,now,byId.get(row.post_id));
  if (posts) {
    const dueIds=new Set(due.map(row=>row.post_id));
    // Fetch known versions in one bounded read. Only new/changed sources use
    // the work allowance, so normal breakfast posts cannot starve a later notice.
    const ids=posts.filter(raw=>postIdMatches(env.FB_PAGE_ID,raw.id) && !dueIds.has(raw.id)).map(raw=>'post:'+raw.id);
    const {results:known}=ids.length?await env.DB.prepare("SELECT id,state,observed_ms,caption,image_hint,held_evidence FROM temporary_hours WHERE id IN(SELECT value FROM json_each(?1))")
      .bind(JSON.stringify(ids)).all():{results:[]};
    const prior=new Map(known.map(row=>[row.id,row]));
    const changed=posts.filter(raw=>{
      if (!postIdMatches(env.FB_PAGE_ID,raw.id) || dueIds.has(raw.id)) return false;
      const seen=prior.get('post:'+raw.id), observed=Date.parse(raw.updated_time ?? raw.created_time);
      return !seen || (seen.state!=='deleted' && observed>=seen.observed_ms
        && ((seen.state==='uncertain' && !seen.held_evidence) || textOf(raw.message)!==seen.caption || imageHint(raw,observed)!==seen.image_hint));
    });
    for (const raw of changed.slice(-12).reverse()) {
      const seen=prior.get('post:'+raw.id);
      if (seen?.state==='uncertain') {
        const row=await sourceRecord(env.DB,raw.id);
        if (row) await recheck(env,{...row,post_id:raw.id},deps,now,raw);
      } else await evaluateSource(env,raw,deps,now);
    }
    await pruneHoursRows(env.DB,now);
  }
  await alertHours(env,now);
}
