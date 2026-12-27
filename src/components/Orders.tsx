import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { displayNameFor, type Organization } from '../lib/organization'
import { profileKey } from '../lib/profileOrder'
import { openDianxiaomi } from '../lib/tauri'
import { fields, modes, prepare, orderTotal, orderStateLabel, showOrderActions, markShipped, type Search, type Row, type Page } from '../lib/orderSearch'
import { PackageActions } from './PrintLabel'
import { ColorPicker, ProductImage, ProfileButton } from './OrderTools'
import { changeTags, pickingQueue, encodePicking, parseInput, readPicking, tagsFor, type Tag } from '../lib/picking'
import { queryOrders, savePicking } from '../lib/queryOrders'

type Props = {
  profiles: ProfileWithStatus[]
  org: Organization
  acquire: (key: string) => Promise<() => void>
  goHome: () => void
}
type Result = { key: string; query: Search; page: number; busy: boolean; error?: string; data?: Page; selected?: ReadonlySet<number> }
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)

export function ParcelIcon() {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <path d="M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5V14"/>
  </svg>
}

type CardProps = {
  row: Row; profile: ProfileWithStatus; acquire: Props['acquire']; pending: Set<string>
  index: number; selected: boolean
  onSelect: (key: string, index: number, checked: boolean) => void
  onShipped: (key: string, packageId: string) => void
}
const OrderCard = memo(function OrderCard({ row, profile, acquire, pending, index, selected, onSelect, onShipped }: CardProps) {
  const [draft, setDraft] = useState(() => readPicking(row))
  const saved = useRef(draft)
  const live = useRef(draft)
  const sent = useRef(draft)
  const [inputs, setInputs] = useState<Record<number, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const identity = profileKey(profile) + '/' + row.packageId
  const dirty = draft !== saved.current || Object.values(inputs).some(v => v.trim())
  useEffect(() => {
    if (dirty || saving) pending.add(identity)
    return () => { pending.delete(identity) }
  }, [identity, dirty, saving, pending])
  const [enqueue] = useState(() => pickingQueue<typeof draft>(async next => {
    const content = encodePicking(next, row.products)
    const previous = encodePicking(saved.current, row.products)
    if (content !== previous || (content && next.color !== saved.current.color)) {
      const release = await acquire(profileKey(profile))
      try { await savePicking(profile, row.packageId, content, next.color) }
      finally { release() }
    }
    saved.current = next
    if (sent.current === next) {
      setSaving(false)
      setDone(live.current === next && !!(content || previous))
    }
  }, e => {
    sent.current = saved.current
    setError(errorText(e)); setSaving(false); setDone(false)
  }))
  function flush(next = live.current) {
    if (next.issue || next === sent.current) return
    sent.current = next
    setError(''); setSaving(true); setDone(false)
    void enqueue(next)
  }
  function edit(next: typeof draft, commit = false) {
    live.current = next
    setError(''); setDone(false); setDraft(next)
    if (commit) flush(next)
  }
  function reset() {
    edit(saved.current); setInputs({})
  }
  function add(i: number) {
    const text = inputs[i]?.trim()
    if (!text) return
    const product = row.products[i]
    const current = live.current
    edit(changeTags(current, product, [...tagsFor(current, product), parseInput(text)]), true)
    setInputs(values => ({ ...values, [i]: '' }))
  }
  const state = orderStateLabel(row)
  const original = row.comments.find(c => c.picking && c.packageId === row.packageId)
  return <article className="order-card compact-order" data-selected={selected || undefined} data-pending={dirty || saving || undefined} onKeyDown={e => {
    if (e.key === 'Enter' && e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault()
      if (e.target instanceof HTMLInputElement && e.target.classList.contains('tag-add')) e.target.blur()
      else flush() }
  }}>
    <header>
      <div className="order-summary">
        <input type="checkbox" aria-label={'选择订单 ' + (row.orderId || row.number || index + 1)}
          checked={selected} onChange={e => onSelect(profileKey(profile), index, e.currentTarget.checked)}/>
        <strong>{row.orderId || '无订单号'}</strong>
        <span className="order-total"><small>总价</small> {orderTotal(row)}</span>
        <span className="order-state" data-state={row.state} data-voided={row.voided}>{state}</span>
        {row.childCount > 0 && <span className="merge-badge">合并 · {row.childCount} 个子单</span>}
        {row.number && <span className="package-id">包裹 {row.number}</span>}
      </div>
      <div className="shipping-line">
        <b>{row.country || '国家未知'}</b>
        <span>{row.shipping || '未选物流方式'}</span>
        <span className="tracking" title="物流单号">{row.tracking || '暂无物流单号'}</span>
        <span className="store-name">{row.shop || '未命名店铺'}</span>
      </div>
    </header>
    <div className="package-grid">
      <fieldset disabled={!!draft.issue} className="package-editor">
      <div className="package-products">
        {row.products.map((p, i) => {
          const tags = tagsFor(draft, p)
          const update = (next: Tag[], commit = false) => edit(changeTags(live.current, p, next), commit)
          const replace = (j: number, value: Tag) => update(tags.map((t, k) => k === j ? value : t))
          return <section className="product-strip" key={i}>
            <ProductImage key={p.original || p.image} src={p.image} original={p.original}/>
            <div className="product-info">
              {row.childCount > 0 && <b className="source-order" title={p.subNumber}>
                {p.child ? '子单 ' + p.orderId : '主单'}{p.child && p.subNumber && ' · ' + p.subNumber}
              </b>}
              <h3 title={p.name}>{p.name || '未命名商品'}</h3>
              <div><b>{p.price ? [p.unit, p.price].filter(Boolean).join(' ') : '—'}</b>
                {p.quantity && <em>× {p.quantity}</em>}
                {p.sku && <small>SKU {p.sku}</small>}</div>
              {p.attrs.length > 0 && <p>{p.attrs.join(' · ')}</p>}
            </div>
            <div className="product-notes">
              {tags.map((tag, j) => <div key={j} className="tag-editor" onBlur={e => { if (e.target instanceof HTMLInputElement) flush() }}>
                {tag.name !== '产品备注' && <input aria-label="1688订单号" className="tag-id" value={tag.name}
                  placeholder="1688订单号" onChange={e => replace(j, { ...tag, name: e.target.value, state: '' })}/>}
                <input aria-label="产品备注" placeholder="产品备注" value={tag.remark || ''}
                  onChange={e => replace(j, { ...tag, remark: e.target.value })}/>
                <button type="button" title="移除此条备注" aria-label="移除此条备注" onClick={() => update(tags.filter((_, k) => k !== j), true)}>×</button>
              </div>)}
              <input className="tag-add" aria-label="输入1688订单或备注" placeholder="输入1688订单或备注"
                disabled={!/^[1-9]\d*$/.test(p.packageId)}
                value={inputs[i] || ''} onChange={e => { setError(''); setDone(false); setInputs({ ...inputs, [i]: e.target.value }) }}
                onBlur={() => add(i)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); add(i) } }}/>
            </div>
          </section>
        })}
        {!row.products.length && <p className="no-products">暂无商品明细</p>}
      </div>
      <div className="picker-editor">
        <textarea rows={3} onBlur={() => flush()} aria-label="配货员备注" placeholder="配货员备注"
          title={original && !done ? [original.operator, original.time ? new Date(original.time).toLocaleString('zh-CN') : ''].join(' ') : '配货员备注'} style={{ borderLeftColor: '#' + draft.color }}
          value={draft.other} onChange={e => edit({ ...draft, other: e.target.value })}/>
        <div className="save-row">
          <ColorPicker value={draft.color} choose={color => edit({ ...live.current, color }, true)}/>
          <span role="status">{saving ? '保存中…' : error ? '未保存' : dirty ? '失焦自动保存' : done ? '已保存' : '自动保存'}</span>
          {error && !saving && <>
            <button type="button" onClick={reset}>撤销</button>
            <button type="button" className="save-picking" onClick={() => flush()}>重试保存</button>
          </>}
        </div>
      </div>
      </fieldset>
      <div className="operation-columns">
        <div className="order-times" aria-label="操作时间">
          {row.times.length ? row.times.map(t => <div key={t.label} title={t.label === '送达' ? '最晚送达时间' : t.label}>
            <span>{t.label}</span><time>{t.time}</time>
          </div>) : <span>暂无操作时间</span>}
        </div>
        <div className="submission-mark" data-submitted={row.submitted} role="img"
          aria-label={row.submitted ? '已提交' : '未提交'} title={row.submitted ? '已提交' : '未提交'}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M4.5 7.5 7.5 10.5 13.5 4.5" strokeWidth="2.6" strokeLinejoin="round"/>
            <path d="M3.5 14H14.5" strokeWidth="1.7"/>
          </svg>
        </div>
        {showOrderActions(row) && <PackageActions row={row} profile={profile} acquire={acquire}
          pending={pending} onShipped={() => onShipped(profileKey(profile), row.packageId)}/>}
      </div>
    </div>
    {(error || draft.issue) && <p role="alert" className="save-error">{error || draft.issue}</p>}
    {row.comments.filter(c => !c.picking || (c.packageId !== row.packageId && !c.content.includes('[参数]'))).map((c,i) =>
      <div key={i} className="other-comment"><b>{c.picking ? '子单配货员备注' : '其他备注'} {c.operator}</b>　{c.content}</div>)}
  </article>
})

