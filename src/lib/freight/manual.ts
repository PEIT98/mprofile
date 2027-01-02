import {destination} from './countries.ts'
import {normalize,labelsOf,cost} from './quote.ts'
import {readPrice} from './prices.ts'
import type {Channel,Rate,RawRate} from './rates.ts'

export type Entry={
  country:string;area:string;from:string;to:string;minimum:string;increment:string
  price:string;fee:string;eta:string;note:string;original?:Rate
}
export type ManualDraft={
  carrier:string;name:string;date:string;code:string;stepped:boolean;labels:string[];rows:Entry[]
}
export const nameKey=(s:string)=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toUpperCase()
export function companyName(input:string,names:string[]){
  const value=input.trim().replace(/\s+/g,' ')
  if(!value||value.length>60)throw Error('请填写 1 至 60 个字的物流商名称')
  if(names.some(s=>nameKey(s)===nameKey(value)))throw Error('已有同名物流商，请直接选择')
  return value
}
export function newEntry(stepped:boolean,previous?:Entry):Entry{
  const end=Number(previous?.to)
  return {country:previous?.country||'',area:previous?.area||'',from:end>0?String(end+1):'1',to:'',
    minimum:previous?.minimum??(stepped?'500':'0'),increment:previous?.increment??(stepped?'500':'1'),
    price:'',fee:'',eta:previous?.eta||'',note:''}
}
export function draft(carrier:string,c?:Channel):ManualDraft{
  if(!c)return {carrier,name:'',date:'',code:'',stepped:false,labels:['普货'],rows:[newEntry(false)]}
  return {carrier:c.carrier,name:c.name,date:c.date,code:c.code,stepped:c.stepped,labels:labelsOf(c),
    rows:c.rates.map(r=>({country:r.countryCh,area:r.area,from:String(r.fromG),to:String(r.toG),
      minimum:String(r.minimum),increment:String(r.increment),price:String(r.adjusted??r.price),fee:String(r.adjustedFee??r.fee),
      eta:r.eta,note:r.note,original:r}))}
}
function integer(input:string,min:number,row:number,label:string){
  const value=input.normalize('NFKC').trim()
  if(!/^\d+$/.test(value)||Number(value)<min||Number(value)>1e7)
    throw Error('第 '+row+' 行的'+label+'应为 '+min+' 至 10000000 的整数克')
  return Number(value)
}
export function buildManual(input:ManualDraft,all:Channel[],original?:Channel):Channel{
  const carrier=input.carrier.trim(),name=input.name.trim(),code=input.code.trim()
  if(!carrier||carrier.length>60)throw Error('请先选择或新建物流商')
  if(!name||name.length>100)throw Error('请填写渠道表名称，最多 100 个字')
  if(all.some(c=>c.key!==original?.key&&nameKey(c.carrier)===nameKey(carrier)&&
    (nameKey(c.name)===nameKey(name)||!!code&&nameKey(c.code)===nameKey(code))))
    throw Error('该物流商已有同名渠道或相同代码，请换一个名称或代码')
  if(!input.rows.length)throw Error('请至少添加一行报价')
  const labels=[...new Set(input.labels.map(t=>t.trim()).filter(Boolean))]
  if(!labels.length)throw Error('请至少选择一个货物标签')
  const stepped=input.stepped
  const rates:RawRate[]=input.rows.map((r,i)=>{
    const row=i+1
    const place=destination(r.country)
    if(!place)throw Error('第 '+row+' 行的国家无法识别，请选国家或输入二字母码')
    const from=Math.max(1,integer(r.from,0,row,'起始重量')),to=integer(r.to,1,row,'结束重量')
    if(from>to)throw Error('第 '+row+' 行的起始重量不能大于结束重量')
    const minimum=integer(r.minimum,stepped?1:0,row,stepped?'首重':'最低计费重')
    const increment=integer(r.increment,1,row,stepped?'续重':'进位')
    if(minimum>to)throw Error('第 '+row+' 行起重超过本段上限')
    const price=readPrice(r.price),fee=readPrice(r.fee)
    if(price===undefined||fee===undefined)throw Error('第 '+row+' 行请填写两项非负价格，无费用填 0，最多 6 位小数')
    let region=r.area.normalize('NFKC').trim()
    if(['AU','AR'].includes(place.code)&&/^\d+$/.test(region))region+='区'
    const raw:RawRate={row,country:place.countryCh,region,band:from+'g-'+to+'g',low:from,high:to,stepped,
      rule:{minimum,increment},price,fee,eta:r.eta.trim(),note:r.note.trim()}
    // Keep imported/base values intact if an earlier inline adjustment is still in use.
    const old=r.original
    if(old&&old.stepped===stepped){
      if(old.adjusted!=null&&old.adjusted===price){raw.price=old.price;raw.adjusted=price}
      if(old.adjustedFee!=null&&old.adjustedFee===fee){raw.fee=old.fee;raw.adjustedFee=fee}
    }
    return raw
  })
  const channel=normalize({key:original?.key??'manual:'+crypto.randomUUID(),manual:true,carrier,name,code,
    sheet:name,stepped,date:input.date,issues:[],rates,labels,tag:labels[0],customTag:true})
  const sorted=[...channel.rates].sort((a,b)=>a.code.localeCompare(b.code)||
    nameKey(a.area).localeCompare(nameKey(b.area))||a.fromG-b.fromG)
  for(const [i,r] of sorted.entries()){
    const previous=sorted[i-1]
    if(previous&&previous.code===r.code&&nameKey(previous.area)===nameKey(r.area)&&previous.toG>=r.fromG)
      throw Error(r.countryCh+' '+r.area+' 第 '+previous.row+' 行和第 '+r.row+' 行的重量区间重叠')
    if(!cost(r,r.fromG))throw Error('第 '+r.row+' 行的起重或进位超过本段上限，请核对计费规则')
  }
  return channel
}
