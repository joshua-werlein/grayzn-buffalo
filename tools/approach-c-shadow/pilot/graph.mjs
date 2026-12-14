// Stand-alone observer. Never import a production binding or use the feed's
// credentials here. A separately attested, read-only Page identity, quota and
// Page-owned promotional-art-only album are prerequisites outside this module.
const GRAPH = 'https://graph.facebook.com/v26.0/'
const MAX_IMAGE = 10 * 1024 * 1024
const MAX_JSON = 512 * 1024
const PAGE_SIZE = 100
const MONTH = 30 * 86400_000
const id = value => typeof value === 'string' && /^[1-9]\d{0,23}$/.test(value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function check(condition) {
  if (!condition) throw new Error('Incomplete or unsupported observer input')
}

function dimensions(w, h) {
  return Number.isInteger(w) && w > 0 && w <= 8192 && Number.isInteger(h) && h > 0 &&
    h <= 8192 && w * h <= 32_000_000
}

// Only the observed Facebook APP13 profile. The single Photoshop resource
// carries one IPTC Special Instructions dataset, padded inside the resource.
// Treat FBMD as opaque metadata. It proves neither authorship nor provenance.
function facebookMetadata(view, p, size) {
  const header = 'Photoshop 3.0\0' + '8BIM\x04\x04\0\0' // IPTC, empty padded name
  check(size === 2 + header.length + 4 + 104)
  p += 2
  for (let i = 0; i < header.length; i++) check(view.getUint8(p++) === header.charCodeAt(i))
  check(view.getUint32(p) === 104 && view.getUint8(p + 4) === 0x1c &&
    view.getUint16(p + 5) === 0x0228 && view.getUint16(p + 7) === 98 &&
    fourCC(view, p + 9) === 'FBMD')
  p += 13
  for (let i = 0; i < 94; i++) {
    const b = view.getUint8(p++)
    check((b >= 48 && b <= 57) || (b >= 97 && b <= 102))
  }
  check(view.getUint8(p) === 0)
}

// Conservative framing checks, not a pixel decoder or a provenance guarantee.
// Reject unsupported metadata containers rather than stripping or re-encoding.
export function inspectJpeg(bytes) {
  check(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  check(view.getUint16(0) === 0xffd8)
  let frame, metadata = false, quantization = false, huffman = false, scans = 0
  for (let p = 2, segments = 0; p < view.byteLength && segments < 512; segments++) {
    check(view.getUint8(p++) === 0xff)
    const marker = view.getUint8(p++)
    if (marker === 0xd9) {
      check(scans > 0 && p === view.byteLength)
      return frame
    }
    const size = view.getUint16(p)
    check(size >= 2 && p + size <= view.byteLength)
    if (marker === 0xed) {
      check(!frame && !metadata)
      facebookMetadata(view, p, size)
      metadata = true
    } else if (marker === 0xc0 || marker === 0xc2) {
      const height = view.getUint16(p + 3), width = view.getUint16(p + 5)
      check(!frame && size >= 11 && view.getUint8(p + 2) === 8 &&
        dimensions(width, height) &&
        size === 8 + 3 * view.getUint8(p + 7))
      frame = { width, height }
    } else if (marker === 0xda) {
      check(frame && quantization && huffman && size >= 8 && size === 6 + 2 * view.getUint8(p + 2))
      scans++
      p += size
      const start = p
      while (p < view.byteLength) {
        if (view.getUint8(p) !== 0xff) { p++; continue }
        const next = view.getUint8(p + 1)
        if (next !== 0 && (next < 0xd0 || next > 0xd7)) break
        p += 2
      }
      check(p > start)
      continue
    } else {
      if (marker === 0xdb) { check(size >= 67); quantization = true }
      else if (marker === 0xc4) { check(size >= 20); huffman = true }
      else check([0xdd, 0xe0, 0xe2, 0xee].includes(marker))
    }
    p += size
  }
  check(false)
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1
  return n
})

const fourCC = (view, p) => String.fromCharCode(view.getUint8(p), view.getUint8(p + 1),
  view.getUint8(p + 2), view.getUint8(p + 3))

function png(view, width, height) {
  check(view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a)
  let payload = 0
  for (let p = 8, chunks = 0; p < view.byteLength && chunks < 4096; chunks++) {
    const n = view.getUint32(p), tag = fourCC(view, p + 4), end = p + 8 + n
    check(end + 4 <= view.byteLength)
    let crc = 0xffffffff
    for (let i = p + 4; i < end; i++) crc = crcTable[(crc ^ view.getUint8(i)) & 255] ^ (crc >>> 8)
    check((~crc >>> 0) === view.getUint32(end))
    if (!chunks) {
      const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
      check(tag === 'IHDR' && n === 13 && view.getUint32(p + 8) === width &&
        view.getUint32(p + 12) === height && depths[view.getUint8(p + 17)]?.includes(view.getUint8(p + 16)) &&
        view.getUint16(p + 18) === 0 && view.getUint8(p + 20) <= 1)
    } else if (tag === 'IDAT') payload += n
    else if (tag === 'IEND') return n === 0 && payload > 0 && end + 4 === view.byteLength
    else check(!payload && ['PLTE', 'tRNS', 'pHYs', 'sRGB', 'gAMA', 'cHRM', 'iCCP', 'bKGD'].includes(tag))
    p = end + 4
  }
  return false
}

function webp(view, width, height) {
  check(fourCC(view, 0) === 'RIFF' && view.getUint32(4, true) + 8 === view.byteLength &&
    fourCC(view, 8) === 'WEBP')
  // Simple, single-frame WebP only.
  const tag = fourCC(view, 12), size = view.getUint32(16, true)
  check(size + (size & 1) + 20 === view.byteLength)
  if (tag === 'VP8 ') {
    return size > 10 && !(view.getUint8(20) & 1) && view.getUint16(23) === 0x9d01 &&
      view.getUint8(25) === 0x2a && (view.getUint16(26, true) & 16383) === width &&
      (view.getUint16(28, true) & 16383) === height
  }
  if (tag !== 'VP8L' || size <= 5 || view.getUint8(20) !== 47) return false
  const packed = view.getUint32(21, true)
  return !(packed >>> 29) && 1 + (packed & 16383) === width && 1 + ((packed >>> 14) & 16383) === height
}

export function assertImage({ mime, bytes, width, height }) {
  if (mime === 'image/jpeg') {
    const frame = inspectJpeg(bytes)
    check(frame.width === width && frame.height === height)
    return true
  }
  check(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE &&
    dimensions(width, height))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  check((mime === 'image/png' && png(view, width, height)) ||
    (mime === 'image/webp' && webp(view, width, height)))
  return true
}

function instant(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|\+00:?00)$/.test(value))
  const at = Date.parse(value)
  check(at > 0 && new Date(at).toISOString().slice(0, 19) === value.slice(0, 19))
  return at
}

