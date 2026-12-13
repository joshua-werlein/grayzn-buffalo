import {prompt, schemas, limit} from './contract.mjs'
import {read} from './validate.mjs'
import {fixture,part,daily,week,shared,historicalMenu,menuSource,note,source,menu,row,dates,section} from './examples.mjs'
import {pathToFileURL} from 'node:url'

export function longMenu(groups,n) {
  const m=menu([])
  m.mexican=Array.from({length:groups},(_,i)=>section(Array.from({length:4},(_,j)=>{
    const k=4*i+j
    const name='Entree '+String.fromCharCode(65+Math.floor(k/26),65+k%26)
    return row(k+1,[part(name+' $10'),part('Fresh vegetables, beans and rice. '.repeat(10).slice(0,n-name.length-5).trimEnd(),'recipe','boxed')],'',dates[1])
  }),'Entrees','5-10pm','heading',i+1))
  return m
}
export function readings() {
  const s=fixture('contract2-eval/oct10-sat-daily').first_reading
  const a=daily(s.offers[0].evidence,s.offers.slice(1,3).map(p=>p.evidence))
  a.zNotices=[note('delivery','Delivery Available 11-1:30')]
  const b=daily('Burger $9',[],'Event')
  b.daily[0].rows.push(row(2,'Chicken $10','Event'))
  b.zHeading="TONIGHT'S BREWERS GAME SPECIAL"
  return [
    ['daily',a,source],['weekly',week([shared(),note('fee','Delivery fee $2')]),source],
    ['event',b,{...source,event:true}],
    ['Dec8',historicalMenu(fixture('dec8-mexican-night').attempt1),menuSource],
    ['Oct6',historicalMenu(fixture('contract2-eval/oct06-mexican-night.final-reread').reading),menuSource],
    ['long12',longMenu(3,300),menuSource],['long24',longMenu(6,300),menuSource],['long48',longMenu(12,300),menuSource]
  ]
}
const len=x=>Buffer.byteLength(JSON.stringify(x),'utf8')
export function measure() {
  const calibration=['oct12-weekly','oct06-mexican-night'].map(name=>{
    const {reading,usage}=fixture('contract2-eval/'+name+'.final-reread')
    return {name,bytes:len(reading),tokens:usage.completion_tokens,ratio:len(reading)/usage.completion_tokens}
  })
  const panels=readings().map(([name,p,s])=>{
    const raw=JSON.stringify(p), bytes=len(p)
    const {rows,ledger,source:_,raw:discard,candidateRaw,...candidate}=read(raw,s)
    const list=candidate.plan
    return {name,chars:raw.length,bytes,estimate:Math.ceil(bytes/3),
      high:Math.ceil(bytes/2),candidate:len(candidate),maxSlot:Math.max(0,...list.map(p=>p.content.length)),
      rows:list.length,issues:candidate.issues,limitRisk:bytes/2>limit.tokens}
  })
  // Explicit planning assumptions. These are neither a tokenizer nor a bill.
  const schemaBytes=len(schemas.daily),textBytes=Buffer.byteLength(prompt)+schemaBytes
  const calls={daily:27,weekly:18,event:17,Oct6:19,control:2,paired:6,long12:2}
  const scenarios=[4,3,2].map(ratio=>{
    let input=0,output=0,first=0
    for(const [name,count] of Object.entries(calls)) {
      const row=panels.find(x=>x.name===name)??panels[0]
      first+=count
      input+=count*(2700+Math.ceil(textBytes/ratio))
      output+=count*Math.min(4096,Math.ceil(row.bytes/ratio))
    }
    const repairs=Math.ceil(first/4)
    input+=repairs*(4400+Math.ceil(textBytes/ratio))
    output+=repairs*Math.min(4096,Math.ceil(output/first))
    const legacyInput=first*2700+repairs*4400,legacyOutput=(first+repairs)*380
    const quote=(i,o)=>({input:i,output:o,neurons:(9091*i+27273*o)/1e6,usd:(0.1*i+0.3*o)/1e6})
    return {ratio,first,repairs,c:quote(input,output),legacy:quote(legacyInput,legacyOutput),both:quote(input+legacyInput,output+legacyOutput)}
  })
  return {calibration,panels,schemaBytes,textBytes,calls,scenarios}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(measure(),null,2))
