// Read-side adapter. A trusted import pin selects the contract, never the model.
// select -> validate -> derive -> verify -> existing publication fences.
import {COMPACT,digest} from '../../prototype/compact.mjs'
import {canonical,check,dateDay,decode,limit} from '../../prototype/contract.mjs'
import {decide} from '../../prototype/decision.mjs'
import {decodeWire,WIRE} from '../../prototype/wire.mjs'
import {canReadDelivery} from '../../prototype/recovery.mjs'
import {read} from '../../prototype/validate.mjs'
import {PIN,structured,readLedger,sourceDigest} from './section-ledger.js'
import {eventCue,routeEventSource,retailPromotionCue} from './events.js'
import {validateCurrentDay,validateWeeklyLunch,validateMexicanNight,canonicalizeSlotContent,hasWeeklyLunchEvidence} from './reconcile.js'
import {splitMexicanItem,composeMexicanItem} from '../../src/lib/mexican-item.js'
import {deliveryWindow} from '../../src/lib/delivery.js'
import {noActionableSpecials,OTHER_DAY_REASONS,IMAGE_VERIFICATION_CONFLICT} from './evidence.js'

const iso=(day,n)=>new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10)
const md=day=>day.slice(5).split('-').map(Number).join('/')
const weekday=day=>new Date(day+'T12:00:00Z').getUTCDay()
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export const strategyOf=record=>record.classification_reason.split('|')[1]
export function selectFormat(env,reason){
  const value=env.SPECIALS_STRUCTURED_FORMAT
  if(value===undefined || value==='legacy')return reason
  check(value===WIRE && WIRE===PIN && env.SPECIALS_EVIDENCE_VERSION==='2','Unknown extraction format')
  const mode=env.SPECIALS_VERIFICATION_STRATEGY??'conditional'
  check(['single','conditional','always'].includes(mode),'Unknown verification mode')
  return [PIN,mode,reason].join('|')
}

