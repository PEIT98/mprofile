import type { Product, Row } from './orderSearch.ts'

export const colors = ['009926','F00','0005FD','FF5800','8E0075','FF6666','FFCAC5','00D0FF']
export type Tag = { name: string; remark?: string; state?: string }
type Groups = Record<string, Record<string, Tag[]>>
type Draft = { groups: Groups; other: string; color: string; issue: string }
const marker = '[参数]'
const validId = (id: string) => /^[1-9]\d*$/.test(id)
function isMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// The text outside the GZ-tools block belongs to the picker, once per parent.
export function readPicking(row: Row): Draft {
  const notes = row.comments.filter(c => c.picking && c.packageId === row.packageId)
  const note = notes[0]
  const raw = note?.content || ''
  const groups: Groups = Object.create(null)
  let issue = ''
  if (!row.hasParent || !validId(row.packageId)) issue = '未找到完整父包裹，暂不能保存'
  if (notes.length > 1 || (!note && row.comments.some(c => c.picking && c.content))) {
    issue = '存在独立的配货备注，请在店小秘核对后编辑'
  }
  let other = raw
  if (raw.includes(marker)) {
    const parts = raw.split(marker)
    other = (parts[0] + (parts[2] || '')).replace(/^\s*\n/, '')
    try {
      if (parts.length !== 3) throw Error()
      const data = JSON.parse(parts[1])
      for (const obj of Array.isArray(data) ? data : [data]) {
        if (!isMap(obj)) throw Error()
        for (const [id, entries] of Object.entries(obj)) {
          if (!isMap(entries)) throw Error()
          const group = groups[id] ??= Object.create(null)
          for (const [index, tags] of Object.entries(entries)) {
            if (!/^\d+$/.test(index) || !Array.isArray(tags) || tags.some(t =>
              !isMap(t) || typeof t.name !== 'string' || (t.remark != null && typeof t.remark !== 'string')
            )) throw Error()
            group[index] = [...(group[index] || []), ...tags]
          }
        }
      }
    } catch {
      issue = '原备注格式异常，为避免覆盖请在店小秘编辑'
    }
  }
  const color = /^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(note?.color) ? note.color.toUpperCase() : colors[0]
  return { groups, other, color: color === 'FF0000' ? 'F00' : color, issue }
}

export function tagsFor(draft: Draft, product: Product): Tag[] {
  const { packageId, orderId, index } = product
  return draft.groups[packageId]?.[index] ?? draft.groups[orderId]?.[index] ?? []
}

export function pickingMark(draft: Draft, products: Product[]) {
  if (draft.other.trim()) return '拣'
  const hasTags = products.some(product => tagsFor(draft, product).some(tag =>
    tag.remark?.trim() || (tag.name.trim() && tag.name.trim() !== '产品备注')))
  return hasTags ? '拣' : '无'
}

export function changeTags(draft: Draft, product: Product, tags: Tag[]): Draft {
  const { packageId, index } = product
  const groups = Object.assign(Object.create(null), draft.groups)
  groups[packageId] = { ...groups[packageId], [index]: tags }
  return { ...draft, groups }
}

export function parseInput(text: string): Tag {
  const id = text.match(/\d{19}/)?.[0]
  return id ? { name: id, remark: text.replace(id, '').trim() } : { name: '产品备注', remark: text }
}

export function encodePicking(draft: Draft, products: Product[]) {
  if (draft.issue) throw Error(draft.issue)
  const groups: Groups = Object.create(null)
  for (const [id, group] of Object.entries(draft.groups)) {
    const output: Record<string, Tag[]> = Object.create(null)
    for (const [index, tags] of Object.entries(group)) {
      const items: Tag[] = []
      for (const tag of tags) {
        const item = { ...tag }
        item.name = item.name.trim() || '产品备注'
        if (!item.remark?.trim()) delete item.remark
        else item.remark = item.remark.trim()
        if (item.name === '产品备注' && !item.remark) continue
        if (!item.state) delete item.state
        items.push(item)
      }
      if (items.length) output[index] = items
    }
    if (Object.keys(output).length) groups[id] = output
  }
  // An empty id entry must continue to mask a legacy orderId after deletion.
  for (const p of products) {
    if (p.orderId !== p.packageId && draft.groups[p.packageId]?.[p.index] &&
        !groups[p.packageId]?.[p.index] && groups[p.orderId]?.[p.index]?.length) {
      (groups[p.packageId] ??= Object.create(null))[p.index] = []
    }
  }
  const other = draft.other.trim()
  const payload = Object.keys(groups).length ? JSON.stringify([groups]) : ''
  if (other.includes(marker) || payload.includes(marker)) throw Error('备注中不能包含保留标记「[参数]」')
  return payload ? marker + payload + marker + (other ? '\n\n' + other : '') : other
}

// Each write replaces the whole parent note. Coalesce pending snapshots.
export function pickingQueue<T>(write: (value: T) => Promise<void>, onError: (e: unknown) => void) {
  let active = false
  let queued: { value: T } | undefined
  function take() {
    const entry = queued
    queued = undefined
    return entry
  }
  return async (value: T) => {
    queued = { value }
    if (active) return
    active = true
    try {
      for (let current = take(); current; current = take()) await write(current.value)
    } catch (e) {
      queued = undefined
      onError(e)
    } finally {
      active = false
    }
  }
}
