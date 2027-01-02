import {zoneMatches,type ZoneChoice} from './zones.ts'
import {countryKey,destination,type Country} from './countries.ts'
import type {Channel,RawRate,Rate} from './rates.ts'

export const tags=['普货','服装','带电','特货','化妆品','待确认'] as const
export type Tag=string
export const labelsOf=(c:Channel)=>c.labels?.length?c.labels:[c.tag]
export const allLabels=(list:Channel[])=>Array.from(new Set<string>([...tags,...list.flatMap(labelsOf)]))
export function withLabels(c:Channel,labels:string[]){
  const next=Array.from(new Set(labels.map(v=>v.trim()).filter(Boolean)))
  if(!next.length)next.push('待确认')
  return {...c,tag:next[0],labels:next,customTag:true}
}
export function pricing(total:number,exchange:number,percent:number){
  if(![total,exchange,percent].every(Number.isFinite)||exchange<=0||percent<0||total<0)return
  const cost=total/exchange
  const profit=cost*percent/100
  if(!Number.isFinite(cost+profit))return
  return {cost,profit,selling:cost+profit}
}
export function category(name:string):Tag{
  if(/化妆品|美妆/.test(name))return '化妆品'
  if(/服装|衣服|服饰/.test(name))return '服装'
  if(/带电|含电|电池/.test(name))return '带电'
  if(/特货|敏感货|敏货|潮牌/.test(name))return '特货'
  if(/普货|中国邮政|国际电商专递-标准/.test(name))return '普货'
  return '待确认'
}
export type Details=Country & {
  manualBilling?:boolean;fromG:number;toG:number;area:string;minimum:number;increment:number
  factor:number;handling:number;pack:number;blocked:boolean;warning:string
}
const units=(n:string,u:string)=>Number(n)*(u==='G'?1:1000)
// Closed integer gram intervals. Do not lose an inclusive lower bound on hyphenated cards.
export function interval(raw:string){
  const s=raw.normalize('NFKC').toUpperCase().replace(/\s+/g,'').replace(/公斤|千克/g,'KG')
    .replace(/克/g,'G').replace(/<=/g,'≤').replace(/重量/g,'W').split('(')[0]
  const range=s.match(/^(\d+(?:\.\d+)?)(KG|G)?([-~–—至]|[<≤]W[<≤])(\d+(?:\.\d+)?)(KG|G)?$/)
  const cap=s.match(/^W?([<≤])(\d+(?:\.\d+)?)(KG|G)?$/)
  if(!range&&!cap)return
  const low=range?units(range[1],range[2]||range[5]):0
  const high=range?units(range[4],range[5]||range[2]):units(cap![2],cap![3])
  const op=range?.[3]??cap![1]
  const lo=Math.round(low*1e6)/1e6,hi=Math.round(high*1e6)/1e6
  const fromG=Math.max(1,op.startsWith('<')?Math.floor(lo)+1:Math.ceil(lo))
  const toG=op.endsWith('<')?Math.ceil(hi)-1:Math.floor(hi)
  if(toG<fromG||hi>1e7)return
  return {low:Math.round(lo),high:Math.round(hi),fromG,toG,joined:!op.includes('W')&&!!range}
}
export const grams=(r:Rate)=>r.fromG+'–'+r.toG+' g'
export const countryText=(r:Country)=>[r.countryCh,r.code,r.countryEn].filter(Boolean).join(' · ')
export function countryMatches(r:Rate,q:string){
  if(!q.trim())return true
  const exact=destination(q)
  return exact?exact.code===r.code:countryKey(countryText(r)+' '+r.country).includes(countryKey(q))
}

