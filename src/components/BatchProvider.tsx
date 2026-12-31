import { runSeries } from '../lib/dxm/queue'
import { useEffect, useRef, useState } from 'react'
import { providerChanges, type PackagePlan, type Provider, type ProviderChange, type ProviderSelection } from '../lib/batchAudit'
import type { Hit } from '../lib/orderDesk'

type Props = {
  plan: PackagePlan
  hits: Hit[]
  title: (key: string) => string
  profileName: (key: string) => string
  busy: boolean
  changeTracking: (key: string, id: string, authId: string, committed: boolean) => Promise<string | undefined>
  pending: Set<string>
  refresh: () => void
  load: (key: string) => Promise<Provider[]>
  submit: (changes: Map<string, ProviderChange>) => void
  close: () => void
}

function emptySelection(): ProviderSelection {
  return { options: [], selected: '', skip: false }
}

export function BatchProvider({ plan, hits, title, profileName, busy: saving, load, submit, close, changeTracking, pending, refresh }: Props) {
  const reapply = plan.action === 'reapply'
  const [agent, setAgent] = useState('')
  const [progress, setProgress] = useState('')
  const [logs, setLogs] = useState<{ label: string; error: boolean; message: string }[]>([])
  const [finished, setFinished] = useState(false)
  const running = useRef(false)
  const stop = useRef(false)
  const busy = saving || (!!progress && !finished)
  const dialog = useRef<HTMLDialogElement>(null)
  const [selections, setSelections] = useState(() => new Map<string, ProviderSelection>())
  const [expanded, setExpanded] = useState('')
  const [search, setSearch] = useState('')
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
      const status = () => setProgress('已处理 ' + completed + '/' + count +
        (active.size ? ' · 正在变更 ' + [...active.values()].join('、') : ''))
      await runSeries(groups, async (key, id) => {
        const { authId } = changes.get(key)!
        const row = hits.find(hit => hit.key === key && hit.row.packageId === id)?.row
        const label = title(key) + ' · ' + (row?.number || id)
        active.set(key, label)
        status()
        try {
          if (!row) throw Error('包裹已变化，请刷新')
          const track = await changeTracking(key, id, authId, row.commitStatus === 'success')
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
    if (finished) refresh()
  }
  const heading = reapply ? '批量变更物流单号' : '批量选择物流方式'
  function toggle(key: string) {
    setSearch(''); setAgent('')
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
      {reapply && <p className="tracking-note">各账号并行，账号内逐单申请新单号，覆盖原单号并提交。失败后不会自动重试。</p>}
      <p>请为每个账号单独选择物流方式。取消勾选可跳过该账号。</p>
      {accounts.map(([key, ids]) => {
        const { options, selected, skip, error } = selections.get(key) ?? emptySelection()
        const current = options.find(item => item.id === selected)
        const open = expanded === key
        const agents = [...new Set(options.map(item => item.agent || '其他'))]
        const currentAgent = agent || current?.agent || agents[0]
        const matches = open ? options.filter(item => (search.trim() || (item.agent || '其他') === currentAgent) && search.trim().toLowerCase().split(/\s+/)
          .every(word => ((item.agent || '') + ' ' + item.name).toLowerCase().includes(word) || item.id.includes(word))) : []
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
          {open && <div className="provider-picker">
            <input autoFocus type="search" disabled={busy} aria-label={'搜索' + account + '的物流方式'} placeholder="搜索物流名称或授权 ID"
              value={search} onChange={e => setSearch(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && matches.length === 1) choose(matches[0].id)
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.provider-list button')?.focus()
                }
              }}/>
            <div className="provider-columns">
            {!search.trim() && <div className="agent-list">
              {agents.map(name => <button type="button" key={name} aria-pressed={currentAgent === name}
                onMouseEnter={() => setAgent(name)} onClick={() => setAgent(name)} onFocus={() => setAgent(name)}>{name}<span>▸</span></button>)}
            </div>}
            <div className="provider-list">
              {!matches.length && <p>没有匹配的物流方式</p>}
              {matches.map(item => <button key={item.id} type="button" aria-pressed={selected === item.id}
                disabled={busy} onClick={() => choose(item.id)}
                onKeyDown={e => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                  e.preventDefault()
                  const target = e.key === 'ArrowUp' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling
                  if (target instanceof HTMLButtonElement) target.focus()
                  else if (e.key === 'ArrowUp') e.currentTarget.closest('.provider-picker')?.querySelector('input')?.focus()
                }}>
                <span>{selected === item.id && '✓ '}{item.name}</span><small>{item.id}</small>
              </button>)}
            </div>
            </div>
          </div>}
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
      {finished ? <button className="primary-button" onClick={dismiss}>完成并刷新</button> :
        <button className="toolbar-button" onClick={e => { stop.current = true; e.currentTarget.disabled = true }}>已开始的包裹完成后停止</button>}
    </div> : <div className="batch-foot">
      <span role="status">{busy ? '正在按账号提交…' : included.length + ' 个账号 · ' + count + ' 个包裹' + (skipped ? ' · 跳过 ' + skipped : '')}</span>
      <button type="button" className="toolbar-button" disabled={busy} onClick={dismiss}>取消</button>
      {reapply ? <button type="button" className="primary-button" disabled={!ready} onClick={() => save('1')}>确认变更并提交 {count} 单</button> : <>
      <button type="button" className="toolbar-button" disabled={!ready} onClick={() => save('0')}>保存</button>
      <button type="button" className="primary-button" disabled={!ready} onClick={() => save('1')}>保存并申请运单号</button></>}
    </div>}
  </dialog>
}
