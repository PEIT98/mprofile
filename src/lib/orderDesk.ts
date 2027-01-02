import type { Page, Row, Search } from './orderSearch'

export const groups = [
  ['-1', '全部订单', ''], ['paid', '待审核', 'paidCount'], ['approved', '待处理', 'approvedCount'],
  ['processed', '自营仓库', 'processedCount'], ['allocated_has', '有货', 'allocatedHasCount'],
  ['allocated_out', '缺货', 'allocatedOutCount'],
  ['ship_failed', '发货失败', 'commitFailNum'], ['shipped', '发货成功', 'commitSuccessNum'],
  ['risk_control', '风控中', 'riskControlCount'], ['refound', '已退款', 'refoundCount'],
  ['voided', '已搁置', 'voidedCount'],
] as const
export const sorts = {
  sku: '产品 SKU', order_create_time: '下单时间', order_timeout_time: '剩余发货时间', order_pay_time: '付款时间',
  shipped_time: '发货时间', refunded_time: '退款时间', id: '包裹 ID',
}
export type State = typeof groups[number][0]
export type Sort = keyof typeof sorts
export type ShopGroup = { id: string; name: string; shopIds: string[] }
export type Catalog = {
  sourceOwner?:string
  shopGroups?: ShopGroup[]
  account: string; shops: { id: string; name: string; platform: string }[]
  counts: Record<string, number>; warnings: string[]
}
export type Filters = {
  applyStatus?: 'success' | 'fail'
  pageSize: number; state: State; shopId: string; country: string; orderField: Sort; ascending: boolean
  startTime: string; endTime: string; mode: 'list' | 'catalog' | 'search'
}
export type OrderRequest = Search & { filters: Filters }
export const initialSearch: Search = { searchType: 'sellerComment', orderSearchType: '0', content: '' }
export const defaults: Filters = {
  pageSize: 100, mode: 'list', state: 'paid', shopId: '-1', country: '', orderField: 'order_pay_time', ascending: true,
  startTime: '', endTime: '',
}
export function dateRange(state: State, today = new Date()) {
  if (state !== 'shipped') return { startTime: '', endTime: '' }
  const end = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()))
  const start = new Date(end.getTime() - 89 * 86400000)
  return { startTime: start.toISOString().slice(0, 10), endTime: end.toISOString().slice(0, 10) }
}

// The UI group is not always the value submitted as state.
export function groupFilters(state: State, today = new Date()) {
  const base = { mode: 'list' as const, applyStatus: 'success' as const, state, ...dateRange(state, today) }
  if (state === '-1') {
    return { ...base, orderField: 'order_create_time' as const, ascending: false, pageSize: 300 }
  }
  const [orderField, ascending]: [Sort, boolean] =
    state === 'allocated_has' || state === 'allocated_out' ? ['order_timeout_time', true] :
    state === 'shipped' ? ['shipped_time', false] :
    state === 'refound' ? ['refunded_time', false] :
    state === 'voided' ? ['id', false] :
    state === 'risk_control' ? ['order_create_time', true] :
    ['order_pay_time', true]
  return { ...base, orderField, ascending }
}

export function nextSort(filters: Filters, orderField: Sort) {
  const ascending = filters.orderField === orderField ? !filters.ascending :
    orderField === 'sku' || orderField === 'order_timeout_time'
  return { orderField, ascending }
}

export function sortFields(filters: Filters): Sort[] {
  const fields: Sort[] = ['sku', 'order_create_time', 'order_timeout_time', 'order_pay_time']
  const preferred = groupFilters(filters.state).orderField
  if (filters.mode === 'list' && !fields.includes(preferred)) fields.push(preferred)
  return fields
}

const skuOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function compareRows(a: Row, b: Row, { orderField, ascending }: Filters) {
  const direction = ascending ? 1 : -1
  if (orderField === 'id') {
    // Compare decimal IDs without losing precision in Number.
    const left = a.id || a.packageId, right = b.id || b.packageId
    return direction * (left.length - right.length || (left < right ? -1 : left > right ? 1 : 0))
  }
  if (orderField === 'sku') {
    const left = a.products[0]?.sku || '', right = b.products[0]?.sku || ''
    return left && right ? direction * skuOrder.compare(left, right) : Number(!left) - Number(!right)
  }
  const millis = (n: number) => n > 0 && n < 1e11 ? n * 1000 : n
  const left = millis(a[orderField]), right = millis(b[orderField])
  return left && right ? direction * (left - right) : Number(!left) - Number(!right)
}

export type Cursor = { key: string; page: number; offset: number; data?: Page; total?: number; size?: number; done?: boolean }
export type Hit = { key: string; row: Row }
export type Batch = { hits: Hit[]; next: Cursor[]; errors: { key: string; message: string }[]; total: number; more: boolean }
export const pageSizes = [20, 50, 100, 200, 300]
type PageContext = State | 'search'
const pageSizeKey = (context: PageContext) => 'mprofile.orders.pageSize.v1.' + context

