// Differential API checks for parity.mjs only. This adapter is never a reader.
import assert from 'node:assert/strict'
import {read as expanded,verifyProjection as verify} from './validate.mjs'
import {decide as decision,simulate as apply,stored} from './decision.mjs'
import {pack,canonical} from './contract.mjs'
import {COMPACT,expandShape} from './compact.mjs'
export {stored,begin,reserve,release} from './decision.mjs'
export const counts={read:0,decide:0,simulate:0,projection:0,invalid:0,capacity:[],restored:0}
const parallel=new WeakMap()
const active=source=>({...source,format:COMPACT})
function convert(raw) {
  let p,wire
  try {p=canonical(raw,Math.max(24000,raw.length));wire=pack(p)}
  catch {
    // Unknown, legacy, missing or structurally invalid inputs must also hold under
    // the compact reader. Do not normalize a malformed object into a valid tuple.
    counts.invalid++
    return raw
  }
  assert.deepEqual(expandShape(JSON.parse(wire)),p)
  return wire
}
function compare(a,b) {
  assert.equal(!!b.veto,!!a.veto)
  assert.deepEqual(b.plan,a.plan)
  if(!a.veto) {
    for(const k of ['kind','rows','issues','delivery','fee','ledger','index']) assert.deepEqual(b[k],a[k],k)
  }
  parallel.set(a,b)
  return a
}
export function read(raw,s,index) {
  counts.read++
  const a=expanded(raw,s,index), b=expanded(convert(raw),active(s),index)
  if(['Raw limit','Candidate limit'].includes(a.veto)) {
    assert.equal(b.plan.length,48)
    assert.equal(b.issues.length,0)
    counts.capacity.push(a.veto)
    return a
  }
  return compare(a,b)
}
export function verifyProjection(a,p) {
  counts.projection++
  const outcome=verify(a,p)
  assert.ok(parallel.has(a))
  assert.equal(verify(parallel.get(a),p),outcome)
  return outcome
}
export function decide(s,raws,...args) {
  counts.decide++
  const a=decision(s,raws,...args), b=decision(active(s),raws.map(convert),...args)
  assert.equal(b.calls,a.calls)
  assert.equal(!!b.veto,!!a.veto)
  assert.deepEqual(b.corrections,a.corrections)
  compare(a.result,b.result)
  parallel.set(a,b)
  return a
}
function run(args) {
  try {return {ok:apply(...args)}}
  catch(error){return {error}}
}
export function simulate(db,ticket,d,plan) {
  counts.simulate++
  const shadow=structuredClone(db)
  const activeTicket=ticket?{...ticket,source:active(ticket.source),format:COMPACT}:null
  if(ticket) {
    const job=shadow.jobs[ticket.key]
    job.source=active(job.source)
    job.format=COMPACT
  }
  const b=parallel.get(d)??d
  const first=run([db,ticket,d,plan])
  const second=run([shadow,activeTicket,b,plan])
  assert.equal(first.error?.message,second.error?.message)
  assert.equal(first.ok,second.ok)
  for(const k of ['slots','delivery','menu','menuRevision','writers','incidents','seen','reservations','latest'])
    assert.deepEqual(db[k],shadow[k],k)
  if(second.ok && !b.veto) {
    const record=shadow.history[ticket.key]
    const restored=stored(record)
    assert.equal(restored.status,'accepted')
    assert.deepEqual(restored.display,b.result.plan)
    counts.restored++
  }
  if(first.error) throw first.error
  return first.ok
}
