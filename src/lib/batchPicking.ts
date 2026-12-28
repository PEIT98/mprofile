import type { Hit } from './orderDesk.ts'
import type { Row } from './orderSearch.ts'
import { readPicking } from './picking.ts'

export type PickingWrite = { packageId: string; content: string; color: string }
export type PickingResult = { id: string; saved: boolean; message: string }
export type PickingEdit = Hit & { original: { text: string; color: string; block: string }; text: string; color: string; issue: string; error: string; saved: boolean }

export function pickingEdits(hits: Hit[]): PickingEdit[] {
  const seen = new Set<string>()
  return hits.flatMap(hit => {
    const id = hit.key + '/' + hit.row.packageId
    if (seen.has(id) && hit.row.packageId) return []
    seen.add(id)
    const { other, color, issue } = readPicking(hit.row)
    // Preserve the original per-product block byte for byte, including legacy keys.
    const raw = hit.row.comments.find(c => c.picking && c.packageId === hit.row.packageId)?.content || ''
    const block = raw.match(/\[参数\][\s\S]*?\[参数\]/)?.[0] || ''
    const original = { text: other.trim(), color, block }
    return [{ ...hit, original, text: other, color, issue, error: '', saved: false }]
  })
}

export function pickingChanges(edits: PickingEdit[]) {
  const groups = new Map<string, PickingWrite[]>()
  let clears = 0, count = 0
  for (const { key, row, original, color, text, saved, issue } of edits) {
    if (saved || issue) continue
    const other = text.trim()
    if (other === original.text && (color === original.color || (!other && !original.block))) continue
    if (other.includes('[参数]')) throw Error((row.number || row.packageId) + ' 的说明不能包含保留标记「[参数]」')
    const content = [original.block, other].filter(Boolean).join('\n\n')
    if (!other && original.text) clears++
    const items = groups.get(key) || []
    items.push({ packageId: row.packageId, content, color })
    groups.set(key, items)
    count++
  }
  return { groups, clears, count }
}

export function withPicking(row: Row, item: PickingWrite): Row {
  const comments = row.comments.filter(c => !c.picking || c.packageId !== item.packageId)
  if (item.content) comments.unshift({ ...item, picking: true, orderId: row.orderId, operator: '', time: 0 })
  return { ...row, comments }
}
