import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Buffer } from 'node:buffer'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import app, { campaignFor, preserve, inventory, slot, PREFIX, MAX } from './preserve.mjs'
import { recover, dryRun, snapshot } from './custody.mjs'
import { DAY, digest, hash } from '../pilot/vault.mjs'
import { scanSQL, imageInfo } from './source.mjs'

const now = Date.parse('2030-01-07T18:00:00Z'), clock = () => now
const iso = n => new Date(n).toISOString()
const pair = await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,
  publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['wrapKey','unwrapKey'])
const der = Buffer.from(await crypto.subtle.exportKey('spki',pair.publicKey))
const config = {START_UTC:iso(now-100000),END_UTC:iso(now+DAY),PAGE_ID:'1234',
  WRAPPING_SPKI:der.toString('base64'),WRAPPING_SHA256:hash(der),PRESERVATION:'ON'}
const campaign = await campaignFor(config)
const art = c => sharp({create:{width:30,height:45,channels:3,background:c}})
const jpeg = await art('red').jpeg().toBuffer()
const other = await art('blue').jpeg().toBuffer()
const jpegType = 'image/jpeg'
const projection = {evidence_version:2,offers:[{content:'Synthetic lunch'}]}

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('CREATE TABLE special_imports(id PRIMARY KEY,fb_post_id,fb_created_time,fb_updated_time,fetched_at,parser_version,model_id,caption,caption_hash,image_r2_key,image_hash,image_source_version,processing_status,validation_result,candidate_json,extracted_json)')
  const originals = new Map(), saved = new Map()
  const keys = []
  const bucket = {
    async list(options) {
      assert.deepEqual(options,{prefix:PREFIX,limit:MAX+1,include:['customMetadata']})
      return {truncated:false,objects:[...saved.values()].map(x=>x.meta)}
    },
    async get(key) {
      keys.push(key)
      assert.ok(originals.has(key))
      const file=originals.get(key)
      return {body:new Response(file).body,size:file.length,httpMetadata:{contentType:jpegType}}
    },
    async put(key,bytes,options) {
      assert.deepEqual(options.onlyIf,{etagDoesNotMatch:'*'})
      assert.equal(options.sha256,hash(bytes))
      assert.equal(options.httpMetadata.cacheControl,'private, no-store')
      if (saved.has(key)) return null
      assert.equal(key,slot(saved.size+1))
      const meta = {key,size:bytes.length,customMetadata:options.customMetadata}
      saved.set(key,{meta,bytes})
      return meta
    }
  }
  const env = {...config,PHOTOS:bucket,DB:{prepare(sql){
    assert.equal(sql,scanSQL)
    return {bind:start=>({all:async()=>({success:true,results:db.prepare(sql).all(start),meta:{rows_written:0}})})}
  }}}
  const add = (post=1,bytes=jpeg,revision=0,extra={}) => {
    const fb = '1234_'+post,created = iso(now-90000),updated = iso(now-90000+revision)
    const version = JSON.stringify(['updated:'+updated,'https://scontent-a.fbcdn.net/test.jpg'])
    const caption = '',ch = hash(caption).slice(0,16),model = '@cf/google/gemma-4-26b-a4b-it'
    const id = hash(['1234',fb,ch,version,19,model].join(':')).slice(0,32)
    const key = 'special-imports/'+fb+'-'+hash(version).slice(0,20)+'-12345678-1234-4234-8234-123456789abc.jpg'
    const row = {id,fb_post_id:fb,fb_created_time:created,fb_updated_time:updated,fetched_at:iso(now-1),
      parser_version:19,model_id:model,caption,caption_hash:ch,image_r2_key:key,image_hash:hash(bytes).slice(0,16),
      image_source_version:version,processing_status:'staged',validation_result:'ok',
      candidate_json:JSON.stringify(projection),extracted_json:JSON.stringify(projection),...extra}
    db.prepare('INSERT INTO special_imports VALUES ('+Object.keys(row).map(()=>'?').join(',')+')').run(...Object.values(row))
    originals.set(key,bytes)
  }
  const list = () => [...saved.values()].map(x=>x.meta)
  const read = async name=>saved.get(name).bytes
  const verify = () => recover({config,objects:list(),pin:digest([campaign.id,list()]),read,key:pair.privateKey})
  return {env,db,add,keys,bucket,saved,list,read,verify}
}

test('off, invalid key, expired window and HTTP ingress do no work',async()=>{
  assert.equal((await app.fetch()).status,404)
  for (const e of [{}, {...config,PRESERVATION:'OFF'}]) assert.deepEqual(await preserve(e),{state:'off'})
  for (const e of [{WRAPPING_SHA256:hash('other')},{START_UTC:iso(now-31*DAY)},{END_UTC:iso(now)}])
    assert.equal((await preserve({...config,...e},clock)).state,'failed')
})

