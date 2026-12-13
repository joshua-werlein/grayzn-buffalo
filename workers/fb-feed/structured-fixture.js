import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {harness} from './test-fixture.js'
import {WIRE,packResponse} from '../../prototype/wire.mjs'
import {daily,note,dates,poster,row,section} from '../../prototype/examples.mjs'
export function sectionFixture(t,{date=dates[0],mode='conditional',strategy='GUARDED_AUTO',caption=''}={}){
  const f=harness(t,{now:date+'T15:00:00Z',mode:strategy,caption})
  const migration=readFileSync('migrations/0032_section_evidence.sql','utf8')
  const statements=migration.replace(/^--.*$/gm,'').split(/;\s*(?=CREATE|$)/u).filter(s=>s.trim()).map(sql=>({sql,args:[]}))
  f.execute({statements})
  f.sql(readFileSync('migrations/0022_delivery_automation.sql','utf8'))
  const time=date+'T14:00:00Z'
  Object.assign(f.state.posts[0],{created_time:time,updated_time:time})
  Object.assign(f.env,{SPECIALS_STRUCTURED_FORMAT:WIRE,SPECIALS_EVIDENCE_VERSION:'2',
    SPECIALS_VERIFICATION_STRATEGY:mode,SPECIAL_EVENTS_MODE:'AUTO'})
  const calls=[],queue=[]
  f.env.AI.run=async(_model,request)=>{
    calls.push(request)
    const response=queue.shift()
    if(response instanceof Error)throw response
    return typeof response==='string'?{response,finish_reason:'stop'}:response
  }
  const run=async(...values)=>{
    queue.push(...values.map(v=>v?.zHeading?packResponse(v):v))
    await f.run()
    assert.equal(queue.length,0,'number of provider calls')
    return f.imports().at(-1)
  }
  return {...f,run,calls}
}
export const food=()=>{
  const data=daily('Roast Beef $12')
  data.zNotices=[note('delivery','Delivery available 11-1:30'),note('fee','Delivery fee $2')]
  return data
}
export const promotion=(price='$9')=>poster('daily',[section([row(1,'Burger '+price),row(2,'Chicken $10')],'Event')],"TONIGHT'S BREWERS GAME SPECIAL")
