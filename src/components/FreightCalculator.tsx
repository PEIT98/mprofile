import {useMemo,useState} from 'react'
import {compare,countryText,grams,tags,weightInput} from '../lib/freight/quote'
import type {Channel,Rate} from '../lib/freight/rates'

export function CargoTag({value}:{value:string}){
  return <span className="fr-tag" data-tag={value}>{value}</span>
}
export function chargeInfo(r:Rate){
  return [r.pack&&'加包材 '+r.pack+'g',r.minimum&&'最低 '+r.minimum+'g',
    r.increment>1&&r.increment+'g 进位',r.stepped&&'首重 '+(r.minimum||r.increment)+'g',
    r.factor!==1&&'系数 '+r.factor,r.blocked&&'不可达',r.warning].filter(Boolean).join(' · ')
}
export function FreightCalculator({channels}:{channels:Channel[]}){
  const [weight,setWeight]=useState('')
  const [kg,setKg]=useState(false)
  const [purchase,setPurchase]=useState('')
  const [country,setCountry]=useState('')
  const [tag,setTag]=useState('')
  const [carrier,setCarrier]=useState('')
  const [limit,setLimit]=useState(80)
  const places=useMemo(()=>{
    const map=new Map<string,string>()
    for(const c of channels)for(const r of c.rates)if(r.code)map.set(r.code,countryText(r))
    return [...map].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'))
  },[channels])
  const input=weightInput(weight,kg)
  const buy=purchase===''?undefined:Number(purchase)
  const error=weight&&!input?'重量必须大于 0，最多 10,000 kg':buy!==undefined&&(!Number.isFinite(buy)||buy<0||buy>1e8||Math.abs(buy*100-Math.round(buy*100))>1e-6)?'进货价请填写非负金额，最多两位小数':''
  const {results,conflicts}=useMemo(()=>input&&!error?
    compare(channels.filter(c=>!carrier||c.carrier===carrier),country,tag,input,buy):
    {results:[],conflicts:[]},[channels,country,tag,carrier,input,buy,error])
  return <section className="fr-detail fr-calc">
    <div className="fr-tools" onChange={()=>setLimit(80)}>
      <label>目的国家 / 地区<input type="search" aria-label="目的地" placeholder="全部 · 中文 / 英文 / 代码" list="fr-places"
        value={country} onChange={e=>setCountry(e.target.value)}/></label>
      <datalist id="fr-places">{places.map(([code,name])=><option key={code} value={code}>{name}</option>)}</datalist>
      <label>包裹重量<div><input type="number" aria-label="包裹重量" min="0" step="any" placeholder={kg?'例如 0.35':'例如 350'}
        value={weight} onChange={e=>setWeight(e.target.value)}/>
        <select aria-label="重量单位" value={kg?'kg':'g'} onChange={e=>{
          if(input)setWeight(String(e.target.value==='kg'?input/1000:input))
          setKg(e.target.value==='kg')
        }}><option value="g">克</option><option value="kg">kg</option></select></div></label>
      <label>进货价（元，选填）<input type="number" aria-label="进货价" placeholder="留空只算运费" min="0" step="0.01"
        value={purchase} onChange={e=>setPurchase(e.target.value)}/></label>
      <label>货物类型<select aria-label="计算货物类型" value={tag} onChange={e=>setTag(e.target.value)}>
        <option value="">全部类型</option>{tags.map(t=><option key={t}>{t}</option>)}</select></label>
      <label>物流商<select aria-label="计算物流商" value={carrier} onChange={e=>setCarrier(e.target.value)}>
        <option value="">全部公司</option>{[...new Set(channels.map(c=>c.carrier))].map(t=><option key={t}>{t}</option>)}</select></label>
      <button onClick={()=>{setCountry('');setWeight('');setPurchase('');setKg(false);setTag('');setCarrier('');setLimit(80)}}>重置</button>
    </div>
    <p>按本机当前价估算，重量不足 1 g 向上取整。请核对分区和末端商，体积重、额外税费及特殊附加费未计入。</p>
    {error?<p role="alert">{error}</p>:!input?<div className="fr-hint">输入重量即可比较运费，填写进货价后同时显示总成本。</div>:<>
      <div className="fr-summary"><b>{input} g</b>　{results.length} 条匹配报价 · 按运费从低到高
        {buy!=null&&<span>　总成本 = 进货价 ¥{buy.toFixed(2)} + 运费</span>}</div>
      {conflicts.map(t=><p className="fr-alert" key={t}>{t}</p>)}
      {!results.length?<div className="fr-hint">没有符合条件的报价，请检查目的地、重量和货物标签。</div>:
        <div className="fr-table"><table><thead><tr>
          <th>物流商 / 渠道</th><th>目的地 / 分区</th><th>重量区间</th><th>计费重</th>
          <th className="fr-num">运费</th>{buy!=null&&<th className="fr-num">总成本</th>}<th>参考时效</th><th>计费明细</th>
        </tr></thead><tbody>{results.slice(0,limit).map(({c,r,billed,detail,shipping,total})=>
          <tr key={c.key+'-'+r.row}>
            <td><CargoTag value={c.tag}/> {c.carrier}<small>{c.name}</small></td>
            <td title={countryText(r)}>{r.countryCh} · {r.code}<small>{r.area||'—'}</small></td>
            <td>{grams(r)}</td><td>{billed} g</td>
            <td className="fr-num fr-shipping">¥{shipping.toFixed(2)}</td>
            {total!=null&&<td className="fr-num fr-total">¥{total.toFixed(2)}</td>}
            <td>{r.eta||'—'}</td><td><details><summary>第 {r.row} 行</summary>
              <b>{detail}</b><p>{chargeInfo(r)}</p><p>{c.sheet} · {r.band}</p>{r.note}
            </details></td>
          </tr>)}</tbody></table>
          {results.length>limit&&<div className="fr-tools"><button onClick={()=>setLimit(limit+80)}>再显示 80 条</button></div>}
        </div>}
      {results.some(v=>v.r.factor!==1||v.r.pack>0)&&<p>中国邮政按基础运费乘表内折扣系数估算。E特快和 EMS 加 50 g 包材，未列首重克数时按一个进位单位估算首重，请核对渠道规则。</p>}
    </>}
  </section>
}
