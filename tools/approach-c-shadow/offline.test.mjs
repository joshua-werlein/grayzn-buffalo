import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { rehearsal, encrypt, decrypt } from './offline.mjs'
import { packResponse } from '../../prototype/wire.mjs'
import { daily, menu, poster, row, section, shared, week } from '../../prototype/examples.mjs'
import worker from '../../workers/fb-feed/worker.js'
import { harness } from '../../workers/fb-feed/test-fixture.js'

const at = Date.parse('2030-01-07T15:00:00Z')
const day = 86400000
const fixture = (options = {}) => rehearsal({ mode: 'synthetic-only', ...options })
const hash = value => createHash('sha256').update(value).digest('hex')
const source = {
  page: 'fixture-page', post: 'demo-1', created: at - 3600000, updated: at - 60000,
  version: 'v1', caption: 'Monday Specials', purpose: 'development-promotion', art: 'MOCK:Opaque'
}
const food = daily('Roast Beef $12')
const response = (data = food, options = {}) => JSON.stringify({
  response: packResponse(data), finish_reason: 'stop',
  usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 }, ...options
})
const input = (overrides = {}) => JSON.stringify({ source, responses: [response()], ...overrides })
const id = hash(JSON.stringify([source.page, source.post, source.version,
  source.created, source.updated, hash(source.caption), hash(source.art)]))

test('no selector enables live evaluation, no bindings or I/O in the observer', t => {
  for (const mode of [undefined, true, 'enabled', 'live', 'shadow']) {
    assert.deepEqual(rehearsal({ mode }).observe(at, input()), { state: 'off' })
  }
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected I/O') })
  const sim = fixture()
  assert.equal(sim.observe(at, input({ env: {} })).state, 'invalid')
  assert.equal(sim.observe(at, input()).state, 'propose')
  assert.equal(fetch.mock.callCount(), 0)
  const implementation = readFileSync(new URL('./offline.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(implementation, /\b(?:fetch|process|env|D1|PHOTOS|IMPORT_TRIGGER|setInterval|setTimeout|DB|AI)\b|node:(?!crypto|util)/)
})

test('no site, Worker, shared reader or deployment config references the observer', () => {
  const files = ['wrangler.toml', 'astro.config.mjs', 'package.json']
  for (const root of ['src', 'workers/fb-feed', 'prototype']) {
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && /\.(?:[cm]?js|ts|astro|toml)$/.test(file.name)
        && !file.parentPath.includes('node_modules') && !file.parentPath.includes('.wrangler'))
        files.push(file.parentPath + '/' + file.name)
    }
  }
  for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /approach-c-shadow/, file)
})

test('source integrity, exact input/output, usage and receipt stay private and immutable', () => {
  const sim = fixture()
  const result = sim.observe(at, input())
  assert.deepEqual(result, { state: 'propose', id, published: 'missing', reference: 'missing' })
  const record = sim.inspect(at, id)
  assert.deepEqual(record.source, source)
  assert.equal(record.image, hash(source.art))
  assert.equal(JSON.parse(record.receipt).accepted, true)
  const call = record.readings[0]
  assert.equal(call.request.messages[1].content[1].image_url.url,
    'data:image/jpeg;base64,' + Buffer.from(source.art).toString('base64'))
  assert.equal(call.inputHash, hash(JSON.stringify(call.request)))
  assert.equal(call.outputHash, hash(response()))
  assert.equal(call.reading.usage.total_tokens, 300)
  assert.equal(call.reservation, 1)
  record.source.art = 'changed'
  assert.deepEqual(sim.inspect(at, id).source, source)
  assert.equal(sim.observe(at, input()).state, 'duplicate')
  assert.equal(sim.stats(at).reservations, 1)
  const next = sim.observe(at, input({ source: { ...source, version: 'v2', art: 'MOCK:Edited', updated: at } }))
  assert.notEqual(next.id, id)
  assert.equal(sim.stats(at).records, 2)
})

test('agreement with publication cannot stand in for a human label', () => {
  const outcome = { decision: 'propose', delivery: 'none', rows: [
    { slot: '2030-01-07/lunch//1', group: 'Specials', content: 'Roast Beef $12' },
    { slot: '2030-01-07/all-day//1', group: 'Specials', content: 'Chicken Sandwich $9' },
    { slot: '2030-01-07/all-day//2', group: 'Specials', content: 'Hot Ham $8' }
  ] }
  const published = { id, role: 'published', revision: 1, outcome }
  const run = reference => fixture().observe(at, input({ published, reference }))
  assert.equal(run().published, 'match')
  assert.equal(run().reference, 'missing')
  assert.equal(run(published).reference, 'invalid')
  const label = { ...published, role: 'adjudicated' }
  assert.equal(run({ ...label, id: 'stale' }).reference, 'invalid')
  assert.equal(run(label).reference, 'match')
  for (const rows of [outcome.rows.slice(1), outcome.rows.toReversed(),
    outcome.rows.with(0, { ...outcome.rows[0], content: 'Roast Beef $15' })]) {
    const result = run({ ...label, outcome: { ...outcome, rows } })
    assert.equal(result.published, 'match')
    assert.equal(result.reference, 'different')
  }
})

