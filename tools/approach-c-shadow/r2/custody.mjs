// Offline only. No Cloudflare credential, network or deletion capability.
import { readFileSync, lstatSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import sharp from 'sharp'
import { campaignFor, inventory, MAX } from './preserve.mjs'
import { hash, digest, hex, fields, requireThat } from '../pilot/vault.mjs'
import { open } from '../pilot/unseal.mjs'
import { imageInfo, source } from './source.mjs'

export async function recover({config, objects, pin, read, key}) {
  const campaign = await campaignFor(config)
  requireThat(hex(pin) && objects.length > 0 && objects.length <= MAX &&
    digest([campaign.id,objects]) === pin)
  inventory(objects,campaign)
  const owners = new Map()
  const seen = new Set()
  let revised = 0, stored = 0
  for (const [n,obj] of objects.entries()) {
    const {id,sha,image} = obj.customMetadata
    const bytes = await read(obj.key,obj.size)
    requireThat(bytes.length === obj.size && hash(bytes) === sha)
    const packet = {v:1,scope:'preservation',id,expires:campaign.until,bytes,sha}
    const {record:{meta:r},bytes:raw} = await open(key,packet)
    const ref = source(r.row,campaign,r.acquired)
    requireThat(r.index === n+1 && r.identity === campaign.id && r.id === id && id === ref.id &&
      r.mime === ref.mime && r.acquired < campaign.until && r.originalVerified === false &&
      r.photoIdentity === null && r.quality === 'import-representation' &&
      r.sha256.slice(0,16) === r.row.image_hash && image === digest([campaign.id,r.sha256]))
    if (raw.length) {
      const {width,height} = imageInfo(raw,r.mime)
      requireThat(!owners.has(image) && r.owner === id && hash(raw) === r.sha256 &&
        width === r.width && height === r.height)
      // Independent full pixel decode. No image or caption goes to stdout or disk.
      const info = await sharp(raw,{failOn:'warning',limitInputPixels:32_000_000}).stats()
      requireThat(info.channels.length > 0)
      owners.set(image,r)
    } else {
      const prior = owners.get(image)
      requireThat(prior && r.owner === prior.id && r.sha256 === prior.sha256 &&
        r.mime === prior.mime && r.width === prior.width && r.height === prior.height)
    }
    if (seen.has(r.row.fb_post_id)) revised++
    seen.add(r.row.fb_post_id)
    stored+=obj.size
  }
  return {versions:objects.length,images:owners.size,revised,stored}
}

// All inputs come from a private, independently pinned backup. Never take the
// pin from the same copy as the files. Never follow a symlink or an input path
// supplied by an object key before checking the entire inventory.
function local(path,max) {
  const s = lstatSync(path)
  requireThat(s.isFile() && s.size > 0 && s.size <= max)
  return readFileSync(path)
}

// Consume only the verified evaluation subset of a private restored archive.
// The provider inventory and its SHA checks come from the independent backup,
// never from a directory scan of the destination. No decrypted posters saved.
export async function snapshot(dir,config,listing,read) {
  fields(config,'START_UTC END_UTC PAGE_ID WRAPPING_SPKI WRAPPING_SHA256 PRESERVATION')
  requireThat(config.PRESERVATION === 'ON')
  const campaign = await campaignFor(config)
  requireThat(listing.length > 0 && listing.length <= MAX)
  const objects = listing.map(o=>({key:o.key,size:o.size,
    customMetadata:o.customMetadata ?? o.custom_metadata}))
  inventory(objects,campaign)
  mkdirSync(dir,{mode:0o700})
  mkdirSync(resolve(dir,'approach-c-eval'),{mode:0o700})
  const write = (name,bytes) => writeFileSync(resolve(dir,name),bytes,{flag:'wx',mode:0o600})
  for (const obj of objects) {
    const raw = await read(obj.key,obj.size)
    requireThat(raw.length === obj.size && hash(raw) === obj.customMetadata.sha)
    write(obj.key,raw)
    requireThat(hash(local(resolve(dir,obj.key),obj.size)) === obj.customMetadata.sha)
  }
  write('manifest.json',JSON.stringify({config,objects}))
  return digest([campaign.id,objects])
}

export async function dryRun(dir, keyFile, pin) {
  requireThat(lstatSync(dir).isDirectory())
  const {config,objects} = JSON.parse(local(resolve(dir,'manifest.json'),128*1024))
  const bucket = resolve(dir,'approach-c-eval')
  requireThat(lstatSync(bucket).isDirectory() && readdirSync(bucket).length === objects.length)
  const privateKey = createPrivateKey(local(keyFile,8192))
  const publicKey = createPublicKey(privateKey).export({type:'spki',format:'der'})
  requireThat(hash(publicKey) === config.WRAPPING_SHA256)
  const key = await crypto.subtle.importKey('pkcs8',privateKey.export({type:'pkcs8',format:'der'}),
    {name:'RSA-OAEP',hash:'SHA-256'},false,['unwrapKey'])
  const result = await recover({config,objects,pin,key,read:(name,size)=>local(resolve(dir,name),size)})
  return {...result,dryRun:true,deleted:0,reviewOnly:objects.map(o=>o.key)}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    requireThat(process.argv[2] === '--dry-run' && process.argv.length === 6)
    console.log(JSON.stringify(await dryRun(...process.argv.slice(3))))
  } catch {
    console.error('Recovery not verified. No cleanup permitted.')
    process.exitCode = 1
  }
}
