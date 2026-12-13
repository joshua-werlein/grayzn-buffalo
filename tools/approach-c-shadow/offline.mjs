// Simulation only. There is deliberately no provider, polling, disk or Worker adapter.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sectionRequest, captureReading } from '../../workers/fb-feed/section-request.js'
import { nextReading, context, resolveSections } from '../../workers/fb-feed/section-reader.js'
import { canonical } from '../../prototype/contract.mjs'
import { PIN } from '../../workers/fb-feed/section-ledger.js'
import { deliveryWindow } from '../../src/lib/delivery.js'

const model = '@cf/google/gemma-4-26b-a4b-it'
const digest = value => createHash('sha256').update(value).digest('hex')
const dayOf = at => deliveryWindow(new Date(at)).day
const positive = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max
const text = (s, max) => typeof s === 'string' && s.length <= max && s.isWellFormed()
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k))
const maxAge = 30 * 86400000
const maxEnvelope = 128 * 1024

// AAD binds both the record identity and its retention deadline.
export function encrypt(key, id, until, record) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(JSON.stringify([id, until])))
  const body = Buffer.concat([cipher.update(JSON.stringify(record), 'utf8'), cipher.final()])
  return { iv, body, tag: cipher.getAuthTag(), until, size: body.length + 28 }
}

export function decrypt(key, id, box) {
  const decipher = createDecipheriv('aes-256-gcm', key, box.iv, { authTagLength: 16 })
  decipher.setAAD(Buffer.from(JSON.stringify([id, box.until])))
  decipher.setAuthTag(box.tag)
  return JSON.parse(Buffer.concat([decipher.update(box.body), decipher.final()]).toString('utf8'))
}

// Only a fictional Page and transport marker can enter this exercise. No URL,
// customer record, secret, real file path or environment argument is required.
function validateSource(s, at) {
  if (!exact(s, ['page', 'post', 'version', 'created', 'updated', 'caption', 'purpose', 'art'])
    || s.page !== 'fixture-page' || s.purpose !== 'development-promotion'
    || !text(s.post, 48) || !/^demo-[a-z0-9-]+$/.test(s.post)
    || !text(s.version, 48) || !/^v[0-9]+$/.test(s.version)
    || !positive(s.created, at) || !positive(s.updated, at) || s.created > s.updated
    || dayOf(s.created) !== dayOf(at) || !text(s.caption, 1000)
    || !text(s.art, 16_384) || !/^MOCK:[A-Za-z0-9 _-]+$/.test(s.art)) return null

  const image = digest(s.art)
  const caption = digest(s.caption)
  const identity = [s.page, s.post, s.version, s.created, s.updated, caption, image]
  const id = digest(JSON.stringify(identity))
  // Match the validator's trusted row shape without ever creating an import.
  const row = {
    id: id.slice(0, 32), fb_post_id: s.post, image_source_version: s.version,
    fb_created_time: new Date(s.created).toISOString(), fb_updated_time: new Date(s.updated).toISOString(),
    caption_hash: caption, caption: s.caption, image_hash: image.slice(0, 16),
    parser_version: 19, model_id: model, classification_reason: PIN + '|conditional|offline'
  }
  return { id, image, row }
}

function proposal(proof) {
  if (!proof.candidateJson) return { decision: 'hold', rows: [], delivery: 'held' }
  const view = JSON.parse(proof.candidateJson)
  return {
    decision: 'propose',
    rows: proof.packet.result.plan.map(({ slot, content, group }) => ({ slot, content, group })),
    delivery: view.delivery_blocked ? 'held' : (view.delivery?.status ?? 'none')
  }
}

// Compare the complete ordered projection, including additional or missing rows.
// A published observation and an independent label are never interchangeable.
function compare(snapshot, role, id, predicted) {
  if (snapshot === undefined) return { result: 'missing' }
  if (!exact(snapshot, ['role', 'id', 'revision', 'outcome']) || snapshot.role !== role ||
      snapshot.id !== id || !positive(snapshot.revision, 1_000_000_000)) return { result: 'invalid' }
  const o = snapshot.outcome
  if (!exact(o, ['decision', 'rows', 'delivery']) || !['hold', 'propose'].includes(o.decision)
    || !['held', 'none', 'available', 'cancelled'].includes(o.delivery)
    || !Array.isArray(o.rows) || o.rows.length > 48 || (o.decision === 'hold' && o.rows.length)
    || !o.rows.every(r => exact(r, ['slot', 'content', 'group'])
      && text(r.slot, 80) && r.slot && text(r.content, 1024) && r.content
      && text(r.group, 160) && r.group)
    || new Set(o.rows.map(r => r.slot)).size !== o.rows.length) return { result: 'invalid' }
  return { result: isDeepStrictEqual(o, predicted) ? 'match' : 'different', snapshot }
}

