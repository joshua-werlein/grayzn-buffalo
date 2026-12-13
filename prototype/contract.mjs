// Shared validation contract for offline tests and the opt-in reader.
import {COMPACT,encodeShape,expandShape} from './compact.mjs'
export const TAG = 'section-proof/1'
export const kinds = ['daily','weekly','mexican']
export const limit = {raw:24000, candidate:24000, audit:64000, tokens:4096}
const text = maxLength => ({type:'string', maxLength})
const list = (items,maxItems,minItems=0) => ({type:'array',items,minItems,maxItems})
const one = (...values) => ({enum:values})
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const id = {type:'integer',minimum:1,maximum:99}
const segment = object({
  role:one('base','included','recipe','quantity','pair','option','size','unit','addon','substitute',
           'general','legend','eligibility','retail','discount','closure','unresolved'),
  parent:{type:'integer',minimum:0,maximum:16}, link:one('row','wrap','boxed','legend','unclear'), raw:text(480)
})
const item = object({
  id, date:text(10), day:text(20), service:text(80),
  finding:one('printed','absent','unreadable','disputed'), parts:list(segment,16,1)
})
const section = object({
  column:id, label:text(160), window:text(80),
  layout:one('heading','enclosed','house','unclear'),
  rows:list(item,12,1)
})
const notice = object({
  role:one('shared','fee','delivery','footer','unresolved'), raw:text(180),
  parent:{type:'integer',minimum:0,maximum:12}, cue:one('heading','enclosed','explicit','unclear'), covers:list(id,7)
})
export const schemas = Object.fromEntries(kinds.map(kind=>[kind,object({
  [kind]:list(section,12,1), zComplete:one(true,false), zHeading:text(160),
  zNotices:list(notice,12), zRange:text(40)
})]))
export const prompt = 'Transcribe only the image. Select one shape. Copy every visible line exactly once in reading order. Group by physical section and column with printed heading and window. Use unique row numbers. Record ISO dates and verbatim weekday. Leave unprinted labels empty. Only use house for the standard ordered three-row layout. Split each row into consecutive verbatim parts with visual attachment. Part parent is 0 for roots, otherwise 1-based earlier owner in the row. Notice parent is 0 for a heading or standalone notice, otherwise 1-based delivery notice. One price per part. Keep quantity or ordered portion pairs together. Use legend only for a repeated bare price run corroborated by attached labeled sizes. Distinguish named options, sides, substitutions, paid extras and the general add-ons group. Mark absent only after checking all scopes. Use notices for fees, availability, footer and common meal price with exact row numbers covered. Never assign on proximity alone. Keep uncertainties, unresolved amounts and unreadable regions. Mark zComplete false if cut off. Do not supply customer copy, approval or inferred prices.'
export function matches(x,s) {
  if (s.enum) return s.enum.includes(x)
  if (s.type==='string') return typeof x==='string' && x.length<=s.maxLength &&
    !/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(x)
  if (s.type==='integer') return Number.isInteger(x) && x>=s.minimum && x<=s.maximum
  if (s.type==='array') return Array.isArray(x) && x.length>=s.minItems && x.length<=s.maxItems && x.every(i=>matches(i,s.items))
  return x!==null && typeof x==='object' && !Array.isArray(x) && Object.keys(x).length===s.required.length &&
    s.required.every(k=>Object.hasOwn(x,k)&&matches(x[k],s.properties[k]))
}
export function check(ok,message) { if (!ok) throw new Error(message) }
export function canonical(raw,max=limit.raw) {
  check(typeof raw==='string' && raw.length<=max,'Raw limit')
  // Compact JSON is the simulated protocol. Reject duplicate keys including escape aliases.
  const data=JSON.parse(raw)
  check(raw.replace(/"(?:\\.|[^"\\])*"|\s+/gu, m=>m[0]==='"'?JSON.stringify(JSON.parse(m)):'')===JSON.stringify(data),'Noncanonical or duplicate keys')
  return data
}
export function pack(data,options={}) {
  const kind=kinds.find(k=>Object.hasOwn(data??{},k))
  check(kind && matches(data,schemas[kind]),'Invalid structured input')
  const raw=JSON.stringify(encodeShape(data,kind,options))
  check(raw.length<=limit.raw,'Raw limit')
  return raw
}
export function decode(raw,format=TAG) {
  check(format===TAG || format===COMPACT,'Format mismatch')
  const wire=canonical(raw)
  const data=format===COMPACT?expandShape(wire):wire
  const kind=kinds.find(k=>Object.hasOwn(data ?? {},k))
  check(kind && matches(data,schemas[kind]) && data.zComplete,'Incomplete or invalid shape')
  return {kind,data:{[kind]:data[kind],heading:data.zHeading,range:data.zRange,notices:data.zNotices}}
}
export function sourceKey(s) {
  check(typeof s?.post==='string' && s.post && !Object.hasOwn(Object.prototype,s.post) &&
    typeof s.version==='string' && s.version &&
    (!Object.hasOwn(s,'captionHash') || /^[a-f0-9]{16,64}$/.test(s.captionHash)) && /^[a-f0-9]{32}$/.test(s.importId) && /^[a-f0-9]{16}$/.test(s.image) && Number.isSafeInteger(s.time) && s.time>0,'Unknown source')
  return s.importId // supplied by importSourceId, independent of a reader switch
}
export function dateDay(date) {
  const d=new Date(date+'T12:00:00Z')
  check(Number.isFinite(+d) && d.toISOString().slice(0,10)===date,'Invalid date')
  return ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][d.getUTCDay()]
}
export function freeze(x) {
  if(x && typeof x==='object' && !Object.isFrozen(x)){
    for(const v of Object.values(x)) freeze(v)
    Object.freeze(x)
  }
  return x
}
