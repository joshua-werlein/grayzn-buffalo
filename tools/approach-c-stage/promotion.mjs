// Offline activation rehearsal. No deployable entry imports this module.
// The key ring and pins belong to release control, never to a request or AI.
// A pass can only nominate a source for a future guarded reconciliation.
import {verifiedSections} from '../../workers/fb-feed/section-reader.js'
import {PIN} from '../../workers/fb-feed/section-ledger.js'
import {deliveryWindow} from '../../src/lib/delivery.js'
import {digest} from '../../prototype/sha256.mjs'

const categories = ['daily', 'weekly', 'mexican', 'events']
const roles = ['evaluator', 'reviewer', 'owner']
const hold = Object.freeze({action:'hold'})
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const exact = (o, keys) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o,k))
export const disabled = Object.freeze({daily:'off',weekly:'off',mexican:'off',events:'off'})

// Sign a fixed order, domain-separated commitment to the sealed evaluation,
// original protocol, exact deployment, approved category and activation window.
export function commitment(g, role) {
  return new TextEncoder().encode(JSON.stringify([
    'grayzn/category/1', role, g.category, g.build, g.protocol, g.panel,
    g.labels, g.results, g.review, g.imageTrial, g.passed,
    categories.map(c => g.families[c]), g.start, g.end
  ]))
}

async function admitted(control, category, now) {
  const {grant:g, keys, signatures} = control
  if (!exact(g, ['category','build','protocol','panel','labels','results','review','imageTrial',
    'passed','families','start','end']) || g.category !== category ||
    ![g.build,g.protocol,g.panel,g.labels,g.results,g.review].every(hash) ||
    g.build !== control.build || g.protocol !== control.protocol ||
    g.imageTrial !== 'human-adjudicated-blind' || g.passed !== true ||
    !Number.isSafeInteger(g.start) || !Number.isSafeInteger(g.end) ||
    !(g.start <= now && now < g.end && g.end - g.start <= 86400000) ||
    !exact(g.families,categories) || !categories.every(c =>
      Number.isSafeInteger(g.families[c]) && g.families[c] >= 10) ||
    categories.reduce((n,c) => n + g.families[c],0) !== 60 ||
    !exact(keys,roles) || !exact(signatures,roles)) return false
  const identities = new Set()
  for (const role of roles) {
    const key = keys[role]
    if (key.type !== 'public' || key.algorithm.name !== 'Ed25519' ||
        !await crypto.subtle.verify('Ed25519', key, signatures[role], commitment(g,role))) return false
    identities.add(Array.from(new Uint8Array(await crypto.subtle.exportKey('raw',key))).join(','))
  }
  return identities.size === roles.length
}

export async function assess(db, id, control = {}, now = Date.now()) {
  try {
    control = structuredClone(control)
    if (!Number.isSafeInteger(now) || !exact(control.modes, categories) ||
      !categories.every(c => ['off','automatic'].includes(control.modes[c]))) return hold
    const row = await db.prepare(`SELECT id, fb_post_id, fb_created_time, fb_updated_time,
      caption_hash, caption, image_source_version, image_hash, image_r2_key, parser_version,
      model_id, classification_reason, attempt_token, target_collection_id, candidate_json,
      extracted_json, validation_result, validation_reason FROM special_imports i WHERE i.id=?1
      AND processing_status='staged' AND review_status='pending'
      AND NOT EXISTS(SELECT 1 FROM special_imports n WHERE n.fb_post_id=i.fb_post_id AND n.rowid>i.rowid)`)
      .bind(id).first()
    if (!row || !row.classification_reason.startsWith(PIN+'|conditional|') ||
      row.model_id !== '@cf/google/gemma-4-26b-a4b-it' ||
      !(Date.parse(row.fb_created_time) <= now) ||
      deliveryWindow(new Date(now)).day !== deliveryWindow(new Date(row.fb_created_time)).day) return hold
    const proof = await verifiedSections(db, row)
    if (!proof?.candidateJson || JSON.parse(proof.receipt).at > now) return hold
    const {kind, rows, plan, issues} = proof.packet.result
    if (!plan.length || plan.length !== rows.length || issues.length) return hold
    const category = kind === 'daily' && rows.every(r => r.service === 'event') ? 'events' : kind
    if (!categories.includes(category)) return hold
    const mode = control.modes[category]
    if (mode !== 'automatic' || !await admitted(control,category,now)) return hold
    return Object.freeze({action:'simulate-guarded-reconciliation', category, id, receipt:digest(proof.receipt)})
  } catch {
    return hold
  }
}
