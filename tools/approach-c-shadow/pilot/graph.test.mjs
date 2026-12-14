import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { assertImage, discover } from './graph.mjs'

// Constructed pixels only. The injected transport never delegates to fetch.
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
function chunk(tag, data = []) {
  const block = Buffer.concat([Buffer.from(tag), Buffer.from(data)])
  return Buffer.concat([u32(data.length), block, u32(crc32(block))])
}
function picture(extra = Buffer.alloc(0)) {
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', [...u32(2), ...u32(1), 8, 2, 0, 0, 0]), extra,
    chunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0, 255, 255, 255]))), chunk('IEND')
  ])
}
const png = picture()
const page = '1234', album = '9876', token = 'mock-only-observer-token'
const host = 'https://graph.facebook.com/v26.0/'
const cdn = 'https://scontent-xyz1-1.xx.fbcdn.net/photo.png?signature=placeholder'
const created = '2026-12-12T18:00:00+0000', updated = '2026-12-13T04:12:42+0000'
const now = Date.parse(updated) + 1000, start = Date.parse(created), from = Date.parse(updated)
const art = id => ({ type: 'photo', target: { id } })
const meta = (id, at = updated) => ({ id, from: { id: page }, created_time: created, updated_time: at })
const next = (edge, after = 'continue') => ({
  next: host + edge + '?access_token=ignored&after=' + after, cursors: { after }
})

function fixture() {
  const entry = { ...meta('1234_222'), is_published: true }
  return {
    me: { id: page }, '9876': { id: album, from: { id: page } },
    '9876/photos': { data: [meta('345')] },
    '1234/posts': { data: [{ ...entry, attachments: { data: [art('345')] } }] },
    '1234_222': { ...entry, message: 'Fictional Monday menu', message_tags: [] },
    '345': { ...meta('345'), images: [
      { width: 1, height: 1, source: 'https://scontent.xx.fbcdn.net/small' },
      { width: 2, height: 1, source: cdn }
    ] },
    image: () => new Response(png, { headers: { 'Content-Type': 'image/png' } })
  }
}

async function scan(change = () => {}, options = {}) {
  const db = fixture(), seen = [], saved = []
  change(db)
  const request = async (url, init) => {
    const parsed = new URL(url)
    const key = parsed.origin === 'https://graph.facebook.com'
      ? parsed.pathname.slice('/v26.0/'.length) + (parsed.searchParams.get('after') ?? '') : 'image'
    seen.push({ key, url, ...init })
    if (typeof db[key] === 'function') return db[key]()
    if (!Object.hasOwn(db, key)) throw new Error('Unexpected route in mock')
    return Response.json(db[key])
  }
  const send = async value => { await Promise.resolve(); saved.push(value) }
  const result = await discover({ page, album, token, from, start, now, send, request, ...options })
  assert.doesNotMatch(JSON.stringify(result), /mock-only|placeholder|Fictional|1234_|secret|https:/)
  return { result, saved, seen }
}

test('intersects owner album and Page attachments, selects largest representation and keeps transport private', async () => {
  const { result, saved, seen } = await scan()
  assert.deepEqual(result, { complete: true, requests: 7, posts: 1, photos: 1, eligible: 1, sent: 1, unmatched: 0 })
  assert.deepEqual(saved, [{ page, post: '1234_222', photo: '345', created: start, updated: from,
    caption: 'Fictional Monday menu', attachment: 0, width: 2, height: 1, mime: 'image/png',
    bytes: Uint8Array.from(png), quality: 'representation' }])
  for (const { key, url, signal, method, redirect, headers } of seen) {
    assert.equal(method, 'GET')
    assert.equal(redirect, 'manual')
    assert.ok(signal instanceof AbortSignal)
    assert.ok(!url.includes(token))
    if (key === 'image') {
      assert.equal(url, cdn)
      assert.equal(headers.Authorization, undefined)
    } else {
      assert.ok(url.startsWith(host))
      assert.equal(headers.Authorization, 'Bearer ' + token)
      assert.doesNotMatch(url, /comments|reactions|messages|feed|full_picture|inbox/)
    }
  }
  assert.equal(new URL(seen[3].url).searchParams.get('since'), String(start / 1000 - 1))
})

test('follows bounded album, post and attachment cursors without replaying signed next URLs', async () => {
  const { result, seen, saved } = await scan(db => {
    for (const key of ['1234/posts', '9876/photos']) {
      db[key + 'continue'] = db[key]
      db[key] = { data: [], paging: next(key) }
    }
    const post = db['1234/postscontinue'].data[0]
    delete post.attachments
    db['1234_222/attachments'] = { data: [art('777')], paging: next('1234_222/attachments') }
    db['1234_222/attachmentscontinue'] = {
      data: [{ type: 'album', subattachments: { data: [art('778'), art('345')] } }]
    }
  })
  assert.equal(result.complete, true)
  assert.equal(saved[0].attachment, 2)
  assert.ok(!seen.some(v => v.url.includes('ignored') || v.url.includes('access_token')))
  assert.equal(seen.filter(v => v.url.includes('after=continue')).length, 3)
  assert.ok(!seen.some(v => ['777', '778'].includes(v.key)))
})

