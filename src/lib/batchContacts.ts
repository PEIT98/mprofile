import type { Hit } from './orderDesk.ts'

export const contactLabels = {
  contactPerson: '姓名', phoneNumber: '电话', mobile: '手机', email: '邮箱',
  companyName: '公司', taxNumber: '税号', country: '国家', province: '省州',
  city: '城市', district: '区/县', zip: '邮编', detailAddress: '地址1',
  address2: '地址2', apartmentNumber: '门牌号', shortAddress: '短地址',
}
export type Field = keyof typeof contactLabels
export type Contact = Record<Field, string>
export type ContactWrite = { id: string; number: string; contact: Contact }
export type ContactResult = { number: string; saved: boolean; message: string }
export type Entry = {
  key: string; id: string; number: string; orderId: string; state: string
  original: Contact; contact: Contact; issue: string; saved: boolean; error: string
}
const fields = Object.keys(contactLabels) as Field[]
const blank = Object.fromEntries(fields.map(k => [k, ''])) as Contact
export function contactEntries(hits: Hit[]): Entry[] {
  const ids = new Set<string>()
  const numbers = new Set<string>()
  const duplicate = new Set<string>()
  for (const {key, row} of hits) {
    const token = key + '/' + row.number
    if (numbers.has(token)) duplicate.add(token)
    numbers.add(token)
  }
  return hits.flatMap(({key,row}) => {
    const { id, number, orderId, contact, contactState } = row
    const token = key + '/' + id
    if (id && ids.has(token)) return []
    ids.add(token)
    let issue = ''
    if (!row.hasParent || !/^[1-9]\d{0,31}$/.test(id) || !number || !contactState || duplicate.has(key + '/' + number)) {
      issue = '包裹标识或状态不完整，请重新查询'
    } else if (!contact) issue = '缺少完整收件信息，请在店小秘核对'
    else if (fields.some(k => /\*{3,}/.test(contact[k]))) issue = '收件信息已脱敏，请在店小秘核对'
    const original = contact ?? blank
    return [{ key, id, number, orderId, state: contactState || '', original, contact:original, issue, saved:false, error:'' }]
  })
}

export function editContact(entries: Entry[], field: Field, value: string, target?: number) {
  return entries.map((entry, index) =>
    entry.saved || entry.issue || (target !== undefined && target !== index) || entry.contact[field] === value
      ? entry : { ...entry, error: '', contact: { ...entry.contact, [field]: value } })
}

export function contactBatches(entries: Entry[]) {
  const accounts = new Map<string, Map<string, ContactWrite[]>>()
  let count = 0, cleared = 0, invalid = ''
  for (const { key, state, id, number, original, contact, issue, saved } of entries) {
    if (issue || saved || !fields.some(k => contact[k] !== original[k])) continue
    if (!contact.contactPerson.trim() || !contact.detailAddress.trim() || !/^[A-Z]{2}$/.test(contact.country)) {
      invalid ||= number + ' 请填写姓名、国家及地址1'
    }
    if (fields.some(k => original[k].trim() && !contact[k].trim())) cleared++
    const states = accounts.get(key) ?? new Map<string, ContactWrite[]>()
    const items = states.get(state) ?? []
    items.push({id, number, contact})
    states.set(state, items)
    accounts.set(key, states)
    count++
  }
  return { accounts, count, invalid, cleared }
}
