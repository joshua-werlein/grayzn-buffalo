import {hoursDate, hoursExpiry} from '../../src/lib/temporary-hours-time.js';

const BUDGET = 12;
const LEASE = 2*60000;
export const HOURS_EXTRACT_DETAIL = 'Temporary hours image evidence';
export const HOURS_RETRY_DELAYS = [120000,900000];
const src = id => 'post:'+id;
const img = hash => 'image:'+hash;
const fenced = 'EXISTS(SELECT 1 FROM temporary_hours WHERE id=?1 AND mutation_token=?2 AND state<>\'deleted\')';
const noticeColumns = 'service_date, scope, action, opens_ms, closes_ms, expires_ms, evidence_ms, state, evidence, post_id';
const materialHorizon = 2*3600000;

export function sourceRecord(db, id) {
  return db.prepare('SELECT id,state,revision,observed_ms,evidence_ms,image_hash,image_hint,caption,attempts,next_check_ms,recovery_started_ms,held_evidence FROM temporary_hours WHERE id=?1')
    .bind(src(id)).first();
}

export function imageRecord(db, hash) {
  return db.prepare('SELECT state,attempts,reading_json,reread_json FROM temporary_hours WHERE id=?1')
    .bind(img(hash)).first();
}

// The existing durable reservation ledger accounts for hours calls under a
// non-post ID. Meal accounting explicitly excludes these reservations.
export async function claimHoursRead(db, hash, reread, now) {
  const token=crypto.randomUUID();
  const id=img(hash), ledger='hours-budget:'+hoursDate(now);
  const statements=[
    db.prepare("INSERT OR IGNORE INTO special_imports(id,fb_post_id,fb_created_time,parser_version,processing_status,review_status,fetched_at) VALUES (?1,?1,'',0,'skipped','dismissed',?2)")
      .bind(ledger,new Date(now).toISOString()),
    db.prepare("INSERT OR IGNORE INTO temporary_hours(id,kind,state,updated_ms) VALUES (?1,'image','pending',?2)").bind(id,now),
    db.prepare("UPDATE temporary_hours SET mutation_token=?2,next_check_ms=?3,attempts=attempts+1,updated_ms=?4 WHERE id=?1 AND attempts<2 AND (next_check_ms IS NULL OR next_check_ms<=?4) AND CASE WHEN ?5=1 THEN reading_json IS NOT NULL AND reread_json IS NULL ELSE reading_json IS NULL END AND (SELECT count(*) FROM special_import_events WHERE import_id=?6 AND event_type='extract')<?7")
      .bind(id,token,now+LEASE,now,Number(reread),ledger,BUDGET),
    db.prepare("INSERT INTO special_import_events(import_id,event_type,detail,occurred_at) SELECT ?3,'extract',?4,?5 WHERE EXISTS(SELECT 1 FROM temporary_hours WHERE id=?1 AND mutation_token=?2)")
      .bind(id,token,ledger,HOURS_EXTRACT_DETAIL,new Date(now).toISOString()),
  ];
  const result=await db.batch(statements);
  return result[2].meta.changes===1 ? token : null;
}

export async function finishHoursRead(db, hash, token, reread, value, now) {
  const column=reread ? 'reread_json' : 'reading_json';
  const result=await db.prepare('UPDATE temporary_hours SET '+column+'=?3,mutation_token=NULL,next_check_ms=?4,updated_ms=?5 WHERE id=?1 AND mutation_token=?2 AND next_check_ms>?5')
    .bind(img(hash),token,value?JSON.stringify(value):null,value?null:now+120000,now).run();
  return result.meta.changes===1;
}

