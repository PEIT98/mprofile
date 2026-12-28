import type { Page, Row, Search } from './orderSearch'

export const groups = [
  ['-1', '全部订单', ''], ['paid', '待审核', 'paidCount'], ['approved', '待处理', 'approvedCount'],
  ['processed', '自营仓库', 'processedCount'], ['allocated_has', '有货', 'allocatedHasCount'],
  ['allocated_out', '缺货', 'allocatedOutCount'], ['shipped_time', '发货成功', 'commitSuccessNum'],
] as const
export const summaries = [['发货失败','commitFailNum'], ['风控中','riskControlCount'], ['已退款','refoundCount'], ['已搁置','voidedCount']] as const
export const sorts = {
  sku: '产品 SKU', order_create_time: '下单时间', order_timeout_time: '剩余发货时间', order_pay_time: '付款时间',
}
export type State = typeof groups[number][0]
export type Sort = keyof typeof sorts
export type Catalog = {
  account: string; shops: { id: string; name: string; platform: string }[]
  counts: Record<string, number>; warnings: string[]
}
export type Filters = {
  state: State; shopId: string; country: string; orderField: Sort; ascending: boolean
  startTime: string; endTime: string; mode: 'list' | 'catalog' | 'search'
}
export type OrderRequest = Search & { filters: Filters }
export const initialSearch: Search = { searchType: 'sellerComment', orderSearchType: '0', content: '' }
export const defaults: Filters = {
  mode: 'list', state: 'paid', shopId: '-1', country: '', orderField: 'order_pay_time', ascending: false,
  startTime: '', endTime: '',
}
export function dateRange(state: State, today = new Date()) {
  if (state !== '-1' && state !== 'shipped_time') return { startTime: '', endTime: '' }
  const end = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()))
  const start = new Date(end.getTime() - 89 * 86400000)
  return { startTime: start.toISOString().slice(0, 10), endTime: end.toISOString().slice(0, 10) }
}

const skuOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function compareRows(a: Row, b: Row, { orderField, ascending }: Filters) {
  const direction = ascending ? 1 : -1
  if (orderField === 'sku') {
    const left = a.products[0]?.sku || '', right = b.products[0]?.sku || ''
    return left && right ? direction * skuOrder.compare(left, right) : Number(!left) - Number(!right)
  }
  const millis = (n: number) => n > 0 && n < 1e11 ? n * 1000 : n
  const left = millis(a[orderField]), right = millis(b[orderField])
  return left && right ? direction * (left - right) : Number(!left) - Number(!right)
}

export type Cursor = { key: string; page: number; offset: number; data?: Page; total?: number; done?: boolean }
export type Hit = { key: string; row: Row }
export type Batch = { hits: Hit[]; next: Cursor[]; errors: { key: string; message: string }[]; total: number; more: boolean }
export const batchSize = 100

// Merge sorted streams. Advance an account only when its current page is consumed.
export async function mergePage(input: Cursor[], filters: Filters, read: (key: string, page: number) => Promise<Page>, limit = batchSize): Promise<Batch> {
  const next = input.map(cursor => ({ ...cursor }))
  const hits: Hit[] = [], errors: Batch['errors'] = []
  const compare = (a: Row, b: Row) => compareRows(a, b, filters)
  async function fill(c: Cursor) {
    try {
      const data = await read(c.key, c.page)
      c.total = data.total
      c.data = { ...data, rows: [...data.rows].sort(compare) }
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
