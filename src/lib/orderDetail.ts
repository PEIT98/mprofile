import { isCommitted } from './batchAudit.ts'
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

// Product notes use the original package + product index. Never collapse
// separate entries even if all visible product fields and order numbers match.
export function detailLines(row:Row, goods:Goods[]) {
  const products=row.products
  const lines=Array.from(products,(p,index)=>({index, order:p.orderId || row.orderId, good:-1}))
  const used=new Set<number>()
  // Reserve exact row ids first. A SKU alone is only usable for a one-to-one match.
  for (const mode of ['sourceId','id','sourceSku','sku']) {
    const candidates=new Map<number,number[]>()
    const counts=new Map<number,number>()
    for (const line of lines) {
      if (line.good>=0) continue
      const p=products[line.index]
      const hits:number[]=[]
      goods.forEach((g,j)=>{
        if (used.has(j)) return
        const sameSource=!!g.source && p.packageId===g.source
        if (mode==='sourceId' || mode==='id') {
          if (!g.id || p.productRowId!==g.id || (mode==='sourceId' && !sameSource)) return
        } else {
          if (!p.sku || (p.sku!==g.sku && p.sku!==g.displaySku)) return
          if ((mode==='sourceSku' || g.source) && !sameSource) return
        }
        hits.push(j)
        counts.set(j,(counts.get(j) || 0)+1)
      })
      candidates.set(line.index,hits)
    }
    for (const [i,hits] of candidates) {
      if (hits.length!==1 || counts.get(hits[0])!==1) continue
      lines[i].good=hits[0]
      used.add(hits[0])
    }
  }
  // Also show products that are present only in the detail response.
  goods.forEach((g,j)=>{
    if (used.has(j)) return
    const possible=lines.some(l=>{
      if (l.index<0 || l.good>=0) return false
      const p=products[l.index]
      return (g.id && p.productRowId===g.id) || ((!g.source || g.source===p.packageId) &&
        p.sku && (p.sku===g.sku || p.sku===g.displaySku))
    })
    if (!possible) lines.push({index:-1,order:g.orderId || row.orderId,good:j})
  })
  return lines
}

export type LogisticsAction = { kind:'save'; state:'paid'|'approved' } | { kind:'reapply'; committed:boolean }
export type LogisticsUpdate = (Pick<Row,'authId'|'shipping'> & { tracking?:string }) | { number:string }

// The transport verifies the account and internal package ID. The visible XM
// number can change after reapplying for tracking, without changing that ID.
export function detailNumberUpdate(row:Row,d:Detail) {
  if (d.shopId && row.shopId && d.shopId.trim()!==row.shopId.trim()) {
    throw Error('详情与列表的店铺 ID 不一致，请刷新订单列表后重试')
  }
  if (row.hasParent && d.packageNumber && row.number!==d.packageNumber) {
    return {number:d.packageNumber}
  }
}

export function applyLogisticsUpdate(row:Row,update:LogisticsUpdate):Row {
  if (!('number' in update)) {
    if (!update.tracking) return {...row,...update}
    const changed=update.tracking!==row.tracking || update.authId!==row.authId
    return {...row,...update,applyTrackNumStatus:'success',
      ...(changed ? {isPrintMd:false,mdSignTimeStr:'',printConfirmedAt:undefined} : {})}
  }
  if (!row.hasParent || row.number===update.number) return row
  return {...row,number:update.number,products:row.products.map(p=>
    !p.child && p.packageId===row.packageId ? {...p,subNumber:update.number} : p)}
}

export function logisticsAction(row:Row,d:Detail):LogisticsAction {
  // A held package may still carry approved as its underlying state.
  const state = d.orderState || row.state
  if ((state==='paid' || state==='approved') && !d.voided && !row.voided &&
      !['voided','risk_control','refound','ship_failed'].includes(row.state)) {
    return {kind:'save',state}
  }
  return {kind:'reapply',committed:isCommitted(d.commitPlatformStatus || row.commitStatus,d.submitted || row.submitted)}
}