type Meta=Pick<Channel,'name'|'code'|'carrier'|'manual'>
// v0.1.82 kept raw bands, zones and billing columns in the note.
function billing(c:Meta,r:RawRate,code:string){
  if(c.manual){
    const rule=r.rule
    if(!rule||!Number.isInteger(rule.minimum)||rule.minimum<(r.stepped?1:0)||rule.minimum>1e7||
      !Number.isInteger(rule.increment)||rule.increment<1||rule.increment>1e7)throw Error('手工报价的起重或进位无效')
    return {...rule,manualBilling:true,factor:1,handling:0,pack:0,blocked:false}
  }
  const note=r.note.normalize('NFKC')
  const g=(s?:string)=>Math.round(Number(s||0)*1000)
  let minimum=g(note.match(/最低\s*([\d.]+)\s*kg/i)?.[1])
  let increment=g(note.match(/进位\s*([\d.]+)\s*kg/i)?.[1])
  let factor=1,handling=0,pack=0
  const blocked=/备注\s*(不可达|停运|暂停)/.test(note)
  if(c.carrier==='云途'){
    factor=Number(note.match(/折扣\s*([\d.]+)/)?.[1]??1)
    handling=Number(note.match(/处理费(?:\([^)]*\))?\s*([\d.]+)/)?.[1]??0)
    if(/^中国邮政(E特快|EMS)/i.test(c.name))pack=50
  }
  if(c.carrier==='4PX'){
    if(r.rule){minimum=r.rule.minimum;increment=r.rule.increment}
    else if(c.code==='S1427'||(['JW','O5'].includes(c.code)&&['US','CA'].includes(code)))minimum=50
    else if(c.code==='S5060')minimum=['US','CA','BR','MX'].includes(code)?50:code==='CO'?20:0
    else if(['OH','QC'].includes(c.code)){
      if(['US','CA','BR','PE','TR','EC'].includes(code))minimum=50
      if(['SA','AE','IQ'].includes(code))minimum=100
      if(['QA','KW','BH','OM','KZ'].includes(code))minimum=increment=100
      if(code==='JP')minimum=increment=500
    }
  }
  return {minimum,increment:increment||(r.stepped?0:1),factor,handling,pack,blocked}
}
// Extract explicit 4PX minimum and rounding notes following the price matrix.
export function pxRules(texts:string[],country:string){
  let minimum=0,increment=1
  for(const line of texts){
    const s=line.normalize('NFKC').toUpperCase().replace(/\s/g,'')
    const colon=s.indexOf(':')
    if(colon>=0&&!s.slice(0,colon).split(/[、,/]/).includes(country.split('/')[0]))continue
    if(colon<0&&!/^以G为单位进位|^不足/.test(s))continue
    const min=s.match(/(?:最低(?:计费重|重量)?为?|不足)([\d.]+)(KG|G)/)
    const step=s.match(/按每?([\d.]+)(KG|G)进位/)
    if(min)minimum=Math.round(units(min[1],min[2]))
    if(step)increment=Math.round(units(step[1],step[2]))
  }
  return {minimum,increment}
}
export function normalize<T extends Meta & {rates:RawRate[];tag?:Tag}>(c:T){
  const ends=new Map<string,Set<number>>()
  const rows=c.rates.map(r=>{
    const range=interval(r.band)
    if(!range)throw Error(c.name+' 第 '+r.row+' 行重量无法识别')
    const {low,high,fromG,toG,joined}=range
    const zone=r.country.match(/\/(\d+区)$/)?.[1]
    const src=c.manual?undefined:r.region.match(/^([A-Z]{2})(?: · |$)/)?.[1]
    const place=destination(r.country)??(src?destination(src):undefined)
    const code=place?.code||''
    const area=[zone,src?r.region.slice(src.length).replace(/^ · /,''):r.region].filter(Boolean).join(' · ')
    const key=JSON.stringify([code||r.country,area])
    if(!ends.has(key))ends.set(key,new Set())
    ends.get(key)!.add(toG)
    const warning=src&&code&&src!==code?'原表 '+src+'，按国家名匹配 '+code:!code?'国家待确认':''
    const rate:Rate={...r,low,high,fromG,toG,area,code,countryCh:place?.countryCh||r.country,
      countryEn:place?.countryEn||'',warning,...billing(c,r,code)}
    return {rate,key,joined}
  })
  const rates=rows.map(({rate,key,joined})=>{
    // e.g. 0–0.3, 0.3–2 kg share an endpoint. Give that gram to the lighter band.
    if(joined&&rate.low>0&&rate.low===rate.fromG&&rate.low<rate.toG&&ends.get(key)!.has(rate.low))rate.fromG++
    return rate
  })
  return {...c,tag:c.tag??category(c.name),rates}
}
export function weightInput(raw:string,kg:boolean){
  const value=Number(raw)
  return Number.isFinite(value)&&value>0&&value<=(kg?10000:1e7)?Math.ceil(Number((value*(kg?1000:1)).toFixed(7))):0
}
export function cost(r:Rate,weight:number,purchase?:number){
  if(!Number.isInteger(weight)||weight<1||!r.code||r.blocked||!r.increment||r.factor<=0)return
  if(purchase!=null&&(!Number.isFinite(purchase)||purchase<0))return
  const actual=weight+r.pack
  if(actual<r.fromG||actual>r.toG)return
  const billed=r.manualBilling&&r.stepped&&r.minimum?
    r.minimum+Math.max(0,Math.ceil((actual-r.minimum)/r.increment))*r.increment:
    Math.ceil(Math.max(actual,r.minimum)/r.increment)*r.increment
  if(billed>r.toG&&!r.manualBilling)return
  const price=r.adjusted??r.price,fee=r.adjustedFee??r.fee
  const first=r.minimum||r.increment
  const steps=Math.max(0,Math.ceil((billed-first)/r.increment))
  const amount=r.stepped?price+fee*steps:billed*price/1000+fee
  const cents=Math.round((amount*r.factor+r.handling)*100+1e-7)
  const detail=(r.stepped?'首 '+first+'g '+price+' + '+steps+' × '+fee:
    price+' × '+billed/1000+' kg + '+fee)+(r.factor!==1?'（整体 × '+r.factor+'）':'')+
    (r.handling?' + 处理费 '+r.handling:'')
  return {billed,detail,shipping:cents/100,total:purchase==null?undefined:(cents+Math.round(purchase*100+1e-7))/100}
}
export function compare(channels:Channel[],query:string,tag:string,weight:number,purchase?:number,choice?:ZoneChoice){
  type Result={c:Channel;r:Rate} & NonNullable<ReturnType<typeof cost>>
  const conflicts:string[]=[],results:Result[]=[]
  for(const c of channels){
    if(tag&&!labelsOf(c).includes(tag))continue
    const groups=new Map<string,Result[]>()
    for(const r of c.rates){
      if(!countryMatches(r,query)||!zoneMatches(c,r,choice))continue
      const quote=cost(r,weight,purchase)
      if(!quote)continue
      const key=JSON.stringify([r.code,r.area])
      if(!groups.has(key))groups.set(key,[])
      groups.get(key)!.push({c,r,...quote})
    }
    for(const group of groups.values()){
      const {r}=group[0]
      if(group.length>1){
        conflicts.push(c.name+' · '+r.countryCh+' '+r.area+' 第 '+group.map(x=>x.r.row).join('、')+' 行区间重叠，已跳过')
        continue
      }
      results.push(group[0])
    }
  }
  return {conflicts,results:results.sort((a,b)=>a.shipping-b.shipping)}
}
