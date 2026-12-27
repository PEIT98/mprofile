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

export type Product = {
  name: string; sku: string; image: string; price: string; unit: string; quantity: string; attrs: string[]
}
export type Remark = {
  content: string; color: string; operator: string; time: number; picking: boolean; orderId: string
}
export type Row = {
  shop: string; orderId: string; number: string; products: Product[]; comments: Remark[]
}
export type Page = { rows: Row[]; total: number; pages: number }
