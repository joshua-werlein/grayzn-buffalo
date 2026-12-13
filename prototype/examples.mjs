// Hand-labelled mock readings. Never used to convert stored legacy evidence for publication.
import {dateDay} from './contract.mjs'
import {readFileSync} from 'node:fs'

export const fixture=n=>JSON.parse(readFileSync('tests/fixtures/'+n+'.json','utf8'))
export const dates=['2030-01-07','2030-01-08','2030-01-09','2030-01-10','2030-01-11']
export const source={post:'offline',version:'one',importId:'1'.repeat(32),image:'a'.repeat(16),time:100,eligible:true,house:true,
  date:dates[0],range:'1/7-1/11',dates,deliveryEligible:true}
export const menuSource={...source,date:dates[1]}
export const json=JSON.stringify
export const part=(raw,role='base',link='row',parent=['base','general','closure','pair','retail','unit','option'].includes(role)?0:1)=>({role,link,raw,parent})
export function row(id,parts,service='',date=dates[0],finding='printed'){
  return {id,date,day:dateDay(date),service,finding,parts:typeof parts==='string'?[part(parts)]:parts}
}
export const section=(rows,label='Specials',window='',layout='heading',column=1)=>({column,label,window,layout,rows})
export const poster=(kind,sections,zHeading,zNotices=[],zRange='')=>({[kind]:sections,zHeading,zComplete:true,zNotices,zRange})
export const note=(role,raw,cue='explicit',covers=[],parent=0)=>({role,raw,cue,covers,parent})
export const shared=(raw='$9.75',covers=[1,2,3,4])=>note('shared',raw,'heading',covers)
export const sides=['Chicken Sandwich $9','Hot Ham $8']
export function daily(first,siblings=sides,service='',date=dates[0]) {
  const rows=[first,...siblings].map((f,i)=>row(i+1,f,service?(i?'All Day':service):'',date))
  return poster('daily',[section(rows,'Specials','',service?'heading':'house')],dateDay(date)+' Specials')
}
export const lunches=['Cod and Fries','Hot Beef','Chicken Dinner','Burger Basket','Chili $12']
export function week(notices=[],entries=lunches) {
  return poster('weekly',[section(entries.map((s,i)=>row(i+1,s,'',dates[i],/[$¢]|\d\s*c/.test(s)?'printed':'absent')),'Lunch','11-1:30')],'Weekly Lunch Specials',notices,source.range)
}
export const menu=(items,notices=[])=>poster('mexican',[section(items.map((parts,i)=>row(i+1,parts,'',dates[1])),'Entrees','5-10pm')],'Mexican Night',notices)
export const sizes=[part('Large $9','size','legend'),part('Small $7','size','legend')]
export function historicalMenu(m) {
  let id=0
  const data=poster('mexican',m.groups.map((g,k)=>section(g.items.map(item=>{
    const ev=item.evidence.trim()
    let parts
    if(/^Taco Salad/.test(ev) && ev.includes('Large')) {
      const [,name,legend,body,labels]=ev.match(/^(Taco Salad \.\.\.) (.*?)\s+(Meat.*?)\s+(Large.*)$/)
      parts=[part(name),part(legend,'legend','legend'),part(body,'recipe','boxed'),
        ...labels.split(' • ').map(s=>part(s,'size','legend'))]
    } else {
      const titleOnly=item.description && !ev.includes(item.description)
      parts=[part(item.title,/add-ons/i.test(g.label)?'general':'base')]
      if(item.description) parts.push(part(item.description,'recipe',titleOnly?'unclear':'boxed'))
      if(!ev.includes(item.title)) parts=[part(ev,'unresolved','unclear')]
    }
    return row(++id,parts,'',dates[1],item.uncertainties.length?'unreadable':'printed')
  }),g.label,'5-10pm','heading',k+1)),'Mexican Night')
  return data
}