function times(node, now) {
  const created = instant(node.created_time), updated = instant(node.updated_time)
  check(created <= updated && updated <= now)
  return { created, updated }
}

function bestImage(images, token) {
  check(Array.isArray(images) && images.length > 0 && images.length <= 32)
  let best
  for (const image of images) {
    check(dimensions(image.width, image.height))
    const { source } = image
    check(typeof source === 'string' && source.length <= 8192 && !source.includes(token) &&
      /^https:\/\/scontent[a-z0-9.-]*\.fbcdn\.net\//i.test(source) && !/[\s\\#]/.test(source))
    const url = new URL(source)
    check(url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      url.hostname.endsWith('.fbcdn.net') && !decodeURIComponent(source).includes(token))
    for (const name of url.searchParams.keys()) check(!/token|appsecret|authorization/i.test(name))
    if (!best || image.width * image.height > best.width * best.height) best = image
  }
  return best
}

async function bounded(response, max) {
  const reader = response.body?.getReader()
  try {
    const raw = response.headers.get('content-length')
    check(reader && response.status === 200 && !response.redirected && !response.headers.has('content-range') &&
      (!response.headers.has('content-encoding') || response.headers.get('content-encoding') === 'identity') &&
      (raw === null || (/^[1-9]\d*$/.test(raw) && Number(raw) <= max)))
    const buffer = new Uint8Array(raw === null ? max : Number(raw))
    let offset = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      check(value instanceof Uint8Array && value.length > 0 && value.length <= buffer.length - offset)
      buffer.set(value, offset)
      offset += value.length
    }
    check(offset > 0 && (raw === null || offset === buffer.length))
    return offset === buffer.length ? buffer : buffer.slice(0, offset)
  } catch {
    await reader?.cancel().catch(() => {})
    check(false)
  }
}

