import test from 'node:test'
import assert from 'node:assert/strict'
import {sectionFixture} from './structured-fixture.js'
import {week,shared,dates} from '../../prototype/examples.mjs'
import {reconcileWeeklyLunch} from './guarded-auto.js'

// Exercise both page boundaries with a real sealed first writer. Its genuine
// audit sits behind 32 more recent entries. Unusable history grants nothing.
test('weekly replacement provenance reads later pages and fails closed on a broken audit',async t=>{
  const f=sectionFixture(t)
  const r=await f.run(week([shared()]))
  assert.equal(r.processing_status,'staged')
  const audit=f.sql("SELECT id,detail FROM special_import_events WHERE import_id=? AND detail LIKE 'GUARDED_WEEKLY_LUNCH:%'",r.id)
  assert.equal(audit.length,1)
  assert.match(audit[0].detail,/section-writes=/)
  f.sql(`WITH RECURSIVE ns(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ns WHERE n<32)
    INSERT INTO special_imports(id,fb_post_id,fb_created_time,candidate_json,processing_status)
    SELECT 'old-'||n,'post-'||n,?1,'{"type":"weekly-lunch"}','skipped' FROM ns`,r.fb_created_time)
  f.sql(`INSERT INTO special_import_events(import_id,event_type,detail)
    SELECT id,'review','GUARDED_WEEKLY_LUNCH: old' FROM special_imports WHERE id LIKE 'old-%'`)
  f.sql(`INSERT INTO special_import_events(import_id,event_type,detail)
    SELECT ?1,'review','GUARDED_WEEKLY_LUNCH: no claim' FROM special_imports WHERE id LIKE 'old-%'`,r.id)
  const tap=t.mock.method(f.env.DB,'prepare')
  const repeat=()=>reconcileWeeklyLunch(f.env,dates[0],{sourceIds:[r.id]})
  const lunch=()=>f.slots(1,'lunch')[0]
  const before=lunch()
  await repeat()
  assert.deepEqual(lunch(),before)
  const queries=tap.mock.calls.map(c=>c.arguments[0])
  const writers=queries.filter(q=>q.includes('i.rowid AS cursor'))
  const details=queries.filter(q=>q.includes('SELECT id,detail FROM special_import_events'))
  assert.equal(writers.length,2)
  assert.equal(details.length,2)
  for (const sql of [...writers,...details]) {
    assert.match(sql,/DESC LIMIT 32/)
    assert.doesNotMatch(sql,/\*|extracted_json|OFFSET/i)
  }
  // Damage the oldest seal, beyond page one. No partial ownership may survive.
  f.sql('UPDATE special_import_events SET detail=? WHERE id=?',audit[0].detail+'x',audit[0].id)
  await assert.rejects(repeat(),/Structured evidence/)
  assert.deepEqual(lunch(),before)
})
