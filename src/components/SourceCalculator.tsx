import {useEffect,useMemo,useState} from 'react'
import {inputs} from '../lib/sourceQuote'
import {loadDefaults,loadQuotes,loadZones} from '../lib/freight/storage'
import {attachZones,lookup,postalKey,zoneOf} from '../lib/freight/zones'
import {compare,labelsOf,pricing} from '../lib/freight/quote'
import {countryList,destination} from '../lib/freight/countries'
import type {Channel} from '../lib/freight/rates'
import {CountryField} from './FreightFields'

type Props={country:string;postal:string;price:string;weight:string;source:string}
export function SourceCalculator(props:Props){
  const [channels,setChannels]=useState<Channel[]>()
  const [loadError,setLoadError]=useState('')
  const [country,setCountry]=useState(props.country)
  const [postal,setPostal]=useState(props.postal)
  const [zone,setZone]=useState('')
  const [tag,setTag]=useState('')
  const [exchange,setExchange]=useState('')
  const [margin,setMargin]=useState('')
  const [edit,setEdit]=useState<{price?:string;weight?:string}>({})
  const [copied,setCopied]=useState('')
  const [limit,setLimit]=useState(40)
  useEffect(()=>{
    let active=true
    Promise.all([loadQuotes(),loadZones(),loadDefaults()]).then(([items,zones,prefs])=>{
      if(!active)return
      setChannels(attachZones(items.map(s=>s.active),zones))
      setExchange(prefs.exchange);setMargin(prefs.margin)
    }).catch(()=>{if(active)setLoadError('读取本机运费表失败，请重新打开来源')})
    return ()=>{active=false}
  },[])
  useEffect(()=>{setEdit({})},[props.source,props.price,props.weight])
  useEffect(()=>{setCountry(props.country);setPostal(props.postal);setZone('');setTag('')},[props.country,props.postal])
  const weight=edit.weight??props.weight,price=edit.price??props.price
  const {grams,purchase,fx,pct,error}=inputs(weight,price,exchange,margin)
  const code=destination(country)?.code
  const zoned=code==='AU'||code==='AR'
  const map=useMemo(()=>{
    const tags=new Set<string>(),areas=new Set<string>(),found=new Set<string>()
    let unmatched=0
    const key=postalKey(code||'',postal)
    for(const c of channels||[]){
      const rows=c.rates.filter(r=>r.code===code)
      if(!rows.length)continue
      labelsOf(c).forEach(t=>tags.add(t))
      if(!zoned||tag&&!labelsOf(c).includes(tag))continue
      const zones=rows.map(zoneOf).filter(Boolean)
      if(!zones.length)continue
      zones.forEach(z=>areas.add(z))
      const n=lookup(c,code!,key)
      if(n)found.add(n)
      else unmatched++
    }
    return {tags:[...tags],areas:[...areas].sort(),found:[...found].sort(),unmatched}
  },[channels,code,postal,zoned,tag])
  const {results,conflicts}=useMemo(()=>channels&&code&&!error?
    compare(channels,code,tag,grams,purchase,zoned?{zone,postal:zone?'':postal}:undefined):
    {results:[],conflicts:[]},[channels,code,tag,grams,purchase,zoned,zone,postal,error])
  useEffect(()=>{setCopied('');setLimit(40)},[results,fx,pct])
  async function copy(value:string){
    try{await navigator.clipboard.writeText(value);setCopied('已复制 '+value)}
    catch{setCopied('复制失败，请选中报价数字手动复制')}
  }
  const currency=exchange?'外币':'元'
  return <div className="sq-calc">
    <div className="sq-title"><b>报价计算</b><span>单件试算 · 不改来源和默认值</span></div>
    <div className="sq-fields">
      <CountryField places={countryList} value={country} onChange={v=>{setCountry(v);setTag('');setZone('');setPostal(destination(v)?.code===destination(props.country)?.code?props.postal:'')}}/>
      <label>邮编<input aria-label="试算邮编" value={postal} placeholder="未提供" onChange={e=>{setPostal(e.target.value);setZone('')}}/></label>
      <label>单件重量 (kg)<input inputMode="decimal" value={weight} onChange={e=>setEdit({...edit,weight:e.target.value})}/></label>
      <label>进货价 (元)<input inputMode="decimal" value={price} placeholder="只算运费" onChange={e=>setEdit({...edit,price:e.target.value})}/></label>
      <label>汇率<input inputMode="decimal" placeholder="人民币" value={exchange} onChange={e=>setExchange(e.target.value)}/></label>
      <label>利润率 (%)<input inputMode="decimal" placeholder="0" value={margin} onChange={e=>setMargin(e.target.value)}/></label>
    </div>
    {zoned&&<div className="sq-zones">
      <div className="sq-filter"><b>分区</b>
        <button aria-pressed={!zone} onClick={()=>setZone('')}>{postal.trim()?'按邮编':'全部分区'}</button>
        {map.areas.map(z=><button key={z} aria-pressed={z===zone} onClick={()=>setZone(z)}>{z}</button>)}
      </div>
      {zone?'手选 '+zone+'，保留不分区渠道':postal.trim()?<>
        {map.found.length?'邮编匹配 '+map.found.join(' / ')+'，以各渠道为准。':''}
        {!!map.unmatched&&<span className="sq-warning">{map.unmatched} 个渠道未匹配分区，已跳过，可手选。</span>}
        {!map.areas.length&&'当前筛选没有分区渠道'}
      </>:'未填邮编，列出各分区供参考。'}
    </div>}
    {!!map.tags.length&&<div className="sq-filter">{['',...map.tags].map(t=>
      <button key={t} aria-pressed={tag===t} onClick={()=>setTag(t)}>{t||'全部货物'}</button>)}</div>}
    <div className="sq-caption">{props.source}　{grams?grams+' g':''}　{results.length} 条报价<span role="status">{copied}</span></div>
    {!!conflicts.length&&<p className="sq-warning">{conflicts.length} 组区间重叠，已跳过</p>}
    {loadError||(!channels?'正在读取本机报价…':!channels.length?'请先在运费管理导入或同步运费表。':!code?'请选择目的国家。':error||(!results.length?'没有匹配的渠道，请核对重量、邮编或货物标签。':
      <div className="sq-results"><table><thead><tr><th>物流商 / 渠道</th><th>运费 (元)</th><th>成本 ({currency})</th><th>报价 ({currency})</th></tr></thead>
        <tbody>{results.slice(0,limit).map(({c,r,total,shipping,billed,detail})=>{
          const value=total==null?undefined:pricing(total,fx,pct)
          return <tr key={c.key+'-'+r.row}><td><b>{c.carrier}</b> {c.name}
            <small>{[r.area,billed+' g',r.eta,labelsOf(c).join(' / ')].filter(Boolean).join(' · ')}</small></td>
            <td title={detail}>{shipping.toFixed(2)}</td><td>{value?.cost.toFixed(2)??'—'}</td>
            <td>{value?<><strong>{value.selling.toFixed(2)}</strong> <button onClick={()=>void copy(value.selling.toFixed(2))}>复制</button></>:'—'}</td></tr>
        })}</tbody></table>
        {results.length>limit&&<button onClick={()=>setLimit(limit+40)}>更多渠道</button>}
      </div>))}
    <p>按运费从低到高排列。成本 =（进货价 + 运费）÷ 汇率，报价 = 成本 ×（1 + 利润率）。未计偏远附加费。</p>
  </div>
}