// A no-claim shape miss can only direct a focused weekly reread.
// The reread must reproduce the exact heading, window and printed range.
function emptyWeek(wire){
  if(wire?.k!=='d'||wire.count!==0 || typeof wire.heading!=='string')return null
  return /^weekly lunch specials ((?:[A-Z]{3} \d{1,2}-\d{1,2})|(?:\d{1,2}\/\d{1,2}-\d{1,2}\/\d{1,2})) • /i.exec(wire.heading)?.[1]
}
export function context(row,first,at) {
  const instant=new Date(at),day=deliveryWindow(instant)
  const time=Date.parse(row.fb_created_time)
  check(row.parser_version===19 && time<=at && deliveryWindow(new Date(time)).day===day.day,'Ineligible source')
  const source={post:row.fb_post_id,importId:row.id,version:row.image_source_version,
    image:row.image_hash,captionHash:row.caption_hash,time,date:day.day,format:COMPACT,
    eligible:true,house:true,deliveryEligible:true,deliveryOpen:day.open}
  let wire,empty
  try {
    wire=canonical(first)
    empty=emptyWeek(wire)
    if(!empty)decodeWire(wire)
  } catch {return source}
  const heading=wire.heading
  source.house=heading.trim().toLowerCase()===dateDay(source.date).toLowerCase()+' specials' ||
    (day.weekday>=1 && day.weekday<=5 && /^\s*(?:grayz['’]n\s+buffalo\s+bar\s*(?:&|and)\s+grill\s+)?daily\s+specials\s*$/i.test(heading))
  const mexican=/\bmexican night\b/i.test(heading) || row.target_collection_id==='mexican-night' ||
    (day.weekday===2 && /^tonight @ grayz['’]n buffalo 5-10pm!$/i.test(heading))
  const weekly=hasWeeklyLunchEvidence(heading) || !!wire.range
  source.expectedKind=mexican?'mexican':weekly?'weekly':'daily'
  if(weekly) {
    // The trusted time frame is derived from the publication date, not the AI.
    const monday=iso(day.day,day.weekday===0?1:1-day.weekday)
    const firstDay=[monday,iso(monday,7)].find(start=>{
      const end=iso(start,4)
      const named=start.slice(0,7)===end.slice(0,7) && new Date(start+'T12:00Z').toLocaleString('en-US',{month:'short',timeZone:'UTC'}).toUpperCase()+' '+Number(start.slice(-2))+'-'+Number(end.slice(-2))
      return (empty??wire.range)===md(start)+'-'+md(end) || !!empty && empty===named
    })
    if(firstDay){
      source.dates=Array.from({length:5},(_,i)=>iso(firstDay,i))
      source.range=md(firstDay)+'-'+md(source.dates[4])
    }
  }
  source.event=!!(eventCue(heading)||eventCue(row.caption)?.specific||retailPromotionCue({poster_evidence:heading,offers:[]}))
  return source
}

export function nextReading(source,raw,mode) {
  const first=read(raw,source)
  if(canReadDelivery(first,mode))return 'delivery'
  if(mode==='always'||(mode==='conditional' && first.issues.length))return 'full'
  return null
}

// A second reading cannot legitimize contradictory printed scope. A delivery
// cancellation refers to delivery only. Weekly closures are separate rows.
function checkScope(wire,source) {
  const data=decodeWire(wire)
  const days=['sun','mon','tue','wed','thu','fri','sat']
  function matchesScope(text,date,closure=false){
    check(!/\b(?:tomorrow|yesterday|next week|next month|rescheduled)\b|\b\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?\b/iu.test(text.replace(/\b\d{1,2}-\d{1,2}(:\d\d)?\s*(?:am|pm)\b/giu,'')),'Unresolved date')
    check(closure || !/\b(?:closed|closing|closure|cancel\w*|sold out)\b/iu.test(text),'Conflicting availability')
    const mentions=text.match(/\b(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?)\b/giu)??[]
    check(mentions.every(day=>date && day.slice(0,3).toLowerCase()===days[weekday(date)]),'Contradictory day')
  }
  const scope=wire.k==='w' && wire.range?null:source.date
  matchesScope(wire.heading,scope)
  for(const n of data.zNotices) {
    if(n.role==='delivery' || n.role==='fee')continue
    matchesScope(n.raw,scope)
    check(n.role!=='unresolved'||!/\b(?:lunch|dinner|night|today|only|kitchen|specials?|except)\b/i.test(n.raw),'Unresolved scope')
  }
  for(const section of data.daily??data.weekly??data.mexican)for(const row of section.rows)
    for(const p of row.parts)matchesScope(p.raw,row.date,wire.k==='w' && p.role==='closure')
}

function dailyProjection(result,packet,data,source,row) {
  const event=result.rows.some(r=>r.service==='event')
  check(!event || (result.rows.every(r=>r.service==='event') && !result.issues.length),'Ambiguous event scope')
  const header=data.heading
  check(!source.event || event,'Unresolved promotion')
  check(!event || source.event,'No event authority')
  const offers=result.rows.map(r=>{
    const entry=result.plan.find(p=>p.id===r.id)
    // Preserve a hole so later all-day items cannot take the disputed slot.
    const content=entry?.content??''
    const label={lunch:'Lunch','all-day':'All Day',nightly:'Nightly',event:'',soup:''}[r.service]
    check(label!==undefined,'Invalid daily target')
    return {content,evidence:content,service_time:label,service_evidence:label,date_evidence:'',
      uncertainties:entry?[]:['Withheld by section verification']}
  })
  const notice=data.notices.find(n=>n.role==='delivery')
  const delivery=packet.deliveryReading?.delivery??result.delivery
  const evidence=notice?.raw??(packet.deliveryReading&&!packet.deliveryReading.veto?canonical(packet.deliveryReading.raw).delivery:'')
  const raw={evidence_version:2,day_of_week:weekday(source.date),day_evidence:dateDay(source.date),poster_evidence:header,offers,
    delivery:{status:delivery==='unavailable'?'cancelled':delivery==='available'?'available':'none',
      evidence:delivery==='available'||delivery==='unavailable'?evidence:'',date_evidence:'',uncertainties:[]}}
  if(delivery==='held' || (notice && !delivery))raw.delivery_blocked=true
  const routing=routeEventSource({candidate:raw,caption:row.caption,postDate:source.date,canonicalize:canonicalizeSlotContent})
  check(event ? routing.route==='event' && !!routing.draft : routing.route!=='event' && !routing.retail,'Conflicting event destination')
  if(event && routing.publish) check(same(routing.draft.offers,offers.map(o=>canonicalizeSlotContent(o.content,-1,'custom'))),'Event projection changed')
  return raw
}

function projection(packet,source,row) {
  const r=packet.result
  check(!packet.veto && (r.plan.length || r.delivery),'Empty or rejected proposal')
  const {kind,data}=decode(r.raw,COMPACT)
  if(r.kind==='daily')return dailyProjection(r,packet,data,source,row)
  if(r.kind==='weekly'){
    check(source.range && source.range===data.range,'Unconfirmed week')
    const entries=r.plan.map(p=>({day_of_week:weekday(p.date),content:p.content,evidence:dateDay(p.date)+' '+p.content}))
    const weekly={type:'weekly-lunch',poster_evidence:data.heading+' '+source.range,
      service_time:data.weekly[0].window,date_range:source.range,entries,
      unresolved_days:r.rows.filter(x=>!r.plan.some(p=>p.id===x.id)).map(x=>({day:weekday(x.date),reason:'Unresolved section evidence'}))}
    validateWeeklyLunch(weekly)
    return weekly
  }
  check(kind==='mexican' && !r.issues.length && r.plan.length===r.rows.length,'Partial menu')
  const groups=data.mexican.map(g=>({label:g.label,items:g.rows.map(x=>splitMexicanItem(r.plan.find(p=>p.id===x.id).content))}))
  const mexican=validateMexicanNight({type:'mexican-night',poster_evidence:data.heading,schedule:data.mexican[0].window,groups})
  check(same(mexican.groups.flatMap(g=>g.items.map(x=>composeMexicanItem(x.title,x.description))),r.plan.map(p=>p.content)),'Menu projection changed')
  return mexican
}

// An explicit, complete, no-offer announcement is never an empty menu.
// It can only remove itself from today's planner using the legacy date veto.
function otherDayNotice(originals,source,mode,caption) {
  try {
    const first=canonical(originals[0].raw)
    const announcement={k:'d',heading:first.heading,range:'',complete:true,count:0,h:[],t:[],groups:[],notices:[]}
    if(typeof first.heading!=='string' || first.heading.length>160 || !first.heading.trim() ||
      originals.length!==(mode==='single'?1:2) || !originals.every(o=>{
        if(!o.complete)return false
        const w=canonical(o.raw)
        return Object.keys(w).length===Object.keys(announcement).length && Object.entries(announcement).every(([k,v])=>same(w[k],v))
      }))return
    const empty={evidence_version:2,poster_evidence:first.heading,day_evidence:'',day_of_week:-1,offers:[],
      delivery:{status:'none',evidence:'',date_evidence:'',uncertainties:[]}}
    if(!noActionableSpecials(empty,caption))return
    try{validateCurrentDay(empty,weekday(source.date),source.date)}
    catch(e){if(OTHER_DAY_REASONS.has(e.message))return {empty,reason:e.message}}
  }catch{ /* malformed evidence is held, never excluded */ }
}

export function resolveSections(row,originals,at){
  const raws=originals.map(o=>o.raw), mode=strategyOf(row)
  const source=context(row,raws[0],at)
  let packet,view,reason='Unresolved structured evidence'
  try {
    check(['single','conditional','always'].includes(mode),'Unknown pinned strategy')
    check(originals[0].complete && typeof raws[0]==='string' && raws[0].length<=limit.raw,'Incomplete response')
    // Strict wire selection prevents responses falling back to another contract.
    const need=nextReading(source,raws[0],mode)
    for(const [i,raw] of raws.entries()){
      check(originals[i].pass===(i===0?'initial':need),'Unexpected reading role')
      if(i===1 && need==='delivery')continue
      check(originals[i].complete && typeof raw==='string' && raw.length<=limit.raw,'Incomplete response')
      const wire=canonical(raw)
      if(i===0 && emptyWeek(wire) && mode==='conditional' && source.range)continue
      checkScope(wire,source)
    }
    // An optional delivery-only retry has no food authority. Keep the original
    // food intact on timeout, budget exhaustion, truncation or invalid shape.
    const usable=need==='delivery' && (!originals[1]?.complete || raws[1].length>limit.raw)?raws.slice(0,1):raws
    check(raws.length===(need?2:1) || need==='delivery' && raws.length===1,'Missing or extra reading')
    packet=decide(source,usable,mode,usable.length)
    check(!packet.veto && packet.calls===usable.length,'Rejected reading')
    view=projection(packet,source,row)
    if(packet.result.delivery==='held' || need==='delivery' && !packet.deliveryReading?.delivery)view.delivery_blocked=true
    check(JSON.stringify(view).length+100<=limit.candidate,'Bounded review record required')
    reason=view.type==='mexican-night'?'mexican night evidence':view.type==='weekly-lunch'?'weekly lunch evidence':
      packet.result.issues.length?'Review withheld offers':'poster evidence v2'
  } catch {
    view=null
    if(raws.length>1 || mode==='always')reason=IMAGE_VERIFICATION_CONFLICT
  }
  const otherDay=!view && ['single','conditional','always'].includes(mode) &&
    originals.every((o,i)=>o.pass===(i===0?'initial':'full')) && otherDayNotice(originals,source,mode,row.caption)
  if(otherDay)reason=otherDay.reason
  const receipt=JSON.stringify({format:PIN,source:sourceDigest(row),at,mode,accepted:!!view,
    readings:originals.map(o=>digest(JSON.stringify(o))),reason,
    plan:digest(JSON.stringify(packet?.result?.plan??[])),corrections:digest(JSON.stringify(packet?.corrections??[])),
    projection:digest(JSON.stringify(view))})
  const marker={section_proof:digest(receipt)}
  if(otherDay)Object.assign(marker,otherDay.empty,{excluded_day:true})
  // A failed, unambiguously event-only reading cannot authorize ANY event
  // operation. Its exclusion keeps independent daily proposals eligible.
  if(!view && source.event && originals.every(o=>{
    if(!o.complete)return false
    const r=read(o.raw,source)
    if(!r.veto)return r.rows.length && r.rows.every(x=>x.service==='event')
    // A cancelled event on a mandatory reread is still exclusively an event.
    // This classification only removes its veto over a different lunch.
    // Require a complete matching shape and explicit event-only sections.
    try {
      const data=decodeWire(canonical(o.raw),'daily')
      if(!data.zComplete || !eventCue(data.zHeading) || !/\bcancell?ed\b/i.test(data.zHeading)
        || /\b(lunch|all[- ]day|nightly|dinner)\b/i.test(data.zHeading))return false
      const first=decodeWire(canonical(originals[0].raw),'daily')
      return data.daily.length && same(data.daily,first.daily) && same(data.zNotices,first.zNotices) &&
        data.daily.every(g=>/^event$/i.test(g.label) && g.rows.length && g.rows.every(r=>!r.service))
    } catch {return false}
  }))marker.held_event=true
  if(!view && ['weekly','mexican'].includes(source.expectedKind) && originals.every(o=>{
    if(!o.complete)return false
    const r=read(o.raw,source)
    return !r.veto && r.kind===source.expectedKind && !r.delivery &&
      !/deliver|cancel|closed/iu.test(o.raw+' '+(row.caption??''))
  }))marker.held_menu=source.expectedKind
  if(marker.held_menu){
    marker.type=marker.held_menu==='weekly'?'weekly-lunch':'mexican-night'
    marker.poster_evidence=canonical(raws[0]).heading
  }
  const candidateJson=view?JSON.stringify({...view,...marker}):null
  // The failed view deliberately exposes no offers, dates or menu candidates to
  // legacy repair routes. Raw provider bytes only exist in immutable parts.
  const extractedJson=candidateJson??JSON.stringify(marker)
  return {receipt,candidateJson,extractedJson,validationReason:reason,validationResult:view?'ok':'rejected',packet}
}

// Rebuild every link from immutable parts. Do not accept a valid-looking
// projection copied between imports, even if its content happens to match.
export async function verifiedSections(db,row){
  if(!structured(row)){
    check(!String(row.candidate_json??'').includes('"section_proof":'),'Unpinned projection')
    return null
  }
  const {receipt,readings}=await readLedger(db,row)
  const result=resolveSections(row,readings,receipt.at)
  check(result.receipt===JSON.stringify(receipt) && result.candidateJson===row.candidate_json &&
    result.extractedJson===row.extracted_json && result.validationResult===row.validation_result &&
    result.validationReason===row.validation_reason,'Section evidence mismatch')
  return result
}
export async function verifySources(env,rows){
  const proven=new Map()
  for(const row of rows)if(row.processing_status==='staged'||(structured(row)&&row.extracted_json)){
    const proof=await verifiedSections(env.DB,row)
    if(proof?.candidateJson)proven.set(row.id,proof)
  }
  return proven
}
