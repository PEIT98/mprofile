import type { Contact } from './batchContacts'
export const fields = {
  orderId: '订单号', packageNumber: '包裹号', fCode: '物流号', sku: '平台SKU',
  sellerComment: '备注', contactName: '收件人', email: '邮箱',
}
export const modes = {
  '0': { label: '模糊匹配', limit: 30 },
  '1': { label: '精确匹配', limit: 1000 },
  '2': { label: '完全匹配', limit: 200 },
}
export type Search = { content: string; searchType: keyof typeof fields; orderSearchType: keyof typeof modes }
export function prepare(query: Search): Search {
  let content = query.content.trim()
  if (query.searchType === 'orderId') {
    const parts = content.split(/[,，\s]+/).filter(Boolean)
    const mode = modes[query.orderSearchType]
    if (parts.length > mode.limit) throw Error(mode.label + '最多支持 ' + mode.limit + ' 个订单号，当前 ' + parts.length + ' 个')
    content = parts.join(',')
  }
  if (!content) throw Error('请输入' + fields[query.searchType])
  return { ...query, content }
}

export const stateNames: Record<string, string> = {
  approved: '待处理', paid: '待审核', processed: '运单号申请', allocated_has: '待打单有货',
  allocated_out: '待打单缺货', shipped: '发货成功', refound: '已退款',
  ship_failed: '发货失败', risk_control: '风控中', voided: '已搁置',
}
export function orderStateLabel({ state, voided }: Pick<Row, 'state' | 'voided'>): string {
  if (state === 'approved' && voided) return '已搁置'
  return Object.hasOwn(stateNames, state) ? stateNames[state] : state || '状态未知'
}

export type Product = {
  original: string; child: boolean; subNumber: string
  packageId: string; orderId: string; index: number
  platform?:string; goodsId?:string; productRowId?: string; name: string; sku: string; image: string; price: string; unit: string; quantity: string; attrs: string[]
}
export type Remark = {
  packageId: string
  content: string; color: string; operator: string; time: number; picking: boolean; orderId: string
}
export type Row = {
  contact?: Contact; contactState?: string; commitStatus?: string
  id: string; shipped_time: number; refunded_time: number
  order_create_time: number; order_pay_time: number; order_timeout_time: number
  countryCode: string; shopId: string
  orderAmount: string; orderUnit: string
  submitted: boolean; authId: string
  applyTrackNumStatus?: string; isPrintMd?: boolean; mdSignTimeStr?: string; printConfirmedAt?: string
  childCount: number; times: { label: string; time: string }[]
  packageId: string; hasParent: boolean; state: string; voided: boolean; removed: boolean; country: string; shipping: string; tracking: string
  shop: string; orderId: string; number: string; products: Product[]; comments: Remark[]
}
export type Page = { pageSize?: number; rows: Row[]; total: number; pages: number }

export function orderTotal({ orderAmount, orderUnit }: Pick<Row, 'orderAmount' | 'orderUnit'>): string {
  const amount = orderAmount.trim()
  if (!/^-?\d+(\.\d+)?$/.test(amount)) return '—'
  const [whole, fraction = ''] = amount.split('.')
  return [orderUnit.trim(), whole + '.' + fraction.padEnd(2, '0')].filter(Boolean).join(' ')
}

export function showOrderActions(row: Pick<Row, 'state' | 'voided' | 'removed'>) {
  return row.state === 'allocated_has' && !row.voided && !row.removed
}

export function showLabelStatus(row: Row) {
  return !row.voided && !row.removed && ['allocated_has','allocated_out','shipped','ship_failed'].includes(row.state)
}

export function canPrintLabel(row: Row) {
  return showLabelStatus(row) && row.state !== 'allocated_out' && row.hasParent &&
    /^[1-9]\d{0,31}$/.test(row.packageId) && /^[1-9]\d{0,31}$/.test(row.authId) &&
    row.applyTrackNumStatus === 'success'
}

export function labelStatusText(row: Row) {
  if (!row.isPrintMd) return '未打印面单'
  if (row.mdSignTimeStr) return '已打印面单\n' + row.mdSignTimeStr
  return row.printConfirmedAt ? '已打印面单\n本次确认 ' + row.printConfirmedAt : '已打印面单'
}

export function markShipped(page: Page, packageId: string): Page {
  return {
    ...page,
    rows: page.rows.map(row => row.packageId === packageId && showOrderActions(row)
      ? { ...row, state: 'shipped' }
      : row),
  }
}
