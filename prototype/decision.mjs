// Plain source descriptors only. No Node-only imports in the Worker graph.
const sameSource=(a,b)=>Object.is(a,b) || (!!a && !!b && typeof a==='object' && typeof b==='object'
  && Array.isArray(a)===Array.isArray(b) && Object.keys(a).length===Object.keys(b).length
  && Object.keys(a).every(k=>Object.hasOwn(b,k) && sameSource(a[k],b[k])))
import {COMPACT,digest} from './compact.mjs'
import {canReadDelivery,deliveryOnly,correctShape} from './recovery.mjs'
import {check,dateDay,decode,freeze,sourceKey,TAG,limit} from './contract.mjs'
import {read,verifyProjection,equal} from './validate.mjs'
import {tidy} from './prices.mjs'

// Alignment uses section, physical order, label and text. Local ids do not survive a reread.
const evidenceText=text=>text.split(/(\r\n|\r|\n|\u2028|\u2029)/u).map((line,i)=>i%2?line:tidy(line)).join('')
function structural({raw,format}) {
  const {kind,data}=decode(raw,format)
  const ids=data[kind].flatMap(g=>g.rows.map(r=>r.id))
  const notices=data.notices.map(n=>({...n,raw:evidenceText(n.raw),covers:n.covers.map(id=>ids.indexOf(id))}))
  const sections=data[kind].map(({rows,...s})=>({...s,rows:rows.map(({id,parts,finding,...r})=>r)}))
  return {frame:{kind,heading:data.heading,range:data.range,notices,sections},rows:data[kind].flatMap(g=>g.rows)}
}
function compare(first,last) {
  check(!first.veto && !last.veto && first.key===last.key,'Required reading invalid')
  const a=structural(first), b=structural(last)
  check(equal(a.frame,b.frame),'Verification conflict')
  const corrections=[]
  for(const [i,old] of a.rows.entries()) {
    const fresh=b.rows[i]
    const before=first.rows[i], after=last.rows[i]
    check(before.slot===after.slot && fresh.parts.length===old.parts.length,'Verification conflict')
    check(fresh.finding===old.finding || (['unreadable','disputed'].includes(old.finding) &&
      fresh.finding==='printed' && !after.reason),'Changed absence or status')
    for(const [j,p] of old.parts.entries()) {
      const q=fresh.parts[j]
      const repairedLink=p.link==='unclear' && ['row','boxed'].includes(q.link) &&
        ['addon','substitute'].includes(p.role) && old.finding==='disputed' && before.reason &&
        !after.reason && fresh.finding==='printed' && p.raw===q.raw
      check((p.link===q.link || repairedLink) && p.role===q.role && p.parent===q.parent,'Changed price role')
      if(repairedLink) corrections.push({from:before.path+'/parts/'+j,to:after.path+'/parts/'+j,
        reason:'Previously disputed modifier confirmed on the same owner',kept:q.raw})
      if(evidenceText(p.raw)===evidenceText(q.raw)) continue
      // A disputed, explicitly enumerated base may resolve to a listed choice.
      const m=evidenceText(p.raw).match(/^([\p{L} ]+) (\$\d+(?:\.\d\d)?) or (\$\d+(?:\.\d\d)?)$/u)
      check(before.reason && !after.reason && old.finding==='disputed' && m &&
        p.role==='base' && m[2]!==m[3] && [m[2],m[3]].some(v=>evidenceText(q.raw)===m[1]+' '+v),'Verification conflict')
      corrections.push({from:before.path+'/parts/'+j,to:after.path+'/parts/'+j,
        kept:q.raw,excluded:tidy(q.raw).endsWith(m[2])?m[3]:m[2],reason:'Focused reread selects printed alternative'})
    }
    if(old.finding!==fresh.finding && !corrections.some(c=>c.from.startsWith(before.path+'/')))
      corrections.push({from:before.path,to:after.path,reason:'Same transcribed facts, scope rechecked'})
  }
  return corrections
}

