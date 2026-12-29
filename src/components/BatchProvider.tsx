import { useEffect, useRef, useState } from 'react'
import { providerChanges, type PackagePlan, type Provider, type ProviderChange, type ProviderSelection } from '../lib/batchAudit'
import type { Hit } from '../lib/orderDesk'

type Props = {
  plan: PackagePlan
  hits: Hit[]
  title: (key: string) => string
  profileName: (key: string) => string
  busy: boolean
  load: (key: string) => Promise<Provider[]>
  submit: (changes: Map<string, ProviderChange>) => void
  close: () => void
}

function emptySelection(): ProviderSelection {
  return { options: [], selected: '', skip: false }
}

export function BatchProvider({ plan, hits, title, profileName, busy, load, submit, close }: Props) {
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
    if (!busy && changes) submit(changes)
  }
  function toggle(key: string) {
    setSearch('')
    setExpanded(expanded === key ? '' : key)
  }
  return <dialog ref={dialog} className="batch-picking provider-dialog" data-dock-hold aria-label="批量选择物流方式"
    onCancel={e => { e.preventDefault(); if (expanded) toggle(expanded); else if (!busy) close() }}>
    <div className="batch-head">
      <h2>批量选择物流方式</h2><span>待处理 · {accounts.length} 个账号</span>
      <button type="button" disabled={busy} onClick={close} aria-label="关闭">×</button>
    </div>
    <div className="provider-groups">
      <p>请为每个账号单独选择物流方式。取消勾选可跳过该账号。</p>
      {accounts.map(([key, ids]) => {
        const { options, selected, skip, error } = selections.get(key) ?? emptySelection()
        const current = options.find(item => item.id === selected)
        const open = expanded === key
        const matches = open ? options.filter(item => search.trim().toLowerCase().split(/\s+/)
          .every(word => item.name.toLowerCase().includes(word) || item.id.includes(word))) : []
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
                  e.currentTarget.nextElementSibling?.querySelector('button')?.focus()
                }
              }}/>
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
          </div>}
          <details><summary>查看包裹及当前物流</summary>
            {ids.map(id => {
              const row = rows.get(id)
              return <div key={id}><b>{row?.number || id}</b> {row?.orderId} · {row?.country} · {row?.shipping || '未选物流方式'}</div>
            })}
          </details>
        </section>
      })}
    </div>
    <div className="batch-foot">
      <span role="status">{busy ? '正在按账号提交…' : included.length + ' 个账号 · ' + count + ' 个包裹' + (skipped ? ' · 跳过 ' + skipped : '')}</span>
      <button type="button" className="toolbar-button" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="toolbar-button" disabled={!ready} onClick={() => save('0')}>保存</button>
      <button type="button" className="primary-button" disabled={!ready} onClick={() => save('1')}>保存并申请运单号</button>
    </div>
  </dialog>
}