test('conditional append, revision linkage, repost deduplication and restore are independent of publication',async t=>{
  const f = fixture(t)
  f.add()
  const results=await Promise.all([preserve(f.env,clock),preserve(f.env,clock)])
  assert.equal(results.filter(x=>x.added===1).length,1)
  assert.equal(f.saved.size,1)
  const gets = f.keys.length
  assert.equal((await preserve(f.env,clock)).added,0)
  assert.equal(f.keys.length,gets)
  f.add(1,other,1)
  f.add(2,jpeg,2,{processing_status:'failed',validation_result:'rejected',candidate_json:null})
  assert.equal((await preserve(f.env,clock)).added,2)
  assert.deepEqual(await f.verify(),{versions:3,images:2,revised:1,stored:f.list().reduce((s,x)=>s+x.size,0)})
  for (const {meta,bytes} of f.saved.values()) {
    assert.ok(!bytes.includes(jpeg))
    assert.doesNotMatch(JSON.stringify(meta),/special-imports|fbcdn|1234_1/)
  }
  assert.equal(f.db.prepare("SELECT count(*) n FROM special_imports WHERE validation_result='rejected'").get().n,1)
})

test('no historical, foreign, unrelated, missing or substituted sources',async t=>{
  const f=fixture(t)
  f.add(1,jpeg,0,{parser_version:18})
  f.add(2,jpeg,0,{candidate_json:'{"offers":[]}'})
  f.add(3,jpeg,0,{fb_created_time:iso(now-DAY)})
  f.add(4,jpeg,0,{image_r2_key:PREFIX+'001.bin'})
  f.add(5,jpeg,0,{fb_post_id:'5432_5'})
  f.add(6,jpeg,0,{caption_hash:'0123456789abcdef'})
  f.add(7,jpeg,0,{image_r2_key:null})
  f.add(8,jpeg,0,{image_source_version:'invalid'})
  f.add(9,jpeg,0,{candidate_json:'{bad'})
  const result=await preserve(f.env,clock)
  assert.equal(result.state,'incomplete')
  assert.equal(result.gaps,5)
  assert.equal(f.keys.length+f.saved.size,0)
})

test('source MIME, short stream, oversized, invalid and hash mismatch do not write',async t=>{
  for (const bad of [{size:12},{size:jpeg.length+1},{size:11*1024*1024},{httpMetadata:{contentType:'text/plain'}},
    {body:new Response(other).body,size:other.length},null]) {
    const f=fixture(t)
    f.add()
    const get=f.bucket.get
    f.bucket.get=async k=> bad && {...await get(k),...bad}
    assert.equal((await preserve(f.env,clock)).state,'incomplete')
    assert.equal(f.saved.size,0)
  }
  const f=fixture(t)
  f.add(1,jpeg.subarray(0,-3))
  assert.equal((await preserve(f.env,clock)).state,'incomplete')
  for (const ext of ['png','webp']) {
    const bytes=await art('red')[ext]().toBuffer()
    assert.deepEqual(imageInfo(bytes,'image/'+ext),{width:30,height:45})
    assert.throws(()=>imageInfo(bytes.subarray(0,-2),'image/'+ext))
  }
})

test('a corrupt item cannot block a later good poster or generate duplicate copies',async t=>{
  const f=fixture(t)
  f.add(1,jpeg.subarray(0,-1))
  f.add(2)
  for (const n of [1,0]) {
    const report=await preserve(f.env,clock)
    assert.equal(report.gaps,1)
    assert.equal(report.added,n)
  }
  assert.equal((await f.verify()).versions,1)
})

test('rotate past four missing objects and retain validated weekly, Mexican and rejected event evidence',async t=>{
  const f=fixture(t)
  for(let i=1;i<=4;i++) f.add(i,jpeg.subarray(0,-1))
  f.add(5,other,0,{candidate_json:JSON.stringify({type:'weekly-lunch',entries:[{content:'Special'}]})})
  f.add(6,other,0,{candidate_json:JSON.stringify({type:'mexican-night',groups:[{items:[{title:'Special'}]}]})})
  f.add(7,other,0,{processing_status:'failed',validation_result:'rejected',candidate_json:null,
    extracted_json:JSON.stringify({poster_evidence:'Game special',offers:[{content:'Meal',evidence:'Meal'}]})})
  f.add(8,other,0,{candidate_json:'{"offers":[null]}'})
  f.add(9,other,0,{candidate_json:'{"type":"other","offers":[{"content":"skip"}]}'})
  assert.equal((await preserve(f.env,clock)).gaps,4)
  assert.equal(f.keys.length,4)
  for(const n of [1,2,3]) await preserve(f.env,()=>now+n*6*3600000)
  assert.equal((await f.verify()).versions,3)
  assert.equal(f.saved.size,3)
})