// Only separately priced, byte-stable siblings survive a local correction failure.
// Never use this for a required verification, changed frame/order, menu or event.
function stableSiblings(a,b) {
  if(a.veto || b.veto || a.kind==='mexican' || a.source.event || b.source.event) return
  const x=structural(a), y=structural(b)
  if(!equal({...x.frame,notices:null},{...y.frame,notices:null})) return
  const stable=a.plan.filter(p=>{
    const i=a.rows.findIndex(r=>r.path===p.path)
    return equal(x.rows[i],y.rows[i]) && p.references.length &&
      p.references.every(f=>f.printed.role!=='shared') && b.plan.some(t=>equal(t,p))
  })
  const delivery=a.delivery===b.delivery && equal(x.frame.notices,y.frame.notices) ? a.delivery :
    (a.delivery || b.delivery ? 'held' : undefined)
  if(!stable.length && !['available','unavailable'].includes(delivery)) return
  const held=a.rows.filter(r=>!stable.some(p=>p.path===r.path))
  return {...a,plan:stable,delivery,issues:[{reason:'Local verification conflict',
    withheld:held.map(h=>h.slot)}],limited:true}
}
const issued=new WeakSet()
function issue(result) {
  issued.add(result)
  return freeze(result)
}
export function decide(source,raws,mode='conditional',budget=2) {
  const attempts=[]
  const finish=packet=>{
    const r=packet.result
    if(!packet.veto && attempts.length>1 && r.format===COMPACT) {
      const base=JSON.parse(r.candidateRaw)
      const verified={mode,hashes:attempts.map(a=>digest(a.raw)),
        corrections:digest(JSON.stringify(packet.corrections)),delivery:packet.deliveryReading?.delivery}
      const candidateRaw=JSON.stringify({...base,issues:r.issues,delivery:r.delivery,
        proofHash:digest(JSON.stringify(r.plan)),rows:r.plan.map(p=>[p.id,p.slot,p.content]),verified})
      check(candidateRaw.length<=limit.candidate,'Candidate limit')
      packet.result={...r,candidateRaw}
    }
    return issue({...packet,mode})
  }
  try {
    check(['conditional','always','single'].includes(mode) && budget>=1,'No reservation')
    const first=read(raws[0],source,0)
    attempts.push(first)
    if(canReadDelivery(first,mode)) {
      const separate=budget>=2 && typeof raws[1]==='string'?deliveryOnly(first,raws[1]):null
      if(separate) {
        attempts.push(separate)
        check(separate.raw.length<=limit.raw,'Raw limit')
      }
      return finish({attempts,result:first,deliveryReading:separate,corrections:[],calls:attempts.length})
    }
    const required=mode==='always'||(mode==='conditional' && !!first.issues.length)
    let corrections=[]
    if(required) {
      check(budget>=2 && typeof raws[1]==='string','Required reading unavailable')
      const second=read(raws[1],source,1)
      attempts.push(second)
      try {
        if(first.veto && mode==='conditional' && source.expectedKind) corrections=correctShape(first,second,source)
        else corrections=compare(first,second)
      }
      catch(e) {
        const scoped=mode==='conditional' && stableSiblings(first,second)
        if(scoped) return finish({attempts,result:scoped,calls:2,corrections})
        throw e
      }
    }
    const result=attempts.at(-1)
    check(!result.veto,result.veto)
    return finish({attempts,corrections,result,calls:attempts.length})
  } catch(e) {
    return finish({source:structuredClone(source),attempts,calls:attempts.length,veto:e.message,result:{plan:[],issues:[{reason:e.message}]}})
  }
}

export {stored,remember,priorWriter} from './history.mjs'