// Only a current source reservation can affect its matched decisions. A
// newer different schedule supersedes the older one. Equivalent independent
// sources remain eligible if the newest source is withdrawn.
function noticeWrites(db,{guardId,token,id,postId,notice,ms,now,guard=fenced}) {
  const {date,scope,action,opensMs,closesMs,expiresMs,evidence}=notice;
  const state=action==='cancel'?'cancelled':'active';
  const insert=db.prepare("INSERT INTO temporary_hours(id,kind,state,post_id,service_date,scope,action,opens_ms,closes_ms,expires_ms,evidence_ms,evidence,updated_ms) "
    +"SELECT ?3,'notice',CASE WHEN EXISTS(SELECT 1 FROM temporary_hours WHERE kind='notice' AND service_date=?6 AND scope=?7 "
    +"AND evidence_ms>?12 AND state IN ('active','cancelled','withdrawn') AND NOT(action=?8 AND opens_ms IS ?9 AND closes_ms IS ?10 AND expires_ms=?11)) "
    +"THEN 'superseded' ELSE ?4 END,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14 WHERE "+guard+" "
    +"ON CONFLICT(id) DO UPDATE SET state=excluded.state,action=excluded.action,opens_ms=excluded.opens_ms,closes_ms=excluded.closes_ms,expires_ms=excluded.expires_ms,evidence_ms=excluded.evidence_ms,evidence=excluded.evidence,updated_ms=excluded.updated_ms,revision=temporary_hours.revision+1 WHERE excluded.evidence_ms>temporary_hours.evidence_ms")
    .bind(guardId,token,id,state,postId,date,scope,action,opensMs,closesMs,expiresMs,ms,evidence,now);
  const supersede=db.prepare("UPDATE temporary_hours SET state='superseded',revision=revision+1,updated_ms=?12 WHERE kind='notice' "
    +"AND service_date=?4 AND scope=?5 AND evidence_ms<?6 AND state IN ('active','cancelled') "
    +"AND NOT (action=?7 AND opens_ms IS ?8 AND closes_ms IS ?9 AND expires_ms IS ?10) AND "+guard
    +" AND EXISTS(SELECT 1 FROM temporary_hours WHERE id=?3 AND evidence_ms=?6 AND state=?11)"
    +" AND NOT EXISTS(SELECT 1 FROM temporary_hours WHERE kind='notice' AND service_date=?4 AND scope=?5 AND evidence_ms>?6 AND state IN ('active','cancelled','withdrawn'))")
    .bind(guardId,token,id,date,scope,ms,action,opensMs,closesMs,expiresMs,state,now);
  return [insert,supersede];
}

export async function saveHoursSource(db,{id,observedMs,evidenceMs,caption,imageHash,imageHint,prior,notices,uncertain,now}) {
  const token=crypto.randomUUID(), source=src(id);
  const commands=[db.prepare("INSERT INTO temporary_hours(id,kind,state,post_id,mutation_token,observed_ms,evidence_ms,caption,image_hash,image_hint,next_check_ms,updated_ms,held_evidence) "
    +"VALUES(?1,'source',?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?13) "
    +"ON CONFLICT(id) DO UPDATE SET state=excluded.state,mutation_token=excluded.mutation_token,observed_ms=excluded.observed_ms,evidence_ms=excluded.evidence_ms,caption=excluded.caption,image_hash=excluded.image_hash,image_hint=excluded.image_hint,next_check_ms=excluded.next_check_ms,recovery_started_ms=NULL,attempts=0,held_evidence=excluded.held_evidence,updated_ms=excluded.updated_ms,revision=temporary_hours.revision+1 "
    +"WHERE temporary_hours.revision=?12 AND temporary_hours.state<>'deleted' AND excluded.observed_ms>=temporary_hours.observed_ms")
    .bind(source,uncertain?'held':'ready',id,token,observedMs,evidenceMs,caption,imageHash,imageHint,
      notices.some(n=>n.action!=='cancel') || prior?.next_check_ms!=null ? now+30*60000 : null,now,prior?.revision ?? -1,Number(uncertain))];
  for (const notice of notices) {
    if (prior && notice.action!=='cancel' && notices.filter(n=>n.scope===notice.scope).length===1) {
      // Infer a date move only between single-date versions. A partial reading
      // of a multi-day post cannot withdraw the previous dates.
      commands.push(db.prepare("UPDATE temporary_hours SET state='withdrawn',revision=revision+1,updated_ms=?7 WHERE kind='notice' AND post_id=?3 "
        +"AND state='active' AND service_date<>?4 AND scope=?5 AND evidence_ms<?6 AND "+fenced
        +" AND (SELECT count(*) FROM temporary_hours WHERE kind='notice' AND post_id=?3 AND scope=?5 AND state='active' AND evidence_ms<?6)=1")
        .bind(source,token,id,notice.date,notice.scope,evidenceMs,now));
    }
    commands.push(...noticeWrites(db,{guardId:source,token,id:'notice:'+id+':'+notice.date+':'+notice.scope,postId:id,notice,ms:evidenceMs,now}));
  }
  return (await db.batch(commands))[0].meta.changes===1;
}

