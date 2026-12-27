import { useEffect, useRef, useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { displayNameFor, type Organization } from '../lib/organization'
import { profileKey } from '../lib/profileOrder'
import { openDianxiaomi } from '../lib/tauri'
import { fields, modes, prepare, stateNames, type Search, type Row, type Page } from '../lib/orderSearch'
import { changeTags, colors, encodePicking, parseInput, readPicking, tagsFor, type Tag } from '../lib/picking'
import { queryOrders, savePicking } from '../lib/queryOrders'

type Props = {
  profiles: ProfileWithStatus[]
  org: Organization
  acquire: (key: string) => Promise<() => void>
  goHome: () => void
}
type Result = { key: string; query: Search; page: number; busy: boolean; error?: string; data?: Page }
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)

export function ParcelIcon() {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <path d="M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5V14"/>
  </svg>
}

function ProductImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  return /^https:\/\//i.test(src) && !failed
    ? <img alt="商品图" src={src} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>
    : <span className="no-photo"><ParcelIcon/></span>
}
type CardProps = {
  row: Row; profile: ProfileWithStatus; acquire: Props['acquire']; pending: Set<string>
}
function OrderCard({ row, profile, acquire, pending }: CardProps) {
  const [saved, setSaved] = useState(() => readPicking(row))
  const [draft, setDraft] = useState(saved)
  const [inputs, setInputs] = useState<Record<number, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const identity = profileKey(profile) + '/' + row.packageId
  const dirty = draft !== saved || Object.values(inputs).some(v => v.trim())
  useEffect(() => {
    if (dirty) pending.add(identity)
    return () => { pending.delete(identity) }
  }, [identity, dirty, pending])
  function edit(next: typeof draft) {
    setError(''); setDone(false); setDraft(next)
  }
  function reset() {
    edit(saved); setInputs({})
  }
  function add(i: number) {
    const text = inputs[i]?.trim()
    if (!text) return
    const product = row.products[i]
    edit(changeTags(draft, product, [...tagsFor(draft, product), parseInput(text)]))
    setInputs({ ...inputs, [i]: '' })
  }
  async function save() {
    if (!dirty || saving || draft.issue) return
    setSaving(true); setError(''); setDone(false)
    try {
      let next = draft
      row.products.forEach((p, i) => {
        if (inputs[i]?.trim()) next = changeTags(next, p, [...tagsFor(next, p), parseInput(inputs[i].trim())])
      })
      const content = encodePicking(next, row.products)
      if (content !== encodePicking(saved, row.products) || (content && next.color !== saved.color)) {
        const release = await acquire(profileKey(profile))
        try { await savePicking(profile, row.packageId, content, next.color) }
        finally { release() }
        const current = readPicking({ ...row, comments: [{
          packageId: row.packageId, picking: true, color: content ? next.color : colors[0], content,
          operator: '', time: 0, orderId: row.orderId,
        }] })
        setSaved(current); setDraft(current); setDone(true)
      } else setDraft(saved)
      setInputs({})
    } catch (e) { setError(errorText(e)) }
    finally { setSaving(false) }
  }
  const state = Object.hasOwn(stateNames, row.state) ? stateNames[row.state] : row.state || '状态未知'
  const original = row.comments.find(c => c.picking && c.packageId === row.packageId)
  return <article className="order-card compact-order" onKeyDown={e => {
    if (e.key === 'Enter' && e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save() }
  }}>
    <header>
      <strong>{row.orderId || '无订单号'}</strong>
      <span className="order-state" data-state={row.state}>{state}</span>
      <span className="store-name">{row.shop || '未命名店铺'}</span>
      {row.number && <span className="package-id">包裹 {row.number}</span>}
    </header>
    <div className="shipping-line">
      <b>{row.country || '国家未知'}</b>
      <span>{row.shipping || '未选物流方式'}</span>
      <span className="tracking" title="物流单号">{row.tracking || '暂无物流单号'}</span>
    </div>
    <fieldset disabled={saving || !!draft.issue} className="package-grid">
      <div className="package-products">
        {row.products.map((p, i) => {
          const tags = tagsFor(draft, p)
          const update = (next: Tag[]) => edit(changeTags(draft, p, next))
          const replace = (j: number, value: Tag) => update(tags.map((t, k) => k === j ? value : t))
          return <section className="product-strip" key={i}>
            <ProductImage src={p.image}/>
            <div className="product-info">
              {p.orderId && p.orderId !== row.orderId && <b>{p.orderId}</b>}
              <h3 title={p.name}>{p.name || '未命名商品'}</h3>
              <div><b>{p.price ? [p.unit, p.price].filter(Boolean).join(' ') : '—'}</b>
                {p.quantity && <em>× {p.quantity}</em>}
                {p.sku && <small>SKU {p.sku}</small>}</div>
              {p.attrs.length > 0 && <p>{p.attrs.join(' · ')}</p>}
            </div>
            <div className="product-notes">
              {tags.map((tag, j) => <div key={j} className="tag-editor">
                {tag.name !== '产品备注' && <input aria-label="1688订单号" className="tag-id" value={tag.name}
                  placeholder="1688订单号" onChange={e => replace(j, { ...tag, name: e.target.value, state: '' })}/>}
                <input aria-label="产品备注" placeholder="产品备注" value={tag.remark || ''}
                  onChange={e => replace(j, { ...tag, remark: e.target.value })}/>
                <button type="button" title="移除此条备注" aria-label="移除此条备注" onClick={() => update(tags.filter((_, k) => k !== j))}>×</button>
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
        <textarea rows={2} aria-label="配货员备注" placeholder="配货员备注"
          title={original && !done ? [original.operator, original.time ? new Date(original.time).toLocaleString('zh-CN') : ''].join(' ') : '配货员备注'} style={{ borderLeftColor: '#' + draft.color }}
          value={draft.other} onChange={e => edit({ ...draft, other: e.target.value })}/>
        <div className="color-choices" role="group" aria-label="备注颜色">
          {colors.map((color, i) => {
            const label = ['绿色','红色','蓝色','橙色','紫色','浅红','粉色','天蓝'][i]
            return <button key={color} aria-label={label} title={label} aria-pressed={draft.color === color}
              style={{ backgroundColor: '#' + color }} onClick={() => edit({ ...draft, color })}/>
          })}
        </div>
        <div className="save-row">
          {done && <span role="status">已保存</span>}
          {dirty && <button onClick={reset}>撤销</button>}
          <button className="save-picking" disabled={!dirty || saving} title="保存本单全部备注 (Ctrl+Enter)" onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
        </div>
      </div>
    </fieldset>
    {dirty && !saving && !error && <small className="dirty-hint">备注未保存，请先保存或撤销再切换查询</small>}
    {(error || draft.issue) && <p role="alert" className="save-error">{error || draft.issue}</p>}
    {row.comments.filter(c => !c.picking || (c.packageId !== row.packageId && !c.content.includes('[参数]'))).map((c,i) =>
      <div key={i} className="other-comment"><b>{c.picking ? '子单配货员备注' : '其他备注'} {c.operator}</b>　{c.content}</div>)}
  </article>
}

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
    document.querySelector('.dirty-hint, .save-picking:not(:disabled), .save-error')?.scrollIntoView({ block: 'center' })
    return false
  }
  const active = accounts.some(p => profileKey(p) === scope) ? scope : ''
  const busy = results.some(r => r.busy)
  const orderIds = query.searchType === 'orderId'
  const limit = modes[query.orderSearchType].limit

  async function load(profile: ProfileWithStatus, item: Result, page: number) {
    const update = (next: Result) => setResults(old => old.map(r => r.key === item.key ? next : r))
    update({ ...item, busy: true, page, error: undefined })
    try {
      const release = await acquire(item.key)
      try {
        const data = await queryOrders(profile, item.query, page)
        update({ key: item.key, query: item.query, busy: false, data, page })
      } finally { release() }
    } catch (e) {
      update({ ...item, busy: false, error: errorText(e), page, data: undefined })
    }
  }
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
        <span>{fields[results[0].query.searchType]} · {modes[results[0].query.orderSearchType].label}　{results[0].query.content}</span>
        <button disabled={busy} onClick={() => { if (!canLeave()) return; setResults([]); setQuery({ ...query, content: '' }); setError('') }}>清空结果</button>
      </div>
      {results.map(item => {
        const profile = accounts.find(p => profileKey(p) === item.key)
        if (!profile) return null
        const page = item.data
        return <section key={item.key} className="account-results">
          <div className="account-heading">
            <img src={'/icons/' + profile.browser.toLowerCase() + '.png'} alt={profile.browser} width="17" height="17"/>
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
            ? page.rows.map((row, i) => <OrderCard key={item.page + ':' + i + ':' + row.packageId} row={row} profile={profile} acquire={acquire} pending={pending.current}/>)
            : <p className="empty-page">未找到匹配的订单</p>)}
        </section>
      })}
    </section>}
  </main>
}
