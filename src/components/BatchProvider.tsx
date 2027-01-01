import { ProviderPicker } from './ProviderPicker'
import { runSeries } from '../lib/dxm/queue'
import { useEffect, useRef, useState } from 'react'
import { isCommitted, providerChanges, type PackagePlan, type Provider, type ProviderChange, type ProviderSelection } from '../lib/batchAudit'
import type { Hit } from '../lib/orderDesk'

type Props = {
  plan: PackagePlan
  hits: Hit[]
  title: (key: string) => string
  profileName: (key: string) => string
  busy: boolean
  changeTracking: (key: string, id: string, authId: string, committed: boolean) => Promise<string | undefined>
  pending: Set<string>
  saveProgress: string
  changed: (key:string,id:string,update:{authId:string;shipping:string;tracking:string})=>void
  load: (key: string) => Promise<Provider[]>
  submit: (changes: Map<string, ProviderChange>) => void
  close: () => void
}

function emptySelection(): ProviderSelection {
  return { options: [], selected: '', skip: false }
}

export function BatchProvider({ plan, hits, title, profileName, busy: saving, load, submit, close, changeTracking, pending, saveProgress, changed }: Props) {
  const reapply = plan.action === 'reapply'
  const [progress, setProgress] = useState('')
  const [logs, setLogs] = useState<{ label: string; error: boolean; message: string }[]>([])
  const [finished, setFinished] = useState(false)
  const running = useRef(false)
  const stop = useRef(false)
  const busy = saving || (!!progress && !finished)
  const dialog = useRef<HTMLDialogElement>(null)
  const [selections, setSelections] = useState(() => new Map<string, ProviderSelection>())
  const [expanded, setExpanded] = useState('')
  function update(key: string, patch: Partial<ProviderSelection>) {
    setSelections(old => new Map(old).set(key, { ...(old.get(key) ?? emptySelection()), ...patch }))
  }
  async function read(key: string) {
    update(key, { options: [], selected: '', error: undefined })
    try {
      const options = await load(key)
      update(key, { options, error: options.length ? undefined : '暂无已启用的物流方式' })
    } catch (error) {
      update(key, { error: (error instanceof Error ? error.message : String(error)) || '获取物流方式失败' })
    }
  }
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    // Use a fresh list for each dialog, without reloading on parent renders.
    const start = window.setTimeout(() => plan.groups.forEach((_, key) => void read(key)), 0)
    return () => { window.clearTimeout(start); el.close() }
  }, [plan])
  const accounts = [...plan.groups]
  const included = accounts.filter(([key]) => !selections.get(key)?.skip)
  const count = included.reduce((n, [, ids]) => n + ids.length, 0)
  const skipped = plan.count + plan.skipped - count
  const ready = !busy && !!providerChanges(plan, selections, '0')
  function save(mode: '0' | '1') {
    const changes = providerChanges(plan, selections, mode)
    if (!busy && !running.current && changes) {
      if (reapply) void replaceTracking(changes)
      else submit(changes)
    }
  }
  async function replaceTracking(changes: Map<string, ProviderChange>) {
    running.current = true
    pending.add('replace-tracking')
    setExpanded('')
    let completed = 0, successes = 0
    try {
      const groups = new Map([...changes.keys()].map(key => [key, plan.groups.get(key)!]))
      const active = new Map<string, string>()
      const status = () => setProgress('成功 '+successes+' · 失败或未确认 '+(completed-successes)+' · 剩余 '+(count-completed) +
        (active.size ? ' · 正在变更 ' + [...active.values()].join('、') : ''))
      await runSeries(groups, async (key, id) => {
        const { authId } = changes.get(key)!
        const row = hits.find(hit => hit.key === key && hit.row.packageId === id)?.row
        const label = title(key) + ' · ' + (row?.number || id)
        active.set(key, label)
        status()
        try {
          if (!row) throw Error('包裹已变化，请刷新')
          const track = await changeTracking(key, id, authId, isCommitted(row.commitStatus,row.submitted))
          if(!track) throw Error('未确认新单号，请核对')
          const shipping=selections.get(key)?.options.find(p=>p.id===authId)?.name || ''
          changed(key,id,{authId,shipping,tracking:track})
          successes++
          setLogs(old => [{ label, error: false, message: '新单号 ' + track }, ...old])
        } catch (e) {
          setLogs(old => [{ label, error: true, message: e instanceof Error ? e.message : String(e) }, ...old])
        }
        active.delete(key)
        completed++
        status()
      }, () => stop.current)
    } finally {
      pending.delete('replace-tracking')
      setProgress('成功 ' + successes + ' · 失败或未确认 ' + (completed - successes) + ' · 未执行 ' + (count - completed))
      setFinished(true)
      running.current = false
    }
  }
  function dismiss() {
    if (busy || running.current) return
    close()

  }
  const heading = reapply ? '批量变更物流单号' : '批量选择物流方式'
  function toggle(key: string) {
    setExpanded(expanded === key ? '' : key)
  }
  return <dialog ref={dialog} className="batch-picking provider-dialog" data-dock-hold aria-label={heading}
    onCancel={e => { e.preventDefault(); if (expanded) toggle(expanded); else dismiss() }}>
    <div className="batch-head">
      <h2>{heading}</h2><span>{accounts.length} 个账号</span>
      <button type="button" disabled={busy} onClick={dismiss} aria-label="关闭">×</button>
    </div>
    {progress ? <div className="provider-groups tracking-log">
      <strong role="status">{progress}</strong>
      {logs.map((item, i) => <div key={logs.length-i} data-error={item.error}><b>{item.label}</b> {item.message}</div>)}
    </div> : <div className="provider-groups">
      {reapply && <p className="tracking-note">逐单申请新单号。未提交的包裹只申请，已提交的包裹会重新提交。失败后不会自动重试。</p>}
      <p>请为每个账号单独选择物流方式。取消勾选可跳过该账号。</p>
      {accounts.map(([key, ids]) => {
        const { options, selected, skip, error } = selections.get(key) ?? emptySelection()
        const current = options.find(item => item.id === selected)
        const open = expanded === key
        const account = title(key)
        const profile = profileName(key)
        const rows = new Map(hits.filter(hit => hit.key === key).map(hit => [hit.row.packageId, hit.row]))
        function choose(id: string) {
          update(key, { selected: id })
          toggle(key)
        }
        return <section key={key} className="provider-group" data-skipped={skip || undefined}>
          <div className="provider-row">
            <label>
              <input type="checkbox" checked={!skip} disabled={busy} onChange={() => {
                if (open) toggle(key)
                update(key, { skip: !skip })
              }}/>
              <span><strong>{account}</strong><small>{profile !== account && profile + ' · '}{ids.length} 个包裹</small></span>
            </label>
            {error ? <div className="provider-error" role="alert">{error}
              <button type="button" disabled={busy || skip} onClick={() => void read(key)}>重试</button>
            </div> : <button type="button" className="provider-toggle" aria-expanded={open} disabled={busy || skip || !options.length}
              aria-label={account + ' 物流方式 ' + (current?.name || '未选择')} onClick={() => toggle(key)}>
              <span>{current?.name ?? (options.length ? '请选择物流方式' : '正在获取物流方式…')}</span>
              <small>{current ? 'ID ' + current.id : options.length ? options.length + ' 个渠道' : ''} {open ? '▴' : '▾'}</small>
            </button>}
          </div>
          {open && <ProviderPicker account={account} options={options} selected={selected} busy={busy} choose={choose}/>}
          <details><summary>查看包裹及当前物流</summary>
            {ids.map(id => {
              const row = rows.get(id)
              return <div key={id}><b>{row?.number || id}</b> {row?.orderId} · {row?.country} · {row?.shipping || '未选物流方式'}</div>
            })}
          </details>
        </section>
      })}
    </div>}
    {progress ? <div className="batch-foot"><span role="status">{finished ? '请核对变更结果' : '逐单处理中'}</span>
      {finished ? <button className="primary-button" onClick={dismiss}>完成</button> :
        <button className="toolbar-button" onClick={e => { stop.current = true; e.currentTarget.disabled = true }}>已开始的包裹完成后停止</button>}
    </div> : <div className="batch-foot">
      <span role="status">{busy ? saveProgress || '正在按账号提交…' : included.length + ' 个账号 · ' + count + ' 个包裹' + (skipped ? ' · 跳过 ' + skipped : '')}</span>
      <button type="button" className="toolbar-button" disabled={busy} onClick={dismiss}>取消</button>
      {reapply ? <button type="button" className="primary-button" disabled={!ready} onClick={() => save('1')}>确认变更 {count} 单</button> : <>
      <button type="button" className="toolbar-button" disabled={!ready} onClick={() => save('0')}>保存</button>
      <button type="button" className="primary-button" disabled={!ready} onClick={() => save('1')}>保存并申请运单号</button></>}
    </div>}
  </dialog>
}