export function dueHoursSources(db, now) {
  return db.prepare("SELECT id,post_id,state,revision,observed_ms,next_check_ms,attempts,recovery_started_ms FROM temporary_hours WHERE kind='source' AND next_check_ms IS NOT NULL AND next_check_ms<=?1 ORDER BY next_check_ms,id LIMIT 12")
    .bind(now).all();
}

export async function recordHoursRecheck(db, row, now, available) {
  const attempts=available?0:row.attempts+1;
  const started=available?null:row.recovery_started_ms ?? now;
  const exhausted=!available && (attempts>HOURS_RETRY_DELAYS.length || now-started>=30*60000);
  const next=available?now+30*60000:exhausted?null:Math.max(now+1000,started+HOURS_RETRY_DELAYS[attempts-1]);
  const result=await db.prepare("UPDATE temporary_hours SET state=CASE WHEN ?3=1 THEN CASE WHEN state='held' THEN state ELSE 'ready' END WHEN ?4=1 THEN 'uncertain' ELSE 'rechecking' END,attempts=?5,recovery_started_ms=?6,next_check_ms=CASE WHEN ?7 IS NOT NULL AND EXISTS(SELECT 1 FROM temporary_hours n WHERE n.kind='notice' AND n.post_id=?8 AND n.state='active' AND n.expires_ms>?9) THEN ?7 ELSE NULL END,revision=revision+1,updated_ms=?9 WHERE id=?1 AND revision=?2 AND state<>'deleted'")
    .bind(row.id,row.revision,Number(available),Number(exhausted),attempts,started,next,row.post_id,now).run();
  return result.meta.changes===1 && exhausted;
}

export async function withdrawHoursSource(db, id, sentMs, now) {
  const token=crypto.randomUUID(), source=src(id);
  const results=await db.batch([
    db.prepare("INSERT INTO temporary_hours(id,kind,state,post_id,mutation_token,observed_ms,updated_ms) VALUES(?1,'source','deleted',?2,?3,?4,?5) "
      +"ON CONFLICT(id) DO UPDATE SET state='deleted',mutation_token=excluded.mutation_token,observed_ms=excluded.observed_ms,next_check_ms=NULL,revision=temporary_hours.revision+1,updated_ms=excluded.updated_ms WHERE state<>'deleted' AND observed_ms<=excluded.observed_ms")
      .bind(source,id,token,sentMs,now),
    db.prepare("UPDATE temporary_hours SET state='withdrawn',revision=revision+1,updated_ms=?3 WHERE kind='notice' AND post_id=?4 AND state='active' AND EXISTS(SELECT 1 FROM temporary_hours WHERE id=?1 AND mutation_token=?2 AND state='deleted')")
      .bind(source,token,now,id),
  ]);
  return results[0].meta.changes===1;
}

export function materialHoursNotice(n, now) {
  // A closure starting soon or already restricting visits is the case where
  // silently showing regular hours could send customers to a closed service.
  const start=n.action==='early-close' ? n.closes_ms : n.day_start_ms;
  const end=n.action==='late-open' ? n.opens_ms : n.expires_ms;
  return Number.isFinite(start) && start<=now+materialHorizon && end>now;
}

export async function claimHoursAlert(db, notice, now) {
  const id='alert:'+notice.service_date+':'+notice.scope;
  const result=await db.prepare("INSERT OR IGNORE INTO temporary_hours(id,kind,state,service_date,scope,expires_ms,updated_ms) "
    +"SELECT ?1,'alert','claimed',?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM temporary_hours WHERE id=?6 AND revision=?7 AND state='uncertain') "
    +"AND NOT EXISTS(SELECT 1 FROM temporary_hours n LEFT JOIN temporary_hours s ON s.id='post:'||n.post_id "
    +"WHERE n.kind='notice' AND n.service_date=?2 AND n.scope=?3 AND n.state IN ('active','cancelled') "
    +"AND (n.evidence_ms>?8 OR ((n.post_id IS NULL OR s.state='ready') AND n.action=?9 AND n.opens_ms IS ?10 AND n.closes_ms IS ?11 AND n.expires_ms=?4)))")
    .bind(id,notice.service_date,notice.scope,notice.expires_ms,now,notice.source_id,notice.source_revision,
      notice.evidence_ms,notice.action,notice.opens_ms,notice.closes_ms).run();
  return result.meta.changes===1?id:null;
}

