import type { Hit, Filters } from './orderDesk.ts'

export type PackageReport = { success: number; failed: number; unknown: number; reason: string }
export type PackageAction = 'audit' | 'moveAllocated'
export type PackagePlan = { action: PackageAction; groups: Map<string, string[]>; count: number; skipped: number }

export function packageActionFor(filters: Filters): PackageAction | undefined {
  if (filters.mode !== 'list') return
  if (filters.state === 'paid') return 'audit'
  if (filters.state === 'processed') return 'moveAllocated'
}

export function packagePlan(action: PackageAction, filters: Filters, hits: Hit[], selected: Set<number>): PackagePlan {
  const seen = new Set<string>()
  const groups = new Map<string, string[]>()
  if (action === packageActionFor(filters)) {
    hits.forEach(({key,row}, index) => {
      if (!selected.has(index) || row.state !== filters.state || row.voided || row.removed || !row.hasParent ||
          !/^[1-9]\d{0,31}$/.test(row.packageId)) return
      const token = key + '/' + row.packageId
      if (seen.has(token)) return
      seen.add(token)
      const ids = groups.get(key) ?? []
      ids.push(row.packageId)
      groups.set(key, ids)
    })
  }
  return { action, groups, count: seen.size, skipped: selected.size - seen.size }
}
