// Offline adapters for trusted, existing source and publication records only.
// No historical record can become an eligible extraction through this reader.
import {canonical,check,dateDay,decode,freeze,sourceKey,TAG,limit} from './contract.mjs'
import {COMPACT,digest} from './compact.mjs'
import {read} from './validate.mjs'
import {decide} from './decision.mjs'

export const formats=Object.freeze([1,2,TAG,COMPACT])
const statuses=['accepted','failed','removed','staged','rejected','pending']
function historical(record,format) {
  check(typeof record.raw==='string' && record.raw.length<=limit.raw,'Invalid stored raw')
  const data=canonical(record.raw.replace(/^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/,'$1'))
  if(Array.isArray(data)) {
    check(format===1 && record.parser===18 && data.length<=84,'Unknown historical groups')
    const seen=new Set()
    for(const g of data) {
      const day=g?.day_of_week,key=day+':'+g?.service
      check(typeof g?.label==='string' && Number.isInteger(day) && day>=-1 && day<=6 &&
        ['all-day','nightly','lunch','custom'].includes(g.service) && (g.service==='custom'||!seen.has(key)) &&
        Array.isArray(g.items) && g.items.every(i=>typeof i?.content==='string' && i.content.trim() &&
          (i.price==null||typeof i.price==='string') && [i.content,i.price].filter(Boolean).join(' ').length<=150),'Invalid historical group')
      seen.add(key)
    }
    return data.flatMap(g=>g.items.map(i=>({day:g.day_of_week,group:g.label,service:g.service,
      text:[i.content,i.price].filter(Boolean).join(' ')})))
  }
  const variant=['offers','entries','groups'].filter(k=>Object.hasOwn(data??{},k))
  check(record.parser===(format===1?18:19) && !Array.isArray(data) && variant.length===1 &&
    Array.isArray(data[variant[0]]) && !['d','m','w','daily','weekly','mexican','zComplete','format'].some(k=>Object.hasOwn(data,k)),
    'Unknown or hybrid legacy record')
  if(Object.hasOwn(data,'evidence_version')) check(data.evidence_version===format,'Legacy version mismatch')
  if(Object.hasOwn(data,'type')) check(data.type===({offers:'daily',entries:'weekly-lunch',groups:'mexican-night'})[variant[0]],'Legacy type mismatch')
  const lines=[]
  if(data.groups) for(const g of data.groups) {
    check(typeof g?.label==='string' && Array.isArray(g.items),'Malformed stored menu')
    for(const i of g.items) {
      check(typeof i?.title==='string' && i.title.trim() && (i.description==null || typeof i.description==='string'),'Invalid historical item')
      lines.push({group:g.label,text:[i.title,i.description].filter(Boolean).join(' ')})
    }
  } else for(const i of data.offers??data.entries) {
    check(typeof i?.content==='string' && i.content.trim(),'Invalid stored item')
    if(data.entries) check(Number.isInteger(i.day_of_week) && i.day_of_week>=0 && i.day_of_week<=6,'Invalid historical weekday')
    lines.push({day:data.entries?i.day_of_week:data.day_of_week,text:i.content})
  }
  return lines
}

// A compact record needs the pinned raw AND candidate. Recover its full links
// via the frozen reader, then compare the complete stored bytes to the receipt.
export function stored(record,supported=formats) {
  try {
    const {raw,parser,status}=record
    const format=Object.hasOwn(record,'format')?record.format:parser===18?1:parser===19?2:null
    check(formats.includes(format) && supported.includes(format) && statuses.includes(status),'Unknown stored protocol')
    if(status==='rejected' && [COMPACT,TAG].includes(format)) {
      const rejected=record.rejected
      check(parser===19 && !record.candidate && !record.publication?.length && rejected?.reason &&
        ['single','conditional','always'].includes(rejected.mode) && Array.isArray(rejected.readings) &&
        [1,2].includes(rejected.readings.length),'Missing rejection evidence')
      for(const [i,r] of rejected.readings.entries()) {
        check(i===r.index && (typeof r.raw==='string' ? r.raw.length<=limit.raw &&
          digest(r.raw)===r.sha256 : r.missing===true || Number.isSafeInteger(r.oversized) &&
          r.oversized>limit.raw && /^[a-f0-9]{64}$/.test(r.sha256)),'Invalid rejection evidence')
      }
      return freeze({status,format,writable:false,rejected:structuredClone(rejected)})
    }
    let display,extracted
    if(format===COMPACT) {
      check(parser===19 && record.source?.format===format && [0,1].includes(record.index),'Missing compact pin')
      check(!Object.hasOwn(record,'attempts'),'Unexpected format')
      const attempts=Object.hasOwn(record,'additional')?
        (record.index===0?[raw,record.additional]:[record.additional,raw]):[raw]
      check(Array.isArray(attempts) && (attempts.length===1 || attempts.length===2) &&
        attempts.every(a=>typeof a==='string' && a.length<=limit.raw) && raw===attempts[record.index],
        'Missing original verification response')
      const d=decide(record.source,attempts,record.mode??'conditional')
      check(!d.veto && d.calls===attempts.length && d.result.index===record.index &&
        d.result.candidateRaw===record.candidate,'Candidate proof mismatch')
      display=d.result.plan
    } else if(format===TAG) {
      check(parser===19,'Parser mismatch')
      decode(raw,format)
      display=record.saved
    } else {
      extracted=historical(record,format)
      display=record.saved
    }
    return freeze({status,raw,format,display:status==='accepted'?structuredClone(display):undefined,
      extracted:status==='accepted'?extracted:undefined,writable:false})
  } catch {return freeze({status:'held',writable:false})}
}