// Never follow Graph-provided URLs. Reconstruct a pinned endpoint with the
// opaque cursor only. Credentialed requests and CDN requests have separate headers.
function client(request, token, stats) {
  const deadline = Date.now() + 120_000
  async function get(url, graph) {
    const left = deadline - Date.now()
    check(left > 0 && stats.requests < 40)
    stats.requests++
    const headers = { 'Accept-Encoding': 'identity' }
    if (graph) headers.Authorization = 'Bearer ' + token
    const response = await request(url, {
      method: 'GET', redirect: 'manual', cache: 'no-store', headers,
      signal: AbortSignal.timeout(Math.min(15_000, left))
    })
    const bytes = await bounded(response, graph ? MAX_JSON : MAX_IMAGE)
    const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
    if (!graph) return { mime, bytes }
    check(mime === 'application/json')
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    check(record(data) && !('error' in data || 'errors' in data))
    return data
  }
  const graph = (path, params) => get(GRAPH + path + '?' + new URLSearchParams(params), true)
  async function* edge(path, fields, maxPages, params = {}, first) {
    const seen = new Set()
    const query = { fields, limit: String(PAGE_SIZE), ...params }
    for (let i = 0; i < maxPages; i++) {
      const result = !i && first !== undefined ? first : await graph(path, query)
      check(record(result) && !('error' in result || 'errors' in result) &&
        Array.isArray(result.data) && result.data.length <= PAGE_SIZE)
      for (const item of result.data) { check(record(item)); yield item }
      if ('paging' in result) check(record(result.paging))
      if (!result.paging || !('next' in result.paging)) {
        check(result.data.length < PAGE_SIZE) // exact-limit truncation is ambiguous
        return
      }
      const { next, cursors } = result.paging
      check(typeof next === 'string' && next.startsWith(GRAPH + path + '?') &&
        typeof cursors?.after === 'string' && /^[\w.+/=-]{1,2048}$/.test(cursors.after) &&
        !cursors.after.includes(token) && !seen.has(cursors.after))
      const after = new URL(next).searchParams.getAll('after')
      check(after.length === 1 && after[0] === cursors.after)
      seen.add(cursors.after)
      query.after = cursors.after
    }
    check(false)
  }
  return { graph, edge, download: source => get(source, false) }
}

const SOURCE = 'id,from{id},created_time,updated_time'
const ATTACHMENTS = 'type,target{id},subattachments.limit(100){type,target{id}}'
const POST = SOURCE + ',is_published'

async function photosFor(post, edge) {
  const photos = new Set()
  function add(item) {
    check(item?.type === 'photo' && id(item.target?.id) && !('subattachments' in item) &&
      photos.size < 1000 && !photos.has(item.target.id))
    photos.add(item.target.id)
  }
  for await (const item of edge(post.id + '/attachments', ATTACHMENTS, 3, {}, post.attachments)) {
    if (item.type === 'photo') add(item)
    else if (item.type === 'album') {
      const children = item.subattachments
      // Subattachments have no independent, stable edge. Never infer missing
      // children from an album, a parent thumbnail or a signed "next" URL.
      check(record(children) && Array.isArray(children.data) && children.data.length > 0 &&
        children.data.length < PAGE_SIZE && !('error' in children || 'errors' in children) &&
        (!('paging' in children) || (record(children.paging) && !('next' in children.paging))))
      children.data.forEach(add)
    } else check(['link', 'video_inline', 'video', 'share', 'event', 'status'].includes(item.type) &&
      !('subattachments' in item))
  }
  return [...photos]
}

function captionOf(post, token) {
  const text = 'message' in post ? post.message : ''
  check(typeof text === 'string' && text.length <= 1000 && text.isWellFormed() &&
    (!('message_tags' in post) || (Array.isArray(post.message_tags) && !post.message_tags.length)) &&
    !text.includes(token) && !/(?:[\x00-\x08\x0b-\x1f@]|https?:|:\/\/|www\.|fbcdn\.|access_token|bearer\s|(?:\d[ .()-]*){10})/i.test(text))
  return text
}