export function begin(accountingDay) {
  if(accountingDay!=null) dateDay(accountingDay)
  return {accountingDay,revision:0,diagnostics:{},latest:{},history:{},writers:{},recurring:[],slots:{},seen:{},jobs:{},incidents:[],reservations:0,menuRevision:0,delivery:null}
}
// Advance only the trusted billing day. Never reset the per-import limit or pin.
export function advanceDay(db,day) {
  dateDay(day)
  check(db.accountingDay && db.accountingDay<day && !Object.values(db.jobs).some(j=>j.active),'Unsafe day advance')
  db.accountingDay=day
  db.reservations=0
  db.revision++
}
// In-memory experiment only. Existing identity is independent of the reader switch.
export function reserve(db,s,format=s.format??TAG) {
  let key=sourceKey(s)
  if(![1,2,TAG,COMPACT].includes(format) || s.eligible!==true || s.pending || s.cancelled || s.excluded) return null
  const latest=db.latest[s.post]
  const prior=latest?.key && (db.history[latest.key]?.source||db.jobs[latest.key]?.source)
  if(prior && prior.importId!==key && prior.image===s.image) {
    if((prior.captionHash || s.captionHash) &&
      ![s.captionHash,prior.captionHash].every(h=>/^[a-f0-9]{16,64}$/.test(h))) return null
    if(prior.captionHash===s.captionHash && (prior.version===s.version || prior.captionHash)) {
      if(prior.time>s.time || db.seen[prior.importId]) return null
      // No new evidence in a comment bump. Continue only the exact previous job,
      // retaining its original ID, chronology, format and attempt count.
      s={...s,importId:prior.importId,version:prior.version,time:prior.time}
      key=prior.importId
    }
  }
  // Hold capacity for the second reading across simultaneously active tickets.
  // Unused holds expire on release or settlement. The reserved first call still counts.
  const held=Object.values(db.jobs).filter(j=>j.active).reduce((n,j)=>n+j.budget-1,0)
  const remaining=50-db.reservations-held
  if(db.seen[key] || remaining<=0 || latest && (latest.time>s.time || latest.time===s.time && latest.key!==key)) return null
  const pinned=format===TAG && !Object.hasOwn(s,'format')?s:{...s,format}
  const job=db.jobs[key]??={format,key,attempts:0,active:false,source:structuredClone(pinned)}
  const projected={...s}
  if(Object.hasOwn(job.source,'format')) projected.format=job.source.format
  else delete projected.format
  if(!sameSource(job.source,projected)) return null
  if(job.active || job.attempts>=3 || (job.calls??0)>=3) return null
  db.latest[s.post]={time:s.time,key}
  job.budget=Math.min(2,3-(job.calls??0),remaining)
  job.active=true
  job.attempts++
  job.calls=(job.calls??0)+1
  db.reservations++
  return freeze({...job,revision:db.revision,
    source:structuredClone(job.source)})
}
export function release(db,ticket,calls=1) {
  const job=db.jobs[ticket.key]
  if(job?.active && job.attempts===ticket.attempts) {
    check(Number.isInteger(calls) && calls>=0 && calls<=job.budget,'Invalid attempt charge')
    const extra=Math.max(0,calls-1)
    job.calls+=extra
    db.reservations+=extra
    job.active=false
  }
}
const newer=(s,old)=>!old || (Number.isSafeInteger(old.time) && s.time>old.time)
export function simulate(db,ticket,decision,projection=decision.result.plan) {
  check(issued.has(decision),'Unissued decision')
  if(!ticket) return false
  const {key,source,revision,format}=ticket
  const job=db.jobs[key]
  const {result:r,veto}=decision
  if(!decision.calls || decision.calls>ticket.budget || !job?.active || job.budget!==ticket.budget || job.attempts!==ticket.attempts || ![TAG,COMPACT].includes(format) || job.format!==format ||
    db.revision!==revision || db.seen[key] || source.eligible!==true || source.excluded || source.pending || source.cancelled || db.latest[source.post]?.key!==key)
    return false
  check(veto?sameSource(decision.source,source):(r.format===format && r.key===key && sameSource(r.source,source) && equal(projection,r.plan) &&
    (r.limited ? decision.attempts.every(a=>verifyProjection(a,a.plan) && projection.every(p=>a.plan.some(t=>equal(t,p)))) :
      verifyProjection(r,projection))),'Projection or source changed')
  if(!sameSource(job.source,source) || db.reservations+decision.calls-1>50 || job.calls+decision.calls-1>3) return false
  const next=structuredClone(db)
  next.reservations+=Math.max(0,decision.calls-1)
  next.jobs[key].calls+=Math.max(0,decision.calls-1)
  next.jobs[key].active=false
  // Simulated private quarantine is separate from every bounded review field.
  // It is NOT a database column, candidate, inference input, or write authority.
  if(veto || r.issues?.length || decision.deliveryReading?.veto) {
    const rejected=(next.diagnostics[key]??=[])
    rejected.push(freeze({format,attempt:ticket.attempts,mode:decision.mode,veto,
      corrections:decision.corrections??[],issues:r.issues,
      inputs:decision.attempts.map(a=>({index:a.index,raw:a.raw,veto:a.veto,
        issues:a.issues,oversized:typeof a.raw==='string' && a.raw.length>limit.raw}))}))
  }
  if(veto==='Required reading unavailable' && next.jobs[key].calls<3 && next.jobs[key].attempts<3) {
    Object.assign(db,next)
    return false // technical retry remains eligible under the same pin
  }
  next.seen[key]=true
  if(veto || r.issues.length || decision.deliveryReading?.veto) next.incidents.push(key)
  if(veto) next.history[key]=freeze({source,format,parser:19,status:'rejected',publication:[],
    rejected:{mode:decision.mode,reason:veto,readings:decision.attempts.map(({raw,index})=>{
      if(typeof raw!=='string') return {index,missing:true}
      const sha256=digest(raw)
      return raw.length<=limit.raw?{index,sha256,raw}:{index,sha256,oversized:raw.length}
    })}})
  if(!veto) {
    const menu=r.kind==='mexican'
    const menuSlots=Object.entries(db.slots).filter(([slot])=>slot.includes('/menu/'))
    const oldMenuWriters=Object.values(db.writers).filter(p=>p.kind==='mexican')
    const menuOK=!menu || (newer(source,db.menu) && newer(source,db.menuWriter) && menuSlots.every(([,p])=>newer(source,p)) &&
      oldMenuWriters.every(p=>newer(source,p)))
    const retained=[]
    if(menu && menuOK && projection.length) {
      for(const [slot] of menuSlots) delete next.slots[slot]
      for(const [slot,p] of Object.entries(next.writers)) if(p.kind==='mexican') delete next.writers[slot]
      for(const d of db.recurring) {
        check(d.confirmed && d.identity && d.group && d.content && d.content.length<=300 && !/[$¢\d]/u.test(d.content),'Invalid recurring template')
        const current=projection.some(p=>p.group===d.group &&
          r.rows.find(x=>x.path===p.path)?.result.parts[0].label.replace(/[. ]+$/,'')===d.identity)
        if(!current) {
          const slot='default/menu/'+d.identity
          check(!next.slots[slot],'Duplicate recurring identity')
          const entry={slot,content:d.content,group:d.group,provenance:'recurring',time:source.time,references:[]}
          next.slots[slot]=entry
          retained.push(entry)
        }
      }
      if(retained.length && !next.incidents.includes(key)) next.incidents.push(key)
    }
    const publication=[]
    for(const p of projection) {
      const old=db.slots[p.slot], writer=db.writers[p.slot]
      if(!menuOK || !newer(source,old) || !newer(source,writer) ||
        (r.kind==='weekly' && (old?.kind==='daily' || writer?.kind==='daily' || writer?.kind==='conflict'))) continue
      const receipt={key,time:source.time,kind:r.kind,slot:p.slot,content:p.content}
      publication.push(receipt)
      next.writers[p.slot]=receipt
      next.slots[p.slot]={...structuredClone(p),time:source.time,key,kind:r.kind,index:r.index}
    }
    const record={source,format,status:'accepted',publication,parser:19,raw:r.raw,index:r.index}
    if(format===COMPACT) {
      record.candidate=r.candidateRaw
      if(decision.calls===2) record.additional=decision.attempts[1-r.index].raw
      record.mode=decision.mode
    } else record.saved=structuredClone(projection)
    next.history[key]=freeze(record)
    if(menu && menuOK && projection.length) {
      next.menuRevision++
      next.menuWriter={key,time:source.time}
      next.menu={key,time:source.time,rows:structuredClone([...projection,...retained])}
    }
    const delivery=decision.deliveryReading?.delivery??r.delivery
    if(['available','unavailable'].includes(delivery) && !db.delivery?.manual && newer(source,db.delivery))
      next.delivery={value:delivery,key,time:source.time,index:decision.deliveryReading?.index??r.index}
  }
  next.revision++
  Object.assign(db,next)
  return true
}
