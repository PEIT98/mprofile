import { contactEntries, type Contact } from './batchContacts.ts'
import type { Row } from './orderSearch.ts'

export const customsLabels = {
  nameCh:'中文名称', nameEn:'英文名称', declaredValue:'申报单价 (USD)', weight:'单件重量 (g)',
  exportDeclaredValue:'出口金额 (USD)', mid:'制造商识别码', material:'材质', purpose:'用途',
  hsCode:'海关编码', inHsCode:'进口海关编码', cpscTemplateId:'CPSC 模板 ID', cpscTemplateName:'CPSC 模板名称',
  mpid:'M-PID', nspid:'NS-PID', spid:'S-PID', eudrCode:'EUDR 编码', eudrRef:'EUDR 参考号',
}
export type CustomsField = keyof typeof customsLabels
export type Customs = Record<CustomsField | 'isBattery' | 'isAneroidMarkup' | 'isSpecialGoods', string>
export type FormValues = Customs & { declaredCurr?: string }
export type Goods = {
  id:string; source:string; orderId:string; sku:string; subSku:string; displaySku:string; name:string; quantity:string; form:Customs
  price:string; unit:string; image:string; original:string; attrs:string[]
}
export type Template = { name:string; form:Customs }
export type Detail = {
  orderId:string; orderState:string; packageNumber:string; orderAmount:string; orderUnit:string; shopId:string
  platform:string; shop:string; buyerName:string; buyerAccount:string; submitted:boolean; voided:boolean; removed:boolean
  buyerSelectProvider:string; agentProviderName:string; agent:string; provider:string; trackingNumber:string
  newTrackingNumber:string; agentTrackNum:string; logisticFee:string; logisticFeeErr:string; applyTrackNumStatus:string
  commitPlatformStatus:string; address:Contact; complete:boolean; progress:boolean[]
  goods:Goods[]; manual:FormValues | null; manualActive:boolean
}
export type CustomsChange = { action:'cancel' | 'manual' | 'product'; fields:Record<string,string> }

export function detailContact(key:string, row:Row, d:Detail) {
  const entry = contactEntries([{key,row:{
    ...row, id:row.packageId, hasParent:true, number:d.packageNumber || row.number,
    contactState:d.orderState, contact:d.complete ? d.address : undefined,
    submitted:row.submitted || d.submitted, voided:row.voided || d.voided, removed:row.removed || d.removed,
    commitStatus:d.commitPlatformStatus.trim().toLowerCase() || row.commitStatus,
  }}])[0]
  if (!d.complete) entry.contact = entry.original = d.address
  return entry
}

export function formSummary(f:FormValues, quantity:string) {
  const count = Number(quantity)
  const amount = Number(f.declaredValue) * count
  const weight = Number(f.weight) * count
  return [f.nameCh, f.nameEn, count && f.declaredValue && Number.isFinite(amount) ? amount.toFixed(2) + ' USD' : '',
    count && f.weight && Number.isFinite(weight) ? Number(weight.toFixed(3)) + ' g' : '', f.hsCode].filter(Boolean).join(' / ') || '未填写'
}

export function customsChange(f:FormValues, product?:Goods, all=false): CustomsChange {
  if (!f.nameCh.trim() || !f.nameEn.trim()) throw Error('请填写中英文名称')
  if ([f.weight,f.declaredValue,f.exportDeclaredValue || '0'].some(v=> !/^\d+(\.\d+)?$/.test(v) || !Number.isFinite(Number(v)))
      || Number(f.weight)<=0 || Number(f.declaredValue)<=0) throw Error('申报单价和重量应大于零，出口金额不能为负数')
  const {declaredCurr, ...attributes} = f
  attributes.exportDeclaredValue ||= '0'
  if (product) {
    const {sku,subSku,displaySku} = product
    if (!sku) throw Error('缺少商品 SKU，无法修改')
    return {action:'product',fields:{...attributes, sku,subSku,displaySku,isAddProduct:all?'1':'0'}}
  }
  if (!declaredCurr || !/^[1-9]\d*$/.test(declaredCurr)) throw Error('申报数量需为正整数')
  return {action:'manual',fields:{...attributes,declaredCurr}}
}

// A merged parent can repeat a child's products under new row ids.
// Keep both note keys, but show the product once when the child mirrors it.
export function detailLines(row:Row, goods:Goods[]) {
  const products=row.products
  const mirrors=new Map<number,number>()
  const hidden=new Set<number>()
  if (row.merged) products.forEach((p,i)=>{
    if (p.child || !p.orderId || !p.sku || !p.quantity || goods.some(g=>g.id && g.id===p.productRowId)
      && goods.some(g=>products.some(q=>q.child && q.orderId===p.orderId && q.sku===p.sku && g.id && g.id===q.productRowId))) return
    const j=products.findIndex((q,k)=>q.child && !mirrors.has(k) && q.orderId===p.orderId && q.sku===p.sku
      && q.price===p.price && q.quantity===p.quantity && q.unit===p.unit && q.attrs.join('\n')===p.attrs.join('\n'))
    if (j>=0) { mirrors.set(j,i); hidden.add(i) }
  })
  const lines=[...products].flatMap((p,i)=>hidden.has(i)?[]:[{index:i, mirror:mirrors.get(i), order:p.orderId||row.orderId, good:-1}])
  const used=new Set<number>()
  // Reserve exact product ids before attempting a SKU fallback on any row.
  for (const mode of ['id','source','unique']) {
    for (const line of lines) {
      if (line.good>=0) continue
      const p=products[line.index]
      const other=line.mirror==null?undefined:products[line.mirror]
      const hits=goods.flatMap((g,j)=>{
        if (used.has(j)) return []
        const sameSource=[p.packageId,other?.packageId].includes(g.source)
        if (mode==='id') return g.id && [p.productRowId,other?.productRowId].includes(g.id) ? [j] : []
        if (!p.sku || ![g.sku,g.displaySku].includes(p.sku)) return []
        if (mode==='source' && !sameSource) return []
        if (mode==='unique' && g.source && !sameSource) return []
        return [j]
      })
      if (hits.length!==1) continue
      if (mode==='unique' && lines.some(l=>l!==line && l.good<0 && products[l.index].sku===p.sku)) continue
      line.good=hits[0]
      used.add(line.good)
    }
  }
  goods.forEach((g,j)=>{
    if (!used.has(j) && !products.some(p=>p.sku && [g.sku,g.displaySku].includes(p.sku))) {
      lines.push({index:-1,mirror:undefined,order:g.orderId || row.orderId,good:j})
    }
  })
  return lines
}