// Capture the verified publication ledger separately from the latest selected
// candidate. Staff-approved or formatted content can differ from either reading.
// The caller supplies actual historical write receipts, never inferred values.
export function remember(db,record) {
  const snapshot=stored(record)
  check(!['held','pending','staged'].includes(snapshot.status),'Cannot import unrecognized history')
  const {source,publication=[]}=record
  const key=sourceKey(source)
  check(!db.jobs[key] && !db.seen[key],'Source already pinned')
  check(Array.isArray(publication) && publication.length<=48 && (!publication.length || snapshot.status==='accepted'),
    'Invalid publication receipt')
  const seenSlots=new Set()
  let protocol,historicalArray
  if(publication.length) {
    check(Array.isArray(snapshot.display),'Missing immutable publication copy')
    if(snapshot.format===COMPACT || snapshot.format===TAG) protocol=read(record.raw,source,record.index??0).kind
    else {
      const data=canonical(record.raw.replace(/^```(?:json)?\r?\n([\s\S]*?)\r?\n```$/,'$1'))
      historicalArray=Array.isArray(data)
      protocol=historicalArray?'daily':Object.hasOwn(data,'entries')?'weekly':Object.hasOwn(data,'groups')?'mexican':'daily'
    }
  }
  for(const p of publication) {
    check(p.key===key && p.time===source.time && ['weekly','daily','mexican'].includes(p.kind) &&
      typeof p.slot==='string' && /^\d{4}-\d\d-\d\d\/(?:lunch|all-day|soup|nightly|menu|event)\/\d*\/[1-4]$/.test(p.slot) &&
      !seenSlots.has(p.slot) && typeof p.content==='string' && p.content.trim() && p.content.length<=(p.kind==='mexican'?300:150),
      'Unbound historical write')
    const [day,service,group,ordinal]=p.slot.split('/')
    dateDay(day)
    const weekday=new Date(day+'T12:00:00Z').getUTCDay()
    if(historicalArray) {
      check(source.dates?.includes(day) && snapshot.extracted.filter(row=>row.day===weekday &&
        row.service===service).length>=Number(ordinal),'Missing dated historical service')
    }
    if(snapshot.extracted && !historicalArray && p.kind==='weekly')
      check(snapshot.extracted.filter(row=>row.day===weekday).length===1,'No unique historical weekday')
    if(snapshot.extracted && !historicalArray && p.kind==='daily')
      check(snapshot.extracted.length && snapshot.extracted.every(row=>row.day==null || row.day===weekday),'Conflicting historical weekday')
    check(protocol===p.kind && snapshot.display.filter(v=>v.slot===p.slot).length===1 &&
      snapshot.display.some(v=>v.slot===p.slot && v.content===p.content) &&
      (p.kind==='weekly' ? service==='lunch' && group==='' && ordinal==='1' && source.dates?.includes(day) :
        p.kind==='mexican' ? service==='menu' && /^(?:[0-9]|1[01])$/.test(group) && day===source.date && dateDay(day)==='Tuesday' :
          (historicalArray||day===source.date) && group==='' && Number(ordinal)<=({lunch:2,'all-day':4,nightly:4,event:4,soup:1})[service]),
      'Historical destination mismatch')
    seenSlots.add(p.slot)
  }
  const prior=db.latest[source.post]
  if(!prior || source.time>prior.time) db.latest[source.post]={key,time:source.time}
  else if(prior.time===source.time && prior.key!==key) db.latest[source.post]={key:null,time:source.time}
  db.seen[key]=true
  db.history[key]=freeze(structuredClone({...record,source,format:snapshot.format,status:snapshot.status,publication}))
  const menu=publication.some(p=>p.kind==='mexican')
  const currentMenu=db.menuWriter
  if(menu && (!currentMenu || currentMenu.time<source.time)) {
    db.menuWriter={key,time:source.time}
    for(const [slot,old] of Object.entries(db.writers)) if(old.kind==='mexican') delete db.writers[slot]
  } else if(menu && currentMenu.time===source.time && currentMenu.key!==key)
    db.menuWriter={key:null,time:source.time}
  for(const p of publication) {
    if(menu && db.menuWriter.time>source.time) continue
    const old=db.writers[p.slot]
    if(!old || p.time>old.time) db.writers[p.slot]=freeze(structuredClone(p))
    else if(old.time===p.time && old.key!==p.key) db.writers[p.slot]=freeze({slot:p.slot,time:p.time,ambiguous:true,kind:old.kind===p.kind?p.kind:'conflict'})
  }
  db.revision++
}
export function priorWriter(db,{slot,content,key,kind,time}) {
  const writer=db.writers[slot]
  if(kind==='mexican' && db.menuWriter && db.menuWriter.key!==key) return null
  return writer && !writer.ambiguous && writer.key===key && writer.time===time &&
    writer.kind===kind && writer.content===content ? freeze(structuredClone(writer)) : null
}
