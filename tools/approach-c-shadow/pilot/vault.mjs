// SQLite Durable Object storage. No private key, export endpoint or production binding.
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

export const DAY = 86_400_000
export const MiB = 1024 * 1024
export const hash = value => createHash('sha256').update(value).digest('hex')
export const digest = value => hash(JSON.stringify(value))
export const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
export function requireThat(ok, reason = 'invalid') {
  if (!ok) throw Error(reason)
}
export function fields(row, names) {
  requireThat(row && Object.getPrototypeOf(row) === Object.prototype &&
    Object.keys(row).sort().join(' ') === names.split(' ').sort().join(' '))
}
export const time = ms => Number.isSafeInteger(ms) && ms > 0 && ms < 8.64e15
const chunk = 256 * 1024
const maxSize = { capture: 11 * MiB, analysis: 4 * MiB, preservation: 11 * MiB }
const capacity = { capture: 512 * MiB, analysis: 192 * MiB }
const aad = meta => Buffer.from(JSON.stringify(meta))
export function checkKey(key, name, usage) {
  requireThat(key?.type === 'public' && key.algorithm.name === name &&
    key.algorithm.hash.name === 'SHA-256' && key.algorithm.modulusLength === 3072 &&
    key.usages.includes(usage), 'custody-key')
}

// Encrypt binary payloads without converting artwork to a data URL or compressing it.
// Verify the fresh data key immediately. Only the offline custodian can test unwrap.
export async function seal(key, scope, id, expires, value, image = new Uint8Array()) {
  checkKey(key, 'RSA-OAEP', 'wrapKey')
  requireThat(hex(id) && time(expires) && Object.hasOwn(maxSize, scope))
  const json = Buffer.from(JSON.stringify(value))
  requireThat(json.length <= maxSize[scope] && json.length + image.length + 512 <= maxSize[scope], 'record-size')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(json.length)
  const data = Buffer.concat([length, json, image])
  const dek = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt','decrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const wrapped = await crypto.subtle.wrapKey('raw', dek, key, 'RSA-OAEP')
  const header = { v: 1, scope, id, expires }
  const alg = { name: 'AES-GCM', iv: nonce, additionalData: aad(header) }
  const cipher = await crypto.subtle.encrypt(alg, dek, data)
  const opened = await crypto.subtle.decrypt(alg, dek, cipher)
  requireThat(hash(Buffer.from(opened)) === hash(data), 'seal')
  const bytes = Buffer.concat([nonce, Buffer.from(wrapped), Buffer.from(cipher)])
  return { ...header, bytes, sha: hash(bytes) }
}

export class Vault {
  constructor(storage, scope) {
    requireThat(Object.hasOwn(capacity, scope))
    this.scope = scope
    this.storage = storage
    this.q = (sql, ...args) => [...storage.sql.exec(sql, ...args)]
    this.q('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, size INTEGER NOT NULL, sha TEXT NOT NULL)')
    this.q('CREATE TABLE IF NOT EXISTS parts (id TEXT, seq INTEGER, part BLOB NOT NULL, PRIMARY KEY(id,seq))')
    this.q('CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, value TEXT NOT NULL)')
    this.q('CREATE TABLE IF NOT EXISTS seen (kind TEXT, token TEXT, expires INTEGER NOT NULL, PRIMARY KEY(kind,token))')
  }
  atomic(fn) { return this.storage.transactionSync(fn) }
  get(key) {
    const [row] = this.q('SELECT value FROM settings WHERE k=?', key)
    return row && JSON.parse(row.value)
  }
  set(key, value) {
    this.q('INSERT OR REPLACE INTO settings (k,value) VALUES (?,?)', key, JSON.stringify(value))
  }
  stop(reason = 'stopped') {
    // Closing the latch is one way. Missing state cannot silently open or renew a pilot.
    this.set('stop', reason)
  }
  start(start, until, identity) {
    requireThat(time(start) && time(until) && start < until && until - start <= 30 * DAY && hex(identity))
    this.atomic(() => {
      requireThat(!this.get('window') && !this.get('stop'), 'already-initialized')
      this.set('window', { start, until, identity, scope: this.scope })
    })
  }
  active(now, identity) {
    const w = this.get('window')
    requireThat(time(now) && w && w.identity === identity && w.scope === this.scope &&
      w.start <= now && now < w.until && !this.get('stop'), 'closed')
    return w
  }
  known(kind, token) {
    return this.q('SELECT expires FROM seen WHERE kind=? AND token=?', kind, token)[0]?.expires
  }
  remember(kind, token, expires) {
    requireThat(hex(token) && time(expires))
    this.q('INSERT INTO seen (kind,token,expires) VALUES (?,?,?)', kind, token, expires)
  }
  stats() {
    const [row] = this.q('SELECT count(*) AS n, coalesce(sum(size),0) AS bytes FROM items')
    return row
  }
  room(size) {
    const { n, bytes } = this.stats()
    requireThat(n < 500 && bytes + size <= capacity[this.scope], 'capacity')
  }
  // Called inside the same transaction as deduplication / final metering.
  put(packet, now) {
    const { id, scope, expires, bytes, sha } = packet
    requireThat(scope === this.scope && packet.v === 1 && hex(id) && time(expires) &&
      time(now) && now < expires && expires <= now + 30 * DAY &&
      bytes instanceof Uint8Array && bytes.length > 412 && bytes.length <= maxSize[scope] &&
      hash(bytes) === sha, 'packet')
    this.room(bytes.length)
    this.q('INSERT INTO items(id,expires,size,sha) VALUES (?,?,?,?)', id, expires, bytes.length, sha)
    for (let i = 0; i < bytes.length; i += chunk)
      this.q('INSERT INTO parts(id,seq,part) VALUES (?,?,?)', id, i / chunk, bytes.slice(i,i+chunk))
    requireThat(this.packet(id, now).sha === sha, 'readback')
  }
  manifest(now) {
    requireThat(time(now))
    return this.q('SELECT id,expires,size,sha FROM items WHERE expires>? ORDER BY id LIMIT 500', now)
  }
  packet(id, now) {
    const [row] = this.q('SELECT expires,size,sha FROM items WHERE id=?', id)
    requireThat(row && time(now) && now < row.expires && row.size <= maxSize[this.scope], 'absent')
    const parts = this.q('SELECT seq,part FROM parts WHERE id=? ORDER BY seq LIMIT 44', id)
    const bytes = Buffer.concat(parts.map(({seq,part},i) => {
      requireThat(seq === i, 'sequence')
      return Buffer.from(part)
    }))
    requireThat(bytes.length === row.size && hash(bytes) === row.sha, 'corrupt')
    return { v:1, scope:this.scope, id, expires:row.expires, bytes, sha:row.sha }
  }
  erase(id) {
    this.atomic(() => {
      this.q('DELETE FROM parts WHERE id=?', id)
      this.q('DELETE FROM items WHERE id=?', id)
    })
  }
  sweep(now) {
    requireThat(time(now))
    this.atomic(() => {
      this.q('DELETE FROM parts WHERE id IN (SELECT id FROM items WHERE expires<=?)', now)
      this.q('DELETE FROM items WHERE expires<=?', now)
      this.q('DELETE FROM seen WHERE expires<=?', now)
    })
  }
}