test('starts at authorized creation floor, retains edits and excludes unchanged older posts', async () => {
  const noEdits = db => {
    for (const key of ['9876/photos', '1234/posts']) db[key].data[0].updated_time = created
  }
  assert.equal((await scan(noEdits)).result.sent, 0)
  assert.equal((await scan(undefined, { start: from })).result.sent, 0)
  const imageOnly = await scan(db => {
    db['1234/posts'].data[0].updated_time = created
    db['1234_222'].updated_time = created
  })
  assert.equal(imageOnly.result.sent, 1)
  assert.equal(imageOnly.saved[0].updated, start)
  const captionOnly = await scan(db => {
    db['9876/photos'].data[0].updated_time = created
    db['345'].updated_time = created
  })
  assert.equal(captionOnly.result.sent, 1)
})

test('reposts retain separate post identities and exact matching bytes for family-level custody', async () => {
  const { result, saved } = await scan(db => {
    const repost = { ...db['1234/posts'].data[0], id: '1234_999' }
    db['1234/posts'].data.push(repost)
    db['1234_999'] = { ...repost, message: 'Revised caption' }
  })
  assert.equal(result.sent, 2)
  assert.notEqual(saved[0].post, saved[1].post)
  assert.deepEqual(saved[0].bytes, saved[1].bytes)
  assert.notEqual(saved[0].caption, saved[1].caption)
})

test('no caption or bytes read for other authors, private posts, unrelated photos, videos, or shared links', async () => {
  const { result, saved, seen } = await scan(db => {
    db['9876/photos'].data = []
    const post = db['1234/posts'].data[0]
    db['1234/posts'].data.push({ ...post, id: '1234_333', is_published: false },
      { ...post, id: '1234_444', from: { id: '456' } },
      { ...post, id: '1234_555', attachments: { data: [{ type: 'video' }, { type: 'link' }] } })
  })
  assert.equal(result.complete, true)
  assert.equal(saved.length, 0)
  assert.equal(seen.length, 4)
})

test('malformed identity, stale watermark or invalid time range cannot dispatch', async () => {
  for (const options of [{ page: '123/abc' }, { album: '' }, { token: token + '\n' }, { from: now + 1 },
    { start: from + 1 }, { now: Infinity }, { start: 1, from: 1 }, { send: null }]) {
    const { result, seen } = await scan(undefined, options)
    assert.equal(result.complete, false)
    assert.equal(seen.length, 0)
  }
})

test('fail closed on identity drift, incomplete source, unknown media, contradictory dates or private context', async () => {
  for (const edit of [
    db => { db.me.id = '555' }, db => { db['9876'].from = null },
    db => { db['9876/photos'].data[0].from.id = '111' },
    db => { db['1234/posts'].data[0].id = '555_222' },
    db => { db['1234/posts'].data[0].is_published = false },
    db => { db['1234/posts'].data[0].from.id = '111' },
    db => { db['1234/posts'].data[0].created_time = '2026-02-30T01:00:00Z' },
    db => { db['1234/posts'].data[0].updated_time = '2026-12-14T00:00:00Z' },
    db => { db['1234/posts'].data[0].attachments.data.push({ type: 'unknown' }) },
    db => { db['1234/posts'].data[0].attachments.data.push(art('345')) },
    db => { db['345'].from.id = '111' }, db => { db['345'].id = '222' },
    db => { db['345'].updated_time = created }, db => { db['1234_222'].updated_time = created },
    db => { db['1234_222'].message = 'https://example.invalid/private' },
    db => { db['1234_222'].message = 'line\rbreak' },
    db => { db['1234_222'].message = 'a'.repeat(1001) },
    db => { db['1234_222'].message = token }, db => { db['1234_222'].message = 'abc@invalid' },
    db => { db['1234_222'].message_tags = [{ id: '222' }] }
  ]) {
    const { result, seen, saved } = await scan(edit)
    assert.equal(result.complete, false, String(edit))
    assert.equal(saved.length, 0)
    assert.ok(!seen.some(v => v.key === 'image'))
  }
})

test('detects missing, looping, off-origin, oversized and unsupported nested pagination', async () => {
  for (const edit of [
    db => { db['9876/photos'].paging = { next: 'https://invalid.example' } },
    db => { db['1234/posts'].paging = { ...next('1234/posts'), cursors: {} } },
    db => { db['1234/posts'].paging = { ...next('1234/posts'), cursors: { after: 'wrong' } } },
    db => { db['1234/posts'].paging = next('1234/posts'); db['1234/postscontinue'] = { data: [], paging: next('1234/posts') } },
    db => { db['9876/photos'].data = Array(101).fill(meta('345')) },
    db => { db['1234/posts'].data[0].attachments.data = [
      { type: 'album', subattachments: { data: [art('345')], paging: next('untrusted') } }] },
    db => { db['1234/posts'].data[0].attachments.data = Array.from({ length: 11 }, (_, i) => ({
      type: 'album', subattachments: { data: Array.from({ length: 99 }, (_, j) => art(String(i * 99 + j + 1))) }
    })) },
    db => { db['1234/posts'].data[0].attachments.paging = null },
    db => { db['1234/posts'].data.push(db['1234/posts'].data[0]) },
    db => {
      for (let i = 0; i < 6; i++) db['1234/posts' + (i || '')] = { data: [], paging: next('1234/posts', String(i + 1)) }
    }
  ]) {
    const { result, seen, saved } = await scan(edit)
    assert.equal(result.complete, false, String(edit))
    assert.equal(saved.length, 0)
    assert.ok(seen.every(v => v.url.startsWith(host)))
  }
})

