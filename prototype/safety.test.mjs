import {test} from 'node:test'
import assert from 'node:assert/strict'
import {daily,week,source,menu,menuSource,lunches,part,dates,section,row,shared,note,sizes,sides,json,fixture,historicalMenu} from './examples.mjs'
import {decode,TAG,schemas} from './contract.mjs'
import {read,verifyProjection} from './validate.mjs'
import {begin,decide,reserve,release,simulate,stored} from './decision.mjs'

const check=(data,s=source)=>read(json(data),s)
const apply=(db,p,s=source)=>simulate(db,reserve(db,s),decide(s,[json(p)],'single'))
const content=r=>r.plan.map(p=>p.content)
const slot=dates[0]+'/lunch//1'
const src=(i,time)=>({...source,importId:i.repeat(32),time,version:i})
const meal=daily('Burger $10')
const yes=note('delivery','Delivery Available 11-1:30')
test('F01–03 identical blocks, only membership changes',()=>{
  for(const token of ['$9.75','$2.00']) {
    const rows=[shared(token),note('fee',token,'enclosed',[],1),note('unresolved',token,'unclear')].map(n=>week([yes,n]))
    assert.equal(new Set(rows.map(p=>p.zNotices.map(n=>n.raw).join())).size,1)
    const [food,fee,hold]=rows.map(p=>check(p))
    assert.deepEqual(content(food),[...lunches.slice(0,-1).map(x=>x+' - '+token),'Chili $12'])
    assert.deepEqual(content(fee),lunches)
    assert.equal(fee.fee.token,token)
    assert.deepEqual(content(hold),['Chili $12'])
  }
})
test('R/P/U01–03 amount boundary and detached meal corpus, including the event route',()=>{
  for(const word of ['11,500','0.00','11.0','999999999999999999','-11','11%','11.99.00','11. through 12','11. – 12','11 or $12','11. 50','11.50.7','11$','11. Fries','11. / 12'])
    assert.deepEqual(content(check(daily('Fish $'+word))),sides,word)
  for(const t of ['Fish 11 to $12','Fish 11 / $12','Fish 11 - $12','Fish − $11','Fish $11 or $12','Fish $11 • Cheeseburger',
    'Burger Add bacon $2','Burger $2 Add bacon','Burger Substitute fries $2','Burger Sub fries $2','Burger Extra Bacon $2',
    'Burger Upgrade $2','Burger substitution $2','Burger Side Salad $2','Burger\nCup of Soup $2','Small Fish $11 or Large Fish',
    'Burger Delivery Available 11-1:30 $2','Burger service charge $2','Burger $11 Fries $2',
    ...[' - ',' / ',': ',' | ',' • ','\n','—','/'].flatMap(sep=>['Fries','Cup of Chili','Guacamole','Bowl of Chili','Side Salad'].map(side=>'Burger'+sep+side+' $2'))]) {
    for(const route of ['Lunch','Event']) for(const mark of ['.',',','']) {
      const r=check(daily(t+mark,sides,route),{...source,event:true})
      assert.deepEqual(content(r),sides,t)
      assert.ok(r.issues.length)
    }
  }
})
test('U02 service evidence before normalization, matching money only once',()=>{
  for(const t of ['Lunch $12','Lunch 11 to $11','Lunch • to 12','11-1:30 • to 12','Lunch | - 12','Lunch\n50','Lunch: through 12','- 12','to 12','Add cheese $11','50']) {
    const p=daily('Cod $11',sides,t)
    p.daily=[section([p.daily[0].rows[0]],'Lunch'),section(p.daily[0].rows.slice(1),'All Day')]
    assert.deepEqual(content(check(p)),sides,t)
  }
  for(const value of ['Lunch $11.','11-1:30 $11,']) {
    const r=check(daily('Cod $11',sides,value))
    assert.equal(r.plan[0].content,'Cod $11')
    assert.equal(r.plan[0].references[0].also.length,1)
  }
})
test('P026/28 U03/04 H01–10 preserved labels, connectors, quantities, retail, eligibility and wraps',()=>{
  for(const [parts,expected] of [
    ['Garlic Turkey Bacon Sub with Sweet Potato Fries & a Drink $9.75'],
    ['Pulled Pork Sandwich with Chips and Side of Coleslaw $7.25'],
    ['Burger or Fish Sandwich with Side Salad $10'],
    ['16" Pizza and 12 Wings $30'],
    [[part('Beef Wrap $10'),part('with Fries','included','wrap')],'Beef Wrap $10 with Fries'],
    [[part('Burger $10','option'),part('or Fish $12','option')],'Burger $10 or Fish $12'],
    [[part('1 or 2 Piece Fish $9/$12','pair')],'1 or 2 Piece Fish $9/$12'],
    ...[['Small Fish $9','Large Fish $12'],['12" Pizza $14','16" Pizza $18']].map(t=>[t.map(x=>part(x,'size','row',0)),t.join(' / ')]),
    [[part('Bone-in $.89','unit'),part('Boneless $.99','unit')],'Bone-in $.89 Boneless $.99'],
    [[part('Chicken $12.99','option'),part('or Steak $13.99','option')],'Chicken $12.99 or Steak $13.99']
  ]) {
    const r=check(daily(parts))
    assert.equal(r.plan[0]?.content,expected??parts,json(r.issues))
  }
  const e={...source,event:true}
  for(const [parts,expected] of [
    [[part('Buy $100 Gift Card','retail'),part('Get $110!','retail')],'Buy $100 Gift Card Get $110!'],
    [[part('Dinner $7'),part('for Veterans','eligibility')],'Dinner $7 for Veterans']
  ]) assert.deepEqual(content(check(daily(parts,[],'Event'),e)),[expected])
  for(const p of [[part('Small Fish $11'),part('or Large Fish','included')],[part('Fish $11'),part('Cheeseburger','recipe')]])
    assert.deepEqual(content(check(daily(p))),sides)
  const noOr=daily([part('Fish $12','option'),part('Burger $10','option')])
  assert.deepEqual(content(check(noOr)),sides)
  const soup=daily(['Chili'].map(x=>part(x)),[],'Soup')
  soup.daily[0].rows[0].finding='absent'
  assert.deepEqual(content(check(soup)),['Chili'])
  for(const m of ['','.']) assert.equal(check(daily('Soups: Chili $4'+m,[],'Soup')).issues.length,1)
})
test('P021–024 O022–032 U05–06 shared scope, explicit fee and clocks',()=>{
  for(const text of ['Delivery Available 11-1:30 $2','Delivery Available 11-1:30 • $2','Delivery $2','Side of Soup $2','Soup Up-charge $2',
    'Delivery minimum $2','Service $2','Add chips $2','Extra $2','ALL SPECIALS COME WITH A DRINK $2','Substitute fries $2',
    'from $9.75','starting at $9.75','as low as $9.75','only $9.75-$11','$9.75 • $9.75','5-10pm $9.75','11-1:30 5-10pm $9.75',
    '11 to $12','11-1:30\n1/7-1/11\n$2','Delivery Fee $3 • 11-1:30 $2','11-1:30 • to 12']) {
    for(const mark of ['','.',',']) assert.deepEqual(content(check(week([shared(text+mark)]))),['Chili $12'],text)
  }
  for(const token of ['11-1:30 $9.75','Lunch Specials 11-1:30 $9.75','$9.75.']) {
    const r=check(week([shared(token),note('fee','Delivery Fee $9.75'),note('footer','ALL SPECIALS COME WITH A DRINK.')]))
    assert.deepEqual(content(r),[...lunches.slice(0,4).map(t=>t+' - $9.75'),'Chili $12'])
    assert.equal(r.fee.cents,975)
  }
  const w=week([shared('$9.75',[1,2,4])])
  Object.assign(w.weekly[0].rows[2],{parts:[part('Closed','closure')]})
  assert.equal(check(w).plan[2].content,'Closed')
  const repeat=note('shared','Lunch $9.75','explicit',[1,2,3,4])
  assert.equal(check(week([shared(),repeat])).plan[0].references[0].also.length,1)
})
test('U07 H21–22 duplicate, dropped or moved prices, addition and substitution',()=>{
  const r=check(menu([[part('Burrito $9'),part('Add bacon +$1','addon'),part('Add cheese $1','addon'),
    part('Substitute beans 50c','substitute')]]),menuSource)
  assert.deepEqual(r.plan[0].references.map(x=>x.printed.cents),[900,100,100,50])
  for(const alteration of ['Burrito $9\nAdd bacon $1\nAdd cheese','Burrito $9\nAdd cheese $1\nAdd bacon $1\nSubstitute beans 50',
    'Burrito $9\nAdd cheese $1\nAdd bacon +$1\nSubstitute beans 50c']) {
    assert.equal(verifyProjection(r,[{...r.plan[0],content:alteration}]),false)
  }
  for(const parts of [[part('Nachos +$9')],[part('Nachos'),sizes[0],sizes[0]],[part('Add cheese 50')],[part('Nachos'),part('$7 | $9','legend','legend'),...sizes],
    ...['Side of Queso','Salsa','Guacamole','Bowl of Chili','Options','Add queso','Service Fee','Queso, salsa and a side of fries'].map(t=>[part('Nachos'),part(t,'recipe','wrap'),...sizes])])
    assert.deepEqual(content(check(menu([parts]),menuSource)),[])
  for(const prices of [[1.5,2.5],[2.5,1.5],[1.5,1.5]]) {
    const p=menu(['Burrito $9'])
    p.mexican.push(section(prices.map((v,i)=>row(i+2,[part('Add Nacho Cheese $'+v.toFixed(2),'general')],'',dates[1])),'Add-Ons','5-10pm'))
    const db=begin()
    assert.ok(apply(db,p,menuSource))
    assert.equal(db.menuRevision,0)
    assert.equal(db.incidents.length,1)
  }
  const missing=historicalMenu(fixture('dec8-mexican-night').attempt1)
  const complete=structuredClone(missing)
  complete.mexican[1].rows[2].parts.push(part('Add Nacho Cheese +$1.50','addon'))
  assert.deepEqual(check(complete,menuSource).plan[6].references.map(f=>f.printed.cents),[400,150])
  assert.equal(check(complete,menuSource).plan[8].group,'Substitutions & Add-ons')
  assert.ok(decide(menuSource,[json(complete),json(missing)],'always').veto)
})
test('U09 delivery remains separate with a food-only error, no activation on conflict',()=>{
  const p=daily('Fish $11 or $12')
  p.zNotices=[yes]
  const db=begin()
  apply(db,p)
  assert.equal(db.delivery.value,'available')
  for(const notice of [note('delivery','Delivery Unavailable'),note('unresolved','Delivery Unavailable','unclear'),
    note('delivery','Cancelled'),note('delivery','')]) {
    const w={...p,zNotices:[yes,notice]}
    assert.notEqual(check(w).delivery,'available')
    assert.notEqual(check(week([yes,notice])).delivery,'available')
  }
  for(const flag of ['excluded','pending','cancelled']) assert.equal(check(p,{...source,[flag]:true}).delivery,undefined)
  for(const label of ['Closed','Delivery Cancelled','Tuesday','Nightly Specials']) {
    const a=daily('Burger $10',sides,'Lunch')
    a.daily[0].label=label
    a.zNotices=[yes]
    assert.notEqual(check(a).delivery,'available')
  }
  const mixed=begin()
  const turkey=week([note('footer','ALL SPECIALS COME WITH A DRINK.')],['Turkey Wrap',...lunches.slice(1)])
  apply(mixed,turkey)
  apply(mixed,{...daily('BLT $9',[],'All Day'),zNotices:[yes]},{...src('2',200),post:'independent'})
  assert.equal(mixed.slots[slot].content,'Turkey Wrap')
  assert.equal(mixed.delivery.value,'available')
  mixed.delivery.manual=true
  apply(mixed,{...meal,zNotices:[note('delivery','Delivery Unavailable')]},src('3',300))
  assert.equal(mixed.delivery.value,'available')
})
test('F23–25 U10 malformed shape and reference boundaries, source proof and unsafe projection',()=>{
  for(const edit of [
    p=>p.zComplete=false,p=>p.extra=true,p=>p.zHeading='Monday and Tuesday',p=>p.zHeading='Closed Monday',
    p=>p.daily[0].label='Nightly',p=>p.daily[0].rows[1].id=1,p=>p.daily[0].rows[0].date=dates[1],
    p=>p.daily[0].rows[0].day='Tuesday',p=>p.daily[0].rows[0].parts[0].parent=1,p=>p.daily[0].rows[0].parts=[],
    p=>delete p.daily[0].rows[0].finding,p=>p.weekly=[],p=>p.zHeading='A'.repeat(161)
  ]) {
    const p=structuredClone(meal)
    edit(p)
    assert.ok(!check(p).plan.some(x=>x.id===1))
  }
  for(const covers of [[1,1,3,4],[1,2,3,99],[1,2,3],[1,2,3,4,5]]) assert.deepEqual(content(check(week([shared('$9',covers)]))),['Chili $12'])
  for(const raw of ['{}','null','{"daily":',json(meal).replace('{','{"daily":[],')]) assert.throws(()=>decode(raw))
  const raw=json(meal)
  assert.ok(decode(raw.padEnd(24000)))
  assert.throws(()=>decode(raw.padEnd(24001)))
  for(const [n,build,s] of [[150,daily,source],[300,x=>menu([x]),menuSource]]) {
    for(const k of [n,n+1]) assert.equal(check(build('B'.repeat(k-3)+' $9'),s).plan.some(p=>p.id===1),k===n)
  }
  const job=begin()
  assert.throws(()=>simulate(job,reserve(job,source),decide({...source,image:'b'.repeat(16)},[raw])),/source/)
  const d=decide(source,[raw])
  assert.throws(()=>simulate(job,null,{...d}),/Unissued/)
  const wrong=check(daily('Burger $19'))
  assert.equal(wrong.plan[0].content,'Burger $19') // deliberately wrong, internally consistent transcription
  assert.notEqual(wrong.plan[0].content,'Burger $10')
})
test('F26–28 old and new records, malformed and unknown format, flag change and reader downgrade',()=>{
  for(const [format,parser,raw] of [[1,18,'{"offers":[]}'],[2,19,json(fixture('dec8-mexican-night').attempt1)],[TAG,19,json(meal)]]) {
    for(const status of ['accepted','staged','failed','removed']) {
      const record={format,parser,raw,status,saved:'prior'}
      assert.equal(stored(record).writable,false)
      assert.equal(stored(record).display,status==='accepted'?'prior':undefined)
      assert.equal(stored({...record,parser:0}).status,'held')
      if(format===TAG) assert.equal(stored(record,[1,2]).status,'held')
    }
    const db=begin()
    const ticket=reserve(db,source,format)
    assert.equal(reserve(db,source),null)
    release(db,ticket)
    assert.equal(reserve(db,source,format===TAG?2:TAG).format,format)
  }
  assert.equal(stored({raw:json(meal),format:2,parser:19,status:'accepted'}).status,'held')
  assert.equal(stored({raw:json(meal),parser:19,status:'accepted'}).status,'held')
  assert.equal(stored({raw:'{"offers":[]}',parser:19,status:'accepted',saved:'prior'}).display,'prior')
  assert.equal(stored({raw:'{"offers":[]}',parser:18,status:'accepted',saved:'prior'}).format,1)
  for(const k of ['daily','weekly','mexican']) assert.equal(Object.keys(schemas[k].properties).sort()[0],k)
})
test('F26–28 reservations, staff race, same-post ordering even if latest is held',()=>{
  const db=begin()
  const a=reserve(db,source)
  db.revision++
  assert.equal(simulate(db,a,decide(source,[json(meal)])),false)
  release(db,a)
  const b=reserve(db,source)
  release(db,b)
  const c=reserve(db,source)
  assert.equal(simulate(db,c,decide(source,[json(meal),json(meal)],'always')),false)
  release(db,c)
  assert.equal(reserve(db,source),null)
  assert.equal(db.reservations,3)
  const budget=begin()
  budget.reservations=50
  assert.equal(reserve(budget,source),null)
  const retry=begin()
  assert.equal(simulate(retry,reserve(retry,source),decide(source,[json(meal)],'always')),false)
  assert.ok(reserve(retry,source))
  for(const oldFirst of [true,false]) {
    const state=begin(), newer=src('2',200)
    const old=oldFirst?reserve(state,source):null
    apply(state,daily('Burger $11 or $12'),newer)
    if(oldFirst) assert.equal(simulate(state,old,decide(source,[json(meal)])),false)
    assert.equal(reserve(state,source),null)
    assert.equal(state.slots[slot],undefined)
    assert.equal(state.incidents.length,1)
  }
  const staff=begin()
  staff.slots[slot]={content:'Saved',time:150,manual:true}
  apply(staff,meal)
  assert.equal(staff.slots[slot].content,'Saved')
  const unpriced=daily('Turkey Wrap')
  unpriced.daily[0].rows[0].finding='absent'
  apply(staff,unpriced,src('3',200))
  assert.equal(staff.slots[slot].content,'Turkey Wrap')
})
test('H21–22 unpriced omission, staff menu lock, atomicity, no template funding',()=>{
  const db=begin()
  db.recurring=[{confirmed:true,content:'Add cheese',identity:'add cheese',group:'Add-Ons'}]
  apply(db,menu(['Tacos $7','Burrito $10']),menuSource)
  assert.equal(db.menu.rows.at(-1).content,'Add cheese')
  assert.equal(db.incidents.length,1)
  const before=structuredClone(db.menu)
  db.slots[before.rows[1].slot].time=300
  apply(db,menu(['Tacos $8']),{...src('2',200),date:dates[1]})
  assert.deepEqual(db.menu,before)
  assert.equal(db.menuRevision,1)
  assert.equal(db.slots[before.rows[1].slot].content,'Burrito $10')
})
test('R001 terminal presentation boundary and exact evidence across the malformed extras',()=>{
  for(const raw of ['Fish $11.','Fish $11,','Fish $10.25.','Fish $11. ','Fish $11.\n','Fish $.75.','Fish $11','Fish $ 11.']) {
    const p=daily(raw)
    const r=check(p)
    assert.equal(r.plan[0].content,raw.trim().replace(/[.,]$/,''))
    assert.equal(JSON.parse(r.raw).daily[0].rows[0].parts[0].raw,raw)
    assert.equal(verifyProjection(r,[{...r.plan[0],content:'Fish $12'},...r.plan.slice(1)]),false)
  }
  for(const raw of ['Fish $11,-','Fish $11.–12','Fish +$11.','Fish –$11.','Fish $11 or $12.','Fish 11.','Fish.'])
    assert.deepEqual(content(check(daily(raw))),sides)
  assert.throws(()=>decode(null))
})
test('Reviewer same-dollar service/base/extra proof follows rendered offsets',()=>{
  const r=check(daily([part('Burger'),part('Add bacon $1','addon')],[],'Lunch $1'))
  assert.equal(r.plan[0].content,'Burger $1 Add bacon $1')
  assert.deepEqual(r.plan[0].references.map(x=>[x.display.role,x.display.start]),[['service',7],['addon',20]])
})
