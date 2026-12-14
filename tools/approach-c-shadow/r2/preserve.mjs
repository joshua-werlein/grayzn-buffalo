// No HTTP ingress, Meta, AI, leases, D1 writes, credentials or cleanup.
// One flat array of create-only slots. Conditional writes serialize all
// concurrent scans at the first free slot without introducing a second DB.
import { Buffer } from 'node:buffer'
import { DAY, MiB, checkKey, digest, fields, hash, hex, requireThat, seal, time } from '../pilot/vault.mjs'
import { source, imageInfo, scanSQL } from './source.mjs'

export const PREFIX = 'approach-c-eval/'
export const MAX = 48
// Both buckets together must fit the full backup's strict 64 MiB guard.
const CAP = 32 * MiB
export const slot = i => PREFIX+String(i).padStart(3,'0')+'.bin'

export async function campaignFor(env) {
  const start = Date.parse(env.START_UTC), until = Date.parse(env.END_UTC), page = env.PAGE_ID
  requireThat(typeof page === 'string' && /^[1-9]\d{0,31}$/.test(page) &&
    time(start) && time(until) && new Date(start).toISOString() === env.START_UTC &&
    new Date(until).toISOString() === env.END_UTC && start < until && until-start <= 30*DAY)
  requireThat(typeof env.WRAPPING_SPKI === 'string' && env.WRAPPING_SPKI.length < 1024)
  const der = Buffer.from(env.WRAPPING_SPKI,'base64')
  requireThat(der.toString('base64') === env.WRAPPING_SPKI && hash(der) === env.WRAPPING_SHA256)
  const key = await crypto.subtle.importKey('spki',der,{name:'RSA-OAEP',hash:'SHA-256'},false,['wrapKey'])
  checkKey(key,'RSA-OAEP','wrapKey')
  const id = digest(['import-representation-v1',page,start,until,hash(der)])
  return {start,until,page,key,id}
}

export function inventory(objects, campaign) {
  requireThat(Array.isArray(objects) && objects.length <= MAX)
  const ids = new Set(), owners = new Map()
  let total = 0
  for (const [i,obj] of objects.entries()) {
    requireThat(obj.key === slot(i+1) && Number.isSafeInteger(obj.size) && obj.size > 412 &&
      obj.size <= 11*MiB && (total+=obj.size) <= CAP)
    const m = obj.customMetadata
    fields(m,'campaign id image sha')
    requireThat(m.campaign === campaign.id && hex(m.id) && hex(m.image) && hex(m.sha) && !ids.has(m.id))
    ids.add(m.id)
    if (!owners.has(m.image)) owners.set(m.image,m.id)
  }
  return {ids,owners,total}
}

async function readImage(object, mime, guard) {
  requireThat(object && object.httpMetadata?.contentType === mime && Number.isSafeInteger(object.size) &&
    object.size > 0 && object.size <= 10*MiB)
  const data = new Uint8Array(object.size)
  const reader = object.body.getReader()
  let offset = 0
  try {
    for (;;) {
      guard()
      const {done,value} = await reader.read()
      if (done) break
      requireThat(value instanceof Uint8Array && value.length > 0 && offset+value.length <= data.length)
      data.set(value,offset)
      offset += value.length
    }
    requireThat(offset === data.length)
    return data
  } finally {
    reader.releaseLock()
  }
}

async function scan(env,clock,guard) {
  const campaign = await campaignFor(env)
  const {until,start,id:identity} = campaign
  const live = () => {
    guard()
    requireThat(start <= clock() && clock() < until)
  }
  live()
  const bucket = env.PHOTOS
  const page = await bucket.list({prefix:PREFIX,limit:MAX+1,include:['customMetadata']})
  requireThat(page.truncated === false)
  const {ids,owners,total} = inventory(page.objects,campaign)
  live()
  const result = await env.DB.prepare(scanSQL).bind(env.START_UTC).all()
  requireThat(result.success && Array.isArray(result.results) && result.results.length <= 128 &&
    result.meta.rows_written === 0)
  let used = total, added = 0, deferred = 0, gaps = 0, excluded = 0
  const pending = []
  for (const row of result.results) {
    live()
    requireThat(row.recentCount <= 128)
    if (Date.parse(row.fb_created_time) < start || !row.promotion) {
      excluded++
      continue
    }
    let validated
    try { validated = source(row,campaign,clock()) }
    catch { gaps++; continue }
    const {id,mime} = validated
    if (ids.has(id)) continue
    pending.push({row,id,mime})
  }
  // Rotate unfinished work so a missing or damaged item cannot monopolize
  // the read allowance. The next scan rediscovers every gap without a write.
  const turn = Math.floor((clock()-start)/(6*3600_000))
  if (pending.length > 4) pending.push(...pending.splice(0,turn % pending.length))
  for (const [i,{row,id,mime}] of pending.entries()) {
    live()
    if (ids.size === MAX || i >= 4) { deferred++; continue }
    let bytes, sha256, shape
    try {
      const obj = await bucket.get(row.image_r2_key)
      bytes = await readImage(obj,mime,live)
      sha256 = hash(bytes)
      requireThat(sha256.slice(0,16) === row.image_hash)
      shape = imageInfo(bytes,mime)
    } catch {
      live()
      gaps++
      continue
    }
    const {width,height} = shape
    const image = digest([identity,sha256])
    const owner = owners.get(image) ?? id
    const index = ids.size+1
    const record = {id,index,identity,owner,row,sha256,width,height,mime,acquired:clock(),
      quality:'import-representation',photoIdentity:null,originalVerified:false}
    // The authenticated timestamp is the end of admission. It is never a
    // deletion instruction. Recovery stays possible after this timestamp.
    const packet = await seal(campaign.key,'preservation',id,until,{meta:record},owner===id ? bytes : undefined)
    if (used+packet.bytes.length > CAP) { deferred++; continue }
    live()
    const written = await bucket.put(slot(index),packet.bytes,{
      onlyIf:{etagDoesNotMatch:'*'}, sha256:packet.sha,
      customMetadata:{id,image,campaign:identity,sha:packet.sha},
      httpMetadata:{contentType:'application/octet-stream',cacheControl:'private, no-store'}
    })
    if (!written) return {state:'contended',added}
    ids.add(id)
    owners.set(image,owner)
    used += packet.bytes.length
    added++
  }
  return {state: gaps || deferred ? 'incomplete' : 'complete',added,deferred,gaps,excluded}
}

export async function preserve(env, clock=Date.now, timeout=25000) {
  if (env.PRESERVATION !== 'ON') return {state:'off'}
  const deadline = clock()+timeout
  let expired = false, timer
  const guard = () => requireThat(!expired && clock()<deadline)
  try {
    return await Promise.race([
      scan(env,clock,guard),
      new Promise(resolve => {timer=setTimeout(()=>{expired=true;resolve({state:'timeout'})},timeout)})
    ])
  } catch { return {state:'failed'} }
  finally { expired=true;clearTimeout(timer) }
}

export default {
  fetch() { return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}}) },
  async scheduled(controller,env) {
    controller.noRetry?.()
    const result = await preserve(env)
    // Aggregate outcomes only. Never log exceptions, object names or source data.
    console.log('Passive capture',result)
    if (!['complete','off','contended'].includes(result.state)) throw Error('Incomplete passive capture')
  }
}
