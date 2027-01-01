import { forAccounts } from '../lib/dxm/queue'
import { useEffect, useRef, useState } from 'react'
import type { Hit } from '../lib/orderDesk'
import { pickingChanges, pickingEdits, type PickingEdit, type PickingWrite, type PickingResult } from '../lib/batchPicking'
import { ColorPicker } from './OrderTools'

type Props = {
  hits: Hit[]
  title: (key: string) => string
  submit: (key: string, items: PickingWrite[]) => Promise<PickingResult[]>
  applied: (key: string, items: PickingWrite[]) => void
  close: (saved: number) => void
}

export function BatchPicking({ hits, title, submit, applied, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const sending = useRef(false)
  const [edits, setEdits] = useState(() => pickingEdits(hits))
  const [progress,setProgress]=useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const saved = edits.filter(e => e.saved).length
  const blocked = edits.filter(e => e.issue).length
  const failed = edits.filter(e => e.error).length
  function change(patch: Partial<Pick<PickingEdit, 'color' | 'text'>>, target?: number) {
    if (sending.current) return
    setConfirmClear(false); setError('')
    setEdits(old => old.map((e, i) => e.issue || e.saved || (target != null && target !== i)
      ? e : { ...e, ...patch, error: '' }))
  }
  function cancel() {
    if (!sending.current) close(saved)
  }
  let changes: ReturnType<typeof pickingChanges> | undefined
  let invalid = ''
  try { changes = pickingChanges(edits) }
  catch (e) { invalid = String(e instanceof Error ? e.message : e) }
  async function save() {
    if (sending.current || !changes?.count) return
    if (changes.clears && !confirmClear) { setConfirmClear(true); return }
    sending.current = true
    setBusy(true); setError(''); setConfirmClear(false)
    const results = new Map<string, PickingResult>()
    const totalItems=changes.count
    function update(){
      const success=[...results.values()].filter(r=>r.saved).length
      setProgress('成功 '+success+' · 未成功 '+(results.size-success)+' · 剩余 '+(totalItems-results.size))
    }
    update()
    await forAccounts(changes.groups, async (key, group) => {
      for(let i=0;i<group.length;i+=30){
        const items=group.slice(i,i+30)
        try {
          const reply = await submit(key, items)
          const byId = new Map(reply.map(r => [r.id, r]))
          const success: PickingWrite[] = []
          for (const item of items) {
            const r = byId.get(item.packageId)
            if (r?.saved === true) success.push(item)
            results.set(key + '/' + item.packageId, r ?? {
              id: item.packageId, saved: false, message: '未收到该包裹的确认，请重新查询核对',
            })
          }
          if (success.length) applied(key, success)
        } catch (e) {
          for (const { packageId: id } of items) results.set(key + '/' + id, {
            id, saved: false, message: e instanceof Error ? e.message : String(e),
          })
        }
        update()
      }
    })
    const next = edits.map(e => {
      const r = results.get(e.key + '/' + e.row.packageId)
      if (!r) return e
      return { ...e, saved: r.saved === true, error: r.saved === true ? '' : r.message || '请重新查询核对' }
    })
    const total = next.filter(e => e.saved).length
    sending.current = false
    setBusy(false); setEdits(next)
    if (total - saved !== changes.count) {
      setError('有包裹未确认保存，请核对下方提示')
    } else if (!blocked) close(total)
  }

  return <dialog className="batch-picking" ref={dialog} aria-labelledby="batch-title" data-dock-hold
    onCancel={e => { e.preventDefault(); cancel() }}>
    <div className="batch-head">
      <h2 id="batch-title">批量拣货说明</h2>
      <span>{edits.length} 个包裹 · {new Set(edits.map(e => e.key)).size} 个账号</span>
      <button disabled={busy} onClick={cancel} aria-label="关闭">×</button>
    </div>
    <div className="batch-scroll">
      <table>
        <colgroup><col style={{width:'16%'}}/><col style={{width:'32%'}}/><col/><col style={{width:118}}/><col style={{width:96}}/></colgroup>
        <thead><tr><th>包裹号</th><th>产品信息</th>
          <th>内容 <button disabled={busy || saved + blocked === edits.length} onClick={() => change({text:''})}>清空所有</button></th>
          <th>颜色</th><th>操作</th></tr></thead>
        <tbody>{edits.map(({ key, row, text, color, saved: done, error: reason, issue }, i) => {
          const label = row.number || row.orderId || row.packageId
          const locked = busy || !!issue || done
          return <tr key={i} data-error={!!reason || undefined}>
            <td><b>{label}</b><small>{title(key)}</small></td>
            <td>{row.products.map((p,j) => <div className="batch-product" key={j}>
              {/^https:\/\//i.test(p.image) ? <img src={p.image} loading="lazy" referrerPolicy="no-referrer" alt="商品图"/> : <span className="no-photo">无图</span>}
              <div><b title={p.name}>{p.sku || p.name || '商品'}</b> × {p.quantity || '—'}
                <div>{[p.unit, p.price].filter(Boolean).join(' ')}</div>
                {p.attrs.length > 0 && <small>{p.attrs.join(' · ')}</small>}</div>
            </div>)}{!row.products.length && '暂无商品明细'}</td>
            <td><textarea rows={3} disabled={locked} aria-label={label + ' 拣货说明'} placeholder="拣货说明"
              style={{borderLeftColor:'#' + color}} value={text} onChange={e => change({text:e.target.value}, i)}/>
              {(issue || reason) && <p role="alert">{issue || reason}</p>}</td>
            <td><fieldset disabled={locked}><ColorPicker value={color} choose={v => change({color:v}, i)}/></fieldset></td>
            <td>{done ? <b className="batch-done">已保存</b> : issue ? '仅查看' :
              <button disabled={locked} title="将本行说明和颜色填入所有可编辑的包裹"
                onClick={() => change({text, color})}>批量填充</button>}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
    <div className="batch-foot">
      <div role="status">
        {busy ? progress : confirmClear ? '将清空 ' + changes?.clears + ' 个包裹的拣货说明，保留商品备注。' :
          <>{saved > 0 && '已保存 ' + saved + ' · '}{blocked > 0 && '仅查看 ' + blocked + ' · '}
          {failed > 0 && '未成功 ' + failed + ' · '}待保存 {changes?.count ?? 0} 个包裹</>}
        {(invalid || error) && <p role="alert">{invalid || error}</p>}
      </div>
      <button className="primary-button" disabled={busy || !changes?.count} onClick={() => void save()}>
        {busy ? '保存中…' : confirmClear ? '确认清空并保存' : failed ? '重新提交未保存项' : '确定'}
      </button>
      <button className="toolbar-button" disabled={busy} onClick={cancel}>{saved ? '关闭' : '取消'}</button>
    </div>
  </dialog>
}
