import {useState} from 'react'
import {readPrice,type PricePatch} from '../lib/freight/prices'

export type UpdatePrice=(key:string,row:number,patch:PricePatch)=>Promise<void>

export function PriceField({value,label,disabled,save,invalid}:{
  value:number;label:string;disabled:boolean;save:(v:number)=>void;invalid:(reason:string)=>void
}){
  const [draft,setDraft]=useState<string>()
  return <input className="fr-price" aria-label={label} type="text" inputMode="decimal" autoComplete="off"
    value={draft??String(value)} disabled={disabled}
    onChange={e=>setDraft(e.target.value)}
    onFocus={e=>e.target.select()} onBlur={()=>{
      if(draft===undefined)return
      setDraft(undefined)
      const next=readPrice(draft)
      if(next===undefined)invalid(label+' 输入无效，已保留原值。请输入 0 至 1000000 的金额，最多 6 位小数。')
      else if(next!==value)save(next)
    }}
    onKeyDown={e=>{
      if(e.nativeEvent.isComposing)return
      if(e.key==='Escape'){e.preventDefault();setDraft(undefined);invalid('')}
      if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}
    }}/>
}

