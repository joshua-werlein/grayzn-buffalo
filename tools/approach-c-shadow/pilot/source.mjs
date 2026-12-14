import { Buffer } from 'node:buffer'
import { assertImage } from './graph.mjs'
import { hash, hex, digest, checkKey, fields, time, requireThat } from './vault.mjs'

const number = s => typeof s === 'string' && /^[1-9]\d{0,31}$/.test(s)

// IDs identify versions, not filenames. A comment bump alone is not an edit.
export function describe(input, page, start, now, quality) {
  fields(input, 'page post photo attachment created updated caption bytes mime width height quality')
  const { post, photo, attachment, created, updated, caption, bytes, mime, width, height } = input
  requireThat(number(page) && input.page === page && typeof post === 'string' &&
    post.startsWith(page + '_') && number(post.slice(page.length + 1)) && number(photo) &&
    Number.isSafeInteger(attachment) && attachment >= 0 && attachment < 1000 &&
    input.quality === quality && time(created) && time(updated) &&
    start <= created && created <= updated && updated <= now &&
    typeof caption === 'string' && caption.length <= 1000 && caption.isWellFormed() &&
    !/(?:[\x00-\x08\x0b-\x1f@]|https?:|:\/\/|www\.|fbcdn\.|access_token|bearer\s|(?:\d[ .()-]*){10})/i.test(caption))
  assertImage(input)
  const imageHash = hash(bytes)
  const captionHash = hash(caption)
  const id = digest(['page-photo-v1',page,post,photo,attachment,created,captionHash,imageHash,quality])
  return { id, imageHash, captionHash, page, post, photo, attachment, created, updated,
    caption, mime, size:bytes.byteLength, width, height, quality }
}

// Custodian attests to rights, authorship, promotional scope and the original.
// One operational family only. Nothing in a collector response is a release.
export function statement(role, identity, source, grant) {
  fields(grant, 'captured family issued expires cohort')
  requireThat(['archive','observe'].includes(role) && hex(identity) && hex(grant.captured) &&
    hex(grant.family) && time(grant.issued) && time(grant.expires) && grant.cohort === 'operational')
  return Buffer.from(JSON.stringify(['custody-v1',role,identity,source.id,source.updated,
    source.width,source.height,source.mime,grant.captured,grant.family,grant.issued,grant.expires,grant.cohort]))
}

export async function authorize(role, config, window, now, envelope) {
  fields(envelope, 'input grant signature')
  const { input, grant, signature } = envelope
  checkKey(config.verifier, 'RSA-PSS', 'verify')
  const meta = describe(input, config.page, window.start, now, 'original')
  const signed = statement(role, window.identity, meta, grant)
  requireThat(meta.updated <= grant.issued && grant.issued <= now && now < grant.expires &&
    grant.expires <= window.until && signature instanceof Uint8Array && signature.length === 384 &&
    await crypto.subtle.verify({ name:'RSA-PSS', saltLength:32 }, config.verifier, signature, signed), 'release')
  return meta
}
