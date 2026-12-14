// This is an observation of the production input. It is never an original,
// a signed Page inventory, a publication decision or a release to inference.
import { hash, digest, requireThat, MiB, time } from '../pilot/vault.mjs'
import { inspectJpeg, assertImage } from '../pilot/graph.mjs'

// Limit before testing timestamps or JSON. Include one extra row to detect a
// discovery gap. Do not materialize AI output, error details or private notes.
export const scanSQL = `
WITH recent AS MATERIALIZED (
  SELECT rowid AS seq,id,fb_post_id,fb_created_time,fb_updated_time,fetched_at,
    parser_version,model_id,caption_hash,image_r2_key,image_hash,image_source_version,
    processing_status,validation_result,
    CASE WHEN length(CAST(caption AS blob)) <= 4000 THEN caption END AS caption,
    CASE WHEN processing_status='staged' AND validation_result='ok' THEN candidate_json
         WHEN processing_status='failed' AND validation_result='rejected' THEN extracted_json END AS evidence
  FROM special_imports ORDER BY rowid DESC LIMIT 129
)
SELECT (SELECT count(*) FROM recent WHERE fetched_at >= ?1) AS recentCount,
  id,fb_post_id,fb_created_time,fb_updated_time,fetched_at,parser_version,model_id,
  caption,caption_hash,image_r2_key,image_hash,image_source_version,processing_status,validation_result,
  CASE WHEN length(CAST(evidence AS blob)) <= 65536 AND json_valid(evidence) THEN
    CASE WHEN json_extract(evidence,'$.type')='weekly-lunch' AND
              json_array_length(evidence,'$.entries') BETWEEN 1 AND 5 AND EXISTS (
                SELECT 1 FROM json_each(evidence,'$.entries') e WHERE CASE WHEN e.type='object' THEN
                  json_type(e.value,'$.content')='text' AND length(trim(json_extract(e.value,'$.content')))>0 END
              ) THEN 'weekly'
         WHEN json_extract(evidence,'$.type')='mexican-night' AND
              json_array_length(evidence,'$.groups') BETWEEN 1 AND 12 AND EXISTS (
                SELECT 1 FROM json_each(evidence,'$.groups') g WHERE CASE WHEN g.type='object' THEN
                  json_array_length(g.value,'$.items') BETWEEN 1 AND 4 AND EXISTS (
                    SELECT 1 FROM json_each(g.value,'$.items') i WHERE CASE WHEN i.type='object' THEN
                      json_type(i.value,'$.title')='text' AND length(trim(json_extract(i.value,'$.title')))>0 END
                  ) END
              ) THEN 'mexican'
         WHEN json_type(evidence,'$.type') IS NULL AND
              json_array_length(evidence,'$.offers') BETWEEN 1 AND 48 AND EXISTS (
                SELECT 1 FROM json_each(evidence,'$.offers') o WHERE CASE WHEN o.type='object' THEN
                  json_type(o.value,'$.content')='text' AND length(trim(json_extract(o.value,'$.content')))>0 AND
                  (processing_status='staged' OR json_extract(evidence,'$.evidence_version')=2 OR
                   (json_type(evidence,'$.poster_evidence')='text' AND
                    length(trim(json_extract(evidence,'$.poster_evidence')))>0 AND
                    json_type(o.value,'$.evidence')='text')) END
              ) THEN 'offers' END END AS promotion
FROM recent WHERE parser_version=19 AND fetched_at >= ?1
ORDER BY seq`

const formats = { jpg:'image/jpeg', png:'image/png', webp:'image/webp' }
export function imageInfo(bytes, mime) {
  requireThat(bytes instanceof Uint8Array && bytes.length >= 24 && bytes.length <= 10*MiB)
  if (mime === formats.jpg) return inspectJpeg(bytes)
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  let width, height
  if (mime === formats.png) {
    width = view.getUint32(16)
    height = view.getUint32(20)
  } else if (mime === formats.webp && view.getUint8(15) === 76) {
    const packed = view.getUint32(21,true)
    width = (packed & 16383)+1
    height = ((packed >>> 14) & 16383)+1
  } else {
    requireThat(mime === formats.webp)
    width = view.getUint16(26,true) & 16383
    height = view.getUint16(28,true) & 16383
  }
  assertImage({bytes,mime,width,height})
  return {width,height}
}

export function source(row, campaign, now) {
  const {page,start} = campaign
  const post = row.fb_post_id
  const created = Date.parse(row.fb_created_time), updated = Date.parse(row.fb_updated_time)
  const fetched = Date.parse(row.fetched_at)
  requireThat(row.parser_version === 19 && row.model_id === '@cf/google/gemma-4-26b-a4b-it' &&
    typeof post === 'string' && post.startsWith(page+'_') && /^[1-9]\d{0,31}$/.test(post.slice(page.length+1)) &&
    time(created) && start <= created && created <= updated && updated <= fetched && fetched <= now &&
    (row.processing_status === 'staged' && row.validation_result === 'ok' ||
     row.processing_status === 'failed' && row.validation_result === 'rejected') &&
    ['offers','weekly','mexican'].includes(row.promotion))
  // Keep the caption inside the encrypted envelope only. Do not store URLs
  // with access parameters or use filenames as Photo IDs.
  const caption = row.caption
  requireThat(typeof caption === 'string' && caption.length <= 1000 && caption.isWellFormed() &&
    !/[\x00-\x08\x0b-\x1f@]|https?:|:\/\/|www\.|fbcdn\.|access_token|bearer\s|(?:\d[ .()-]*){10}/i.test(caption) &&
    hash(caption).slice(0,16) === row.caption_hash)
  const version = row.image_source_version
  requireThat(typeof version === 'string' && version.length <= 2048)
  const legacy = 'updated:'+row.fb_updated_time
  if (version !== legacy) {
    const pair = JSON.parse(version)
    requireThat(Array.isArray(pair) && pair.length === 2 && pair[0] === legacy &&
      typeof pair[1] === 'string' && JSON.stringify(pair) === version)
    const url = new URL(pair[1])
    requireThat(url.protocol === 'https:' && !url.port && /\.fbcdn\.net$/.test(url.hostname) &&
      url.origin+url.pathname === pair[1])
  }
  const expected = v => hash([page,post,row.caption_hash,v,19,row.model_id].join(':')).slice(0,32)
  requireThat([expected(legacy),expected(version)].includes(row.id))
  const prefix = 'special-imports/'+post+'-'+hash(version).slice(0,20)+'-'
  const key = row.image_r2_key
  requireThat(typeof key === 'string' && key.startsWith(prefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(jpg|png|webp)$/.test(key.slice(prefix.length)) &&
    typeof row.image_hash === 'string' && /^[a-f0-9]{16}$/.test(row.image_hash))
  return {id:digest([campaign.id,row.id,version,key,row.image_hash]),mime:formats[key.split('.').pop()]}
}
