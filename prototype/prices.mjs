import {check} from './contract.mjs'

// Only accepted tokens can yield cents. Offsets are UTF-16 indexes into the untouched part.
export const tidy=s=>s.trim().replace(/([0-9]¢?|\d\s*c(?:ents?)?)[.,]$/iu,'$1').replace(/\s+/gu,' ')
const windows=/\b(?:11(?::00)?\s*(?:am)?\s*[-–]\s*1:?30\s*(?:pm)?|5\s*[-–]\s*10\s*pm)\b/giu
export const withoutWindow=s=>s.replace(windows,' ').trim()
export function scan(raw,path,role,owner) {
  const facts=[]
  const rest=raw.replace(/\$\s*(?:\d+(?:\.\d{2})?|\.\d{2})|\d+\s*(?:¢|cents?\b|c\b)/giu,(token,start)=>{
    const left=raw.slice(0,start), right=raw.slice(start+token.length)
    check(!left || /[\s|•/:]$/u.test(left) || (['general','addon','substitute'].includes(role) && /(?:^|\s)\+$/u.test(left)),'Unsafe price prefix')
    check(!right || /^(?:\s|[.,!]\s*$|\/(?=\$))/u.test(right),'Unsafe price suffix')
    const [whole,fraction='00']=token.slice(1).trim().split('.')
    const cents=token[0]==='$'?Number(whole)*100+Number(fraction):parseInt(token,10)
    check(Number.isSafeInteger(cents) && cents>0 && cents<=9999999,'Out of bounds price')
    facts.push({path,start,end:start+token.length,token,cents,role,owner})
    return '¤'
  })
  check(!/[$¢%€£¥−]|(?:\bcents?\b)|[+](?!¤|\s+(?:(?:\d+\s+)?(?:jumbo shrimp|wings?|fries|drink))\b)|[−–—-]\s*¤\s*[-–—]/iu.test(rest) && !raw.includes('¤'),'Unclaimed currency or sign')
  if(path!=='display' && facts.length)
    check(!/[\n\r\u2028\u2029]/u.test(raw.trim()),'Detached or incomplete meal')
  return {facts,rest}
}
export function service(raw,path,owner) {
  const {facts,rest}=scan(raw,path,'service',owner)
  const word=withoutWindow(rest.replace(/¤[.,]?\s*$/u,'')).toLowerCase()
  check(facts.length<=1 && /^(?:lunch(?: specials?)?|all day|nightly|dinner|soup|event)?$/u.test(word),'Unresolved service clause')
  const name=word.startsWith('lunch')?'lunch':/^(?:dinner|nightly)$/.test(word)?'nightly':word==='all day'?'all-day':word
  const clock=/\b11\b/.test(rest)?'lunch':/\b5\b/.test(rest)?'nightly':''
  check(!(name && clock && name!==clock) && !(clock==='lunch' && /\b5\b/.test(rest)),'Conflicting offer service evidence')
  check(!facts.length || name || clock,'Unbound service price')
  return {name:name||clock,facts}
}
const detached=/\b(?:delivery|fee|charge|upgrade|extra|add|substitute|substitution|surcharge|upcharge|discount|minimum|starting|through|from|as low as|to)\b|(?:\bsub\s+fries\b)/iu
function safeName(text) {
  const t=text.replace(/^\s*(?:•|[1-4]\))\s*/,'').replace(/\bw\//giu,'with ').replace(/\b[1-9]-topping\b/giu,'topping').replace(/^soups?:/iu,'soups').replace(/\b(?:\d{1,2}[- ]?(?:inch(?:es)?\b|"|”|wings?\b|pieces?\b|pc\b)|[1-9]\s+(?=soft shell|tacos?|burgers?\b|orders? of\b))/giu,'')
  check(/\p{L}/u.test(text) && !/\d|[•·|/:\n—–]| - \p{L}|[;]|(?:^|\s)[+-]$/u.test(t) && !detached.test(t),'Detached or incomplete meal')
  check(!/\b(?:side(?: of| salad)|(?:cup|bowl) of|guacamole|fries|queso|salsa)\b/iu.test(t) ||
    /\b(?:with|and|or|includes?|w)\b|&/iu.test(t),'Missing side connector')
}
export function part(p,path,owner) {
  const {role,raw,link}=p
  check(raw.trim() && link!=='unclear' && role!=='unresolved','Unresolved part')
  check(!/\b(?:deliver(?:y|ed)?|fee|charge|cancel\w*)\b/iu.test(raw),'Detached or incomplete meal')
  const {facts,rest}=scan(raw,path,role,owner)
  const clean=rest.trim().replace(/¤[.,!]$/u,'¤')
  let label=clean.replace(/\+?¤/gu,'').trim()
  const n=facts.length
  if(role==='pair') {
    check(n===2 && /^\d+ or \d+ pieces? [\p{L} ]+(?:\+ \d+ jumbo shrimp \+ fries & [\p{L} ]+ )?¤\/¤$/iu.test(clean),'Unlabelled portion pair')
  } else if(role==='legend') {
    check(link==='legend' && n>=2 && /^¤(?:\s*[|/]\s*¤)+$/u.test(clean),'Unattached duplicate')
  } else if(role==='base') {
    check(n<=1 && (!n || /¤$/u.test(clean) || /^¤\s+/u.test(clean)),'Unresolved meal amount')
    safeName(label.replace(/\s[-–—]$/u,''))
  } else if(role==='recipe' || role==='included' || role==='eligibility' || role==='closure' || role==='quantity') {
    check(!n && !/[•·|;\n]|\.\s+(?:queso|salsa)\b/iu.test(raw),'Unresolved component')
    if(role==='included') check(/^(with |and |or |includes? )/i.test(raw) && !/[\d+]|\b(?:small|medium|large|mini|add|extra|upgrade|substitute)\b/iu.test(raw),'Lost connector')
    if(role==='recipe') check(link!=='legend' && !/\d|\b(add|surcharge|upgrade|substitute)\b/iu.test(raw),'Unpriced modifier')
    if(role==='quantity') check(/^\d{1,2} (?:wings?|pieces?|pc|tacos?)$/iu.test(raw),'Unsupported quantity')
    if(role==='closure') check(/^closed\b/iu.test(raw),'Unsupported closure')
  } else {
    if(role==='unit') label=label.replace(/\s+each$/i,'')
    check(n===1 && /\p{L}|\d["”]/u.test(label) && (/¤!?$/u.test(clean) || role==='unit' && /¤ each$/iu.test(clean) || role==='retail' && /^buy ¤ gift card$/iu.test(clean)),'Missing label or price')
    if(role==='unit'||role==='option'||role==='size') {
      check(!detached.test(label) && !/[|•·/]/u.test(label),'Unsupported option')
      if(role==='size') check(/^(?:small|large|mini|medium|\d{1,2}(?:["”]|[- ]inch))(?:\s|$)/iu.test(label),'Invalid size')
      safeName(label+' choice')
    }
    if(role==='addon') check(/^add\b/iu.test(label),'Unsupported add-on')
    if(role==='substitute') check(/^sub(?:stitute)?\b/iu.test(label),'Unsupported substitution')
    if(role==='retail') check(/^(buy ¤ gift card|get ¤)$/iu.test(clean),'Unsupported retail')
    if(role==='discount') check(/\b(discount|off)\b/iu.test(label),'Unsupported discount')
    if(['general','addon','substitute','discount','retail'].includes(role))
      check(!/[\d|•·/]|(?:\b(?:to|through|or)\s*$)/iu.test(label),'Unsafe modifier')
  }
  return {role,link,raw,label:label.toLowerCase(),facts}
}
export function meal(row,path,group,kind,serviceFacts) {
  const parts=row.parts.map((p,i)=>{
    const independent=['base','general','closure','pair','retail','unit','option'].includes(p.role) ||
      (p.role==='size' && row.parts[0].role==='size')
    check(p.parent===(independent?0:1) && p.parent<=i,'Invalid or unsupported visual parent')
    return part(p,path+'/parts/'+i,row.id)
  })
  for(const p of parts.filter(t=>t.role==='recipe')) {
    check(p.link==='boxed' && (kind==='mexican' || /,|\b(?:with|contains|includes)\b/iu.test(p.raw)),'Unsupported recipe join')
  }
  const by=role=>parts.filter(p=>p.role===role)
  const main=parts.filter(p=>['base','general','pair','closure'].includes(p.role))
  const choices=parts.filter(p=>['size','unit','option','retail'].includes(p.role))
  const side=parts.filter(p=>['addon','substitute','recipe','included','quantity','eligibility','discount'].includes(p.role))
  if(choices[0]?.role==='option') {
    check(!/^or\b/i.test(choices[0].raw) && choices.slice(1).every(p=>/^or\s+/i.test(p.raw)),'Missing choice connector')
    for(const p of choices) p.label=p.label.replace(/^or\s+/i,'')
  }
  const general=/add[- ]?ons|substitutions/i.test(group)
  check((main.length===1 && main[0]===parts[0]) || (!main.length && choices.length>=2 && choices[0]===parts[0]),'Missing or duplicate owner')
  check(general===(main[0]?.role==='general') && (!general || kind==='mexican'),'Group mismatch')
  check(!by('closure').length || parts.length===1,'Mixed closure')
  check(!by('retail').length || (by('retail').length===2 && parts.length===2 && /^buy\b/.test(parts[0].label) && /^get\b/.test(parts[1].label)),'Retail crossover')
  check(!by('eligibility').length || /^event$/i.test(row.service),'Unbound eligibility')
  check(!by('discount').length,'Discount requires review')
  check(!choices.length || (!main[0]?.facts.length && choices.length>=2 &&
    choices.every(p=>p.role===choices[0].role) && new Set(choices.map(p=>p.label.split(/\s+/)[0])).size===choices.length),'Duplicate or partial options')
  const legend=by('legend')[0]
  if(legend) {
    check(by('legend').length===1 && parts[1]===legend && choices[0]?.role==='size' &&
      legend.facts.length===choices.length && legend.facts.every((f,i)=>f.cents===choices[i].facts[0].cents),'Disputed repeated legend')
  }
  if(choices.length) {
    for(const p of side.filter(p=>parts.indexOf(p)<parts.indexOf(choices[0])))
      check((p.link==='boxed' && choices.every(c=>c.link==='boxed') && !legend) || p.role==='recipe' && p.link==='boxed' && /,/.test(p.raw) && !/\b(?:side|options|queso|salsa)\b/iu.test(p.raw),'Legend crosses another owner')
  }
  const own=[...main,...choices].flatMap(p=>p.facts)
  const corroboration=[]
  for(const f of serviceFacts) {
    if(own.length) {
      check(own.length===1 && own[0].cents===f.cents,'Conflicting service price')
      corroboration.push([f,own[0]])
    } else own.push(f)
  }
  if(legend) legend.facts.forEach((f,i)=>corroboration.push([f,own[i]]))
  const paid=side.filter(p=>p.facts.length)
  const modifierKeys=paid.map(p=>p.label.replace(/^sub(?:stitute)?\b/iu,'sub').replace(/[^\p{L}\d]/gu,''))
  check(new Set(modifierKeys).size===paid.length,'Duplicate paid modifier')
  const modifiers=side.flatMap(p=>p.facts)
  check((own.length && row.finding==='printed') || (!own.length && row.finding==='absent' && !modifiers.length),'Price coverage unresolved')
  if(/^soups?\b/i.test(main[0]?.raw??'') && own.length) throw Error('Ambiguous standalone Soup evidence')
  const visible=parts.filter(p=>p.role!=='legend')
  // Keep labelled choices in the title and recipes in the description.
  if(kind==='mexican' && choices.length) visible.splice(0,visible.length,...main,...choices,...side)
  const body=visible.map(p=>{
    if(p.role==='general' && /^\$\d+$/.test(p.facts[0].token)) return tidy(p.raw).replace(/\$(\d+)$/u,'$$$1.00')
    return tidy(p.raw)
  })
  let content=''
  const links=[],starts=[]
  for(const [i,p] of visible.entries()) {
    if(i) content+=kind==='mexican' && side.includes(p)?'\n':(!main.length && p.role==='size'?' / ':' ')
    const rendered=scan(body[i],'part',p.role,row.id).facts
    check(rendered.length===p.facts.length,'Display multiplicity')
    for(const [j,f] of p.facts.entries()) {
      check(rendered[j].cents===f.cents,'Display amount')
      links.push(f)
      starts.push(content.length+rendered[j].start)
    }
    content+=body[i]
    if(!i && own[0]?.role==='service') {
      links.push(own[0])
      starts.push(content.length+1)
      content+=' '+own[0].token
    }
  }
  if(content===content.toUpperCase() && /[A-Z]{3}/.test(content))
    content=content.toLowerCase().replace(/\b[a-z]+/g,(w,i)=>i && ['and','or','with','of'].includes(w)?w:w[0].toUpperCase()+w.slice(1))
  return {content,links,starts,corroboration,parts,closure:!!by('closure').length}
}
