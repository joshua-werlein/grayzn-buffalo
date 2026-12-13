import test from 'node:test'
import assert from 'node:assert/strict'
import {Miniflare} from 'miniflare'
import {readFileSync} from 'node:fs'
import {canonical,matches} from './contract.mjs'
import {exceptionalMenu,menus} from './wire-capacity.mjs'
import {encodeWire,decodeWire,packWire,packResponse,providerSchema,WIRE} from './wire.mjs'
import {captureReading} from '../workers/fb-feed/section-request.js'
import {selectFormat} from '../workers/fb-feed/section-reader.js'
import {daily} from './examples.mjs'

test('modifier order may change across rows without pooling a single price',()=>{
  const p=exceptionalMenu()
  for(const row of p.mexican.flatMap(g=>g.rows)){
    const labels=row.parts.splice(2)
    row.parts.push(...labels.slice(row.id%14),...labels.slice(0,row.id%14))
  }
  const wire=encodeWire(p)
  assert.deepEqual(decodeWire(wire),p)
  assert.equal((JSON.stringify(wire).match(/\$/g)??[]).length,720)
  assert.ok(wire.t[0].parts[2].repeat.startsWith('@|'))
  for(const suffix of ['|Sub pork ','|Sub bacon $2','|Sub bacon ']){
    const w=structuredClone(wire)
    w.t[0].parts[2].repeat+=suffix
    assert.throws(()=>decodeWire(w))
  }
})

test('only the application can select a supported writer',()=>{
  for(const value of [undefined,'legacy'])assert.equal(selectFormat({SPECIALS_STRUCTURED_FORMAT:value},'existing'),'existing')
  for(const value of ['','3','auto',null,{},WIRE])assert.throws(()=>selectFormat({SPECIALS_STRUCTURED_FORMAT:value},'existing'))
  const env={SPECIALS_EVIDENCE_VERSION:'2',SPECIALS_STRUCTURED_FORMAT:WIRE}
  assert.equal(selectFormat(env,'poster'),WIRE+'|conditional|poster')
  assert.throws(()=>selectFormat({...env,SPECIALS_VERIFICATION_STRATEGY:'trust'},'poster'))
})

test('contradictory response envelopes, finish signals and alternatives stay held',()=>{
  const response=packWire(daily('Burger $9')),choice={message:{content:response},finish_reason:'stop'}
  const choices=[choice]
  for(const result of [{response,status:'incomplete'},{choices,finish_reason:'length'},{choices,response},
    {choices,response:packWire(daily('Burger $99'))},{choices:[choice,choice]},{response,truncated:true},
    {response,finish_reason:null},{response,refusal:'yes'},{choices,incomplete_details:{}}]){
    assert.equal(captureReading(result,'initial',10).complete,false)
  }
  assert.ok(captureReading({choices},'initial',1).complete)
})

test('D1 migration preserves historical rows, enforces receipt fence and works with legacy writer',async()=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']})
  try{
    const db=await mf.getD1Database('DB')
    async function apply(filename){
      const statements=readFileSync('migrations/'+filename+'.sql','utf8').replace(/^\s*--.*$/gm,'')
        .split(/;\s*(?=CREATE|ALTER|UPDATE|$)/u).filter(s=>s.trim())
      await db.batch(statements.map(sql=>db.prepare(sql)))
    }
    await apply('0017_special_import_tracking')
    await apply('0021_special_import_recovery')
    const insert=(id,reason)=>db.prepare("INSERT INTO special_imports(id,fb_post_id,fb_created_time,classification_reason,parser_version) VALUES(?1,?1,'2030-01-07',?2,19)").bind(id,reason).run()
    await insert('old','v2')
    const old=await db.prepare("SELECT * FROM special_imports WHERE id='old'").first()
    await apply('0032_section_evidence')
    assert.deepEqual(await db.prepare("SELECT * FROM special_imports WHERE id='old'").first(),old)
    await insert('structured',WIRE+'|always|test')
    await assert.rejects(db.prepare("UPDATE special_imports SET processing_status='staged' WHERE id='structured'").run(),/receipt/)
    await insert('legacy','v2')
    await db.prepare("UPDATE special_imports SET processing_status='staged' WHERE id='legacy'").run()
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[])
    assert.equal(Object.values(await db.prepare('PRAGMA quick_check').first())[0],'ok')
  }finally{await mf.dispose()}
})

test('all transmitted rows preserve explicit owner and order, including accented ingredient names',()=>{
  const all=menus()
  const accents=structuredClone(all.find(([key])=>key.endsWith('literal'))[1])
  for(const r of accents.mexican.flatMap(g=>g.rows))r.parts[1].raw=r.parts[1].raw
    .replace('fresh vegetables','sautéed jalapeño').replace('red salsa','ají salsa').replace('kidney beans','frijol negro')
  for(const [name,p] of [...all,['accented',accents]]){
    const wire=JSON.parse(packResponse(p))
    assert.ok(matches(wire,providerSchema),name)
    assert.deepEqual(decodeWire(wire),p)
    const row=wire.groups[0].rows[0]
    for(const invalid of ['0:1','01:1','2:1','1:99','1','1:-1','1:1:1','1:1 ']){
      const changed=structuredClone(wire)
      changed.groups[0].rows[0][0]=invalid
      assert.throws(()=>decodeWire(changed))
    }
    wire.groups[0].rows[1]={id:2,t:1,v:row.slice(1)}
    assert.throws(()=>decodeWire(wire))
  }
})

test('Unicode serialization differences preserve raw text and cannot conceal duplicate keys',()=>{
  const raw=packResponse(daily('Sautéed jalapeño 90¢'))
  const escaped=raw.replace(/[^\x00-\x7f]/g,c=>'\\u'+c.codePointAt(0).toString(16).padStart(4,'0'))
  assert.deepEqual(canonical(raw),canonical(escaped))
  assert.throws(()=>canonical(escaped.replace('{','{"\\u0074":[],')),/duplicate/)
  assert.throws(()=>canonical(raw.replace('{','{"k":"d",')),/duplicate/)
})
