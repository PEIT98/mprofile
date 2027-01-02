import type {Sheet} from './workbook.ts'
import type {Channel,Rate} from './rates.ts'

export type ZoneMaps=Partial<Record<'AU'|'AR',string>>
export type ZoneChoice={zone:string;postal:string}
export const annexNames=['澳大利亚分区邮编','阿根廷分区邮编']
const clean=(s:string)=>s.normalize('NFKC').replace(/\s/g,'')
export const zoneOf=(r:Rate)=>/^(?:AU|AR)$/.test(r.code)?r.area.match(/^(\d+区)(?:$| · )/)?.[1]||'':''
export function postalKey(code:string,value:string){
  const raw=clean(value).toUpperCase()
  if(code==='AR')return raw.match(/^(?=\d{4}$|[A-Z]\d{4}[A-Z]{3}$)[A-Z]?(\d{4})(?:[A-Z]{3})?$/)?.[1]||''
  return code==='AU'&&/^\d{4}$/.test(raw)?raw:''
}
export function lookup(c:Channel,code:string,key:string){
  const map=code==='AR'?c.maps?.AR:code==='AU'?c.maps?.AU:undefined
  const n=map&&/^\d{4}$/.test(key)?map[Number(key)]:''
  return n&&n!=='0'?n+'区':''
}
export function zoneMatches(c:Channel,r:Rate,choice?:ZoneChoice){
  const z=zoneOf(r)
  if(!choice||!z)return true
  if(choice.postal.trim())return z===lookup(c,r.code,postalKey(r.code,choice.postal))
  return !choice.zone||choice.zone===z
}
export type Table={code:'AU'|'AR';keys:string[];map:string;zones:number}
export function zoneTables({name,rows}:Sheet):Table[]{
  const tables:Table[]=[]
  const code=name===annexNames[1]?'AR':'AU'
  if(!annexNames.includes(name))return tables
  for(const [n,row] of rows){
    if(n>20)continue
    for(const p of Object.keys(row)){
      if(clean(row[p])!=='邮编')continue
      const z=Object.keys(row).sort().find(k=>k>p&&/^(?:YT)?分区$/.test(clean(row[k]))&&k.charCodeAt(0)-p.charCodeAt(0)<=3)
      if(!z)continue
      const keys:string[]=[]
      for(const [i,head] of rows)if(i<n&&head[p])keys.push(clean(head[p]))
      // One digit per four-digit postcode. A blank, absent or ambiguous entry never means zone 1.
      const digits=Array<string>(10000).fill('0')
      let count=0
      for(const [i,line] of rows){
        if(i<=n||!line[p]||!line[z])continue
        const zip=clean(line[p])
        const match=clean(line[z]).match(/^(?:澳大利亚-)?([1-9一二三四五六七八九])区$/)
        if(!/^\d{3,4}$/.test(zip)||!match)continue
        const digit=String(Number(match[1])||'零一二三四五六七八九'.indexOf(match[1]))
        const index=Number(zip)
        if(digits[index]!=='0'&&digits[index]!==digit)throw Error(name+' 中邮编 '+zip+' 分区冲突，请核对')
        digits[index]=digit
        count++
      }
      if(keys.length&&count)tables.push({keys,code,zones:new Set(digits.filter(d=>d!=='0')).size,map:digits.join('')})
    }
  }
  return tables
}
// Resolve before carrier / tag filtering, even when the user only imported non-YunTu rates.
export function attachZones(channels:Channel[],tables:Table[]){
  return channels.map(c=>{
    const maps:ZoneMaps={}
    for(const code of ['AU','AR'] as const){
      const zones=new Set(c.rates.filter(r=>r.code===code).map(zoneOf).filter(Boolean))
      if(!zones.size)continue
      const candidates=tables.filter(t=>t.code===code)
      const named=c.carrier==='云途'?candidates.find(t=>t.keys.includes(clean(c.sheet))):undefined
      const bySize=candidates.filter(t=>t.zones===zones.size)
      const match=named??(code==='AU'&&bySize.length===1?bySize[0]:undefined)
      if(match)maps[code]=match.map
    }
    return {...c,maps}
  })
}