test('declines unsafe URLs, including token forwarding and lower-quality fallback', async () => {
  for (const source of ['http://scontent.xx.fbcdn.net/path', 'https://scontent.xx.fbcdn.net.evil.example/x',
    'https://scontent.xx.fbcdn.net@invalid.example/path', 'https://scontent.xx.fbcdn.net:8443/path',
    'file:///example', cdn + '&access_token=abc', cdn + '&q=' + token, cdn + '#fragment']) {
    const { result, seen } = await scan(db => { db['345'].images[1].source = source })
    assert.equal(result.complete, false)
    assert.ok(!seen.some(v => v.key === 'image'))
  }
})

test('bounded response reads reject redirects, wrong length, excess stream bytes, rate limits and provider errors', async () => {
  for (const [key, mock] of [
    ['me', () => Response.redirect(cdn)], ['me', () => new Response('private', { status: 429 })],
    ['me', () => new Response('bad')], ['me', () => Response.json({ id: page, error: { message: token } })],
    ['me', () => new Response(new Uint8Array(512 * 1024 + 1))],
    ['me', () => { throw new Error('transport secret ' + token) }], ['image', () => Response.redirect(cdn)],
    ['image', () => new Response(png, { status: 206 })],
    ['image', () => new Response(png, { headers: { 'Content-Type': 'image/jpeg' } })],
    ['image', () => new Response(png, { headers: { 'Content-Type': 'image/png', 'Content-Length': '4' } })],
    ['image', () => new Response(png, { headers: { 'Content-Type': 'image/png', 'Content-Length': '100000000' } })],
    ['image', () => new Response(new Uint8Array(10 * 1024 * 1024 + 1))],
    ['image', () => new Response(new ReadableStream({ pull(controller) { controller.error(new Error('truncated')) } }))]
  ]) {
    const { result, saved } = await scan(db => { db[key] = mock })
    assert.equal(result.complete, false)
    assert.equal(saved.length, 0)
  }
})

test('never reports complete when the receiving custodian fails or the physical request cap is reached', async () => {
  const fail = async () => { throw new Error('private secret ' + token) }
  for (const send of [fail, async () => false]) {
    const { result } = await scan(undefined, { send })
    assert.equal(result.stage, 'custody')
    assert.equal(result.sent, 0)
    assert.equal(result.complete, false)
  }
  const { result } = await scan(db => {
    for (let i = 1; i <= 40; i++) {
      const id = '1234_' + i
      db['1234/posts'].data.push({ ...meta(id), is_published: true })
      db[id + '/attachments'] = { data: [] }
    }
  })
  assert.equal(result.complete, false)
  assert.equal(result.requests, 40)
})

test('bounded static frame checks enforce CRC, MIME, dimensions, metadata and exact termination', () => {
  const verify = (bytes, overrides = {}) => assertImage({ bytes, mime: 'image/png', width: 2, height: 1, ...overrides })
  assert.ok(verify(png))
  const broken = Buffer.from(png)
  broken[43] ^= 1
  for (const value of [broken, png.subarray(0, -1), Buffer.concat([png, png]), picture(chunk('eXIf')),
    picture(chunk('acTL')), Buffer.from('pretend'), Buffer.alloc(10 * 1024 * 1024 + 1)]) {
    assert.throws(() => verify(value))
  }
  for (const options of [{ mime: 'image/jpeg' }, { mime: 'image/gif' }, { width: 3 }, { height: 1.2 }]) {
    assert.throws(() => verify(png, options))
  }
  // Constructed JPEG and WebP frames exercise structural checks, not a codec.
  const truncated = Buffer.from('ffd8ffc0000b080001000201011100ffda0008010100003f003fffd9', 'hex')
  assert.throws(() => verify(truncated, { mime: 'image/jpeg' }))
  const jpeg = Buffer.concat([
    Buffer.from('ffd8ffdb004300', 'hex'), Buffer.alloc(64, 1),
    Buffer.from('ffc400140001', 'hex'), Buffer.alloc(16),
    Buffer.from('ffc400141001', 'hex'), Buffer.alloc(16), truncated.subarray(2)
  ])
  const webp = Buffer.from('5249464612000000574542505650384c060000002f0100000000', 'hex')
  for (const [bytes, mime] of [[jpeg, 'image/jpeg'], [webp, 'image/webp']]) {
    assert.ok(verify(bytes, { mime }))
    assert.throws(() => verify(bytes.subarray(0, -1), { mime }))
    assert.throws(() => verify(bytes, { mime, width: 1 }))
  }
})
