import {canonical,check,dateDay,decode,TAG} from './contract.mjs'
import {COMPACT} from './compact.mjs'

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const only=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) &&
  keys.length===Object.keys(v).length && keys.every(k=>Object.hasOwn(v,k))

// Only an explicit, complete, empty weekly-heading miss is a no-claim signal.
// It is never valid as publishable evidence or as an empty menu.
function emptyWeeklyMiss(raw,format,after) {
  const v=canonical(raw)
  const windows=new Set(after.weekly.map(g=>g.window))
  if(!after.range || !/^weekly lunch specials$/i.test(after.heading) || windows.size!==1) return false
  if(!/^11(?::00)?\s*(?:am)?\s*[-–]\s*1:?30\s*(?:pm)?$/iu.test(after.weekly[0].window)) return false
  const printed=[after.heading,after.range,'•',after.weekly[0].window].join(' ')
  if(format===COMPACT && Object.hasOwn(v,'t')){
    const parts=/^(\d{1,2})\/(\d{1,2})-(\d{1,2})\/(\d{1,2})$/.exec(after.range)
    const month=parts && parts[1]===parts[3] && ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(parts[1])-1]
    const named=month && printed.replace(after.range,month+' '+parts[2]+'-'+parts[4])
    return only(v,['k','heading','range','complete','count','h','t','groups','notices']) &&
      v.k==='d' && v.count===0 && v.range==='' && v.complete===true &&
      [v.h,v.t,v.groups,v.notices].every(a=>same(a,[])) && [printed,named].some(s=>s && v.heading===s)
  }
  if(format===COMPACT)
    return only(v,['d','x','y','z','zN']) && [v.d,v.zN,v.x,v.y].every(list=>same(list,[])) &&
      same(v.z,[printed,'',true])
  return only(v,['daily','zHeading','zRange','zComplete','zNotices']) && same(v.daily,[]) &&
    same(v.zNotices,[]) && v.zComplete===true && v.zHeading===printed && v.zRange===''
}

// Authorize only a root-shape correction requested by the application. Every
// printed claim, physical section, group and position must still be present.
export function correctShape(first,second,source) {
  const target=source.expectedKind
  check(!source.event && ['weekly','mexican'].includes(target) && !second.veto &&
    second.kind===target && !second.issues.length && second.plan.length,'Invalid focused reading')
  const format=source.format??TAG
  const after=decode(second.raw,format).data
  if(target==='weekly' && emptyWeeklyMiss(first.raw,format,after))
    return [{from:'daily',to:target,reason:'Empty shape miss, complete matching printed week and clock'}]

  const prior=decode(first.raw,format)
  check(prior.kind==='daily' && first.veto==='Wrong response shape','Unsupported shape switch')
  const before=prior.data
  const exactHeading=before.heading===after.heading && (target==='weekly'?
    /^weekly lunch specials$/i.test(before.heading) && !!before.range :
    /^mexican night$/i.test(before.heading))
  const nightOnly=target==='mexican' && dateDay(source.date)==='Tuesday' &&
    /^tonight @ grayz['’]n buffalo 5-10pm!$/i.test(before.heading) &&
    /^mexican night$/i.test(after.heading) && before.daily.every(g=>/^5-10pm$/i.test(g.window))
  check((exactHeading || nightOnly) && before.range===after.range && same(before.notices,after.notices) &&
    same(before.daily,after[target]),'Lost or changed claim during shape recovery')
  return [{from:'daily',to:target,reason:'Focused shape preserves every original group and row',
    paths:second.plan.map(p=>[p.path.replace(/^[^/]+/,'daily'),p.path])}]
}

// The single-date recovery can use the spare read for delivery only. No food
// content may arrive in this envelope. Even a failed check retains the first
// food evidence, provided no second food verification was required.
export function deliveryOnly(first,raw) {
  const source=first.source
  try {
    const v=canonical(raw)
    check(only(v,['delivery','date','complete']) && v.complete===true && v.date===source.date &&
      typeof v.delivery==='string' && /^delivery (un)?available 11-1:30[.!]?$/iu.test(v.delivery),'Uncertain delivery')
    return {raw,index:1,delivery:/unavailable/i.test(v.delivery)?'unavailable':'available'}
  } catch { return {raw,index:1,delivery:'held',veto:'Delivery reread inconclusive'} }
}

export function canReadDelivery(first,mode) {
  if(first.veto || mode!=='conditional' || first.issues.length || !first.recoveredDay) return false
  const s=first.source
  return s.deliveryEligible===true && s.deliveryOpen===true && s.eligible===true &&
    !s.cancelled && !s.excluded && !s.pending &&
    !decode(first.raw,first.format).data.notices.some(n=>['delivery','fee','unresolved'].includes(n.role))
}