export function Orders({ profiles, org, acquire, goHome }: Props) {
  const accounts = profiles.filter(p => org.accounts[profileKey(p)]?.dianxiaomi)
  const name = (p: ProfileWithStatus) => displayNameFor(p, org.accounts[profileKey(p)])
  const [scope, setScope] = useState('')
  const [query, setQuery] = useState<Search>({ content: '', searchType: 'sellerComment', orderSearchType: '0' })
  const [results, setResults] = useState<Result[]>([])
  const [error, setError] = useState('')
  const pending = useRef(new Set<string>())
  function canLeave() {
    if (!pending.current.size) return true
    document.querySelector('.compact-order[data-pending], .label-operation[data-pending]')?.scrollIntoView({ block: 'center' })
    return false
  }
  const active = accounts.some(p => profileKey(p) === scope) ? scope : ''
  const busy = results.some(r => r.busy)
  const accountKeys = new Set(accounts.map(profileKey))
  const visible = results.filter(item => accountKeys.has(item.key))
  const count = visible.reduce((n, item) => n + (item.data?.rows.length ?? 0), 0)
  const selectedCount = visible.reduce((n, item) => n + (item.selected?.size ?? 0), 0)
  const selectOne = useCallback((key: string, index: number, checked: boolean) => {
    setResults(current => current.map(item => {
      if (item.key !== key || !item.data?.rows[index]) return item
      const selected = new Set(item.selected)
      if (checked) selected.add(index)
      else selected.delete(index)
      return { ...item, selected }
    }))
  }, [])
  function selectAll(checked: boolean) {
    setResults(current => current.map(item => ({
      ...item,
      selected: checked && item.data && accountKeys.has(item.key) ? new Set(item.data.rows.keys()) : undefined,
    })))
  }
  const orderIds = query.searchType === 'orderId'
  const limit = modes[query.orderSearchType].limit

  async function load(profile: ProfileWithStatus, item: Result, page: number) {
    const update = (next: Result) => setResults(old => old.map(r => r.key === item.key ? next : r))
    // Selection indexes belong only to this account's current page.
    update({ key: item.key, query: item.query, busy: true, page })
    try {
      const release = await acquire(item.key)
      try {
        const data = await queryOrders(profile, item.query, page)
        update({ key: item.key, query: item.query, busy: false, data, page })
      } finally { release() }
    } catch (e) {
      update({ key: item.key, query: item.query, busy: false, error: errorText(e), page })
    }
  }
  const shipped = useCallback((key: string, packageId: string) => {
    setResults(current => current.map(item => item.key === key && item.data
      ? { ...item, data: markShipped(item.data, packageId) }
      : item))
  }, [])
  function submit() {
    if (busy || !accounts.length || !canLeave()) return
    try {
      const search = prepare(query)
      setError('')
      const targets = accounts.filter(p => !active || profileKey(p) === active)
      const items = targets.map(p => ({ key: profileKey(p), query: search, page: 1, busy: true }))
      setResults(items)
      targets.forEach((p, i) => { void load(p, items[i], 1) })
    } catch (e) { setError(errorText(e)) }
  }
  return <main className="orders">
    <form className="order-form" onSubmit={e => { e.preventDefault(); submit() }}>
      <div className="order-heading">
        <h2>店小秘订单</h2>
        <select aria-label="店小秘账号" value={active} disabled={busy || !accounts.length} onChange={e => { if (!canLeave()) return; setScope(e.target.value); setResults([]); setError('') }}>
          <option value="">全部账号（{accounts.length}）</option>
          {accounts.map(p => <option key={profileKey(p)} value={profileKey(p)}>{name(p)} · {p.browser}</option>)}
        </select>
      </div>
      <div className="order-controls">
        <select aria-label="搜索方式" value={query.searchType} onChange={e => {
          setQuery({ ...query, searchType: e.target.value as Search['searchType'] }); setError('')
        }}>{Object.entries(fields).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <input type="search" autoComplete="off" aria-label="搜索内容" value={query.content}
          onChange={e => { setQuery({ ...query, content: e.target.value }); setError('') }}
          onPaste={e => {
            const value = e.clipboardData.getData('text')
            if (orderIds && /[\r\n]/.test(value)) {
              e.preventDefault()
              const el = e.currentTarget
              setQuery({ ...query, content: el.value.slice(0, el.selectionStart ?? 0) + value.replace(/[\r\n]+/g, ' ') + el.value.slice(el.selectionEnd ?? el.value.length) })
              setError('')
            }
          }}
          placeholder={'请输入' + fields[query.searchType]}/>
        <select aria-label="匹配方式" value={query.orderSearchType} onChange={e => {
          setQuery({ ...query, orderSearchType: e.target.value as Search['orderSearchType'] }); setError('')
        }}>{(['1','0','2'] as const).map(id => <option key={id} value={id}>{modes[id].label}</option>)}</select>
        <button type="submit" className="primary-button" disabled={busy || !accounts.length}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
          {busy ? '查询中' : '搜索'}
        </button>
      </div>
      {orderIds && <small>多个订单号用逗号、空格或换行隔开，最多支持 {limit} 个</small>}
      {error && <p role="alert">{error}</p>}
    </form>
    {!accounts.length || !results.length ? <div className="orders-empty">
      <div><ParcelIcon/></div>
      {accounts.length ? <><h3>输入关键词查询订单</h3><p>已选择{active ? ' 1 个' : '全部 ' + accounts.length + ' 个'}店小秘账号，按 Enter 搜索</p></>
        : <><h3>还没有启用店小秘账号</h3><p>在配置的「⋮」菜单中打开「分组 / 图标 / 颜色」，勾选「店小秘账号」并登录。</p>
          <button className="toolbar-button" onClick={goHome}>去配置</button></>}
    </div> : <section aria-live="polite" className="order-results">
      <div className="result-summary">
        <label className="select-orders" title="选择本次查询各账号当前页显示的订单">
          <input type="checkbox" disabled={busy || !count} checked={count > 0 && selectedCount === count}
            ref={el => { if (el) el.indeterminate = selectedCount > 0 && selectedCount < count }}
            onChange={e => selectAll(e.currentTarget.checked)}/>
          全选 <span>已选 {selectedCount} / {count}</span>
        </label>
        <span>{fields[results[0].query.searchType]} · {modes[results[0].query.orderSearchType].label}　{results[0].query.content}</span>
        <button disabled={busy} onClick={() => { if (!canLeave()) return; setResults([]); setQuery({ ...query, content: '' }); setError('') }}>清空结果</button>
      </div>
      {results.map(item => {
        const profile = accounts.find(p => profileKey(p) === item.key)
        if (!profile) return null
        const page = item.data
        return <section key={item.key} className="account-results">
          <div className="account-heading">
            <ProfileButton profile={profile} name={name(profile)}/>
            <h2>{name(profile)}</h2>
            {item.busy ? <span>正在查询…</span> : page && <span>共 {page.total} 条</span>}
            {page && page.pages > 1 && <div className="order-pages">
              <button disabled={item.busy || item.page <= 1} onClick={() => { if (canLeave()) void load(profile, item, item.page - 1) }}>上一页</button>
              {item.page} / {page.pages}
              <button disabled={item.busy || item.page >= page.pages} onClick={() => { if (canLeave()) void load(profile, item, item.page + 1) }}>下一页</button>
            </div>}
          </div>
          {item.error && <div className="order-error"><p role="alert">{item.error}</p>
            <button onClick={() => void load(profile, item, item.page)}>重试</button>
            <button onClick={() => { void openDianxiaomi(profile.browser, profile.id, name(profile)).catch(e => setError(errorText(e))) }}>打开店小秘</button></div>}
          {!item.busy && page && (page.rows.length
            ? page.rows.map((row, i) => <OrderCard key={item.page + ':' + i + ':' + row.packageId}
                row={row} profile={profile} acquire={acquire} pending={pending.current} onShipped={shipped}
                index={i} selected={!!item.selected?.has(i)} onSelect={selectOne}/>)
            : <p className="empty-page">未找到匹配的订单</p>)}
        </section>
      })}
    </section>}
  </main>
}