export function unsettledHoursNotices(db, now) {
  return db.prepare("SELECT n."+noticeColumns.replaceAll(', ', ', n.')+", s.id AS source_id,s.revision AS source_revision FROM temporary_hours n JOIN temporary_hours s "
    +"ON s.id='post:'||n.post_id WHERE n.kind='notice' AND n.state='active' AND n.expires_ms>?1 AND s.state='uncertain' "
    +"AND n.service_date<=?2 AND NOT EXISTS(SELECT 1 FROM temporary_hours WHERE id='alert:'||n.service_date||':'||n.scope) "
    +"ORDER BY n.expires_ms LIMIT 24").bind(now,hoursDate(now+materialHorizon)).all();
}

export function readHoursRows(db, now) {
  return db.prepare("SELECT n."+noticeColumns.replaceAll(', ', ', n.')+",s.state AS source_state FROM temporary_hours n "
    +"LEFT JOIN temporary_hours s ON s.id='post:'||n.post_id WHERE n.kind='notice' AND n.state IN ('active','cancelled') AND n.expires_ms>?1 "
    +"AND (n.post_id IS NULL OR s.state<>'deleted' OR n.state='cancelled') ORDER BY n.service_date,n.scope,n.evidence_ms DESC LIMIT 129").bind(now).all();
}

export function pruneHoursRows(db, now) {
  const cutoff=now-60*86400000;
  return db.prepare("DELETE FROM temporary_hours WHERE id IN (SELECT t.id FROM temporary_hours t WHERE t.updated_ms<?1 "
    +"AND (t.expires_ms IS NULL OR t.expires_ms<?2) AND (t.kind<>'source' OR NOT EXISTS(SELECT 1 FROM temporary_hours n WHERE n.kind='notice' AND n.post_id=t.post_id AND n.expires_ms>=?2)) ORDER BY t.updated_ms LIMIT 50)")
    .bind(cutoff,now).run();
}

export async function saveStaffHours(db,notice,expected,now) {
  const id='staff:'+notice.date+':'+notice.scope, token=crypto.randomUUID();
  // Fence against *all* source decisions observed when the form was rendered.
  const guard="EXISTS(SELECT 1 FROM temporary_hours WHERE id=?1 AND mutation_token=?2)";
  const state=notice.action==='cancel'?'cancelled':'active';
  const result=await db.batch([
    db.prepare("INSERT INTO temporary_hours(id,kind,state,mutation_token,service_date,scope,action,opens_ms,closes_ms,expires_ms,evidence_ms,evidence,updated_ms) "
      +"SELECT ?1,'notice',?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?10 "
      +"WHERE COALESCE((SELECT MAX(evidence_ms) FROM temporary_hours WHERE kind='notice' AND service_date=?4 AND scope=?5),0)=?12 "
      +"ON CONFLICT(id) DO UPDATE SET state=excluded.state,mutation_token=excluded.mutation_token,action=excluded.action,opens_ms=excluded.opens_ms,closes_ms=excluded.closes_ms,expires_ms=excluded.expires_ms,evidence_ms=excluded.evidence_ms,evidence=excluded.evidence,updated_ms=excluded.updated_ms,revision=temporary_hours.revision+1 WHERE excluded.evidence_ms>temporary_hours.evidence_ms")
      .bind(id,state,token,notice.date,notice.scope,notice.action,notice.opensMs,notice.closesMs,notice.expiresMs,now,notice.evidence,expected),
    ...noticeWrites(db,{guardId:id,token,id,postId:null,notice,ms:now,now,guard}).slice(1),
  ]);
  return result[0].meta.changes===1;
}
