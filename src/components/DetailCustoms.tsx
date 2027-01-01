import { useEffect, useState } from 'react'
import { customsChange, customsLabels, formSummary, type CustomsField, type Detail, type FormValues, type Template, type CustomsChange } from '../lib/orderDetail'
import type { PackageService } from '../lib/queryOrders'

type Props = {
  service: PackageService; detail: Detail; saving: boolean
  submit: (change: CustomsChange, updated: Detail) => Promise<boolean>
  editing: (value:boolean) => void
}
const keys = Object.keys(customsLabels) as CustomsField[]
const empty = Object.fromEntries(keys.map(k=>[k,''])) as Record<CustomsField,string>
const flagFields = [['isAneroidMarkup','含非液体化妆品'],['isSpecialGoods','特货（敏感货）']] as const

export function DetailCustoms({ service, detail, saving, submit, editing }: Props) {
  const [templates,setTemplates] = useState<Template[]>([])
  const [templateError,setTemplateError] = useState('')
  const [index,setIndex] = useState<number>()
  const [values,setValues] = useState<FormValues>()
  const [all,setAll] = useState(false)
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  useEffect(()=>{
    if (values == null) return
    let live = true
    setTemplateError('')
    void service.templates().then(ts=>{if(live) setTemplates(ts)},e=>{if(live) setTemplateError(String(e))})
    return ()=>{live=false}
  },[service,index,attempt,!!values])

  function start(i:number) {
    setIndex(i); setAll(false); setError(''); editing(true)
    setValues(i >= 0 ? {...detail.goods[i].form} : detail.manual || {
      ...empty, exportDeclaredValue:'0', isBattery:'0', isAneroidMarkup:'0', isSpecialGoods:'0',declaredCurr:'1',
    })
  }
  function back() {
    setValues(undefined); setIndex(undefined); editing(false); setError('')
  }
  const product = index != null && index >= 0 ? detail.goods[index] : undefined
  async function save() {
    if (!values || saving) return
    try {
      const change = customsChange(values,product,all)
      if (product && all && !window.confirm('同时修改当前账号下 SKU「' + product.sku + '」的所有待审核和待处理订单？')) return
      const next = product ? {...detail, goods:detail.goods.map(g=>g.sku===product.sku && g.subSku===product.subSku
        ? {...g,form:{...values}} : g)} : {...detail,manual:values,manualActive:true}
      if (await submit(change,next)) back()
    } catch(e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const manual = detail.manualActive
  const total = detail.goods.reduce((sum,g)=>({
    price:sum.price+Number(g.form.declaredValue)*Number(g.quantity),weight:sum.weight+Number(g.form.weight)*Number(g.quantity),
  }),{price:0,weight:0})
  if (!values) return <div className="cf-list">
    <div className="cf-bar">
      <b>{manual ? '手动报关' : '自带报关'}</b>
      {!manual && !!detail.goods.length && detail.goods.every(g=>g.form.weight && g.form.declaredValue && Number(g.quantity)>0)
        && <span>合计 {total.price.toFixed(2)} USD · {Number(total.weight.toFixed(3))} g</span>}
      <button disabled={saving} onClick={()=>{
        if (!manual) start(-1)
        else if (window.confirm('确认取消手动报关并恢复各商品自带报关信息？')) {
          void submit({action:'cancel',fields:{}},{...detail,manualActive:false})
        }
      }}>{manual ? '取消手动报关' : '开启手动报关'}</button>
    </div>
    {manual ? <div className="cf-item">
      <b>整包 × {detail.manual?.declaredCurr || '—'}</b>
      <span>{detail.manual ? formSummary(detail.manual,detail.manual.declaredCurr || '1') : '未返回手动报关明细'}</span>
      <button disabled={saving} onClick={()=>start(-1)}>编辑</button>
    </div> : detail.goods.map((g,i)=><div key={i} className="cf-item">
      <b>{g.displaySku || g.sku} × {g.quantity || '—'}</b>
      <span>{formSummary(g.form,g.quantity)}</span>
      <button disabled={!g.sku || saving} onClick={()=>start(i)}>编辑</button>
    </div>)}
    {!manual && !detail.goods.length && <p>暂无自带报关信息</p>}
  </div>
  function field(k:CustomsField) {
    if (!values) return null
    return <label key={k}><span>{customsLabels[k]}</span>
      <input autoComplete="off" value={values[k]} onChange={e=>setValues({...values,[k]:e.target.value})}/>
    </label>
  }
  return <fieldset disabled={saving} className="cf-edit">
    <div className="cf-bar">
      <b>{product ? '自带报关 · '+(product.displaySku || product.sku) : '手动报关 · 整个包裹'}</b>
      <select aria-label="引用报关模板" value="" onChange={e=>{
        const t=templates[Number(e.currentTarget.value)]
        if (t && e.currentTarget.value) setValues({...values,...t.form})
      }}>
        <option value="">引用报关模板（{templates.length}）</option>
        {templates.map((t,i)=><option key={i} value={i}>{t.name}</option>)}
      </select>
      <button onClick={back}>返回</button>
      <button className="solid" onClick={()=>void save()}>{saving ? '保存中…' : '保存报关'}</button>
    </div>
    {templateError && <p role="alert">{templateError} <button onClick={()=>setAttempt(n=>n+1)}>重新加载模板</button></p>}
    {error && <p role="alert">{error}</p>}
    <div className="detail-fields cf-fields">
      {keys.slice(0,10).map(field)}
      {!product && <label><span>申报数量</span><input inputMode="numeric" value={values.declaredCurr || ''}
        onChange={e=>setValues({...values,declaredCurr:e.target.value})}/></label>}
    </div>
    <div className="cf-flags">
      <label>带电类型 <select value={values.isBattery} onChange={e=>setValues({...values,isBattery:e.target.value})}>
        <option value="0">不含电</option><option value="1">内电</option><option value="2">纯电</option>
      </select></label>
      {flagFields.map(([k,label])=><label key={k}>
        <input type="checkbox" checked={values[k]==='1'} onChange={e=>setValues({...values,[k]:e.target.checked?'1':'0'})}/>{label}
      </label>)}
    </div>
    <details><summary>合规信息 · CPSC、欧盟 PID、EUDR</summary>
      <div className="detail-fields cf-fields">{keys.slice(10).map(field)}</div></details>
    {product ? <label className="cf-all"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>
      同时修改本账号下相同 SKU 的所有待审核、待处理订单</label> :
      <p>保存后将使用整包手动报关，停用商品自带报关。{formSummary(values,values.declaredCurr || '1')}</p>}
  </fieldset>
}