for (const [name, data, offset, route] of [
  ['weekly', week([shared()]), 0, '/lunch/'],
  ['Mexican', menu(['Fish Tacos $13', 'Chimichanga $12']), day, '/menu/'],
  ['event', poster('daily', [section([row(1, 'Burger $9'), row(2, 'Chicken $10')], 'Event')],
    "TONIGHT'S BREWERS GAME SPECIAL"), 0, '/event/']
]) test(name + ' uses the section validator and produces only a comparison', () => {
  const sim = fixture()
  const result = sim.observe(at + offset, input({
    source: { ...source, caption: '', created: source.created + offset, updated: source.updated + offset },
    responses: [response(data)]
  }))
  assert.equal(result.state, 'propose')
  const rows = sim.inspect(at + offset, result.id).outcome.rows
  assert.ok(rows.length && rows.every(r => r.slot.includes(route)))
})

test('conditional second pass has an independent reservation and no authority over food', () => {
  const sim = fixture()
  const first = poster('weekly', [section([row(1, 'Roast Beef $12')], 'Lunch', '11-1:30')], 'Monday Lunch Specials')
  const second = { delivery: 'Delivery available 11-1:30', date: '2030-01-07', complete: true }
  const responses = [response(first), response(food, { response: JSON.stringify(second) })]
  const result = sim.observe(at, input({ responses }))
  assert.equal(result.state, 'propose')
  const record = sim.inspect(at, result.id)
  assert.deepEqual(record.readings.map(c => [c.pass, c.reservation]), [['initial', 1], ['delivery', 2]])
  assert.equal(record.outcome.delivery, 'available')
  assert.equal(record.outcome.rows.length, 1)
  assert.equal(fixture({ daily: 1 }).observe(at, input({ responses })).state, 'budget')
})

test('conflicting or malformed model content cannot create a positive comparison', () => {
  const bad = response(food, { response: '{}' })
  const sim = fixture()
  assert.equal(sim.observe(at, input({ responses: [bad, bad] })).state, 'hold')
  assert.equal(sim.inspect(at, id).outcome.rows.length, 0)
  assert.equal(sim.stats(at).reservations, 2)
})

for (const [name, responses] of [
  ['timeout', []], ['bad envelope', ['{']], ['missing usage', [response(food, { usage: undefined })]],
  ['truncation', [response(food, { finish_reason: 'length' })]],
  ['inconsistent', [response(food, { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 3 } })]],
  ['input cap', [response(food, { usage: { prompt_tokens: 8193, completion_tokens: 1, total_tokens: 8194 } })]]
]) test(name + ' retains source, charges one reservation and blocks further simulation', () => {
  const sim = fixture()
  const result = sim.observe(at, input({ responses }))
  assert.ok(['unknown-usage', 'malformed', 'unverified-response'].includes(result.state))
  assert.equal(sim.stats(at).reservations, 1)
  assert.deepEqual(sim.inspect(at, id).source, source)
  assert.equal(sim.observe(at + day, input()).state, 'suspended')
  assert.equal(fixture().observe(at, input()).state, 'propose')
})

test('unsupported and nonpromotion data cannot enter the synthetic archive', () => {
  const sim = fixture()
  for (const patch of [{ page: 'other' }, { comments: [] }, { purpose: 'blind' }, { art: 'https://example.invalid' },
    { caption: 'x'.repeat(1001) }, { updated: at + 1 }, { created: at - day }]) {
    assert.equal(sim.observe(at, input({ source: { ...source, ...patch } })).state, 'ineligible')
  }
  assert.deepEqual(sim.stats(at), { records: 0, bytes: 0, reservations: 0, halted: false })
})

test('limits retain earlier entries, release nothing early and reject clock reversal', () => {
  const sim = fixture({ daily: 1 })
  sim.observe(at, input())
  const other = input({ source: { ...source, post: 'demo-2' } })
  assert.equal(sim.observe(at, other).state, 'budget')
  assert.equal(sim.stats(at + day).reservations, 0)
  assert.equal(sim.observe(at, input()).state, 'invalid')
  assert.equal(sim.stats(at + 30 * day - 1).records, 2)
  assert.equal(sim.inspect(at + 30 * day, id), null)
  assert.equal(sim.stats(at + 30 * day).bytes, 0)
  const limited = fixture({ records: 1 })
  limited.observe(at, input())
  assert.equal(limited.observe(at, other).state, 'capacity')
  assert.equal(limited.stats(at).reservations, 1)
  const full = fixture({ bytes: 1 })
  assert.equal(full.observe(at, input()).state, 'capacity')
  assert.equal(full.stats(at).reservations, 0)
  const partial = fixture({ bytes: 1024 })
  assert.equal(partial.observe(at, input()).state, 'capacity')
  assert.equal(partial.stats(at).halted, true)
  assert.deepEqual(partial.inspect(at, id).source, source)
})

