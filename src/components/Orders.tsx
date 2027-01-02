import { ProductSource } from './ProductSource'
import { CopyNumber } from './CopyNumber'
import { BatchLabels } from './BatchLabels'
import { applyLogisticsUpdate, type LogisticsUpdate } from '../lib/orderDetail'
import { OrderDetail } from './OrderDetail'
import type { ContactWrite } from '../lib/batchContacts'
import { forAccounts, ProfileQueue } from '../lib/dxm/queue'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProfileWithStatus } from '../types/profile'
import { displayNameFor, type Organization } from '../lib/organization'
import { profileKey } from '../lib/profileOrder'
import { openDianxiaomi } from '../lib/tauri'
import { fields, modes, prepare, orderTotal, orderStateLabel, showOrderActions, canPrintLabel, type Page, type Search, type Row } from '../lib/orderSearch'
import { PackageActions, LabelMark } from './PrintLabel'
import { ColorPicker, ProductImage, ProfileButton } from './OrderTools'
import { changeTags, pickingQueue, pickingMark, encodePicking, parseInput, readPicking, tagsFor, type Tag } from '../lib/picking'
import { defaults, savedGroupFilters, readPageSize, savePageSize, groups, initialSearch, locatePage, mergePage, pageSizes, nextSort, sortFields, sorts, type Catalog, type Batch, type Cursor, type OrderRequest, type State } from '../lib/orderDesk'
import { actionLabels, retryIds, singleActionFor, singleLabels, singlePackagePlan, type SingleAction, canRunPackageAction, packageActionFor, packagePlan, type PackageAction, type PackagePlan, type ProviderChange } from '../lib/batchAudit'
import { ShopGroups } from './ShopGroups'
import { shopStreams, type Combo } from '../lib/shopGroups'
import { BatchProvider } from './BatchProvider'
import { BatchContacts } from './BatchContacts'
import { BatchMenu, type BatchAction } from './BatchMenu'
import { BatchPicking } from './BatchPicking'
import { withPicking, type PickingWrite } from '../lib/batchPicking'
import { runtime } from '../lib/dxm/runtime'
import { editShopGroup, replaceTracking, transitionPackages, queryProviders, queryCatalog, queryOrders, savePicking, savePickingBatch, saveContactBatch } from '../lib/queryOrders'

type Props = {
  active: boolean
  profiles: ProfileWithStatus[]
  org: Organization
  acquire: (key: string) => Promise<() => void>
  goHome: () => void
}

const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)

export function ParcelIcon() {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <path d="M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5V14"/>
  </svg>
}

// Older WebView2 builds need a fallback when the note or column width changes.
function usePickingHeight(value: string, visible = true) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || CSS.supports('field-sizing', 'content')) return
    let width = -1
    const fit = () => {
      if (!el.clientWidth || width === el.clientWidth) return
      width = el.clientWidth
      el.style.height = 'auto'
      const border = el.offsetHeight - el.clientHeight
      el.style.height = el.scrollHeight + border + 'px'
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [value,visible])
  return ref
}

