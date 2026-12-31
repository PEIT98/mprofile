import { runSeries } from './dxm/queue.ts'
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
export type ContactRoute = 'paid' | 'approved' | 'single' | 'email'
export type ContactJob = { key: string; route: ContactRoute; items: ContactWrite[] }
export type ContactSubmit = (key: string, route: ContactRoute, items: ContactWrite[]) => Promise<ContactResult[]>
export type Entry = {
  key: string; id: string; number: string; orderId: string; route: Exclude<ContactRoute, 'email'>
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
    if (!row.hasParent || row.packageId !== id || !/^[1-9]\d{0,31}$/.test(id) || !number || !contactState || duplicate.has(key + '/' + number)) {
      issue = '包裹标识或状态不完整，请重新查询'
    } else if (!contact) issue = '缺少完整收件信息，请在店小秘核对'
    else if (fields.some(k => /\*{3,}/.test(contact[k]))) issue = '收件信息已脱敏，请在店小秘核对'
    const original = contact ?? blank
    // The batch endpoint is reserved for unsubmitted, active paid/approved orders.
    // For a complete parent, id is also the packageId required by the single endpoint.
    const route: ContactRoute = !row.submitted && (!row.commitStatus || row.commitStatus === 'uncommit')
      && !row.voided && !row.removed && row.state === contactState
      && (contactState === 'paid' || contactState === 'approved') ? contactState : 'single'
    return [{ key, id, number, orderId, route, original, contact:original, issue, saved:false, error:'' }]
  })
}

export function editContact(entries: Entry[], field: Field, value: string, target?: number) {
  return entries.map((entry, index) =>
    entry.saved || entry.issue ||
    (target !== undefined && target !== index) || entry.contact[field] === value
      ? entry : { ...entry, error: '', contact: { ...entry.contact, [field]: value } })
}

export function contactBatches(entries: Entry[]) {
  const accounts = new Map<string, Map<ContactRoute, ContactWrite[]>>()
  const jobs: ContactJob[] = []
  let singles = 0
  let count = 0, cleared = 0, invalid = ''
  for (const { key, route, id, number, original, contact, issue, saved } of entries) {
    if (issue || saved || !fields.some(k => contact[k] !== original[k])) continue
    const addressChanged = fields.some(k => k !== 'email' && contact[k] !== original[k])
    if ((route !== 'single' || addressChanged) &&
        (!contact.contactPerson.trim() || !contact.detailAddress.trim() || !/^[A-Z]{2}$/.test(contact.country))) {
      invalid ||= number + ' 请填写姓名、国家及地址1'
    }
    if (fields.some(k => original[k].trim() && !contact[k].trim())) cleared++
    const item = { id, number, contact }
    if (route === 'single') {
      if (addressChanged) jobs.push({ key, route, items: [item] })
      if (contact.email !== original.email) jobs.push({ key, route: 'email', items: [item] })
      singles++
    } else {
      const states = accounts.get(key) ?? new Map<ContactRoute, ContactWrite[]>()
      let items = states.get(route)
      if (!items) {
        items = []
        states.set(route, items)
        accounts.set(key, states)
        jobs.push({ key, route, items })
      }
      items.push(item)
    }
    count++
  }
  return { accounts, jobs, count, singles, invalid, cleared }
}

// Only advance the snapshot for fields that were acknowledged by this endpoint.
export function applyContactResult(entries: Entry[], job: ContactJob, results: ContactResult[]) {
  const byNumber = new Map(results.map(r => [r.number, r]))
  const items = new Map(job.items.map(item => [item.id, item]))
  const updates: ContactWrite[] = []
  const next = entries.map(e => {
    const item = items.get(e.id)
    if (e.key !== job.key || !item || item.number !== e.number) return e
    const result = byNumber.get(e.number)
    if (result?.saved !== true) {
      const label = job.route === 'email' ? '邮箱' : job.route === 'single' ? '地址' : '收件信息'
      const error = label + '：' + (result?.message || '未确认，请重新查询核对')
      return { ...e, error: [e.error, error].filter(Boolean).join('；') }
    }
    const original = job.route === 'email' ? { ...e.original, email: item.contact.email }
      : job.route === 'single' ? { ...item.contact, email: e.original.email } : item.contact
    updates.push({ ...item, contact: original })
    return { ...e, original, saved: fields.every(k => e.contact[k] === original[k]) }
  })
  return { next, updates }
}

const individual = (route: ContactRoute) => route === 'single' || route === 'email'

// Keep address and email updates ordered within one account.
export async function runContactJobs(
  jobs: ContactJob[], submit: ContactSubmit,
  onResult: (job: ContactJob, results: ContactResult[]) => void,
  stopped: () => boolean,
  pause?: () => Promise<void>,
) {
  const groups = new Map<string, ContactJob[]>()
  for (const job of jobs) {
    const list = groups.get(job.key) ?? []
    list.push(job)
    groups.set(job.key, list)
  }
  await runSeries(groups, async (_, job) => {
    let results: ContactResult[]
    try {
      results = await submit(job.key, job.route, job.items)
    } catch (error) {
      results = job.items.map(({number}) => ({
        number, saved: false, message: error instanceof Error ? error.message : String(error),
      }))
    }
    onResult(job, results)
  }, stopped, pause, (a,b) => individual(a.route) || individual(b.route))
}