test('authenticated encryption binds the original, identity and deadline', () => {
  const key = randomBytes(32)
  const box = encrypt(key, id, at, source)
  assert.equal(box.body.includes(source.art), false)
  assert.notDeepEqual(box.iv, encrypt(key, id, at, source).iv)
  assert.deepEqual(decrypt(key, id, box), source)
  assert.throws(() => decrypt(key, 'other', box))
  assert.throws(() => decrypt(key, id, { ...box, until: at + 1 }))
  assert.throws(() => decrypt(randomBytes(32), id, box))
  box.body[0] ^= 1
  assert.throws(() => decrypt(key, id, box))
})

test('suspended simulation leaves ordinary imports, delivery, cleanup and feed independent', async t => {
  // Only the production fixture gets these disposable bindings. Every fetch is mocked.
  const f = harness(t)
  f.sql(readFileSync('migrations/0022_delivery_automation.sql', 'utf8'))
  f.state.candidate.delivery = {
    status: 'available', evidence: 'DELIVERY AVAILABLE WITHIN CITY LIMITS 11-1:30',
    date_evidence: 'Wednesday', uncertainties: []
  }
  f.state.posts[0].permalink_url = 'https://example.invalid/demo-post'
  const { env, state } = f
  env.SPECIALS_AI_DAILY_LIMIT = '1'
  const feeds = new Map()
  env.FB_KV = { get: async k => feeds.get(k), put: async (k, v) => feeds.set(k, JSON.parse(v)) }
  env.PHOTOS.list = async ({ prefix }) => ({
    objects: [...state.images].filter(([k]) => k.startsWith(prefix))
      .map(([key, { uploaded }]) => ({ key, uploaded })), truncated: false
  })
  for (const [key, age] of [['facebook/stale', 5], ['facebook/fresh', 4],
    ['special-imports/stale', 31], ['special-imports/fresh', 29]]) {
    state.images.set(key, { uploaded: new Date(state.now - day * age) })
  }
  const sim = fixture({ daily: 1 })
  const result = sim.observe(at, input({ responses: [] }))
  assert.equal(result.state, 'unknown-usage')
  assert.equal(state.calls.length, 0)
  assert.equal(f.imports().length, 0)
  const pending = []
  const ctx = { waitUntil: p => pending.push(p) }
  await worker.scheduled({}, env, ctx)
  await Promise.all(pending)
  assert.equal(state.aiCalls, 1)
  assert.equal(f.imports().length, 1)
  assert.equal(f.imports()[0].processing_status, 'staged')
  assert.doesNotMatch(f.imports()[0].classification_reason, /section-proof/)
  assert.match(f.slots()[0].content, /Wing Night/)
  assert.equal(f.sql('SELECT active FROM delivery_automation')[0].active, 1)
  assert.equal(f.sql("SELECT count(*) n FROM special_import_events WHERE event_type='extract'")[0].n, 1)
  for (const prefix of ['facebook/', 'special-imports/']) {
    assert.equal(state.images.has(prefix + 'stale'), false)
    assert.equal(state.images.has(prefix + 'fresh'), true)
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  t.after(() => old ? Object.defineProperty(globalThis, 'caches', old) : delete globalThis.caches)
  globalThis.caches = { default: { match: async () => null, put: async () => {} } }
  const before = await (await worker.fetch(new Request('https://example.invalid/feed'), env, ctx)).json()
  assert.deepEqual(before.posts.map(p => p.id), ['p1'])
  assert.doesNotMatch(JSON.stringify(before), /MOCK|demo-1|section-proof|retainedPosts|imageKey/)
  assert.deepEqual(sim.inspect(at, id).source, source)
  assert.equal(sim.stats(at + 30 * day).records, 0)
  const after = await (await worker.fetch(new Request('https://example.invalid/feed'), env, ctx)).json()
  assert.deepEqual(after, before)
  assert.equal(state.aiCalls, 1)
})

test('duplicate or escaped aliases cannot override source, finish or usage evidence', () => {
  const sim = fixture()
  assert.equal(sim.observe(at, input().replace('"page":', '"p\\u0061ge":"other","page":')).state, 'invalid')
  assert.equal(sim.stats(at).reservations, 0)
  for (const alias of ['"finish_\\u0072eason":"length",', '"usage":null,']) {
    const session = fixture()
    const v = input({ responses: ['{' + alias + response().slice(1)] })
    assert.equal(session.observe(at, v).state, 'malformed')
    assert.equal(session.stats(at).halted, true)
    assert.equal(session.inspect(at, id).source.art, source.art)
  }
})