export function rehearsal({ mode, daily = 4, records = 32, bytes = 4 * 1024 * 1024 } = {}) {
  if (mode !== 'synthetic-only') return Object.freeze({ observe: () => ({ state: 'off' }) })
  if (!positive(daily, 10) || !positive(records, 32) || !positive(bytes, 4 * 1024 * 1024))
    throw Error('Invalid rehearsal limits')
  const key = randomBytes(32)
  const boxes = new Map()
  let used = 0, clock = 0, billingDay, reservations = 0, halted = false

  function advance(at) {
    if (!positive(at, 8640000000000000) || at < clock) throw Error('Invalid simulated time')
    const day = dayOf(at)
    if (day !== billingDay) {
      billingDay = day
      reservations = 0
    }
    clock = at
    for (const [id, box] of boxes) if (box.until <= clock) {
      used -= box.size
      boxes.delete(id)
    }
  }

  function save(id, record) {
    const box = encrypt(key, id, clock + maxAge, record)
    const next = used - (boxes.get(id)?.size ?? 0) + box.size
    if (next > bytes || (!boxes.has(id) && boxes.size >= records)) return false
    boxes.set(id, box)
    used = next
    return true
  }

  function observe(at, json) {
    let charged = false
    try {
      advance(at)
      if (halted) return { state: 'suspended' }
      if (!text(json, 512 * 1024)) return { state: 'invalid' }
      const input = canonical(json, 512 * 1024)
      if (!exact(input, ['source', 'responses', ...['published', 'reference'].filter(k => Object.hasOwn(input, k))])
        || !Array.isArray(input.responses) || input.responses.length > 2
        || !input.responses.every(r => text(r, maxEnvelope))) return { state: 'invalid' }
      const source = validateSource(input.source, clock)
      if (!source) return { state: 'ineligible' }
      const { id, row, image } = source
      if (boxes.has(id)) return { state: 'duplicate' }

      const record = { source: input.source, image, id, at, model, format: PIN,
        parser: 19, evidence: 2, synthetic: true, readings: [], state: 'preserved' }
      // Keep the original even if the simulator exhausts its allowance or fails.
      if (!save(id, record)) return { state: 'capacity' }
      const imageUrl = 'data:image/jpeg;base64,' + Buffer.from(input.source.art).toString('base64')
      let pass = 'initial'
      while (pass && record.readings.length < 2) {
        if (reservations >= daily) {
          record.state = 'budget'
          break
        }
        const request = sectionRequest(imageUrl, billingDay, row.caption, pass)
        const envelope = input.responses[record.readings.length]
        const call = { reservation: ++reservations, day: billingDay, pass,
          inputHash: digest(JSON.stringify(request)), request, envelope }
        charged = true
        record.readings.push(call)
        if (envelope === undefined) {
          halted = true
          record.state = 'unknown-usage'
          break
        }
        call.outputHash = digest(envelope)
        let reading
        try {
          reading = captureReading(canonical(envelope, maxEnvelope), pass, 0)
        } catch {
          halted = true
          record.state = 'malformed'
          break
        }
        call.reading = reading
        if (!positive(reading.input, 8192) || !positive(reading.output, 4096)
          || reading.usage?.total_tokens !== reading.input + reading.output
          || reading.finish !== 'stop' || !reading.complete || reading.representation !== 'text') {
          halted = true
          record.state = 'unverified-response'
          break
        }
        pass = pass === 'initial' ? nextReading(context(row, reading.raw, at), reading.raw, 'conditional') : null
      }
      if (!pass) {
        const proof = resolveSections(row, record.readings.map(r => r.reading), at)
        record.receipt = proof.receipt
        record.outcome = proposal(proof)
        record.state = record.outcome.decision
        record.published = compare(input.published, 'published', id, record.outcome)
        record.reference = compare(input.reference, 'adjudicated', id, record.outcome)
      }
      if (!save(id, record)) {
        halted = true
        return { state: 'capacity' }
      }
      return { state: record.state, id, published: record.published?.result,
        reference: record.reference?.result }
    } catch {
      if (charged) halted = true
      return { state: 'invalid' }
    }
  }

  return Object.freeze({
    observe,
    stats(at) {
      advance(at)
      return { records: boxes.size, bytes: used, reservations, halted }
    },
    // Fixture inspection only. A future custodian service must not expose this.
    inspect(at, id) {
      advance(at)
      const box = boxes.get(id)
      return box ? decrypt(key, id, box) : null
    }
  })
}
