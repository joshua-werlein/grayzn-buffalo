// Original provider responses are append-only. A materialized V2 projection is
// sufficient for display, but never a substitute for the underlying readings.
import {digest} from '../../prototype/sha256.mjs'
// Shared by legacy and structured writers. Parameter order is id, token, time.
export const OWNS_ATTEMPT_SQL = `EXISTS(SELECT 1 FROM special_imports i
  WHERE i.id=?1 AND i.attempt_token=?2 AND i.processing_status='processing'
    AND i.review_status='pending' AND julianday(i.lease_expires_at)>julianday(?3)
    AND NOT EXISTS(SELECT 1 FROM special_imports newer WHERE newer.fb_post_id=i.fb_post_id
      AND newer.parser_version=i.parser_version AND newer.rowid>i.rowid))`;

export const PIN='section-proof/compact-2'
export const structured=row=>String(row.classification_reason??'').startsWith('section-proof/')
export const sourceDigest=s=>digest(JSON.stringify([s.id,s.fb_post_id,s.fb_created_time,s.fb_updated_time,
  s.caption_hash,s.caption,s.image_source_version,s.image_hash,s.image_r2_key,s.parser_version,s.model_id,
  s.classification_reason,s.attempt_token]))
const assert=value=>{if(!value)throw Error('Structured evidence could not be verified')}
async function nativeDigest(text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
}

// JSON-encode the exact string before slicing so control codes are preserved.
// Even a provider response rejected for size remains available for audit.
export async function appendReading(env,row,index,value){
  const encoded=JSON.stringify(value)
  const chunks=[]
  for(let i=0;i<encoded.length;){
    let end=Math.min(encoded.length,i+24000)
    if(end<encoded.length && /[\uD800-\uDBFF]/.test(encoded[end-1]))end--
    chunks.push(encoded.slice(i,end))
    i=end
  }
  assert(chunks.length<=32 && index<2)
  const hash=await nativeDigest(encoded)
  const now=new Date(Date.now()).toISOString()
  const result=await env.DB.batch(chunks.map((chunk,i)=>env.DB.prepare(
    'INSERT INTO special_evidence_parts(import_id,attempt,reading,part,parts,digest,body) SELECT ?1,?2,?4,?5,?6,?7,?8 WHERE '+OWNS_ATTEMPT_SQL)
    .bind(row.id,row.attempt_token,now,index,i,chunks.length,hash,chunk)))
  assert(result.length===chunks.length && result.every(r=>r.meta.changes===1))
  return hash
}

export async function readLedger(db,row){
  assert(structured(row) && row.classification_reason.startsWith(PIN+'|'))
  const {results:parts}=await db.prepare('SELECT reading,part,parts,digest,body FROM special_evidence_parts WHERE import_id=?1 AND attempt=?2 ORDER BY reading,part LIMIT 66')
    .bind(row.id,row.attempt_token).all()
  const seal=parts.pop()
  assert(seal?.reading===2 && seal.part===0 && seal.parts===1 && await nativeDigest(seal.body)===seal.digest)
  const receipt=JSON.parse(seal.body)
  assert(receipt.format===PIN && sourceDigest(row)===receipt.source && [1,2].includes(receipt.readings.length))
  const readings=[]
  for(const [index,hash] of receipt.readings.entries()){
    const set=parts.filter(p=>p.reading===index)
    assert(set.length && set.every((p,i)=>p.digest===hash && p.part===i && p.parts===set.length))
    const encoded=set.map(p=>p.body).join('')
    assert(await nativeDigest(encoded)===hash)
    readings.push(JSON.parse(encoded))
  }
  assert(parts.every(p=>p.reading<readings.length))
  return {receipt,hash:seal.digest,readings}
}

export function receiptStatement(env,row,body,now){
  assert(body.length<=24000)
  return env.DB.prepare('INSERT INTO special_evidence_parts(import_id,attempt,reading,part,parts,digest,body) SELECT ?1,?2,2,0,1,?4,?5 WHERE '+OWNS_ATTEMPT_SQL)
    .bind(row.id,row.attempt_token,now,digest(body),body)
}

// Existing review events are appended in the same fenced batch as the slots.
// Record only the destinations actually mutated, never inferred ownership from
// an untouched matching value. Bounded hashes avoid duplicating the readings.
const prefix=' | section-writes='
export function written(source,collection,revision,rows){
  if(!structured(source)||!rows.length||!source.candidate_json)return ''
  const evidence=JSON.parse(source.candidate_json).section_proof
  const record=JSON.stringify({evidence,collection,revision,
    writes:rows.map(([group,position,day,service,content])=>[group,position,day,service,digest(content)])})
  assert(record.length<=23000)
  return prefix+digest(record)+' '+record
}

export function weeklyWrites(source,week,details,proof){
  const byDay=new Map()
  for(const {detail} of details){
    const i=detail.lastIndexOf(prefix)
    if(i<0)continue
    const seal=detail.slice(i+prefix.length)
    const record=seal.slice(65)
    assert(seal.slice(0,64)===digest(record))
    const claim=JSON.parse(record)
    assert(claim.evidence===JSON.parse(source.candidate_json).section_proof)
    if(claim.collection!==week.collection_id || claim.revision>week.revision)continue
    for(const [,position,day,service,hash] of claim.writes){
      if(position!==1 || service!=='lunch')continue
      const entry=proof.packet.result.plan.find(p=>new Date(p.date+'T12:00:00Z').getUTCDay()===day && digest(p.content)===hash)
      if(entry)byDay.set(day,(byDay.get(day)??new Set()).add(entry.content))
    }
  }
  return byDay
}
