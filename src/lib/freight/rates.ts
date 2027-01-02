import {zoneTables,annexNames,type ZoneMaps} from './zones.ts'
import {normalize,interval,pxRules,type Tag,type Details} from './quote.ts'
import {sheets,type Cells,type Sheet} from './workbook.ts'

export const carriers:readonly string[]=['云途','急速','YWD','顺丰','4PX'] as const
export type Carrier=string
export type Rate=RawRate & Details
export type RawRate={
  rule?:{minimum:number;increment:number}
  stepped:boolean; row:number; country:string; region:string; band:string; low:number; high:number; eta:string
  price:number; fee:number; note:string; adjusted?:number; adjustedFee?:number
}
export type Channel=Omit<Draft,"rates"> & {tag:Tag;customTag?:boolean;labels?:string[];maps?:ZoneMaps;rates:Rate[]}
type Draft={
  manual?:boolean;key:string;carrier:Carrier;name:string;sheet:string;date:string;code:string
  stepped:boolean;rates:RawRate[];issues:string[]
}
const tidy=(s='')=>s.normalize('NFKC').replace(/\s/g,'')
function money(raw:string){
  const s=tidy(raw)
  if(!/^\d+(?:\.\d+)?$/.test(s)||Number(s)>1e6)return
  return Number(Number(s).toFixed(6))
}
function date(s:string){
  const m=tidy(s).match(/(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})/)
  return m?[m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-'):''
}
export function weight(raw:string){
  const value=interval(raw)
  if(value)return {low:value.low,high:value.high}
}
function channel(carrier:Carrier,name:string,sheet:string,date:string,code='',stepped=false):Draft{
  return {key:JSON.stringify([carrier,code||name]),carrier,name,sheet,date,code,stepped,rates:[],issues:[]}
}
function append(out:Draft,row:number,country:string,region:string,band:string,price:string,fee:string,eta:string,note='',stepped=out.stepped){
  const range=weight(band), a=money(price), b=money(fee)
  if(!range||!country||a==null||b==null){
    out.issues.push('第 '+row+' 行缺少有效的国家、重量段或金额')
    return
  }
  out.rates.push({stepped,row,country,region:region||'',band,...range,price:a,fee:b,eta:eta||'',note})
}
function note(...values:(string|undefined)[]){
  return values.filter(v=>v&&v!=='/').join(' · ')
}
function latestSF({name,rows}:Sheet){
  // Each sheet has its own effective dates; never carry forward old channels.
  let latest='',start=0
  for(const [n,r] of rows){
    const d=date(r.A)
    if(d&&r.A.includes('生效')&&d>=latest){latest=d;start=n}
  }
  if(!start)return []
  const priority=name.includes('优先')
  const output=new Map<string,Draft>()
  let title=priority?'优先服装':'', columns:Cells|undefined
  for(const [n,r] of rows){
    if(n<start)continue
    const a=tidy(r.A)
    if(!priority&&/^(服装专线|国际电商专递|敏货专递)/.test(a)){
      title=a.split(/[/(]/)[0].replace('专递-CD','专递CD')
      columns=undefined
    }
    if(a==='序号'){
      columns=r
      continue
    }
    if(!columns||!title)continue
    const wide=columns.C==='国家名称'&&columns.M?.includes('重量')
    const band=wide?r.M:r.J
    if(!band||!/[0-9]/.test(tidy(band)))continue
    const country=priority?r.D:r.C
    const code=priority?r.E:r.D
    const eta=priority?r.F:r.E
    const choices=wide?[[title,'I','F'],[title+'-Amazon','K','G']]:[[title,'H',priority?'G':'F']]
    for(const [label,price,base] of choices){
      let out=output.get(label)
      if(!out){out=channel('顺丰',label,name,latest);output.set(label,out)}
      if(!columns[price]?.includes('折后价')||!columns[wide?'L':'I']?.includes('操作费')){
        out.issues.push('第 '+n+' 行表头已变化');continue
      }
      append(out,n,country,code,band,r[price],wide?r.L:r.I,eta,note('折后价，原价 '+r[base],wide?'':r.K?.includes('邮编')?r.K:''))
    }
  }
  return [...output.values()]
}
export function convert(sheet:Sheet):Channel[]{
  const {name,rows}=sheet
  const a=rows.get(2)??{}, b=rows.get(4)??{}, sub=rows.get(5)??{}
  const head=[...rows].filter(([i])=>i<4).map(([,r])=>Object.values(r).join(' ')).join(' ')
  const effective=date(head)
  let out:Draft, map:(r:Cells,n:number)=>void, start:number
  if(b.B==='国家/地区'&&b.C==='参考时效'&&b.H&&/运费|首重|续重/.test(b.H)){
    const ems=b.H==='续重', stepped=ems||b.H==='首重'
    const code=head.match(/产品代码[:：]\s*([\w-]+)/)?.[1]
    out=channel('云途',name,name,effective,code,stepped)
    let current=b
    start=5
    if(!b[ems?'D':'E']?.includes('重量')||!b.I?.match(/挂号费|续重|折扣/))throw Error(name+' 的报价列已变化')
    map=(r,n)=>{
      if(r.B==='国家/地区'){current=r;return}
      const band=ems?r.D:r.E
      if(!/\d/.test(band||'')&&money(ems?r.G:r.H)==null)return
      if(!/运费|首重/.test(current[ems?'G':'H']||'')){out.issues.push('第 '+n+' 行计费方式未知');return}
      const extra=Object.keys(current).filter(k=>/折扣|处理费|备注/.test(current[k])&&r[k]).map(k=>current[k]+' '+r[k])
      const min=ems?r.F:r.G,step=ems?r.E:r.F
      append(out,n,r.B,ems?'':r.D,band,ems?r.G:r.H,ems?r.H:r.I,r.C,
        note(min&&'最低 '+min+' kg',step&&'进位 '+step+' kg',...extra),current[ems?'G':'H']==='首重')
    }
  }else if(b.C==='国家/地区'&&b.E==='报价区域'&&sub.G?.includes('运费')&&sub.H?.includes('挂号费')){
    out=channel('4PX',name,name,effective,rows.get(6)?.D)
    start=6
    map=(r,n)=>{
      if(!r.F&&money(r.G)==null)return
      append(out,n,r.C,r.E,r.F,r.G,r.H,r.K,note(r.I,r.J,r.L))
    }
  }else if(a.B==='国家'&&a.G?.includes('操作费')&&a.H?.includes('运费')){
    out=channel('急速',name,name,effective,rows.get(4)?.C)
    start=4
    map=(r,n)=>{
      if(!r.F&&money(r.H)==null)return
      append(out,n,r.B,'',r.F,r.H,r.G,r.D,note(r.E,r.I))
    }
  }else if(a.C==='二字代码'&&a.D==='重量区间'&&a.E==='运费'&&a.F?.includes('操作费')){
    out=channel('YWD',name,name,effective)
    start=3
    map=(r,n)=>{
      if(!r.D&&money(r.E)==null)return
      append(out,n,r.B?.split(/[（(]/)[0],note(r.C,r.H),r.D,r.E,r.F,r.G,r.B)
    }
  }else if(/服装专线|优先服装/.test(name)&&[...rows.values()].some(r=>r.B==='Country'&&(r.H?.includes('折后价')||r.I?.includes('折后价')))){
    return latestSF(sheet).map(c=>normalize(c))
  }else return []
  for(const [n,r] of rows)if(n>=start)map(r,n)
  if(out.carrier==='4PX'){
    const lines=[...rows].filter(([n])=>n>(out.rates.at(-1)?.row??0)).flatMap(([,row])=>Object.values(row))
    const start=lines.findIndex(t=>t.includes('计费重量'))
    if(start>=0){
      const notes=lines.slice(start+1)
      const end=notes.findIndex(t=>/^[一二三四五六七八九十]+、/.test(t))
      for(const r of out.rates)r.rule=pxRules(end<0?notes:notes.slice(0,end),r.country)
    }
  }
  return [normalize(out)]
}
export async function parseBook(bytes:ArrayBuffer){
  const found:Channel[]=[]
  const tables:ReturnType<typeof zoneTables>=[]
  for await(const sheet of sheets(bytes)){
    if(annexNames.includes(sheet.name))tables.push(...zoneTables(sheet))
    else found.push(...convert(sheet))
  }
  if(!found.length)throw Error('未找到支持的报价表，请检查文件和表头')
  if(new Set(found.map(c=>c.key)).size!==found.length)throw Error('渠道代码重复，请检查同一文件的多版本报价')
  return {channels:found,tables}
}
export async function parseRates(bytes:ArrayBuffer){
  return (await parseBook(bytes)).channels
}

export function adjust(rate:Rate,field:'adjusted'|'adjustedFee',method:'set'|'add'|'percent'|'reset',value:number){
  const base=field==='adjusted'?rate.price:rate.fee
  const current=rate[field]??base
  const next=method==='reset'?base:method==='set'?value:method==='add'?current+value:current*(1+value/100)
  if(!Number.isFinite(next)||next<0||next>1e6)throw Error('调整后价格超出范围，请检查金额')
  const rounded=Number(next.toFixed(6))
  return {...rate,[field]:rounded===base?undefined:rounded}
}
