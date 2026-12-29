import type { Hit, Filters } from './orderDesk.ts'

export type PackageReport = { success: number; failed: number; unknown: number; reason: string }
export type PackageAction = 'audit' | 'moveAllocated' | 'setVoided' | 'recovery'
export const actionLabels = {
  audit: { title: '批量审核', verb: '审核', result: '审核通过' },
  moveAllocated: { title: '移入待打单', verb: '移入', result: '已移入待打单' },
  setVoided: { title: '批量搁置', verb: '搁置', result: '已搁置' },
  recovery: { title: '批量移除搁置', verb: '移除搁置', result: '已移除搁置' },
}
export type PackagePlan = { action: PackageAction; groups: Map<string, string[]>; count: number; skipped: number }

export function packageActionFor(filters: Filters): PackageAction | undefined {
  if (filters.mode !== 'list') return
  if (filters.state === 'paid') return 'audit'
  if (filters.state === 'processed') return 'moveAllocated'
  if (filters.state === 'voided') return 'recovery'
}

export function canRunPackageAction(action: PackageAction, filters: Filters) {
  if (action === 'setVoided') return filters.mode === 'search' || (filters.mode === 'list' && filters.state !== 'voided')
  return action === packageActionFor(filters)
}

export function packagePlan(action: PackageAction, filters: Filters, hits: Hit[], selected: Set<number>): PackagePlan {
  const seen = new Set<string>()
  const groups = new Map<string, string[]>()
  if (canRunPackageAction(action, filters)) {
    hits.forEach(({key,row}, index) => {
      // Search and all-orders can mix active and held packages, regardless of their underlying order state.
      const held = !!row.voided || row.state === 'voided'
      if ((action === 'recovery') !== held) return
      if ((action === 'audit' || action === 'moveAllocated') && row.state !== filters.state) return
      if (!selected.has(index) || row.removed || !row.hasParent ||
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
