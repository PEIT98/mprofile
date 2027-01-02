import type {Defaults} from '../lib/freight/storage'
import {useMemo,useState} from 'react'
import {CountryField} from './FreightFields'
import {destination,type Country} from '../lib/freight/countries'
import {zoneOf,postalKey,lookup} from '../lib/freight/zones'
import {compare,countryText,grams,labelsOf,allLabels,pricing,weightInput} from '../lib/freight/quote'
import type {Channel,Rate} from '../lib/freight/rates'

export function CargoTag({value}:{value:string}){
  return <span className="fr-tag" data-tag={value}>{value}</span>
}
export function chargeInfo(r:Rate){
  return [r.pack&&'加包材 '+r.pack+'g',r.minimum&&'最低 '+r.minimum+'g',
    r.increment>1&&r.increment+'g 进位',r.stepped&&'首重 '+(r.minimum||r.increment)+'g',
    r.factor!==1&&'系数 '+r.factor,r.blocked&&'不可达',r.warning].filter(Boolean).join(' · ')
}
export function FreightCalculator({channels,defaults,changeDefault}:{
  channels:Channel[];defaults:Defaults;changeDefault:(key:keyof Defaults,value:string)=>void
}){
  const [weight,setWeight]=useState('')
  const [kg,setKg]=useState(false)
  const [purchase,setPurchase]=useState('')
  const [country,setCountry]=useState('')
  const [zone,setZone]=useState('')
  const [postal,setPostal]=useState('')
  const {exchange,margin}=defaults
  const [tag,setTag]=useState('')
  const [carrier,setCarrier]=useState('')
  const [limit,setLimit]=useState(80)
  const places=useMemo(()=>{
    const map=new Map<string,Country>()
    for(const c of channels)for(const r of c.rates)if(r.code)map.set(r.code,r)
    return [...map.values()].sort((a,b)=>a.countryCh.localeCompare(b.countryCh,'zh-CN'))
  },[channels])
  const input=weightInput(weight,kg)
  const buy=purchase===''?undefined:Number(purchase)
  const code=destination(country)?.code
  const zoned=code==='AU'||code==='AR'
  const lanes=channels.filter(c=>(!carrier||c.carrier===carrier)&&(!tag||labelsOf(c).includes(tag)))
  const zonal=zoned?lanes.filter(c=>c.rates.some(r=>r.code===code&&zoneOf(r))):[]
  const key=postalKey(code||'',postal)
  const missing=zonal.filter(c=>!c.maps?.[code as 'AU'|'AR'])
  const zones=[...new Set(zonal.map(c=>lookup(c,code!,key)).filter(Boolean))].sort()
  const skipped=zonal.length-missing.length-zonal.filter(c=>lookup(c,code!,key)).length
  const fx=exchange===''?1:Number(exchange)
  const pct=Number(margin)
  const money=(v:number)=>(exchange?'':'¥')+v.toFixed(2)
  const error=buy!=null&&(!Number.isFinite(fx)||fx<=0||fx<0.00000001)?'汇率请填写大于零的有效数字':
    buy!=null&&(!Number.isFinite(pct)||pct<0||pct>1e6)?'利润百分比请填写有效的非负数':weight&&!input?'重量必须大于 0，最多 10,000 kg':buy!==undefined&&(!Number.isFinite(buy)||buy<0||buy>1e8||Math.abs(buy*100-Math.round(buy*100))>1e-6)?'进货价请填写非负金额，最多两位小数':''
  const {results,conflicts}=useMemo(()=>input&&!error?
    compare(channels.filter(c=>!carrier||c.carrier===carrier),country,tag,input,buy,zoned?{zone,postal}:undefined):
    {results:[],conflicts:[]},[channels,country,tag,carrier,input,buy,error,zoned,zone,postal])
  return <section className="fr-detail fr-calc">
    <div className="fr-tools" onChange={()=>setLimit(80)}>
      <CountryField places={places} value={country} onChange={v=>{setCountry(v);setZone('');setPostal('');setLimit(80)}}/>
      {zoned&&<>
        <label>目的分区<select aria-label="目的分区" value={zone} onChange={e=>{setZone(e.target.value);setPostal('')}}>
          <option value="">{postal.trim()?'按邮编':'全部分区'}</option>
          {(code==='AU'?['1区','2区','3区','4区']:['1区','2区']).map(v=><option key={v}>{v}</option>)}
        </select></label>
        <label>邮编<input aria-label="邮编" className="fr-zip" type="search" autoComplete="off" placeholder={code==='AU'?'如 0800':'如 C1001ABC'}
          value={postal} onChange={e=>{setPostal(e.target.value);setZone('')}}/></label>
      </>}
      <label>包裹重量<div><input type="number" aria-label="包裹重量" min="0" step="any" placeholder={kg?'例如 0.35':'例如 350'}
        value={weight} onChange={e=>setWeight(e.target.value)}/>
        <select aria-label="重量单位" value={kg?'kg':'g'} onChange={e=>{
          if(input)setWeight(String(e.target.value==='kg'?input/1000:input))
          setKg(e.target.value==='kg')
        }}><option value="g">克</option><option value="kg">kg</option></select></div></label>
      <label>进货价（元，选填）<input type="number" aria-label="进货价" placeholder="留空只算运费" min="0" step="0.01"
        value={purchase} onChange={e=>setPurchase(e.target.value)}/></label>
      <label title="1 单位外币折合多少人民币">汇率（元 / 外币）<input type="number" aria-label="汇率" min="0" step="any" placeholder="留空用人民币"
        value={exchange} onChange={e=>changeDefault('exchange',e.target.value)}/></label>
      <label>利润（%）<input type="number" aria-label="利润百分比" min="0" step="any" placeholder="如 20"
        value={margin} onChange={e=>changeDefault('margin',e.target.value)}/></label>
      <label>货物类型<select aria-label="计算货物类型" value={tag} onChange={e=>setTag(e.target.value)}>
        <option value="">全部类型</option>{allLabels(channels).map(t=><option key={t}>{t}</option>)}</select></label>
      <label>物流商<select aria-label="计算物流商" value={carrier} onChange={e=>setCarrier(e.target.value)}>
        <option value="">全部公司</option>{[...new Set(channels.map(c=>c.carrier))].map(t=><option key={t}>{t}</option>)}</select></label>
      <button onClick={()=>{setCountry('');setZone('');setPostal('');setWeight('');setPurchase('');setKg(false);setTag('');setCarrier('');setLimit(80)}}>重置</button>
    </div>
    {zoned&&<div className="fr-zones">
      {postal.trim()?(!key?'请输入四位邮编'+(code==='AR'?'或完整 CPA':'')+'，当前仅显示不分区渠道':
        (zones.length?'邮编 '+key+' · '+zones.join('、')+'，按云途邮编表匹配':'未匹配分区，仅显示不分区渠道')):
        (zone?'已选 '+zone+'，同时显示不分区渠道':'默认显示全部分区及不分区渠道')}
      {code==='AU'&&<span>　其他物流商按云途同分区数的邮编表估算，请核对实际派送范围。</span>}
      {key&&skipped>0&&<span>　{skipped} 个渠道未列此邮编，已跳过</span>}
      {!!missing.length&&<p className="fr-alert">{missing.length} 个渠道缺少邮编表。请在「导入报价表」中打开云途文件，点击「仅更新邮编」。</p>}
    </div>}
    <p>汇率和利润自动保存在本机，重置时保留。重量按克向上取整。运费为人民币估算，未计体积重、额外税费和特殊附加费。{buy==null&&(exchange||margin)?'填写进货价后显示成本和利润。':''}</p>
    {error?<p role="alert">{error}</p>:!input?<div className="fr-hint">输入重量即可比较运费，填写进货价后同时显示总成本。</div>:<>
      <div className="fr-summary"><b>{input} g</b>　{results.length} 条匹配报价 · 按运费从低到高排列
        {buy!=null&&<span>　成本 =（进货价 ¥{buy.toFixed(2)} + 运费）÷ {fx}{margin!==''&&'　利润 = 成本 × '+pct+'%　报价 = 成本 + 利润'}</span>}</div>
      {conflicts.map(t=><p className="fr-alert" key={t}>{t}</p>)}
      {!results.length?<div className="fr-hint">没有符合条件的报价，请检查目的地、重量和货物标签。</div>:
        <div className="fr-offers" aria-label="渠道报价">
          {results.slice(0,limit).map(({c,r,billed,detail,shipping,total},i)=>{
            const amounts=total==null?undefined:pricing(total,fx,pct)
            return <article className="fr-offer" key={c.key+'-'+r.row}>
              <div className="fr-offer-line">
                <span className="fr-rank">{i+1}</span>
                <b>{c.name.startsWith(c.carrier)?c.name:c.carrier+' · '+c.name}</b>
                <div className="fr-amount">运费 <strong className="fr-shipping">¥{shipping.toFixed(2)}</strong></div>
              </div>
              <div className="fr-offer-line">
                <div>{labelsOf(c).map(v=><CargoTag key={v} value={v}/>)}</div>
                <span title={countryText(r)}>{r.countryCh} · {r.code}{r.area?' · '+r.area:''}</span>
                <span>{grams(r)}</span><span>计费 {billed} g</span>
              </div>
              <div className="fr-offer-line">
                <span>{r.stepped?'首重 '+(r.minimum||r.increment)+' g':'公斤价'} <b className="fr-kg">¥{r.adjusted??r.price}</b></span>
                <span>{r.stepped?'续重 '+r.increment+' g':'每票费'} <b className="fr-ticket">¥{r.adjustedFee??r.fee}</b></span>
                <span>时效 {r.eta||'—'}</span>
              <details><summary>明细</summary>
                <b>第 {r.row} 行 · {detail}</b><p>{chargeInfo(r)}</p><p>{c.sheet} · {r.band}</p>{r.note}
              </details>

              </div>
              {amounts&&<div className="fr-offer-line fr-figures">
                <span>成本{exchange?'（外币）':''} <b className="fr-total">{money(amounts.cost)}</b></span>
                {margin!==''&&<><span>利润 <b className="fr-profit">{money(amounts.profit)}</b></span>
                <span>报价 <b className="fr-sale">{money(amounts.selling)}</b></span></>}
              </div>}
            </article>
          })}
          {results.length>limit&&<div className="fr-tools"><button onClick={()=>setLimit(limit+80)}>再显示 80 条</button></div>}
        </div>}
      {results.some(v=>v.r.factor!==1||v.r.pack>0)&&<p>中国邮政按基础运费乘表内折扣系数估算。E特快和 EMS 加 50 g 包材，未列首重克数时按一个进位单位估算首重，请核对渠道规则。</p>}
    </>}
  </section>
}