// from is the inclusive update watermark. start is the earliest authorized
// creation time. Roll over the last 30 days for late edits. The caller must
// retain an overlapping watermark on any incomplete result. "complete" applies
// to the returned Graph edges only, never to all Facebook activity or accuracy.
export async function discover({ page, album, token, from, start = from, now, send, request = fetch }) {
  const stats = { complete: false, requests: 0, posts: 0, photos: 0, eligible: 0, sent: 0, unmatched: 0 }
  let stage = 'input'
  try {
    check(id(page) && id(album) && page !== album && typeof token === 'string' &&
      /^[a-zA-Z0-9._~+/=-]{16,4096}$/.test(token) && typeof send === 'function' &&
      typeof request === 'function' && [start, from, now].every(Number.isSafeInteger) &&
      start > 0 && start <= from && from <= now && from >= now - MONTH)
    const { graph, edge, download } = client(request, token, stats)
    stage = 'identity'
    check((await graph('me', { fields: 'id' })).id === page)
    const owner = await graph(album, { fields: 'id,from{id}' })
    check(owner.id === album && owner.from?.id === page)

    stage = 'album'
    const floor = Math.max(start, now - MONTH)
    const permitted = new Map(), unmatched = new Set()
    for await (const photo of edge(album + '/photos', SOURCE, 10)) {
      check(id(photo.id) && photo.from?.id === page && !permitted.has(photo.id))
      const stamp = times(photo, now)
      permitted.set(photo.id, stamp)
      if (stamp.created >= floor && stamp.updated >= from) unmatched.add(photo.id)
      stats.photos++
    }

    stage = 'posts'
    const seen = new Set(), pending = []
    const fields = POST + ',attachments.limit(100){' + ATTACHMENTS + '}'
    const params = { since: String(Math.floor(floor / 1000) - 1), until: String(Math.floor(now / 1000) + 1) }
    for await (const post of edge(page + '/posts', fields, 5, params)) {
      check(typeof post.id === 'string' && post.id.startsWith(page + '_') &&
        id(post.id.slice(page.length + 1)) && !seen.has(post.id) && id(post.from?.id) &&
        typeof post.is_published === 'boolean')
      seen.add(post.id)
      stats.posts++
      if (post.from.id !== page || !post.is_published) continue
      const stamp = times(post, now)
      if (stamp.created < floor) continue
      const photos = await photosFor(post, edge)
      for (const [attachment, photo] of photos.entries()) {
        const source = permitted.get(photo)
        if (!source) continue
        unmatched.delete(photo)
        if (Math.max(stamp.updated, source.updated) < from) continue
        check(pending.length < 10)
        pending.push({ post: post.id, photo, attachment, ...stamp })
      }
    }
    stats.unmatched = unmatched.size
    stats.eligible = pending.length
    check(!stats.unmatched)

    // Only request caption and image sources for an authorship-checked
    // intersection. A changed version between reads must be observed afresh.
    for (const item of pending) {
      stage = 'metadata'
      const post = await graph(item.post, { fields: POST + ',message,message_tags' })
      const postStamp = times(post, now)
      check(post.id === item.post && post.from?.id === page && post.is_published === true &&
        postStamp.created === item.created && postStamp.updated === item.updated)
      const caption = captionOf(post, token)
      const photo = await graph(item.photo, { fields: SOURCE + ',images' })
      const stamp = times(photo, now), expected = permitted.get(item.photo)
      check(photo.id === item.photo && photo.from?.id === page && stamp.created === expected.created &&
        stamp.updated === expected.updated)
      const { source, width, height } = bestImage(photo.images, token)
      stage = 'image'
      const { mime, bytes } = await download(source)
      assertImage({ mime, bytes, width, height })
      stage = 'custody'
      check((await send({ page, ...item, caption, mime, bytes, width, height, quality: 'representation' },
        { photoCreated:stamp.created, photoUpdated:stamp.updated })) !== false)
      stats.sent++
    }
    return { ...stats, complete: true }
  } catch {
    // No provider errors, user data, post IDs, signed links or credentials in telemetry.
    return { ...stats, stage }
  }
}
