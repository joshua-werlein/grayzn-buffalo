import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTs} from './load-ts.mjs';
const s=loadTs('src/lib/specials-store.ts');
const collection=groups=>({id:'test',kind:'week',weekly_special_id:1,title:'',schedule:'',revision:0,groups});
test('zero through four slots render in order, with no empty group or whitespace-only item',()=>{
  for(let count=0;count<=4;count++) {
    const g=s.blankGroup(1);g.label='Nightly';g.slots.forEach((slot,i)=>slot.content=i<count ? `Item ${i+1}` : ' ');
    s.validateCollection(collection([g]));assert.equal(s.visibleSlots(g).length,count);assert.equal(s.visibleGroups([g]).length,count ? 1:0);
  }
});
test('legacy Monday and Friday keep all four stored offers visible beside Lunch',()=>{
  for(const day of [1,5]) {
    const night=s.blankGroup(day),lunch=s.blankGroup(day);night.label='Nightly';night.service='nightly';lunch.label='Lunch';lunch.service='lunch';lunch.slots[0].content='Lunch';
    night.slots.forEach((slot,i)=>slot.content=`Dinner ${i+1}`);s.validateCollection(collection([night,lunch]));
    assert.equal(s.visibleGroups([night,lunch],day).length,2);assert.equal(s.visibleSlots(night).length,4);
  }
});
test('rejects fifth item, invalid positions, overlength assembled price and orphan prices',()=>{
  const g=s.blankGroup(1);g.label='Lunch';g.slots.push({...g.slots[0],position:5});assert.throws(()=>s.validateCollection(collection([g])),/four/);
  g.slots.pop();g.slots[0].content='a'.repeat(146);g.slots[0].price='$10';s.validateCollection(collection([g]));
  g.slots[0].price='$100';assert.throws(()=>s.validateCollection(collection([g])),/150/);
  g.slots[0].content='';assert.throws(()=>s.validateCollection(collection([g])),/requires/);
});
test('defaults retain unavailable NULL versus explicit blank; saved weeks use explicit blanks',()=>{
  const g=s.blankGroup(1);g.slots[0].content=null;const c={...collection([g]),kind:'defaults',weekly_special_id:null};s.validateCollection(c);
  assert.equal(c.groups[0].slots[0].content,null);assert.equal(c.groups[0].slots[1].content,'');
  assert.equal(s.newWeekFromDefaults(c).groups[0].slots[0].content,'');assert.equal(c.groups[0].slots[0].content,null);
});
const blank=(id,postId,fetched,created)=>({id,fb_post_id:postId,fb_created_time:created,fb_updated_time:null,caption:'',permalink_url:'',image_r2_key:null,target_kind:'ambiguous',target_day:null,target_service:null,target_collection_id:null,classification_reason:'',candidate_json:null,validation_result:null,processing_status:'staged',review_status:'pending',fetched_at:fetched});
test('deduplicateCandidatesByPost keeps newest fetched_at per fb_post_id and sorts by fb_created_time DESC',()=>{
  const v6=blank('id-v6','post-1','2026-09-24T10:00:00Z','2026-09-24T14:00:00Z');
  const v7=blank('id-v7','post-1','2026-09-24T11:30:00Z','2026-09-24T14:00:00Z');
  const other=blank('id-other','post-2','2026-09-24T09:00:00Z','2026-09-24T15:00:00Z');
  const result=s.deduplicateCandidatesByPost([v6,v7,other]);
  assert.equal(result.length,2,'superseded v6 is excluded; two unique posts remain');
  assert.equal(result[0].id,'id-other','post-2 has later fb_created_time and sorts first');
  assert.equal(result[1].id,'id-v7','post-1 shows only its newest parser version');
  assert.ok(!result.some(c=>c.id==='id-v6'),'parser-6 candidate hidden behind parser-7');
  const single=s.deduplicateCandidatesByPost([v6]);
  assert.equal(single[0].id,'id-v6','single candidate with no newer version is kept');
});
test('Mexican Night saves allow 300 characters while weekly specials keep 150',()=>{
  const section=(id,content)=>{const g=s.blankGroup(1);g.day_of_week=-1;g.service='custom';g.label='Entrees';g.slots[0].content=content;
    return {id,kind:'section',weekly_special_id:null,title:'Mexican Night',schedule:'',revision:0,groups:[g]};};
  for(const id of ['mexican-night','mexican-night-defaults']) {
    s.validateCollection(section(id,'B'.repeat(151)));s.validateCollection(section(id,'B'.repeat(300)));
    assert.throws(()=>s.validateCollection(section(id,'B'.repeat(301))),/300/);
  }
  const g=s.blankGroup(2);g.label='Nightly';g.slots[0].content='a'.repeat(151);
  assert.throws(()=>s.validateCollection(collection([g])),/150/);
});

test('standard service capacity is independent of the four-column storage model',()=>{
  for(const day of [0,1,2,3,4,5,6]){
    const count=service=>s.specialInputCount({day_of_week:day,service});
    assert.equal(count('nightly'),[0,2,1,1,1,2,0][day]);
    if(day>=1 && day<=5){assert.equal(count('lunch'),1);assert.equal(count('all-day'),2);}
  }
  const group=(service,items)=>({day_of_week:5,service,label:service,items:items.map(content=>({content}))});
  const day=group('all-day',['Sandwich $10','Wrap $9']);
  const night=group('nightly',['Fish $12','Beef $15','Sandwich $10','Wrap $9']);
  assert.deepEqual(s.normalizeCandidateGroups([night,day])[0].items,night.items.slice(0,2));
  night.items[2].content='Sandwich $11';
  assert.throws(()=>s.normalizeCandidateGroups([day,night]),/Too many/);
});
