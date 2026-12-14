// Offline custodian only. Never import this module into a deployed Worker.
// A separately pinned manifest digest is required, even for synthetic tests.
import { Buffer } from 'node:buffer'
import { open } from './unseal.mjs'
import { digest, hash, hex, requireThat, time } from './vault.mjs'
import { describe } from './source.mjs'

export async function verifyRecovery({ manifest, pin, read, key, scope, now, original }) {
  requireThat(time(now) && hex(pin) && ['capture','analysis'].includes(scope) &&
    Array.isArray(manifest) && manifest.length <= 500 && digest([scope,manifest]) === pin)
  const items = new Map()
  for (const row of manifest) {
    requireThat(hex(row.id) && !items.has(row.id) && hex(row.sha) &&
      time(row.expires) && now < row.expires && row.size > 412 && row.size <= 11 * 1024 * 1024)
    items.set(row.id,row)
  }
  const load = async id => {
    const row = items.get(id)
    requireThat(row, 'missing')
    const packet = await read(id)
    requireThat(packet.scope === scope && packet.id === id && packet.expires === row.expires &&
      packet.sha === row.sha && packet.bytes.length === row.size)
    return open(key,packet)
  }
  let total = 0
  for (const {id,size} of items.values()) {
    const {record,bytes} = await load(id)
    const { meta, imageOwner, journal } = record
    let image
    if (scope === 'capture') {
      requireThat((id === imageOwner) === !!bytes.length)
      image = bytes.length ? bytes : (await load(imageOwner)).bytes
    } else {
      requireThat(!bytes.length && journal.length <= 2)
      image = await original(id)
      for (const event of journal) {
        const request = structuredClone(event.request)
        requireThat(request.messages[1].content[1].image_url.url === 'sha256:' + meta.imageHash)
        request.messages[1].content[1].image_url.url = 'data:' + meta.mime + ';base64,' + Buffer.from(image).toString('base64')
        requireThat(digest(request) === event.requestHash)
      }
    }
    const { id:version, imageHash, captionHash, size:length, ...input } = meta
    const checked = describe({...input,bytes:image},meta.page,1,now,meta.quality)
    requireThat(checked.id === version && checked.imageHash === imageHash &&
      checked.size === length && checked.captionHash === captionHash)
    total += size
  }
  // Never export decrypted content, reset a budget or resume dispatch from an archive.
  return { verified:items.size, encryptedBytes:total }
}

export async function inspectOffline(key,packet,now) {
  requireThat(time(now) && now < packet.expires)
  return (await open(key,packet)).record
}
