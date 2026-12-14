import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertImage, inspectJpeg } from './graph.mjs'

// Synthetic constant-gray 2 x 1 JPEG. No archived media or metadata values.
const hex = text => Buffer.from(text, 'hex')
const soi = hex('ffd8'), eoi = hex('ffd9')
const app = Buffer.concat([
  hex('ffed0084'), Buffer.from('Photoshop 3.0\0' + '8BIM'), hex('04040000000000681c02280062'),
  Buffer.from('FBMD' + 'a1'.repeat(47) + '\0')
])
const quant = Buffer.concat([hex('ffdb004300'), Buffer.alloc(64, 1)])
const coding = Buffer.concat([
  hex('ffc400140001'), Buffer.alloc(16), hex('ffc400141001'), Buffer.alloc(16)
])
const frame = hex('ffc0000b080001000201011100')
const scan = hex('ffda0008010100003f003f')
const baseline = (...metadata) => Buffer.concat([soi, ...metadata, quant, frame, coding, scan, eoi])
const jpeg = bytes => assertImage({ mime: 'image/jpeg', bytes, width: 2, height: 1 })

function reject(bytes) {
  assert.throws(() => inspectJpeg(bytes))
  assert.throws(() => jpeg(bytes))
}

test('FBMD survives validation byte for byte in sequential and progressive JPEGs', () => {
  const progressive = Buffer.concat([
    soi, app, quant, hex('ffc2000b080001000201011100'), coding,
    hex('ffda00080101000000007f'), hex('ffda0008010100013f007f'), eoi
  ])
  for (const file of [baseline(), baseline(app), progressive]) {
    const bytes = Buffer.concat([hex('11'), file, hex('22')]).subarray(1, -1)
    assert.deepEqual(inspectJpeg(bytes), { width: 2, height: 1 })
    assert.equal(jpeg(bytes), true)
    assert.deepEqual(bytes, file)
  }
})

test('every APP13 field is checked, including nested lengths, tag, ASCII and padding', () => {
  for (let i = 2; i < app.length; i++) {
    const broken = Buffer.from(app)
    broken[i] ^= 0x80
    reject(baseline(broken))
  }
  const nonHex = Buffer.from(app)
  nonHex[nonHex.length - 2] = 'g'.charCodeAt(0)
  reject(baseline(nonHex))
  reject(baseline(app, app))
  reject(baseline(hex('ffed0002')))
  reject(baseline(hex('ffed0085'), app.subarray(4), hex('00')))
  reject(Buffer.concat([soi, quant, frame, app, coding, scan, eoi]))
  reject(Buffer.concat([soi, quant, frame, coding, scan, app, eoi]))
})

test('APP13 never bypasses the JPEG frame, length, allowlist, dimensions or MIME checks', () => {
  const bytes = baseline(app)
  for (let i = 0; i < bytes.length; i++) reject(bytes.subarray(0, i))
  for (const marker of [0xe1, 0xec, 0xef, 0xfe]) reject(baseline(app, Buffer.from([255, marker, 0, 2])))
  for (const value of [bytes.buffer, Buffer.alloc(10 * 1024 * 1024 + 1), hex('89504e470d0a1a0a'),
    Buffer.concat([bytes, eoi]), Buffer.concat([soi, app, eoi]), Buffer.concat([soi, app, frame, scan, eoi]),
    Buffer.concat([soi, app, quant, frame, coding, scan.subarray(0, -1), eoi])]) reject(value)
  for (const [width, height] of [[0, 1], [3, 0], [8193, 1], [2, 8193], [8000, 8000]]) {
    const altered = Buffer.from(frame)
    altered.writeUInt16BE(height, 5)
    altered.writeUInt16BE(width, 7)
    reject(Buffer.concat([soi, app, quant, altered, coding, scan, eoi]))
  }
  for (const mismatch of [{ width: 3 }, { height: 2 }, { mime: 'image/png' }, { mime: 'application/octet-stream' }])
    assert.throws(() => assertImage({ bytes, width: 2, height: 1, mime: 'image/jpeg', ...mismatch }))
})
