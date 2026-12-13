import {check, decode, dateDay, freeze, limit, sourceKey, TAG} from './contract.mjs'
import {compactCandidate,COMPACT} from './compact.mjs'
import {meal, scan, service, tidy, withoutWindow} from './prices.mjs'

const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const weeks=['Monday','Tuesday','Wednesday','Thursday','Friday']
function notices(data,kind,rows,ledger) {
  const dependent=rows.filter(r=>r.result && !r.result.links.length && !r.result.closure)
  let shared, delivery, fee, problem, corroborates
  const uncertain=rows.filter(r=>!r.result).map(r=>r.id)
  for(const [i,n] of data.notices.entries()) {
    try {
      const {facts,rest}=scan(n.raw,'notices/'+i,n.role,n.covers)
      ledger.push(...facts)
      check(n.parent===0 || (n.role==='fee' && n.parent<=i && data.notices[n.parent-1].role==='delivery'),'Orphan notice')
      check(n.cue!=='unclear' && n.role!=='unresolved','Unbound notice')
      if(n.role==='shared') {
        check(kind==='weekly' && /\blunch\b/i.test(data.heading) && !/\b5\s*[-–]/.test(rest) && (rest.match(/\b11\b/g)??[]).length<=1 && facts.length===1,'Invalid shared owner')
        check(/^(?:weekly\s+)?(?:lunch(?: specials?)?\s*)?[• ]*¤[.,]?$/iu.test(withoutWindow(rest)),'Nonmeal heading')
        check(n.covers.length && new Set(n.covers).size===n.covers.length &&
          equal(n.covers.filter(id=>!uncertain.includes(id)),dependent.map(r=>r.id)),'Invalid price reach')
        if(shared) {
          check(!corroborates && shared.cents===facts[0].cents && equal(shared.owner,n.covers) &&
            n.cue==='explicit' && /\blunch\b/i.test(rest),'Repeated shared price')
          corroborates=facts[0]
        } else shared=facts[0]
      } else {
        check(!n.covers.length,'Notice cannot own rows')
        if(n.role==='fee') {
          check(!fee && facts.length===1 && (/^delivery (fee|charge) ¤[.,]?$/iu.test(rest) ||
            n.cue==='enclosed' && n.parent>0 && /^¤[.,]?$/u.test(rest) ||
            n.cue==='enclosed' && /^delivery (?:available )?¤[.,]?$/iu.test(withoutWindow(rest).replace(/\s+/g,' '))),'Ambiguous fee')
          fee=facts[0]
        } else if(n.role==='delivery') {
          check(!delivery && !facts.length && /^delivery (?:un)?available(?:\s+11(?::00)?\s*(?:am)?[-–]1:?30\s*(?:pm)?)?[.!]?$/iu.test(n.raw.trim()),'Disputed availability')
          delivery=/unavailable/i.test(n.raw)?'unavailable':'available'
        } else check(!facts.length && /^all specials come with a drink[.!]?$/iu.test(n.raw),'Unresolved footer')
      }
    } catch(e) {
      if(n.role==='delivery' || /deliver|cancel|closed/i.test(n.raw)) delivery='held'
      problem=e.message
    }
  }
  for(const row of dependent) {
    if(problem) { row.reason=problem; row.result=null }
    else if(shared) {
      row.result.starts.push(row.result.content.length+3)
      row.result.content+=' - '+shared.token
      row.result.links.push(shared)
      if(corroborates) row.result.corroboration.push([corroborates,shared])
    }
  }
  // A line rejected as meal text can still warn about delivery. It has
  // veto power only, never authority to enable the banner.
  if(/deliver/i.test(data.heading) || data[kind].some(g=>
    /deliver/i.test(g.label+' '+g.window) || g.rows.some(r=>
      /deliver/i.test(r.service) || r.parts.some(p=>/deliver/i.test(p.raw))))) delivery='held'
  if(delivery && (kind!=='daily' || data.notices.some(n=>n.role==='unresolved' || /cancel|closed/i.test(n.raw)) ||
    data[kind].some(g=>g.rows.some(r=>/deliver|closed|cancel/i.test(r.service)||r.parts.some(p=>/deliver|closed|cancel/i.test(p.raw)))))) delivery='held'
  return {delivery,fee,problem}
}
function projection(row) {
  const {content,links,corroboration}=row.result
  check(content.length<=(row.service==='menu'?300:150),'Destination length exceeded')
  const {facts}=scan(content,'display','addon',row.id)
  check(equal(facts.map(f=>f.cents),links.map(f=>f.cents)),'Display amount mismatch')
  check(equal(facts.map(f=>f.start),row.result.starts),'Display ownership mismatch')
  const references=links.map((f,i)=>({printed:f,display:{...facts[i],role:f.role},also:corroboration.filter(([,v])=>v===f).map(([p])=>p)}))
  check(new Set(links.map(f=>[f.path,f.start].join(':'))).size===links.length,'Reused occurrence')
  return {id:row.id,slot:row.slot,group:row.group,date:row.date,content,references,path:row.path}
}
function analyze(raw,source,index) {
  const key=sourceKey(source)
  const format=Object.hasOwn(source,'format')?source.format:TAG
  const {data,kind}=decode(raw,format)
  const recoveredDay=kind==='weekly' && source.expectedKind==='daily' && !data.range &&
    data.heading.toLowerCase()===dateDay(source.date).toLowerCase()+' lunch specials' &&
    data.weekly.every(g=>g.rows.every(r=>r.date===source.date && r.day===dateDay(source.date))) &&
    !data.notices.some(n=>n.role==='shared')
  check(!Object.hasOwn(source,'expectedKind') || kind===source.expectedKind || recoveredDay,'Wrong response shape')
  check(kind!=='daily' || !/\b(?:weekly|mexican night)\b/iu.test(data.heading),'Wrong response shape')
  const sections=data[kind], rows=[], ledger=[]
  const all=sections.flatMap(g=>g.rows)
  check(data.heading.trim() && !/[$¢\d]|(?:\bdelivery\b)/iu.test(data.heading),'Unseparated heading')
  check(!/\b(?:closed|closure|cancel\w*|tomorrow|yesterday)\b/iu.test(data.heading),'Conflicting poster scope')
  check((data.heading.match(/\b(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/giu)??[]).length<=1,'Conflicting date evidence')
  // Normalize separators only for the service check. Keep the transcribed
  // heading, item text and all occurrence offsets intact in the evidence.
  const serviceText=text=>text.replace(/[\s‐‑‒–—−-]+/gu,' ')
  const heading=serviceText(data.heading)
  const posterService=heading.match(/\b(?:nightly|dinner|all day|lunch)\b/iu)?.[0] ??
    (kind==='daily' && /\bnight specials?\b/iu.test(heading) && !source.event?'nightly':undefined)
  check(kind!=='mexican' || /Mexican Night/i.test(data.heading),'Missing Mexican heading')
  check(kind!=='weekly' || /\blunch\b/iu.test(data.heading) || /^weekly specials$/iu.test(data.heading),'Missing weekly heading')
  check(new Set(all.map(r=>r.id)).size===all.length,'Duplicate row id')
  const single=kind==='weekly' && all.length===1
  const days=new Set(),counts=new Map(),names=new Set()
  if(kind==='weekly' && !single && !recoveredDay) {
    check(all.length<=7 && data.range===source.range && !!source.range,'Week range conflict')
    check(source.dates?.length===all.length && all.every((r,i)=>r.date===source.dates[i]),'Week coverage')
  } else check(!data.range,'Unexpected date range')
  const house=kind==='daily' && sections.length===1 && sections[0].layout==='house'
  if(house) check(!posterService && /^specials$/iu.test(sections[0].label) && source.house===true && all.length===3 && !sections[0].window && all.every(r=>!r.service),'Untrusted layout')
  for(const [g,section] of sections.entries()) {
    const {label,layout,window,column}=section
    check(label.trim() && !/[$¢\d]/u.test(label) && layout!=='unclear','Missing or contaminated group')
    check(kind!=='mexican' || (section.rows.length<=4 && /^(entrees|appetizers|sides|add[- ]ons|substitutions & add-ons)$/i.test(label)),'Menu group or capacity')
    if(kind!=='mexican') check(/^(?:specials|lunch|dinner|nightly|all day|soup|event)(?: specials)?$/iu.test(label),'Unsupported section')
    const groupService=service(window,kind+'/'+g+'/window',single?all[0].id:'group')
    check(single || !groupService.facts.length,'Group price needs explicit scope')
    const labelled=/^specials$/i.test(label) || kind==='mexican'?'':service(label.replace(/ specials$/i,''),'','').name
    check(!labelled || !groupService.name || labelled===groupService.name,'Conflicting offer service evidence')
    const inherited=labelled || groupService.name
    for(const [i,r] of section.rows.entries()) {
      const path=kind+'/'+g+'/rows/'+i
      const day=dateDay(r.date)
      check(r.day===day && (kind==='weekly' && !single && !recoveredDay || r.date===source.date),'Conflicting date evidence')
      const printedDay=data.heading.match(/\b(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/i)?.[0]
      check(!printedDay || printedDay.toLowerCase()===day.toLowerCase(),'Conflicting date evidence')
      if(kind==='mexican') check(day==='Tuesday' && inherited==='nightly' && (!r.service || service(r.service,path,r.id).name==='nightly'),'Mexican schedule conflict')
      if(kind==='weekly' && !recoveredDay) {
        check(!days.has(day) && (single || weeks.includes(day)),'Duplicate or conflicting weekday')
        days.add(day)
      }
      let svc,reason
      try { svc=service(r.service,path+'/service',r.id) }
      catch(e) { if(e.message==='Conflicting offer service evidence') throw e; reason=e.message }
      const expected=house?(i?'all-day':'lunch'):kind==='weekly' && !recoveredDay?'lunch':inherited
      check((!expected || !svc?.name || expected===svc.name) && (kind!=='weekly'||recoveredDay||!inherited||inherited==='lunch'),'Conflicting offer service evidence')
      const route=kind==='mexican'?'menu':expected||svc?.name
      check(!posterService || service(posterService,'','').name===route || (route==='all-day' || recoveredDay && route==='soup') && !!svc?.name,'Conflicting offer service evidence')
      check(route && (route!=='event'||source.event===true),'Missing service authority')
      const bucket=[r.date,route,route==='menu'?g:''].join('/')
      const ordinal=(counts.get(bucket)??0)+1
      counts.set(bucket,ordinal)
      check(ordinal<=({lunch:2,'all-day':4,nightly:4,event:4,soup:1,menu:4})[route],'Destination capacity exceeded')
      const row={id:r.id,path,column,date:r.date,service:route,slot:bucket+'/'+ordinal,group:label,reason}
      rows.push(row)
      if(reason) continue
      try {
        const printed=serviceText(r.parts.map(p=>p.raw).join(' '))
        if(['lunch','all-day','nightly'].includes(route)){
          const services=[[/\blunch\b/i,'lunch'],[/\ball[- ]day\b/i,'all-day'],
            [/\b(?:nightly|dinner only|night only)\b/i,'nightly']]
          check(services.every(([pattern,name])=>!pattern.test(printed)||name===route),'Conflicting offer service evidence')
        }
        const result=meal(r,path,label,kind,[...svc.facts,...groupService.facts])
        check(route==='event'||(!result.parts.some(p=>p.role==='retail') &&
          !/\bgift[\s‐‑–—-]*(?:cards?|certificates?)\b/i.test(r.parts.map(p=>p.raw).join(' '))),'Retail crossover')
        check(route!=='soup' || !result.links.length,'Ambiguous standalone Soup evidence')
        check(!(result.closure && kind!=='weekly'),'Unsupported closure')
        if(kind==='mexican') {
          const name=result.parts[0].label.replace(/[\s.]+$/g,'')
          check(!names.has(name),'Duplicate menu identity')
          names.add(name)
        }
        row.result=result
        ledger.push(...result.parts.flatMap(p=>p.facts),...svc.facts,...groupService.facts)
      } catch(e) { row.reason=e.message }
    }
  }
  if(recoveredDay) {
    const routes=rows.map(r=>r.service).join(',')
    check(/^(?:lunch|lunch,all-day,all-day)(?:,soup)?$/.test(routes),'Untrusted single-day recovery')
  }
  const effective=recoveredDay?'daily':kind
  const {delivery,fee,problem}=notices(recoveredDay?{...data,daily:sections}:data,effective,rows,ledger)
  const plan=[]
  for(const row of rows) if(row.result) {
    try {
      check(!source.requirePrice || row.result.links.length || row.result.closure,'Price required')
      plan.push(projection(row))
    } catch(e) {row.reason=e.message}
  }
  const issues=rows.filter(r=>r.reason).map(r=>({slot:r.slot,id:r.id,reason:r.reason}))
  if(problem) issues.push({reason:problem})
  const atomic=kind==='mexican' && issues.length>0
  const candidate={format,key,index,kind:effective,plan:atomic?[]:plan,delivery:source.deliveryEligible===true && source.deliveryOpen!==false && source.eligible===true && !source.excluded && !source.pending && !source.cancelled?delivery:undefined,fee,issues}
  const candidateRaw=format===COMPACT?compactCandidate(candidate,raw,source):JSON.stringify(candidate)
  check(candidateRaw.length<=limit.candidate,'Candidate limit')
  return {raw,rows,ledger,...candidate,source,candidateRaw,recoveredDay}
}
export function read(raw,source,index=0) {
  try {return freeze(analyze(raw,structuredClone(source),index))}
  catch(e) {return freeze({raw,index,veto:e.message,plan:[],issues:[{reason:e.message}]})}
}
export function verifyProjection(reading,candidate) {
  if(reading.veto) return false
  const replay=read(reading.raw,reading.source,reading.index)
  return !replay.veto && equal(replay.plan,candidate)
}
export {equal}
