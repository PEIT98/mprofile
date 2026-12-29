import type { Hit, Filters } from './orderDesk.ts'

export type AuditReport = { success: number; failed: number; unknown: number; reason: string }
export type AuditPlan = { groups: Map<string, string[]>; count: number; skipped: number }

export function auditPlan(filters: Filters, hits: Hit[], selected: Set<number>): AuditPlan {
  const seen = new Set<string>()
  const groups = new Map<string, string[]>()
  if (filters.mode === 'list' && filters.state === 'paid') {
    hits.forEach(({key,row}, index) => {
      if (!selected.has(index) || row.state !== 'paid' || row.voided || row.removed || !row.hasParent ||
          !/^[1-9]\d{0,31}$/.test(row.packageId)) return
      const token = key + '/' + row.packageId
      if (seen.has(token)) return
      seen.add(token)
      const ids = groups.get(key) ?? []
      ids.push(row.packageId)
      groups.set(key, ids)
    })
  }
  return { groups, count: seen.size, skipped: selected.size - seen.size }
}
