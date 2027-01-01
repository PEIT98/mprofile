import { DetailLogistics } from './DetailLogistics'
import type { LogisticsUpdate } from '../lib/orderDetail'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { profileKey } from '../lib/profileOrder'
import { orderTotal, type Row } from '../lib/orderSearch'
import { packageService, saveContactBatch } from '../lib/queryOrders'
import { applyContactResult, contactBatches, contactLabels, runContactJobs, type Entry, type Field, type ContactWrite } from '../lib/batchContacts'
import { detailLines, detailContact, formSummary, type Detail, type CustomsChange } from '../lib/orderDetail'
import { DetailCustoms } from './DetailCustoms'
import { ProductImage } from './OrderTools'

type Props = {
  profile:ProfileWithStatus; row:Row; account:string; acquire:(key:string)=>Promise<()=>void>
  countries:{code:string; label:string}[]; applied:(key:string,items:ContactWrite[])=>void
  product:(index:number)=>ReactNode; picker:ReactNode; noteError:string; notesSaving:boolean
  logisticsSaved:(key:string,packageId:string,update:LogisticsUpdate)=>void
  close:()=>void
}
const tabs = ['收货地址','报关信息','物流信息']
const steps = ['已审核','已处理','已申请单号','已打面单','已发货']
const fields: Field[] = ['contactPerson','phoneNumber','mobile','country','province','city','district','apartmentNumber','zip',
  'detailAddress','address2','companyName','taxNumber','email','shortAddress']
const message = (error:unknown)=>error instanceof Error ? error.message : String(error)

