// Offline custodian only. Never import this into a Worker.
import { Buffer } from 'node:buffer'
import { hash, requireThat } from './vault.mjs'

export async function open(key, packet) {
  const { v, scope, id, expires, bytes, sha } = packet
  requireThat(hash(bytes) === sha && v === 1)
  const dek = await crypto.subtle.unwrapKey('raw', bytes.subarray(12,396), key,
    'RSA-OAEP', 'AES-GCM', false, ['decrypt'])
  const plain = Buffer.from(await crypto.subtle.decrypt({
    name:'AES-GCM',iv:bytes.subarray(0,12),
    additionalData:Buffer.from(JSON.stringify({v,scope,id,expires}))
  },dek,bytes.subarray(396)))
  const boundary = plain.readUInt32BE() + 4
  requireThat(boundary <= plain.length)
  const record = JSON.parse(plain.toString('utf8',4,boundary))
  requireThat(record.meta.id === id,'wrong-record')
  return { record, bytes:plain.subarray(boundary) }
}