test('mixed readings retain a later usable item within the original menu bounds',async t=>{
  const f=fixture(t)
  const meal={content:'Lunch',evidence:'Lunch'}
  f.add(1,jpeg,0,{processing_status:'failed',validation_result:'rejected',candidate_json:null,
    extracted_json:JSON.stringify({poster_evidence:'Today',offers:['bad',null,{content:' '},meal]})})
  f.add(2,jpeg,0,{candidate_json:JSON.stringify({type:'weekly-lunch',entries:['bad',meal]})})
  f.add(3,jpeg,0,{candidate_json:JSON.stringify({type:'mexican-night',groups:['bad',{items:[null,{title:'Meal'}]}]})})
  f.add(4,jpeg,0,{candidate_json:JSON.stringify({offers:Array(49).fill(meal)})})
  f.add(5,jpeg,0,{processing_status:'failed',validation_result:'rejected',candidate_json:null,
    extracted_json:JSON.stringify({poster_evidence:'Today',offers:[{evidence:'Lunch'},{content:'Meal'}]})})
  assert.deepEqual(await preserve(f.env,clock),{state:'complete',added:3,deferred:0,gaps:0,excluded:2})
  assert.equal((await f.verify()).versions,3)
})

test('timeouts and storage failures cannot retry or publish, even on late completion',async t=>{
  const f=fixture(t)
  f.add()
  const get = f.bucket.get
  let resume
  f.bucket.get=key=>new Promise(resolve=>{resume=()=>resolve(get(key))})
  assert.deepEqual(await preserve(f.env,clock,100),{state:'timeout'})
  resume()
  await new Promise(resolve=>setTimeout(resolve,15))
  assert.equal(f.saved.size,0)
  f.bucket.get=get
  f.bucket.put=async()=>{throw Error('do not expose this')}
  assert.deepEqual(await preserve(f.env,clock),{state:'failed'})
  f.env.DB.prepare=()=>{throw Error('storage failure')}
  assert.deepEqual(await preserve(f.env,clock),{state:'failed'})
  assert.equal(f.saved.size,0)
})

test('partial scans, limits, foreign objects and interrupted writes fail closed',async t=>{
  const f=fixture(t)
  for(let i=1;i<=5;i++) f.add(i)
  assert.deepEqual(await preserve(f.env,clock),{state:'incomplete',added:4,deferred:1,gaps:0,excluded:0})
  assert.equal((await preserve(f.env,clock)).added,1)
  assert.throws(()=>inventory(f.list().slice(1),campaign))
  assert.throws(()=>inventory([...f.list(),...f.list()],campaign))
  assert.throws(()=>inventory([{...f.list()[0],key:'special-imports/post.jpg'}],campaign))
  assert.throws(()=>inventory(Array(MAX+1).fill(f.list()[0]),campaign))
  for(let i=6;i<=129;i++) f.add(i)
  assert.equal((await preserve(f.env,clock)).state,'failed')
  f.bucket.list=async()=>({objects:[],truncated:true})
  assert.equal((await preserve(f.env,clock)).state,'failed')
})

test('reserve backup space, count packet overhead and never evict at capacity',async t=>{
  const f=fixture(t)
  const objects=Array.from({length:4},(_,i)=>({key:slot(i+1),size:8*1024*1024,
    customMetadata:{id:hash('source'+i),image:hash('image'+i),campaign:campaign.id,sha:hash('packet'+i)}}))
  assert.equal(inventory(objects,campaign).total,32*1024*1024)
  objects[3].size++
  assert.throws(()=>inventory(objects,campaign))
  objects[3].size-=1+jpeg.length
  f.bucket.list=async()=>({objects,truncated:false})
  f.add()
  assert.deepEqual(await preserve(f.env,clock),{state:'incomplete',added:0,deferred:1,gaps:0,excluded:0})
  assert.equal(f.saved.size,0)
  assert.equal(f.keys.length,1)
})

test('encrypted snapshot, independent pin, full decode, cleanup dry run and tamper denial',async t=>{
  const f=fixture(t)
  f.add()
  f.add(2)
  await preserve(f.env,clock)
  const dir=mkdtempSync(join(tmpdir(),'grayzn-synthetic-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const archive=join(dir,'snapshot'),pem=join(dir,'synthetic.pem')
  const key=Buffer.from(await crypto.subtle.exportKey('pkcs8',pair.privateKey))
  writeFileSync(pem,'-----BEGIN PRIVATE KEY-----\n'+key.toString('base64')+'\n-----END PRIVATE KEY-----\n',{mode:0o600})
  const pin=await snapshot(archive,config,f.list(),f.read)
  const result=await dryRun(archive,pem,pin)
  assert.equal(result.deleted,0)
  assert.deepEqual(result.reviewOnly,[slot(1),slot(2)])
  assert.equal(f.saved.size,2)
  await assert.rejects(dryRun(archive,pem,hash('wrong')))
  await assert.rejects(snapshot(archive,config,f.list(),f.read))
  f.saved.get(slot(2)).bytes[33]^=1
  await assert.rejects(f.verify())
  await assert.rejects(snapshot(join(dir,'broken'),config,f.list(),f.read))
  writeFileSync(join(archive,slot(1)),Buffer.alloc(100))
  await assert.rejects(dryRun(archive,pem,pin))
})