type CardProps = {
  row: Row; profile: ProfileWithStatus; acquire: Props['acquire']; pending: Set<string>
  sourceOwner:string; profileName: string; accountName: string; index: number; selected: boolean
  singleAction?: SingleAction
  onSingle: (key: string, row: Row) => void
  onSelect: (key: string, index: number, checked: boolean) => void
  onSaved: (key: string, items: PickingWrite[]) => void
  onLogistics: (key:string,packageId:string,update:LogisticsUpdate)=>void
  onContact: (key: string, items: ContactWrite[]) => void
  onPrinted: (key:string,row:Row)=>void
  onShipped: (key: string, packageId: string) => void
}
const OrderCard = memo(function OrderCard({ row, profile, acquire, pending, sourceOwner, profileName, accountName, index, selected, singleAction, onSingle, onSelect, onSaved, onShipped, onPrinted, onContact, onLogistics }: CardProps) {
  const [draft, setDraft] = useState(() => readPicking(row))
  const [details,setDetails] = useState(false)
  const detailRef = usePickingHeight(draft.other,details)
  const pickingRef = usePickingHeight(draft.other)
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
  // Batch saves update the parent row. Keep a newer local edit if a single save is still in flight.
  useEffect(() => {
    if (live.current !== saved.current || sent.current !== saved.current) return
    const next = readPicking(row)
    saved.current = live.current = sent.current = next
    setDraft(next)
  }, [row.comments])
  const [enqueue] = useState(() => pickingQueue<typeof draft>(async next => {
    const content = encodePicking(next, row.products)
    const previous = encodePicking(saved.current, row.products)
    if (content !== previous || (content && next.color !== saved.current.color)) {
      const release = await acquire(profileKey(profile))
      try {
        await savePicking(profile, row.packageId, content, next.color)
        onSaved(profileKey(profile), [{ packageId: row.packageId, content, color: next.color }])
      }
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
  function renderProduct(i:number, inDialog=false) {
    const p = row.products[i]
    const tags = tagsFor(draft, p)
    const update = (next: Tag[], commit = false) => edit(changeTags(live.current, p, next), commit)
    const replace = (j: number, value: Tag) => update(tags.map((t, k) => k === j ? value : t))
    return <section className="product-strip" key={i}>
      <ProductImage key={p.original || p.image} src={p.image} original={p.original}/>
      <div className="product-info">
        {!inDialog && row.childCount > 0 && <b className="source-order" title={p.subNumber}>
          {p.child ? <>子单 <CopyNumber label="子订单号" value={p.orderId}/></> : '主单'}{p.child && p.subNumber && <> · <CopyNumber label="子包裹号" value={p.subNumber}/></>}
        </b>}
        <ProductSource key={(p.productRowId || i)+'/'+p.packageId} owner={sourceOwner} order={row} item={p} profile={profile} acquire={acquire} pending={pending}>
          <b>{p.price ? [p.unit, p.price].filter(Boolean).join(' ') : '—'}</b>
          {p.quantity && <em>× {p.quantity}</em>}
          {p.sku && <small>SKU {p.sku}</small>}
        </ProductSource>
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
  }
  function renderPicker(inDialog:boolean) {
    return <div className="picker-editor">
        <textarea ref={inDialog ? detailRef : pickingRef} rows={3} wrap="soft" onBlur={() => flush()} aria-label="配货员备注" placeholder="配货员备注"
          title={original && !done ? [original.operator, original.time ? new Date(original.time).toLocaleString('zh-CN') : ''].join(' ') : '配货员备注'} style={{ borderLeftColor: '#' + draft.color }}
          value={draft.other} onChange={e => edit({ ...draft, other: e.target.value })}/>
        {error && !saving && <div className="save-row">
          <button type="button" onClick={reset}>撤销</button>
          <button type="button" className="save-picking" onClick={() => flush()}>重试保存</button>
        </div>}
      </div>
  }
  return <article className="order-card compact-order" data-selected={selected || undefined} data-pending={dirty || saving || undefined} onKeyDown={e => {
    if (e.key === 'Enter' && e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault()
      if (e.target instanceof HTMLInputElement && e.target.classList.contains('tag-add')) e.target.blur()
      else flush() }
  }}>
    <header>
      <div className="order-summary">
        <input type="checkbox" aria-label={'选择订单 ' + (row.orderId || row.number || index + 1)}
          checked={selected} onChange={e => onSelect(profileKey(profile), index, e.currentTarget.checked)}/>
        <div className="order-id-picking">
          <strong>{row.orderId ? <CopyNumber label="订单号" value={row.orderId}/> : '无订单号'}</strong>
          <ColorPicker value={draft.color} mark={pickingMark(draft, row.products)} disabled={!!draft.issue}
            choose={color => edit({ ...live.current, color }, true)}/>
        </div>
        <b className="order-country">{row.country || '国家未知'}</b>
        <span className="order-total"><small>总价</small> {orderTotal(row)}</span>
        <span className="order-state" data-state={row.state} data-voided={row.voided}>{state}</span>
        {row.childCount > 0 && <span className="merge-badge">合并 · {row.childCount} 个子单</span>}
        {row.number && <span className="package-id">包裹 <CopyNumber label="包裹号" value={row.number}/></span>}
      </div>
      <div className="shipping-line">
        <span>{row.shipping || '未选物流方式'}</span>
        <span className="tracking" >{row.tracking ? <CopyNumber label="物流单号" value={row.tracking}/> : '暂无物流单号'}</span>
        <div className="order-store">
          <span className="store-name">{row.shop || '未命名店铺'}</span>
          <ProfileButton profile={profile} name={profileName} accountName={accountName}/>
        </div>
      </div>
    </header>
    <div className="package-grid">
      <fieldset disabled={!!draft.issue} className="package-editor">
      <div className="package-products">
        {row.products.map((_,i)=>renderProduct(i))}
        {!row.products.length && <p className="no-products">暂无商品明细</p>}
      </div>
      {renderPicker(false)}
      </fieldset>
      <div className="operation-columns">
        <div className="order-times" aria-label="操作时间">
          {row.times.length ? row.times.map(t => <div key={t.label} title={t.label === '送达' ? '最晚送达时间' : t.label}>
            <span>{t.label}</span><time>{t.time}</time>
          </div>) : <span>暂无操作时间</span>}
        </div>
        <div className="submission-mark" data-submitted={row.submitted}>
          <span role="img"
          aria-label={row.submitted ? '已提交' : '未提交'} title={row.submitted ? '已提交' : '未提交'}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M4.5 7.5 7.5 10.5 13.5 4.5" strokeWidth="2.6" strokeLinejoin="round"/>
            <path d="M3.5 14H14.5" strokeWidth="1.7"/>
          </svg></span>
          <LabelMark row={row}/>
        </div>
        <div className="label-operation">
          {singleAction && <button type="button" disabled={saving}
            aria-label={singleLabels[singleAction] + ' ' + (row.orderId || row.number || row.packageId)}
            onClick={() => onSingle(profileKey(profile), row)}>{singleLabels[singleAction]}</button>}
        {(showOrderActions(row) || canPrintLabel(row)) && <PackageActions row={row} profile={profile} acquire={acquire}
          pending={pending} onPrinted={onPrinted} onShipped={() => onShipped(profileKey(profile), row.packageId)}/>}
          <button type="button" aria-label={'详情 ' + (row.orderId || row.number || row.packageId)}
            onClick={()=>setDetails(true)}>详情</button>
        </div>
      </div>
    </div>
    {(error || draft.issue) && <p role="alert" className="save-error">{error || draft.issue}</p>}
    {row.comments.filter(c => !c.picking || (c.packageId !== row.packageId && !c.content.includes('[参数]'))).map((c,i) =>
      <div key={i} className="other-comment"><b>{c.picking ? '子单配货员备注' : '其他备注'} {c.operator}</b>　{c.content}</div>)}
    {details && <OrderDetail profile={profile} account={accountName} row={row} acquire={acquire}
      countries={countryOptions} applied={onContact} logisticsSaved={onLogistics} product={i=><fieldset disabled={!!draft.issue}>{renderProduct(i,true)}</fieldset>} notesSaving={saving} noteError={error || draft.issue}
      picker={<fieldset disabled={!!draft.issue}>
        <ColorPicker value={draft.color} mark={pickingMark(draft,row.products)} disabled={!!draft.issue}
          choose={color=>edit({...live.current,color},true)}/>{renderPicker(true)}
      </fieldset>} close={()=>setDetails(false)}/>}
  </article>
})


const storageKey = 'mprofile.orders.disabled.v1'
function disabledAccounts(): string[] {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || '[]')
    return Array.isArray(data) ? data.filter(v => typeof v === 'string') : []
  } catch { return [] }
}

const codes = ('US CA GB FR DE RU BR AU JP ES IT NL SE IL CH UA PL MX BE NO AT DK NZ IE PT FI GR CZ HU RO BG HR CY EE LV LT LU MT SK SI IS RS TR ZA CL AR CO PE UY EC AE SA QA KW EG MA IN PK BD LK ID PH SG MY VN TH KR HK TW CN MO KH KZ NG KE BH OM JO CR PA DO PR AD AF AG AI AL AM AO AQ AS AT AW AX AZ BA BB BF BI BJ BL BM BN BO BQ BS BT BV BW BY BZ CC CD CF CG CI CK CM CV CW CX DJ DM DZ EH ER ET FJ FK FM FO GA GD GE GF GG GH GI GL GM GN GP GQ GS GT GU GW GY HM HN HT IM IO IQ IR IS JE JM KG KI KM KN KP KY LA LB LC LI LR LS LY MC MD ME MF MG MH MK ML MM MN MP MQ MR MS MU MV MW MZ NA NC NE NF NI NP NR NU PF PG PM PN PS PT PW PY QA RE RS RW SB SC SD SH SI SJ SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TJ TK TL TM TN TO TT TV TW TZ UG UM UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' ')
const names = new Intl.DisplayNames(['zh-CN'], { type: 'region' })
const countryOptions = [...new Set(codes)].map(code => ({ code, label: names.of(code) || code }))
const emptyCatalog: Catalog = { account: '', shops: [], counts: {}, warnings: [] }
type View = { request: OrderRequest; owner: string; combo?: Combo }
function initialView(): View {
  const filters = { ...defaults, ...savedGroupFilters(defaults.state) }
  return { request: { ...initialSearch, filters }, owner: '' }
}

export function Orders({ profiles, org, acquire, goHome, active }: Props) {
  const accounts = profiles.filter(p => org.accounts[profileKey(p)]?.dianxiaomi)
  const [disabled, setDisabled] = useState(disabledAccounts)
  const enabled = accounts.filter(p => !disabled.includes(profileKey(p)))
  const byKey = new Map(enabled.map(p => [profileKey(p), p]))
  const [catalogs, setCatalogs] = useState<Record<string, Catalog>>({})
  const [loadingMeta, setLoadingMeta] = useState(false)
  const [view, setView] = useState<View>(initialView)
  const [query, setQuery] = useState<Search>(initialSearch)
  const [expanded, setExpanded] = useState(false)
  const [shopText, setShopText] = useState('')
  const [batch, setBatch] = useState<Batch>()
  const [pageNo, setPageNo] = useState(1)
  const [jump, setJump] = useState<string>()
  const bookmarks = useRef(new Map<number, Cursor[]>())
  const [batchAction, setBatchAction] = useState<BatchAction>()
  const [providerPlan, setProviderPlan] = useState<PackagePlan>()
  const [transition, setTransition] = useState<PackagePlan & { single?: Row }>()
  const transitionDialog = useRef<HTMLDialogElement>(null)
  const submittingTransition = useRef(false)
  const [transitionBusy, setTransitionBusy] = useState(false)
  const [retry,setRetry]=useState<{action:PackageAction;provider:boolean;ids:Set<string>}>()
  const [progress,setProgress]=useState({done:0,total:0,text:''})
  const [batchNotice, setBatchNotice] = useState('')
  const [selected, setSelected] = useState(new Set<number>())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(new Set<string>())
  const version = useRef(0)
  const metaVersion = useRef(0)
  const started = useRef('')
  const top = useRef<HTMLDivElement>(null)
  const visiblePages=useRef(new Map<string,Page>())
  const anchor=useRef<{node:HTMLElement;y:number} | undefined>(undefined)
  useLayoutEffect(()=>{
    const point=anchor.current
    if(point?.node.isConnected) window.scrollBy(0,point.node.getBoundingClientRect().top-point.y)
    anchor.current=undefined
  },[batch])
  const { filters } = view.request
  const searching = filters.mode === 'search'
  const name = (p: ProfileWithStatus) => displayNameFor(p, org.accounts[profileKey(p)])
  const title = (key: string) => catalogs[key]?.account || (byKey.has(key) ? name(byKey.get(key)!) : key)
  const shops = enabled.flatMap(p => {
    const key = profileKey(p)
    return (catalogs[key]?.shops || []).map(shop => ({ ...shop, key }))
  })
  const chosen = shops.find(shop => shop.key === view.owner && shop.id === filters.shopId)
  const matches = shops.filter(s => [s.name, s.id, s.platform, title(s.key)].join(' ').toLowerCase().includes(shopText.trim().toLowerCase()))
  const shopList = expanded || shopText ? matches : matches.slice(0, 8)
  if (chosen && !shopText && !shopList.includes(chosen)) shopList.unshift(chosen)
  const hits = batch?.hits || []
  const canLeave = () => {
    if (!pending.current.size) return true
    document.querySelector('.compact-order[data-pending], .label-operation[data-pending]')?.scrollIntoView({ block: 'center' })
    setError('请等待操作完成，或处理未保存的备注')
    return false
  }
  async function usingAccount<T>(key: string, read: (profile: ProfileWithStatus) => Promise<T>) {
    const profile = byKey.get(key)
    if (!profile) throw Error('账号未启用')
    const release = await acquire(key)
    try { return await read(profile) } finally { release() }
  }
  async function refreshMeta(only?:Set<string>) {
    const id = ++metaVersion.current
    setLoadingMeta(true)
    const loaded = new Map<string, Catalog>()
    await Promise.all(enabled.filter(p=>!only || only.has(profileKey(p))).map(async p => {
      const key = profileKey(p)
      let data: Catalog
      try { data = await usingAccount(key, queryCatalog) }
      catch (e) { data = { ...emptyCatalog, warnings: [errorText(e)] } }
      loaded.set(key, data)
      if (metaVersion.current === id) setCatalogs(old => ({ ...old, [key]: data }))
    }))
    if (metaVersion.current === id) setLoadingMeta(false)
    return loaded
  }
  async function run(next: View, page = 1, reason: 'query' | 'page' | 'local' = 'query', changed?:Map<string,string[]>) {
    const paging = reason !== 'query'
    const local = reason === 'local'
    if (!canLeave()) return
    const id = ++version.current
    if (!paging && (next.request.filters.orderField !== filters.orderField ||
        next.request.filters.ascending !== filters.ascending)) {
      // A toggle back to the previous order must request a fresh first page too.
      for (const key of byKey.keys()) {
        if (!next.owner || key === next.owner) runtime.invalidate(key, ['pages'])
      }
    }
    const reloadGroups = !paging && next.combo && enabled.some(p => !runtime.fresh(profileKey(p), 'groups'))
    const affected = changed && new Set(changed.keys())
    const metadata = local ? refreshMeta(affected) : enabled.some(p => {
      const key = profileKey(p)
      return !catalogs[key] || !runtime.fresh(key, 'counts') || !runtime.fresh(key, 'shops') || !runtime.fresh(key, 'groups')
    }) ? refreshMeta() : undefined
    const previous = paging ? batch : undefined
    if (!local) {
      visiblePages.current.clear()
      setRetry(undefined); setBatchNotice(''); setError(''); setSelected(new Set()); setBatch(undefined); setView(next); setJump(undefined)
    }
    if (!paging) { bookmarks.current.clear(); setPageNo(1) }
    if (reloadGroups && metadata && next.combo) {
      setBusy(true)
      const loaded = await metadata
      if (version.current !== id) return
      const parts = []
      for (const part of next.combo.parts) {
        if (!byKey.has(part.key)) { parts.push(part); continue }
        const group = loaded.get(part.key)?.shopGroups?.find(g => g.id === part.id)
        if (!group) {
          setError('组合成员未加载或已变更，请重新选择组合')
          setBusy(false)
          return
        }
        parts.push({ ...group, key: part.key })
      }
      next = { ...next, combo: { ...next.combo, name: parts[0]?.name || next.combo.name, parts } }
      setView(next)
    }
    const streams = shopStreams([...byKey.keys()].filter(key => !next.owner || next.owner === key), next.combo)
    const sources = [...streams.keys()].map(key => ({ key, page: 1, offset: 0 }))
    if (!sources.length) {
      if (next.combo) setError('组合中没有可查询的店铺，请启用对应账号或选择其他组合')
      setBusy(false); return
    }
    setBusy(true)
    // A combination uses one sorted stream per shop. Serialize reads within each account.
    const queues = new ProfileQueue()
    // Reuse only the previous merge's source pages for unaffected accounts.
    // Always use the latest visible rows for locally edited notes and tracking.
    const touched=new Set<string>()
    const snapshots=new Map<string,Page>()
    const liveRows=new Map(hits.map(h=>[h.key+'/'+h.row.id,h.row]))
    const streamFor=(key:string,row:Row)=>next.combo ? JSON.stringify([key,row.shopId]) : key
    for (const h of hits) if (changed?.get(h.key)?.includes(h.row.packageId)) touched.add(streamFor(h.key,h.row))
    const read = (stream: string, number: number) => {
      const { key, shopId } = streams.get(stream)!
      return queues.run(key, async () => {
        if (version.current !== id) throw Error('查询已切换')
        const request = shopId ? { ...next.request, filters: { ...next.request.filters, shopId } } : next.request
        const token=JSON.stringify([stream,number])
        const cached=local && page===pageNo && !touched.has(stream) ? visiblePages.current.get(token) : undefined
        const data=cached ? {...cached,rows:cached.rows.map(r=>liveRows.get(key+'/'+r.id) ?? r)}
          : await usingAccount(key, p => queryOrders(p, request, number))
        // Bound references to the current merge, including for large shop combinations.
        if (snapshots.size>=12) snapshots.delete(snapshots.keys().next().value!)
        snapshots.set(token,data)
        if (shopId && data.rows.some(row => row.shopId !== shopId)) throw Error('店铺筛选结果不符，请重新查询')
        return data
      })
    }
    try {
      let cursors: Cursor[] = sources
      if (previous && page > 1) {
        cursors = page === pageNo + 1 ? previous.next : bookmarks.current.get(page)
          ?? await locatePage(previous.next, next.request.filters, read, page)
      }
      snapshots.clear()
      const result = await mergePage(cursors, next.request.filters, read)
      if (version.current !== id) return
      // Batch actions always receive the profile key, never a shop cursor.
      for (const hit of result.hits) hit.key = streams.get(hit.key)!.key
      for (const error of result.errors) {
        const source = streams.get(error.key)!
        error.key = source.key
        if (source.shopId) error.message = '店铺 ' + source.shopId + ' · ' + error.message
      }
      if (previous && result.errors.length) throw Error(result.errors.map(e => title(e.key) + ' · ' + e.message).join('，'))
      if (local) {
        if (pending.current.size) throw Error('有未完成的编辑，请保存后刷新核对')
        if (!result.hits.length && page>1) {
          await run(next,page-1,'local',changed)
          return
        }
        const token=(h:Batch['hits'][number])=>h.key+'/'+h.row.id
        const keep = new Set(hits.filter((_, i) => selected.has(i)).map(token))
        setSelected(new Set(result.hits.flatMap((h,i)=>keep.has(token(h))?[i]:[])))
        const remaining=new Set(result.hits.map(token))
        const node=Array.from(top.current?.querySelectorAll<HTMLElement>('.compact-order') || [])
          .find((el,i)=>hits[i] && remaining.has(token(hits[i])) && el.getBoundingClientRect().bottom>80)
        if(node) anchor.current={node,y:node.getBoundingClientRect().top}
      }
      visiblePages.current=snapshots
      bookmarks.current.set(page, cursors.map(({data: _data, ...cursor}) => cursor))
      // Bookmarks store positions only, never historical rows.
      result.next = result.next.map(({data: _data, ...cursor}) => cursor)
      setPageNo(page); setBatch(result)
    } catch (e) {
      if (version.current === id) {
        setError(local ? '局部刷新失败，请重新查询后再操作。'+errorText(e) : errorText(e))
        if(local) setRetry(undefined)
        else setBatch(previous)
      }
    } finally {
      if (version.current === id) setBusy(false)
    }
  }
  const action = packageActionFor(filters)
  const dialogLabels = transition && actionLabels[transition.action]
  const single = transition?.single
  const dialogTitle = single && transition.action === 'audit' ? singleLabels.audit : dialogLabels?.title
  const openSingle = useCallback((key: string, row: Row) => {
    if (busy || submittingTransition.current || !canLeave()) return
    const plan = singlePackagePlan(filters, { key, row })
    if (!plan) return
    setError('')
    setBatchNotice(''); setRetry(undefined)
    setTransition(plan)
    transitionDialog.current?.showModal()
  }, [filters, busy])
  function openTransition(requested: PackageAction, selectProvider = false, only?:Set<string>) {
    if (busy || submittingTransition.current || !canLeave()) return
    const selection=only ? new Set(hits.flatMap((h,i)=>only.has(h.key+'/'+h.row.packageId)?[i]:[])) : selected
    const plan = packagePlan(requested, filters, hits, selection)
    if (!plan.count) {
      setBatchNotice(''); setRetry(undefined)
      setError(requested === 'setVoided' ? '选中的包裹已搁置或不可操作，请重新勾选' : '请勾选当前分组的有效包裹')
      return
    }
    setError('')
    setBatchNotice(''); setRetry(undefined)
    if (selectProvider) {
      setProviderPlan(plan)
    } else {
      setTransition(plan)
      transitionDialog.current?.showModal()
    }
  }
  async function confirmTransition(changes?: Map<string, ProviderChange>) {
    const plan = changes ? providerPlan : transition
    if (plan?.action === 'reapply') return
    if (changes && (!changes.size || plan?.action !== 'applyTracking')) return
    if (!plan || !canRunPackageAction(plan.action, filters) || submittingTransition.current || busy || !canLeave()) return
    submittingTransition.current = true
    setTransitionBusy(true)
    pending.current.add('batch-transition')
    let success = 0, failed = 0, unknown = 0, skipped = plan.skipped
    const details: string[] = []
    const failures=new Set<string>()
    const changed=new Map<string,string[]>()
    const update=()=>{
      const done=success+failed+unknown
      const total=plan.count+plan.skipped-skipped
      setProgress({done,total,text:'成功 '+success+' · 失败 '+failed+' · 未确认 '+unknown+' · 剩余 '+(total-done)})
    }
    update()
    try {
      await forAccounts(plan.groups, async (key, group) => {
        const operation = changes ? changes.get(key) : plan.action
        if (!operation) { skipped += group.length;update();return }
        const rows=hits.filter(h=>h.key===key).map(h=>h.row)
        changed.set(key,group)
        for(let start=0;start<group.length;start+=30){
          const ids=group.slice(start,start+30)
          try {
            const result = await usingAccount(key, p => transitionPackages(p, operation, ids))
            success += result.success
            failed += result.failed
            unknown += result.unknown
            for(const id of retryIds(result,ids,rows)) failures.add(key+'/'+id)
            if (result.failed || result.unknown) details.push(title(key) + ' · ' + (result.reason || '请核对该账号订单'))
          } catch (e) {
            unknown += ids.length
            details.push(title(key) + ' · ' + errorText(e))
          }
          update()
        }
      })
    } finally {
      pending.current.delete('batch-transition')
      submittingTransition.current = false
      setTransitionBusy(false)
      transitionDialog.current?.close()
      setTransition(undefined)
      setProviderPlan(undefined)
    }
    setRetry(failures.size ? {action:plan.action,provider:!!changes,ids:failures} : undefined)
    if(success || unknown){
      bookmarks.current.forEach((_, n) => { if (n > pageNo) bookmarks.current.delete(n) })
      void run(view,pageNo,'local',changed)
    }
    const resultLabel = changes
      ? (changes.values().next().value?.saveType === '1' ? '已保存物流并提交运单号申请' : '已保存物流方式')
      : actionLabels[plan.action].result
    const summary = ('single' in plan ? (success ? resultLabel : '单笔操作') : resultLabel + ' ' + success + ' 单') +
      (plan.action === 'audit' && success ? '，已转入待处理' : '')
    setBatchNotice(summary +
      (failed ? ' · 失败 ' + failed : '') + (unknown ? ' · 未确认 ' + unknown : '') +
      (skipped ? ' · 跳过 ' + skipped : ''))
    if (details.length) setError(details.join('；'))
  }
  const signature = JSON.stringify([...byKey.keys()].sort())
  useEffect(() => {
    if (!active || signature === started.current || !canLeave()) return
    started.current = signature
    const keep = !view.owner || byKey.has(view.owner)
    void run(keep ? view : { owner: '', request: { ...view.request, filters: { ...filters, shopId: '-1' } } })
  }, [active, signature])
  function toggle(key: string) {
    if (!canLeave()) return
    const next = disabled.includes(key) ? disabled.filter(k => k !== key) : [...disabled, key]
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { setError('无法保存账号开关'); return }
    setDisabled(next)
  }
  function change(patch: Partial<typeof filters>, owner = view.owner) {
    void run({ owner, combo: patch.shopId == null ? view.combo : undefined, request: { ...view.request, filters: { ...filters, ...patch } } })
  }
  function selectCombo(combo?: Combo) {
    setShopText('')
    void run({ owner: '', combo, request: { ...view.request, filters: { ...filters, shopId: '-1' } } })
  }
  function group(state: State) {
    change(savedGroupFilters(state))
  }
  function changePageSize(pageSize: number) {
    if (busy || !canLeave() || !pageSizes.includes(pageSize)) return
    const saved = savePageSize(searching ? 'search' : filters.state, pageSize)
    change({ pageSize })
    if (!saved) setError('本次已调整每页条数，未能保存到本机')
  }
  function submit() {
    if (busy || !enabled.length) return
    try {
      if (!query.content.trim()) { group(filters.state); return }
      const search = prepare(query)
      const order = search.searchType === 'sellerComment'
        ? { orderField: 'order_create_time' as const, ascending: false }
        : { orderField: 'order_pay_time' as const, ascending: true }
      const pageSize = readPageSize('search', filters.pageSize)
      void run({ ...view, request: { ...search, filters: { ...filters, ...order, pageSize, mode: 'search' } } })
    } catch (e) { setError(errorText(e)) }
  }
  function count(field: string) {
    const values = enabled.map(p => catalogs[profileKey(p)]?.counts[field])
    if (!values.length || values.some(n => n == null)) return '—'
    return values.reduce((sum, n) => sum + n, 0).toLocaleString('zh-CN')
  }
  const selectOne = useCallback((_key: string, index: number, checked: boolean) => {
    setSelected(old => {
      const next = new Set(old)
      if (checked) next.add(index)
      else next.delete(index)
      return next
    })
  }, [])
  const logisticsSaved = useCallback((key:string,packageId:string,update:LogisticsUpdate)=>{
    setBatch(old=>old && ({...old,hits:old.hits.map(hit=>
      hit.key===key && hit.row.packageId===packageId ? {...hit,row:applyLogisticsUpdate(hit.row,update)} : hit)}))
  },[])
  const contactSaved = useCallback((key:string, items:ContactWrite[]) => {
    const updates = new Map(items.map(item => [item.id, item]))
    setBatch(old => old && ({ ...old, hits: old.hits.map(hit => {
      const item = hit.key === key && updates.get(hit.row.id)
      if (!item || item.number !== hit.row.number) return hit
      const { contact } = item
      const countryCode = contact.country
      const country = countryOptions.find(c => c.code === countryCode)?.label || countryCode
      return { key, row: { ...hit.row, contact, countryCode, country } }
    }) }))
  }, [])
  const pickingSaved = useCallback((key: string, items: PickingWrite[]) => {
    const updates = new Map(items.map(item => [item.packageId, item]))
    setBatch(old => old && ({ ...old, hits: old.hits.map(hit => {
      const item = hit.key === key && updates.get(hit.row.packageId)
      return item ? { key, row: withPicking(hit.row, item) } : hit
    }) }))
  }, [])
  const printed = useCallback((key:string,job:Row)=>{
    // batchSetPrint returns no timestamp. Keep confirmation time distinct until the next list read.
    const time=new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,16)
    setBatch(old=>old && ({...old,hits:old.hits.map(hit=>{
      const r=hit.row
      if (hit.key!==key || r.packageId!==job.packageId || r.authId!==job.authId || r.tracking!==job.tracking) return hit
      return {...hit,row:{...r,isPrintMd:true,mdSignTimeStr:'',printConfirmedAt:time}}
    })}))
  },[])
  const shipped = useCallback((key: string, packageId: string) => {
    setBatch(old => old && ({ ...old, hits: old.hits.map(hit =>
      hit.key === key && hit.row.packageId === packageId && showOrderActions(hit.row)
        ? { key, row: { ...hit.row, state: 'shipped', contactState: 'shipped' } } : hit) }))
    setCatalogs(old => {
      const catalog = old[key]
      if (!catalog) return old
      const counts = { ...catalog.counts }
      if (counts.allocatedHasCount > 0) counts.allocatedHasCount--
      if (counts.commitSuccessNum != null) counts.commitSuccessNum++
      return { ...old, [key]: { ...catalog, counts } }
    })
  }, [])
  const selectedGroup = groups.find(g => g[0] === filters.state)?.[1]
  const pages = Math.max(1, Math.ceil((batch?.total || 0) / filters.pageSize))
  const offset = (pageNo - 1) * filters.pageSize
  function goPage(number: number) {
    if (!Number.isInteger(number) || number < 1 || number > pages) {
      setError('请输入 1 至 ' + pages + ' 之间的页码'); return
    }
    if (!busy && number !== pageNo) void run(view, number, 'page')
  }
  const pager = batch && <form className="order-pages total-pager" aria-label="订单总分页"
    onSubmit={e => { e.preventDefault(); goPage(Number(jump || pageNo)) }}>
    <span>{hits.length ? '第 ' + (offset + 1) + '–' + (offset + hits.length) + ' 条，' : ''}
      {batch.errors.length ? '已获取 ' : '共 '}{batch.total.toLocaleString('zh-CN')} 条记录</span>
    <button type="button" aria-label="首页" title="首页" disabled={pageNo <= 1} onClick={() => goPage(1)}>«</button>
    <button type="button" aria-label="上一页" title="上一页" disabled={pageNo <= 1} onClick={() => goPage(pageNo - 1)}>‹</button>
    <button type="button" aria-label="下一页" title="下一页" disabled={pageNo >= pages || !batch.more} onClick={() => goPage(pageNo + 1)}>›</button>
    <button type="button" aria-label="末页" title="末页" disabled={pageNo >= pages || !batch.more} onClick={() => goPage(pages)}>»</button>
    <button type="submit">前往</button>
    <input aria-label="页码" type="text" inputMode="numeric" pattern="[0-9]*" value={jump ?? String(pageNo)}
      onFocus={e => e.currentTarget.select()} onChange={e => setJump(e.target.value.replace(/\D/g, ''))}/>
    <span>/ {pages.toLocaleString('zh-CN')} 页</span>
    <select aria-label="每页条数" value={filters.pageSize} disabled={busy} onChange={e => changePageSize(Number(e.target.value))}>
      {pageSizes.map(n => <option key={n} value={n}>{n} 条/页</option>)}
    </select>
  </form>
  const searchHelp = query.searchType === 'orderId' ? '逗号或空格分隔，最多 ' + modes[query.orderSearchType].limit + ' 个订单号' : '输入' + fields[query.searchType] + '，跨分组搜索'
  if (!accounts.length) return <main className="orders orders-empty">
    <div><ParcelIcon/></div><h3>还没有启用店小秘账号</h3>
    <p>在设置的「店小秘子环境」中勾选配置并登录。</p>
    <button className="toolbar-button" onClick={goHome}>去配置</button>
  </main>
  return <main className="orders order-desk">
    <aside className="desk-sidebar" aria-label="订单分组">
      <div className="desk-side-title"><ParcelIcon/>订单分组</div>
      {groups.map(([key, label, field]) => <div key={key}>
        {key === 'processed' && <h3>运单号申请</h3>}
        {key === 'allocated_has' && <h3>待打单</h3>}
        {key === 'ship_failed' && <h3>已交运</h3>}
        {key === 'risk_control' && <h3>其他</h3>}
        <button aria-pressed={!searching && filters.state === key} disabled={!enabled.length || busy}
          onClick={() => group(key)} title={field ? '已启用账号的分组总数，不受店铺和日期筛选影响' : '不限时间'}>
          {label}{field && <span>{count(field)}</span>}
        </button>
      </div>)}
      <p>数量按启用账号汇总</p>
    </aside>
    <div className="desk-main" ref={top}>
      <section className="desk-panel">
        <div className="desk-head">
          <h2>店小秘订单</h2><small>已启用 {enabled.length} / {accounts.length}</small>
          <div className="desk-accounts">
            {accounts.map(p => {
              const key = profileKey(p), on = byKey.has(key), account = catalogs[key]?.account
              return <div className="desk-account" key={key} data-on={on}>
                <ProfileButton profile={p} name={name(p)}/>
                <button role="switch" aria-checked={on} onClick={() => toggle(key)}
                  title={name(p) + ' · ' + (account || p.browser) + (on ? ' · 停用订单查询' : ' · 启用订单查询')}>
                  <span>{name(p)}</span><i/>
                </button>
              </div>
            })}
          </div>
          <button className="desk-refresh" disabled={busy || loadingMeta || !enabled.length}
            title="清除已启用账号的订单、数量、店铺、组合和物流缓存并重新查询"
            onClick={() => {
              if (!canLeave()) return
              for (const key of byKey.keys()) runtime.invalidate(key)
              void run(view)
            }}>
            {loadingMeta ? '同步中…' : '刷新'}
          </button>
        </div>
        {enabled.map(p => {
          const key = profileKey(p), messages = catalogs[key]?.warnings
          return messages?.length ? <div key={key} className="desk-warning">
            {name(p)} · {messages.join('，')} <button onClick={() => void refreshMeta()} disabled={loadingMeta}>重试</button>
            <button onClick={() => void openDianxiaomi(p.browser, p.id, name(p)).catch(e => setError(errorText(e)))}>打开店小秘</button>
          </div> : null
        })}
        {!!enabled.length && <>
          <div className="desk-row">
            <h3>店铺</h3>
            <div className="desk-options shops">
              <button aria-pressed={!view.owner && !view.combo} disabled={busy} onClick={() => { setShopText(''); change({ shopId: '-1' }, '') }}>全部</button>
              {shopList.map(shop => <button key={shop.key + '/' + shop.id} disabled={busy}
                aria-pressed={chosen === shop} title={[title(shop.key), shop.name, shop.platform, shop.id].join(' · ')}
                onClick={() => { setShopText(''); change({shopId: shop.id}, shop.key) }}>
                <small>{title(shop.key)}</small>{shop.name}
              </button>)}
              {!matches.length && <small>{loadingMeta ? '加载店铺中…' : shopText ? '未找到匹配店铺' : '暂无店铺'}</small>}
            </div>
            <div className="desk-more">
              <input type="search" aria-label="筛选店铺" placeholder="查找店铺" value={shopText} onChange={e => setShopText(e.target.value)}/>
              {shops.length > 8 && !shopText && <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开 ' + shops.length + ' 家'}</button>}
            </div>
          </div>
          <ShopGroups active={view.combo} choose={selectCombo} busy={busy || loadingMeta}
            accounts={enabled.map(p => {
              const key = profileKey(p)
              return { key, label: title(key) === name(p) ? title(key) : title(key) + ' · ' + name(p), catalog: catalogs[key] || emptyCatalog }
            })}
            write={async (key, edit) => {
              const catalog = await usingAccount(key, async p => {
                await editShopGroup(p, edit)
                return queryCatalog(p)
              })
              setCatalogs(old => ({ ...old, [key]: catalog }))
              return catalog
            }}
            done={(message, uid, combo) => {
              if (view.combo?.uid === uid) selectCombo(combo)
              if (message) setError(message)
              else setBatchNotice(combo ? '已保存组合「' + combo.name + '」' : '已删除店铺组合')
            }}/>
          {!searching && <div className="desk-row">
            <h3>国家</h3>
            <div className="desk-options">
              <button disabled={busy} aria-pressed={!filters.country} onClick={() => change({ country: '' })}>全部</button>
              {countryOptions.slice(0, 12).map(({code, label}) => <button key={code} disabled={busy}
                aria-pressed={filters.country === code} onClick={() => change({ country: code })}>{label}</button>)}
              <select aria-label="更多国家和地区" value={filters.country} disabled={busy} onChange={e => change({ country: e.target.value })}>
                <option value="">更多国家</option>
                {countryOptions.map(({code, label}) => <option key={code} value={code}>{label} · {code}</option>)}
              </select>
            </div>
          </div>}
          <div className="desk-row">
            <h3>排序</h3><div className="desk-options">
              {sortFields(filters).map(field => {
                const on = filters.orderField === field
                return <button key={field} disabled={busy} aria-pressed={on} title="再次点击切换升降序"
                  onClick={() => change(nextSort(filters, field))}>
                  {sorts[field]} {on && (filters.ascending ? '↑' : '↓')}
                </button>
              })}
              {!searching && filters.startTime && <small className="desk-dates">近 90 天　{filters.startTime} 至 {filters.endTime}</small>}
            </div>
          </div>
          <form className="desk-row desk-search" onSubmit={e => { e.preventDefault(); submit() }}>
            <h3>搜索</h3>
            <div className="order-controls">
              <select aria-label="搜索方式" value={query.searchType} onChange={e => setQuery({ ...query, searchType: e.target.value as Search['searchType'] })}>
                {Object.entries(fields).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
              <input type="search" autoComplete="off" aria-label="搜索内容" value={query.content}
                onChange={e => { setQuery({ ...query, content: e.target.value }); setError('') }}
                onPaste={e => {
                  const value = e.clipboardData.getData('text')
                  if (query.searchType === 'orderId' && /[\r\n]/.test(value)) {
                    e.preventDefault()
                    const el = e.currentTarget
                    setQuery({ ...query, content: el.value.slice(0, el.selectionStart ?? 0) + value.replace(/[\r\n]+/g, ' ') + el.value.slice(el.selectionEnd ?? el.value.length) })
                  }
                }} placeholder={searchHelp}/>
              <select aria-label="匹配方式" value={query.orderSearchType} onChange={e => setQuery({ ...query, orderSearchType: e.target.value as Search['orderSearchType'] })}>
                {(['1','0','2'] as const).map(id => <option key={id} value={id}>{modes[id].label}</option>)}
              </select>
              <button type="submit" className="primary-button" disabled={busy}>{busy ? '查询中' : '搜索'}</button>
            </div>
            <button type="button" className="desk-reset" disabled={busy} onClick={() => {
              if (!canLeave()) return
              setQuery(initialSearch); setShopText(''); setExpanded(false); void run(initialView())
            }}>重置</button>
          </form>
        </>}
      </section>
      {error && <p role="alert" className="desk-warning">{error}</p>}
      {!enabled.length ? <p className="empty-page">请打开上方账号开关，选择参与查询的账号。</p> :
        <section className="order-results" aria-busy={busy}>
          {!searching && filters.state === 'processed' && <div className="apply-tabs" role="group" aria-label="运单号申请状态">
            {(['success', 'fail'] as const).map(status => <button type="button" key={status} disabled={busy}
              title="按启用账号汇总，不受店铺和国家筛选影响"
              aria-pressed={(filters.applyStatus || 'success') === status}
              onClick={() => change({applyStatus: status})}>
              {status === 'success' ? '申请成功' : '申请失败'} <b>{count(status === 'success' ? 'applySuccessNum' : 'applyFailNum')}</b>
            </button>)}
          </div>}
          <div className="batch-actions" role="group" aria-label="批量操作">
            {action &&
              <button type="button" className="audit-button" disabled={busy || transitionBusy || !selected.size}
                onClick={() => openTransition(action)}>{actionLabels[action].title}</button>}
            <BatchMenu labels={searching || ['-1','allocated_has','shipped','ship_failed'].includes(filters.state)} reapply={canRunPackageAction('reapply', filters)} providers={action === 'applyTracking'} disabled={busy || transitionBusy || !selected.size}
              onHold={canRunPackageAction('setVoided', filters) ? () => openTransition('setVoided') : undefined}
              choose={action => {
                if (action === 'reapply') return openTransition('reapply', true)
                if (action === 'provider') return openTransition('applyTracking', true)
                if (!canLeave()) return
                setError(''); setBatchNotice(''); setRetry(undefined); setBatchAction(action)
              }}/>
            <span role="status">{batchNotice}</span>
            {retry && !busy && <button className="toolbar-button" disabled={transitionBusy}
              onClick={()=>openTransition(retry.action,retry.provider,retry.ids)}>仅重试失败订单（{retry.ids.size}）</button>}
          </div>
          <div className="result-summary">
            <label className="select-orders" title="选择当前页的全部订单">
              <input type="checkbox" disabled={busy || !hits.length} checked={hits.length > 0 && selected.size === hits.length}
                ref={el => { if (el) el.indeterminate = !!selected.size && selected.size < hits.length }}
                onChange={e => setSelected(e.currentTarget.checked ? new Set(hits.keys()) : new Set())}/>
              全选 <span>已选 {selected.size} / {hits.length}</span>
            </label>
            <span>{view.combo && '「' + view.combo.name + '」 · '}{searching ? fields[view.request.searchType] + ' · ' + view.request.content : selectedGroup}
              {chosen && ' · ' + chosen.name}</span>
            {searching && <button disabled={busy} onClick={() => { setQuery(initialSearch); group(filters.state) }}>返回分组</button>}
            {pager}
          </div>
          {batch?.errors.map(({key, message}, index) => {
            const p = byKey.get(key)
            return p && <div className="order-error" key={key + index}>
              <p role="alert">{name(p)} · {message}</p>
              <button onClick={() => void run(view)}>重新查询</button>
              <button onClick={() => void openDianxiaomi(p.browser, p.id, name(p)).catch(e => setError(errorText(e)))}>打开店小秘</button>
            </div>
          })}
          {busy && !batch && <p className="empty-page" role="status">正在查询{view.combo?.name || (view.owner ? title(view.owner) : enabled.length + ' 个账号')}的订单…</p>}
          {batch && !hits.length && !batch.errors.length && <p className="empty-page">未找到匹配的订单</p>}
          {busy && batch && <span role="status">正在更新受影响的订单…</span>}
          {hits.map(({key, row}, i) => {
            const profile = byKey.get(key)
            return profile && <OrderCard key={key + '/' + (row.id || row.packageId || i)} row={row} profile={profile}
              sourceOwner={catalogs[key]?.sourceOwner || ''} profileName={name(profile)} accountName={title(key)} acquire={acquire} pending={pending.current} onSaved={pickingSaved} onShipped={shipped} onPrinted={printed} onContact={contactSaved} onLogistics={logisticsSaved}
              singleAction={singleActionFor(filters, row)} onSingle={openSingle}
              index={i} selected={selected.has(i)} onSelect={selectOne}/>
          })}
        </section>}
      <dialog ref={transitionDialog} className="ship-dialog audit-dialog" data-dock-hold aria-label={dialogTitle}
        onCancel={e => { if (submittingTransition.current) e.preventDefault() }}>
        <h3>{dialogTitle}</h3>
        {transitionBusy && <><progress max={progress.total || 1} value={progress.done}/><p role="status">{progress.text}</p></>}
        {single && <>
          {single.orderId && <p>订单 {single.orderId}</p>}
          <p>包裹 {single.number || single.packageId}</p>
          {transition.action === 'applyTracking' && <p>物流方式 {single.shipping}</p>}
        </>}
        {transition?.action === 'audit' && <p>确认审核 {transition.count} 个包裹？通过后将转入「待处理」。</p>}
        {transition?.action === 'applyTracking' && single && <p>确认使用该物流方式申请运单号？</p>}
        {transition?.action === 'applyTracking' && !single && <p>确认给 {transition.count} 个包裹申请运单号？将使用每个包裹当前的物流方式。</p>}
        {transition?.action === 'moveAllocated' && <p>确认将自营仓库的 {transition.count} 个包裹移入「待打单」？</p>}
        {transition?.action === 'setVoided' && <p>确认将 {transition.count} 个包裹移入「已搁置」？</p>}
        {transition?.action === 'recovery' && <p>确认解除这 {transition.count} 个包裹的搁置状态？</p>}
        <ul>{transition && Array.from(transition.groups, ([key, ids]) =>
          <li key={key}>{title(key)} · {ids.length} 个包裹</li>)}</ul>
        {!!transition?.skipped && <p>已排除 {transition.skipped} 个重复或不可操作的包裹。</p>}
        <div>
          <button type="button" className="toolbar-button" disabled={transitionBusy}
            onClick={() => transitionDialog.current?.close()}>取消</button>
          <button type="button" className="primary-button" disabled={transitionBusy} onClick={() => void confirmTransition()}>
            {transitionBusy ? '提交中…' : '确认' + (dialogLabels?.verb || '')}
          </button>
        </div>
      </dialog>
      {providerPlan && <BatchProvider plan={providerPlan} hits={hits} title={title} busy={transitionBusy}
        profileName={key => byKey.has(key) ? name(byKey.get(key)!) : key}
        pending={pending.current} saveProgress={progress.text} changed={logisticsSaved}
        changeTracking={(key, packageId, authId, committed) => usingAccount(key, p =>
          replaceTracking(p, packageId, authId, committed))}
        load={key => usingAccount(key, queryProviders)} submit={changes => void confirmTransition(changes)}
        close={() => setProviderPlan(undefined)}/>}
      {batchAction === 'labels' && <BatchLabels hits={hits.filter((_,i)=>selected.has(i))} profiles={byKey}
        acquire={acquire} pending={pending.current} title={title} onPrinted={printed} close={()=>setBatchAction(undefined)}/>}
      {batchAction === 'contacts' && <BatchContacts hits={hits.filter((_, i) => selected.has(i))}
        countries={countryOptions} title={title}
        submit={(key, state, items) => usingAccount(key, p => saveContactBatch(p, state, items))}
        applied={contactSaved} close={count => {
          setBatchAction(undefined)
          if (count) setBatchNotice('已保存 ' + count + ' 个包裹的收件人信息')
        }}/>}
      {batchAction === 'picking' && <BatchPicking hits={hits.filter((_, i) => selected.has(i))} title={title}
        submit={(key, items) => usingAccount(key, p => savePickingBatch(p, items))}
        applied={pickingSaved} close={count => {
          setBatchAction(undefined)
          if (count) setBatchNotice('已保存 ' + count + ' 个包裹的拣货说明')
        }}/>}
    </div>
  </main>
}
