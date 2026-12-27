import { useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { displayNameFor, type Organization } from '../lib/organization'
import { profileKey } from '../lib/profileOrder'
import { openDianxiaomi } from '../lib/tauri'
import { fields, modes, prepare, type Search, type Row, type Page } from '../lib/orderSearch'
import { queryOrders } from '../lib/queryOrders'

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
function OrderCard({ row }: { row: Row }) {
  return <article className="order-card">
    <header>
      <strong>{row.orderId || '无订单号'}</strong>
      <span className="store-name">{row.shop || '未命名店铺'}</span>
      {row.number && <span className="package-id">包裹 {row.number}</span>}
    </header>
    {row.products.map((p, i) => <div className="line-item" key={i}>
      <ProductImage src={p.image}/>
      <div className="item-body">
        <h3>{p.name || p.sku || '未命名商品'}</h3>
        <div className="variants">{p.attrs.map((a, j) => <span key={j}>{a}</span>)}</div>
        {p.sku && <small>SKU　{p.sku}</small>}
      </div>
      <div className="item-price"><b>{p.price ? [p.unit, p.price].filter(Boolean).join(' ') : '—'}</b>
        {p.quantity && <small>× {p.quantity}</small>}
      </div>
    </div>)}
    {!row.products.length && <p className="no-products">暂无商品明细</p>}
    <footer>
      {row.comments.length ? row.comments.map((note, i) => {
        const color = /^[0-9a-f]{6}$/i.test(note.color) ? '#' + note.color : '#009926'
        return <div className="order-note" key={i} style={{ borderColor: color }}>
          <div><b>{note.picking ? '拣货备注' : '备注'}</b>
            {note.orderId && note.orderId !== row.orderId && <span>{note.orderId}</span>}
            <span>{note.operator}</span>{note.time > 0 && <time>{new Date(note.time).toLocaleString('zh-CN', { hour12: false })}</time>}
          </div>
          <p>{note.content}</p>
        </div>
      }) : <small>暂无备注</small>}
    </footer>
  </article>
}

export function Orders({ profiles, org, acquire, goHome }: Props) {
  const accounts = profiles.filter(p => org.accounts[profileKey(p)]?.dianxiaomi)
  const name = (p: ProfileWithStatus) => displayNameFor(p, org.accounts[profileKey(p)])
  const [scope, setScope] = useState('')
  const [query, setQuery] = useState<Search>({ content: '', searchType: 'orderId', orderSearchType: '0' })
  const [results, setResults] = useState<Result[]>([])
  const [error, setError] = useState('')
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
    if (busy || !accounts.length) return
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
        <select aria-label="店小秘账号" value={active} disabled={busy || !accounts.length} onChange={e => { setScope(e.target.value); setResults([]); setError('') }}>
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
        <button disabled={busy} onClick={() => { setResults([]); setQuery({ ...query, content: '' }); setError('') }}>清空结果</button>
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
              <button disabled={item.busy || item.page <= 1} onClick={() => void load(profile, item, item.page - 1)}>上一页</button>
              {item.page} / {page.pages}
              <button disabled={item.busy || item.page >= page.pages} onClick={() => void load(profile, item, item.page + 1)}>下一页</button>
            </div>}
          </div>
          {item.error && <div className="order-error"><p role="alert">{item.error}</p>
            <button onClick={() => void load(profile, item, item.page)}>重试</button>
            <button onClick={() => { void openDianxiaomi(profile.browser, profile.id, name(profile)).catch(e => setError(errorText(e))) }}>打开店小秘</button></div>}
          {!item.busy && page && (page.rows.length
            ? page.rows.map((row, i) => <OrderCard key={item.page + ':' + i + ':' + row.orderId} row={row}/>)
            : <p className="empty-page">未找到匹配的订单</p>)}
        </section>
      })}
    </section>}
  </main>
}
