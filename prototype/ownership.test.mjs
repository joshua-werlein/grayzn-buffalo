import {test} from 'node:test'
import assert from 'node:assert/strict'
import {daily,week,source,menu,menuSource,lunches,part,dates,section,row,shared,note,sizes,sides,json} from './examples.mjs'
import {read} from './validate.mjs'
import {begin,decide,reserve,simulate} from './decision.mjs'

const show=r=>r.plan.map(x=>x.content)
const keep=[{group:'Saved',content:'Previously verified $15'}]
export function run(data,expected,{s=source,second=data,mode='conditional',calls,reason}={}) {
  const a=json(data), b=json(second)
  const decision=decide(s,[a,b],mode)
  const r=decision.result
  assert.deepEqual(show(r),expected,json(r.issues))
  if(calls) assert.equal(decision.calls,calls)
  if(reason) assert.equal(decision.veto||r.issues[0]?.reason,reason)
  assert.equal(decision.attempts[0].raw,a)
  if(process.env.PRIVATE_TRACE==='1') console.log('SIMULATION '+json({mode,expected,raw:decision.attempts.map(r=>r.raw),
    issues:r.issues,plan:r.plan,veto:decision.veto,corrections:decision.corrections,delivery:r.delivery,fee:r.fee}))
  const prior={key:'old',time:10,rows:keep}
  for(const saved of [false,true]) {
    const db=begin()
    db.menu=prior
    if(saved) db.slots[s.date+'/lunch//1']={time:10,content:'old'}
    assert.equal(simulate(db,reserve(db,s),decision),true)
    assert.equal(reserve(db,s),null)
    if(!r.plan.some(p=>p.slot===s.date+'/lunch//1')) assert.equal(db.slots[s.date+'/lunch//1']?.content,saved?'old':undefined)
    if(!data.mexican || !expected.length) {assert.deepEqual(db.menu,prior);assert.equal(db.menuRevision,0)}
    for(const p of r.plan) {
      const stored=db.slots[p.slot]
      assert.equal(stored.content,p.content)
      assert.equal(stored.key,s.importId)
      for(const {printed,display,also} of stored.references) {
        for(const f of [printed,...also]) {
          const path=f.path.replace(/^notices/,'zNotices').split('/')
          const src=path.reduce((obj,key)=>obj[key],JSON.parse(decision.attempts[r.index].raw))
          assert.equal((src.raw??src).slice(f.start,f.end),f.token)
          assert.equal(f.cents,display.cents)
        }
        assert.equal(p.content.slice(display.start,display.end),display.token)
      }
    }
  }
  return r
}
for(const mark of ['.',',','']) {
  const targets=[
    ['Burger—Bowl of Chili $2'],['Burger — Bowl of Chili $2'],['Burger/Guacamole $2'],
    ['Fish $11','Lunch — to 12'],['Fish $11','Lunch • to 12 each'],['Fish $11','Lunch • to 12'],['Cod -75¢']
  ]
  for(const [i,[food,svc]] of targets.entries()) test('T0'+(i+1)+' '+mark,()=>{
    const pair=[2,6].includes(i)?['Melts $12','Salad $10']:sides
    const a=daily(food+mark,pair,svc)
    // Section provides the service even if an individual service string is damaged.
    if(svc) a.daily=[section([a.daily[0].rows[0]],'Lunch'),section(a.daily[0].rows.slice(1),'All Day')]
    run(a,pair)
    const b=structuredClone(a)
    b.daily[0].rows[0].parts[0].raw='Burger $2'
    run(a,pair,{second:b})
  })
  for(const [i,body] of ['Beans, Cheese, Peppers · Salsa','Beans, Cheese, Peppers • Salsa',
    'Chips, Guacamole, Salsa · Queso','Chips, Guacamole, Salsa. Queso'].entries()) test('T'+String(8+i).padStart(2,'0')+' '+mark,()=>{
    const p=menu([[part('Nachos'),part(i<2?'$9 | $7':'$9/$7','legend','legend'),part(body,'recipe','boxed'),...sizes.slice(0,1),part('Small $7'+mark,'size','legend')]])
    run(p,[],{s:menuSource})
    run(p,[],{s:menuSource,second:menu([[part('Nachos'),...sizes]])})
  })
  for(const [i,label] of ['Delivery fee','Bowl of Chili'].entries()) test('T'+(14+i)+' '+mark,()=>{
    const p=daily('Burger • '+label+' $2'+mark)
    run(p,sides)
    run(p,sides,{second:daily('Burger $2')})
  })
  for(const [i,notice] of [note('unresolved','Delivery Available 11-1:30 $2'+mark,'unclear'),note('fee','Delivery fee $2'+mark)].entries())
    test('T'+(16+i)+' '+mark,()=>{
      const a=week([notice],['Brisket',...lunches.slice(1)])
      a.weekly[0].rows[2].finding='disputed'
      const b=structuredClone(a)
      b.zNotices=[shared('$2'+mark)]
      b.weekly[0].rows[2].finding='absent'
      run(a,['Chili $12'],{second:b,calls:2})
    })
  for(const mode of ['always','conditional','single']) {
    test('S05–10 O001–021 weekly and Mexican '+mode+' '+mark,()=>{
      for(const cue of ['heading','unclear']) {
        run(week([note('shared','Delivery Available 11-1:30 $2'+mark,cue,[1,2,3,4])]),['Chili $12'],{mode})
      }
      const fee=note('fee','Delivery charge $2'+mark)
      const price=shared('$9.75'+mark)
      const r=run(week([price,fee]),[...lunches.slice(0,4).map(x=>x+' - $9.75'),'Chili $12'],{mode})
      assert.equal(r.fee.cents,200)
      run(week([fee]),lunches,{mode})
      run(menu([[part('Nachos'),part('Side of Queso','recipe','boxed'),...sizes]]),[],{s:menuSource,mode})
      run(menu([[part('Nachos'),...sizes,part('Side of Queso','recipe','boxed')]]),['Nachos Large $9 Small $7\nSide of Queso'],{mode,s:menuSource})
    })
  }
}
for(const [i,label] of ['Add-Ons','Entrees'].entries()) test('T'+(12+i)+' O040–041 group',()=>{
  const a=menu([[part('Nachos $9'),part('Add Queso $2.','addon')]])
  a.mexican[0].rows[0].finding='disputed'
  a.mexican[0].rows[0].parts[1].link='unclear'
  a.mexican.unshift(section([row(3,[part('Chicken $1','general')],'',dates[1])],'Add-Ons','5-10pm'))
  const b=structuredClone(a)
  b.mexican[1].rows[0].finding='printed'
  b.mexican[1].rows[0].parts[1].link='row'
  b.mexican[0].label=label
  if(i) b.mexican[0].rows[0].parts[0].role='base'
  for(const mode of ['single','conditional','always']) {
    const allow=!i&&mode!=='single'
    const r=run(a,allow?['Chicken $1.00','Nachos $9\nAdd Queso $2']:[],{s:menuSource,mode,second:b,calls:mode==='single'?1:2})
    if(allow) assert.deepEqual(r.plan.map(p=>p.group),['Add-Ons','Entrees'])
  }
})
test('S11–12 service reason and capacity remain distinct',()=>{
  const p=daily('Cod $11',sides,'Lunch')
  p.daily[0].window='11-1:30'
  run(p,[],{mode:'single',reason:'Conflicting offer service evidence'})
  for(const r of p.daily[0].rows) r.service='11-1:30'
  run(p,[],{mode:'single',reason:'Destination capacity exceeded'})
})
for(const price of ['$9.75','$2.00']) test('F01–03 same lines different visual owners '+price,()=>{
  const fee=note('fee','Delivery Available 11-1:30 '+price,'enclosed')
  const heading=week([shared(price),note('delivery','Delivery Available 11-1:30')])
  const r=run(heading,[...lunches.slice(0,-1).map(s=>s+' - '+price),'Chili $12'])
  assert.equal(new Set(r.plan.slice(0,-1).map(p=>p.references[0].printed.path)).size,1)
  assert.equal(run(week([fee]),lunches).fee.token,price)
  run(week([note('unresolved',fee.raw,'unclear')]),['Chili $12'])
})
test('F04–06 entrée, side and unbound. T08–11 true ingredient list',()=>{
  const side=part('Side of Queso','recipe','boxed')
  run(menu([[part('Nachos'),...sizes,side]]),['Nachos Large $9 Small $7\nSide of Queso'],{s:menuSource})
  for(const [link,parent] of [['boxed',1],['boxed',2],['unclear',1]]) {
    const p=menu([[part('Nachos'),side,...sizes.map(p=>({...p,link,parent}))]])
    run(p,parent===1 && link==='boxed'?['Nachos Large $9 Small $7\nSide of Queso']:[],{s:menuSource})
  }
  run(menu([[part('Nachos'),part('Chips, beef and cheese','recipe','boxed'),...sizes]]),
    ['Nachos Large $9 Small $7\nChips, beef and cheese'],{s:menuSource})
})
test('F07–11 order, equal owners, forced event conflict and eligible event',()=>{
  for(const n of [11,12]) {
    const rows=['Fish $11','Melts $'+n,'Salad $10']
    run(daily(rows[0],rows.slice(1)),rows,{mode:'always'})
    run(daily(rows[0],rows.slice(1)),[],{second:daily(rows[1],[rows[0],rows[2]]),mode:'always'})
  }
  const a=daily('Burger $9',['Chicken $10.'],'Event','2026-12-12')
  a.zHeading="TONIGHT'S BREWERS GAME SPECIAL"
  a.daily[0].rows[1].service='Event'
  const b=structuredClone(a)
  b.daily[0].rows=[row(1,'Burger $19','Event','2026-12-12')]
  const s={...source,event:true,date:'2026-12-12'}
  run(a,[],{s,mode:'always',second:b,reason:'Verification conflict'})
  run(a,['Burger $9','Chicken $10'],{s,mode:'always'})
})
test('F12–16 support, no fee transfer, explicit cents, no double spend',()=>{
  for(const amount of [11,12]) {
    const p=daily('Cod $11',sides,'Lunch $'+amount)
    const r=run(p,amount===11?['Cod $11',...sides]:sides)
    if(amount===11) assert.equal(r.plan[0].references[0].also.length,1)
    const a=week()
    a.weekly[0].rows=[row(1,'Cod $11')]
    a.weekly[0].window='Lunch $'+amount
    a.zRange=''
    run(a,amount===11?['Cod $11']:[])
  }
  run(week([shared('$9.75',[2])],['Tacos 75¢','Wrap 11.50','Brats 75c','Chips 75 cents','Chili $12']),
    ['Tacos 75¢','Brats 75c','Chips 75 cents','Chili $12'])
})
test('F17–22 repairs, wrong shape, unsupported transfer, budget failures',()=>{
  const a=week()
  a.weekly[0].rows[1]=row(2,'Hot Beef $9 or $12','',dates[1],'disputed')
  const b=structuredClone(a)
  b.weekly[0].rows[1]=row(2,'Hot Beef $12','',dates[1])
  const d=decide(source,[json(a),json(b)])
  assert.equal(d.corrections[0].excluded,'$9')
  run(a,[lunches[0],'Hot Beef $12',...lunches.slice(2)],{second:b})
  run(a,['Chili $12'],{second:week()})
  for(const x of ['{}',' ',null,undefined,json(daily('Cod $12'))])
    assert.ok(decide(source,[json(a),x]).veto)
  assert.ok(decide(source,[json(a),json(b)],'conditional',1).veto)
  run(daily('Burger $11.'),['Burger $11',...sides],{mode:'always',second:daily('Burger $11,')})
  const changed=daily('Fish $11 or $12',['Bacon Melt $9','Chicken Wrap $7'])
  run(changed,['Chicken Wrap $7'],{second:daily('Fish $11',['Bacon Melt $19','Chicken Wrap $7'])})
  const m=week([shared()])
  m.weekly[0].rows[1].finding='disputed'
  run(m,['Chili $12'],{second:week([shared('$19.75')])})
  for(const price of [10,20]) {
    const m=menu(['Burrito $10',[part('Nachos $9'),part('Add Queso $2','addon')]])
    m.mexican[0].rows[1].finding='disputed'
    const n=structuredClone(m)
    n.mexican[0].rows[1].finding='printed'
    n.mexican[0].rows[0].parts[0].raw='Burrito $'+price
    run(m,price===10?['Burrito $10','Nachos $9\nAdd Queso $2']:[],{second:n,s:menuSource})
  }
})