export function OrderDetail({row,profile,account,acquire,countries,applied,product,picker,noteError,notesSaving,logisticsSaved,close}:Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const key = profileKey(profile)
  const [service] = useState(()=>packageService(profile,row.packageId,acquire))
  const [tab,setTab] = useState(0)
  const [detail,setDetail] = useState<Detail>()
  const [attempt,retry] = useState(0)
  const [loadError,setLoadError] = useState('')
  const [address,setAddress] = useState<Entry>()
  const current = useRef<Entry | undefined>(undefined)
  const [saving,setSaving] = useState(false)
  const [logisticsSaving,setLogisticsSaving] = useState(false)
  const [cfSaving,setCfSaving] = useState(false)
  const [cfError,setCfError] = useState('')
  const cfPending = useRef(false)
  const [editing,setEditing] = useState(false)
  const [closing,setClosing] = useState(false)
  const changed = useRef(false)
  const pending = useRef(false)
  const queued = useRef<Entry['contact'] | undefined>(undefined)
  const addressFailed=useRef(false)
  const [addressError,setAddressError] = useState('')
  const [notice,setNotice] = useState('')

  useLayoutEffect(()=>{
    const el=modal.current!
    el.showModal()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    let live=true
    setLoadError('')
    void service.load().then(d=>{
      if (!live) return
      if ((d.shopId && row.shopId && d.shopId!==row.shopId) ||
          (row.hasParent && row.number && d.packageNumber && row.number!==d.packageNumber)) {
        throw Error('订单信息已变化，请重新查询')
      }
      setDetail(d)
      current.current = detailContact(key,row,d)
      setAddress(current.current)
    }).catch(e=>{ if (live) setLoadError(message(e)) })
    return ()=>{live=false}
  },[service,attempt])

  function change(field:Field,value:string) {
    const old = current.current
    if (!old || old.issue) return
    changed.current=true
    current.current={...old,contact:{...old.contact,[field]:value},saved:false}
    setAddress(current.current)
    setNotice('')
  }

  // Only queue snapshots taken on blur. While a request is in flight, preserve
  // unblurred edits and advance only fields acknowledged by each endpoint.
  async function flush(retry=false) {
    const entry=current.current
    if (!entry || entry.issue || (!changed.current && !retry)) return
    changed.current=false
    queued.current=entry.contact
    if (pending.current) return
    pending.current=true
    addressFailed.current=false
    setSaving(true); setAddressError('')
    try {
      while (queued.current && current.current) {
        const snapshot:Entry={...current.current,contact:queued.current,saved:false,error:''}
        queued.current=undefined
        const plan=contactBatches([snapshot])
        if (plan.invalid) throw Error(plan.invalid)
        if (!plan.count) continue
        let acknowledged=snapshot
        await runContactJobs(plan.jobs,(_key,route,items)=>service.using(()=>saveContactBatch(profile,route,items)),
          (job,results)=>{
            const {next,updates}=applyContactResult([acknowledged],job,results)
            acknowledged=next[0]
            if (updates.length) {
              current.current={...current.current!,original:acknowledged.original}
              setAddress(current.current)
              applied(key,updates)
            }
          },()=>false)
        if (acknowledged.error) throw Error(acknowledged.error)
        setNotice('收货地址已保存')
      }
    } catch(e) {
      queued.current=undefined
      addressFailed.current=true
      setAddressError(message(e)); setClosing(false); setNotice('')
    } finally { pending.current=false; setSaving(false) }
  }
  async function saveCustoms(change:CustomsChange,next:Detail) {
    if (cfPending.current) return false
    cfPending.current=true
    setCfSaving(true); setCfError(''); setNotice('')
    try {
      await service.save(change)
      setDetail(next)
      setNotice(change.action==='cancel' ? '已恢复自带报关' : '报关信息已保存')
      return true
    } catch(e) { setCfError(message(e)); setClosing(false); return false }
    finally { cfPending.current=false; setCfSaving(false) }
  }

  function requestClose() {
    if (logisticsSaving) return
    const el=document.activeElement
    if (el instanceof HTMLElement && modal.current?.contains(el)) el.blur()
    if (editing && !cfPending.current && !window.confirm('放弃未保存的报关修改并关闭？')) return
    if (addressFailed.current && !window.confirm('收货地址未保存，放弃未保存的修改并关闭？')) return
    setClosing(true)
  }
  useEffect(()=>{
    if (closing && !saving && !cfSaving && !notesSaving && !pending.current && !cfPending.current) close()
  },[closing,saving,cfSaving,notesSaving,close])

  const rows = detailLines(row,detail?.goods || []).map(({index,order,good})=>{
    const g=detail?.goods[good]
    const content=index>=0 ? product(index) : g && <section className="product-strip">
      <ProductImage src={g.image} original={g.original}/><div className="product-info">
        <h3>{g.name}</h3><b>{g.unit} {g.price} × {g.quantity}</b> · {g.displaySku || g.sku}<p>{g.attrs.join(' · ')}</p>
      </div></section>
    const p=row.products[index]
    const source=row.childCount && p ? (p.child ? '子单' : '主单') + (p.subNumber ? ' · '+p.subNumber : '') : ''
    return {order,goods:g,content,source}
  })
  const d=detail
  return <dialog ref={modal} className="order-detail" data-dock-hold aria-label="包裹详情"
    onCancel={e=>{e.preventDefault();requestClose()}}>
    <div className="detail-title"><b>包裹 {d?.packageNumber || row.number || row.packageId}</b>
      <span>订单详情</span><span>{d?.platform || row.shop}</span><strong>{account}</strong></div>
    <div className="detail-scroll" inert={closing}>
      {loadError && <p role="alert">{loadError} <button onClick={()=>retry(n=>n+1)}>重试</button></p>}
      {!d && !loadError && <p role="status">正在读取包裹详情…</p>}
      {d && address && <>
        <div className="detail-meta">{[
          ['卖家',d.shop || row.shop],['买家',d.buyerAccount],['买家姓名',d.buyerName],
          ['邮箱',address.original.email],['包裹总额',orderTotal(d.orderAmount ? d : row)]
        ].map(([title,value])=><div key={title}><small>{title}</small><b>{value || '—'}</b></div>)}</div>
        <ol className="detail-steps">{steps.map((s,i)=><li key={s} data-done={d.progress[i]}>{s}</li>)}</ol>
        <div className="detail-panel">
          <div className="detail-tabs" role="group" aria-label="包裹信息">
            {tabs.map((t,i)=><button key={t} disabled={logisticsSaving} aria-pressed={tab===i} onClick={()=>{setTab(i); setNotice('')}}>{t}</button>)}
          </div>
          <div className="detail-pane">
            <fieldset hidden={tab!==0} disabled={!!address.issue || closing}>
              {address.issue && <p role="alert">{address.issue}</p>}
              <div className="detail-fields">
                {fields.map(k=><label key={k} className={k==='detailAddress'||k==='address2'?'wide':''}>
                  <span>{contactLabels[k]}</span>
                  {k==='country' ? <select value={address.contact.country} onBlur={()=>void flush()} onChange={e=>change(k,e.target.value)}>
                    {!countries.some(c=>c.code===address.contact.country) && <option value={address.contact.country}>{address.contact.country || '请选择'}</option>}
                    {countries.map(c=><option value={c.code} key={c.code}>{c.label} · {c.code}</option>)}
                  </select> : <input autoComplete="off" value={address.contact[k]} onBlur={()=>void flush()} onChange={e=>change(k,e.target.value)}/>}
                </label>)}
              </div>
            </fieldset>
            <div hidden={tab!==1}>
              <DetailCustoms service={service} detail={d} saving={cfSaving} editing={setEditing} submit={saveCustoms}/>
              {cfError && <p role="alert">{cfError}</p>}
            </div>
            {tab===2 && <DetailLogistics service={service} row={row} account={account} detail={d}
              blocked={saving || cfSaving || !!addressError || closing} saving={logisticsSaving}
              setSaving={value=>{setLogisticsSaving(value);setNotice('')}}
              updated={(provider,tracking)=>{
                setDetail({...d,agentProviderName:provider.name,agent:provider.agent || '',logisticFee:'',logisticFeeErr:'',
                  ...(tracking ? {trackingNumber:tracking,newTrackingNumber:tracking,agentTrackNum:'',applyTrackNumStatus:'success',
                    progress:d.progress.map((done,i)=>i===2 || done)} : {})})
                logisticsSaved(key,row.packageId,{shipping:provider.name,authId:provider.id,...(tracking ? {tracking} : {})})
              }}/> }
          </div>
        </div>
        {addressError && <p role="alert">{addressError} <button onClick={()=>void flush(true)}>重试保存</button>
          <button onClick={()=>{
            const old=current.current!
            current.current={...old,contact:old.original}
            addressFailed.current=false
            setAddress(current.current);setAddressError('')
          }}>撤销未保存修改</button></p>}
      </>}
      <div className="detail-lower">
        <div className="detail-goods"><div className="detail-heading"><span>订单产品 · 产品备注</span><span>报关信息</span></div>
          {rows.map(({content,goods,order,source},i)=><div className="detail-product" key={i}>
            <div><b className="detail-order">{order}</b>{source && <small className="detail-source">{source}</small>}{content}</div>
            <div>{goods ? formSummary(goods.form,goods.quantity) : '—'}</div>
          </div>)}
          {!rows.length && <p>暂无订单产品</p>}
        </div>
        <div className="detail-picking"><div className="detail-heading">配货员备注</div>{picker}</div>
      </div>
      {noteError && <p role="alert">{noteError}</p>}
    </div>
    <div className="detail-footer">
      <span role="status">{saving || cfSaving || notesSaving ? '正在保存…' : notice}</span>
      <button className="solid" disabled={closing || logisticsSaving} onClick={requestClose}>{closing ? '正在关闭…' : '关闭'}</button>
    </div>
  </dialog>
}
