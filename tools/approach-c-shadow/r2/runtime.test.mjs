// Local-only bindings, an ephemeral key and synthetic pixels. No production
// account, remote resources, AI or deployment config are read by this test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { hash, digest } from '../pilot/vault.mjs'
import { campaignFor, PREFIX, slot } from './preserve.mjs'
import { recover } from './custody.mjs'

test('workerd scheduled entry, actual local R2 create-only writes, D1 projection and offline restore',async t=>{
  const script = await build({entryPoints:[fileURLToPath(new URL('./worker.mjs',import.meta.url))],
    bundle:true,format:'esm',platform:'node',write:false})
  const text=script.outputFiles[0].text
  assert.doesNotMatch(text,/graph\.facebook\.com|\.delete\(|\.send\(|\.AI\.|\.unwrapKey\(|special_import_events/i)
  const pair=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,hash:'SHA-256',
    publicExponent:new Uint8Array([1,0,1])},true,['wrapKey','unwrapKey'])
  const der=Buffer.from(await crypto.subtle.exportKey('spki',pair.publicKey))
  const iso=n=>new Date(n).toISOString()
  const now=Date.now()
  const config={PRESERVATION:'ON',PAGE_ID:'1234',WRAPPING_SPKI:der.toString('base64'),
    WRAPPING_SHA256:hash(der),START_UTC:iso(now-90000),END_UTC:iso(now+90000)}
  const mf=new Miniflare({modules:true,script:text,bindings:config,compatibilityDate:'2026-01-01',
    compatibilityFlags:['nodejs_compat'],r2Buckets:['PHOTOS'],d1Databases:['DB'],outboundService:()=>Response.error()})
  t.after(()=>mf.dispose())
  const worker=await mf.getWorker()
  const bucket=await mf.getR2Bucket('PHOTOS')
  const db=await mf.getD1Database('DB')
  await db.prepare('CREATE TABLE special_imports(id PRIMARY KEY,fb_post_id,fb_created_time,fb_updated_time,fetched_at,parser_version,model_id,caption,caption_hash,image_r2_key,image_hash,image_source_version,processing_status,validation_result,candidate_json,extracted_json)').run()
  const img=await sharp({create:{width:540,height:720,channels:3,background:'green'}}).jpeg({progressive:true}).toBuffer()
  const updated=iso(now-30000)
  const ver='updated:'+updated
  const post='1234_12345',model='@cf/google/gemma-4-26b-a4b-it',ch=hash('').slice(0,16)
  const id=hash(['1234',post,ch,ver,19,model].join(':')).slice(0,32)
  const key='special-imports/'+post+'-'+hash(ver).slice(0,20)+'-12345678-1234-4234-8234-123456789abc.jpg'
  await bucket.put(key,img,{httpMetadata:{contentType:'image/jpeg'}})
  const values=[id,post,updated,updated,iso(now-1000),19,model,'',ch,key,hash(img).slice(0,16),ver,
    'staged','ok','{"offers":[{"content":"Synthetic"}]}',null]
  await db.prepare('INSERT INTO special_imports VALUES ('+values.map(()=>'?').join(',')+')').bind(...values).run()
  for (let i=0;i<2;i++) {
    const run=await worker.scheduled({scheduledTime:now,cron:'17 */6 * * *'})
    assert.equal(run.outcome,'ok')
  }
  const {objects}=await bucket.list({prefix:PREFIX,include:['customMetadata']})
  assert.equal(objects.length,1)
  assert.equal(await bucket.put(slot(1),'do not overwrite',{onlyIf:{etagDoesNotMatch:'*'}}),null)
  assert.equal((await mf.dispatchFetch('https://local.invalid/'+slot(1))).status,404)
  const cid=(await campaignFor(config)).id
  const meta=objects.map(({key,size,customMetadata})=>({key,size,customMetadata}))
  const verified=await recover({config,objects:meta,pin:digest([cid,meta]),key:pair.privateKey,
    read:async name=>Buffer.from(await (await bucket.get(name)).arrayBuffer())})
  assert.equal(verified.images,1)
  assert.equal(hash(Buffer.from(await (await bucket.get(key)).arrayBuffer())),hash(img))
  assert.deepEqual(Object.values(await db.prepare('SELECT * FROM special_imports').first()),values)
})
