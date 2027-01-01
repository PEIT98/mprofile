import { useRef, useState } from 'react'
import type { Provider } from '../lib/batchAudit'
import type { PackageService } from '../lib/queryOrders'
import { logisticsAction, type Detail } from '../lib/orderDetail'
import type { Row } from '../lib/orderSearch'
import { ProviderPicker } from './ProviderPicker'

type Props = {
  account:string; service:PackageService; row:Row; detail:Detail
  blocked:boolean; saving:boolean; setSaving:(busy:boolean)=>void
  updated:(provider:Provider,tracking?:string)=>void
}

export function DetailLogistics({account,service,row,detail:d,blocked,saving,setSaving,updated}:Props) {
  const [options,setOptions]=useState<Provider[]>([])
  const [selected,select]=useState('')
  const [open,setOpen]=useState(false)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [success,setSuccess]=useState('')
  const pending=useRef(false)
  const current=options.find(item=>item.id===selected)
  const action=logisticsAction(row,d)
  const saveOnly=action.kind==='save'
  const button=saveOnly ? '保存' : action.committed ? '变更并提交' : '变更并申请单号'
  const hint=saveOnly ? '只保存当前包裹的物流方式，不申请单号。' : action.committed ?
    '已提交 · 申请新单号后重新提交。' : '未提交 · 只申请新单号，不提交。'
  const logistics=[
    ['买家指定',d.buyerSelectProvider],['物流服务商',d.agent],['物流方式',d.agentProviderName || d.provider || row.shipping],
    ['跟踪单号',d.trackingNumber || row.tracking],['新跟踪单号',d.newTrackingNumber],['物流商单号',d.agentTrackNum],
    ['申请状态',({success:'申请成功',fail:'申请失败',applying:'申请中'} as Record<string,string>)[d.applyTrackNumStatus] || d.applyTrackNumStatus],
    ['预估运费',d.logisticFee || d.logisticFeeErr],
  ]
  async function toggle() {
    if (loading || pending.current) return
    if (open) {setOpen(false);return}
    setError('');setSuccess('')
    if (!options.length) {
      setLoading(true)
      try {
        const list=await service.providers()
        if (!list.length) throw Error('当前账号暂无已启用的物流方式')
        setOptions(list)
      } catch(e) {setError(e instanceof Error ? e.message : String(e));return}
      finally {setLoading(false)}
    }
    setOpen(true)
  }
  async function save() {
    if (!current || pending.current || blocked || open) return
    pending.current=true
    setSaving(true);setError('');setSuccess('')
    try {
      const tracking=await service.logistics(action,current.id)
      updated(current,tracking)
      setSuccess(action.kind==='save' ? '已保存物流方式' :
        (action.committed ? '已申请并提交新单号 ' : '已申请新单号，未提交 ') + tracking)
      select('')
    } catch(e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {pending.current=false;setSaving(false)}
  }
  return <>
    <dl className="detail-logistics">{logistics.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v || '—'}</dd></div>)}</dl>
    <div className="detail-provider">
      <div className="detail-provider-row">
        <button type="button" className="provider-toggle" aria-expanded={open} disabled={loading || saving} onClick={toggle}>
          <span>{loading ? '正在获取物流方式…' : current?.name || '选择物流方式'}</span>
          <small>{current && 'ID '+current.id} {open ? '▴' : '▾'}</small>
        </button>
        <button type="button" className="solid" onClick={save} disabled={blocked || open || !current || saving}>
          {saving ? '处理中…' : button}
        </button>
      </div>
      {open && <ProviderPicker account={account} options={options} selected={selected} busy={saving}
        choose={id=>{select(id);setOpen(false);setError('')}}/>}
      {error ? <p role="alert">{error}</p> : <p role="status" data-success={!!success}>{success || hint}</p>}
    </div>
  </>
}
