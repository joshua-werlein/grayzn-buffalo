// Custodian only. Verify the pinned, previously exposed fixture independently
// before piping its original bytes to stdin. No file names, hashes or media logs.
import { assertImage, inspectJpeg } from './graph.mjs'

try {
  const bytes = Buffer.alloc(146270)
  let offset = 0
  for await (const chunk of process.stdin) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (offset !== bytes.length) throw new Error()
  const before = Buffer.from(bytes)
  const { width, height } = inspectJpeg(bytes)
  if (width !== 720 || height !== 1080 ||
      !assertImage({ bytes, width, height, mime: 'image/jpeg' }) || !bytes.equals(before)) throw new Error()
  console.log('PASS')
} catch {
  process.exitCode = 1
  console.log('FAIL')
}