export function readPageSize(context: PageContext, fallback: number, store?: Pick<Storage, 'getItem'>) {
  try {
    const saved = Number((store ?? localStorage).getItem(pageSizeKey(context)))
    if (pageSizes.includes(saved)) return saved
  } catch { /* Use the preset when local storage is unavailable. */ }
  return fallback
}

export function savePageSize(context: PageContext, size: number, store?: Pick<Storage, 'setItem'>) {
  if (!pageSizes.includes(size)) return false
  try {
    const storage = store ?? localStorage
    storage.setItem(pageSizeKey(context), String(size))
    return true
  } catch { return false }
}

export function savedGroupFilters(state: State, store?: Pick<Storage, 'getItem'>) {
  const preset = { pageSize: defaults.pageSize, ...groupFilters(state) }
  return { ...preset, pageSize: readPageSize(state, preset.pageSize, store) }
}

// Merge sorted streams. Advance an account only when its current page is consumed.
export async function mergePage(input: Cursor[], filters: Filters, read: (key: string, page: number) => Promise<Page>, limit = filters.pageSize): Promise<Batch> {
  const next = input.map(cursor => ({ ...cursor }))
  const hits: Hit[] = [], errors: Batch['errors'] = []
  const compare = (a: Row, b: Row) => compareRows(a, b, filters)
  async function fill(c: Cursor) {
    try {
      const data = await read(c.key, c.page)
      c.total = data.total
      c.size = data.pageSize || filters.pageSize
      // The API sorts before pagination. Preserve its order, including ties and
      // secondary sort keys that are not projected into Row.
      c.data = data
      if (!data.rows.length || c.offset >= data.rows.length) c.done = true
    } catch (e) {
      errors.push({ key: c.key, message: e instanceof Error ? e.message : String(e) })
      c.done = true
    }
  }
  while (hits.length < limit) {
    const missing = next.filter(c => !c.done && !c.data)
    if (missing.length) await Promise.all(missing.map(fill))
    let best: Cursor | undefined
    for (const c of next) {
      if (c.done || !c.data) continue
      if (!best || compare(c.data.rows[c.offset], best.data!.rows[best.offset]) < 0) best = c
    }
    if (!best || !best.data) break
    hits.push({ key: best.key, row: best.data.rows[best.offset++] })
    if (best.offset >= best.data.rows.length) {
      if (best.page >= best.data.pages) best.done = true
      else { best.page++; best.offset = 0 }
      best.data = undefined
    }
  }
  return { hits, next, errors, total: next.reduce((n, c) => n + (c.total || 0), 0), more: next.some(c => !c.done) }
}

// Locate a global page without fetching every earlier page. At most one prefix
// per step is discarded: its last row ranks within the remaining skip count.
export async function locatePage(sources: Cursor[], filters: Filters, read: (key: string, page: number) => Promise<Page>, page: number): Promise<Cursor[]> {
  const streams = sources.filter(c => c.total != null).map(c => ({
    key: c.key, total: c.total!, size: c.size || filters.pageSize, position: 0,
    cache: new Map<number, Page>(),
  }))
  const total = streams.reduce((n, s) => n + s.total, 0)
  const rank = (page - 1) * filters.pageSize
  if (rank < 0 || rank >= total) throw Error('页码超出范围')
  const reverse = rank > total / 2
  const direction = reverse ? -1 : 1
  let skip = reverse ? total - rank : rank
  while (skip > 0) {
    const active = streams.filter(s => s.position < s.total)
    if (active.length === 1) { active[0].position += skip; break }
    const step = Math.max(1, Math.floor(skip / active.length))
    const probes = await Promise.all(active.map(async stream => {
      const take = Math.min(step, stream.total - stream.position)
      const at = reverse ? stream.total - stream.position - take : stream.position + take - 1
      const number = Math.floor(at / stream.size) + 1
      let data = stream.cache.get(number)
      if (!data) {
        const loaded = await read(stream.key, number)
        if (loaded.total !== stream.total) throw Error('订单数量已变化，请刷新后再跳页')
        data = loaded
        if (stream.cache.size >= 3) stream.cache.delete(stream.cache.keys().next().value!)
        stream.cache.set(number, data)
      }
      const row = data.rows[at % stream.size]
      if (!row) throw Error('订单页已变化，请刷新后再跳页')
      return { stream, row, take }
    }))
    const best = probes.reduce((a,b) => {
      const cmp = compareRows(a.row, b.row, filters) * direction
      return cmp < 0 || (cmp === 0 && !reverse) ? a : b
    })
    best.stream.position += best.take
    skip -= best.take
  }
  return streams.map(({key, total, size, position, cache}) => {
    const start = reverse ? total - position : position
    const number = Math.floor(start / size) + 1
    return { key, total, size, page: number, offset: start % size, done: start >= total, data: cache.get(number) }
  })
}
