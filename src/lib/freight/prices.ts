import {adjust} from './rates.ts'
import {revised,type Saved} from './storage.ts'

export type PricePatch=Partial<Record<'adjusted'|'adjustedFee',number>>
export function readPrice(raw:string){
  const s=raw.normalize('NFKC').trim()
  if(!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(s))return
  const value=Number(s)
  if(value<=1_000_000)return value
}
export function editPrice(stored:Saved,row:number,patch:PricePatch){
  const {active}=stored
  const rate=active.rates.find(r=>r.row===row)
  if(!rate)throw Error('未找到报价行，请刷新报价库')
  let next=rate
  for(const field of ['adjusted','adjustedFee'] as const){
    const v=patch[field]
    if(v!==undefined)next=adjust(next,field,'set',v)
  }
  if(next.adjusted===rate.adjusted&&next.adjustedFee===rate.adjustedFee)return stored
  const rates=active.rates.map(r=>r===rate?next:r)
  return revised({...active,rates},active.source,active)
}
